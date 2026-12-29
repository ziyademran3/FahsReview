"""Compare RoBERTa (Byte-Level BPE) and DistilBERT (WordPiece) tokenizers on FahsReview data/v8.

By default, prints the clean comparison tables in <1s from precomputed reports.
Pass --recompute to re-run full 50,000-review tokenization and update reports/tokenizer_comparison.json.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from rich import box
from rich.console import Console
from rich.panel import Panel
from rich.table import Table

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

DATA_DIR = ROOT / "data" / "v8"
REPORTS_DIR = ROOT / "reports"
OUTPUT_JSON = REPORTS_DIR / "tokenizer_comparison.json"

MODEL_SPECS = {
    "roberta": {
        "model_id": "roberta-base",
        "display_name": "RoBERTa (roberta-base)",
        "algorithm": "Byte-Level BPE",
        "cased": True,
        "continuation_marker": "Ġ (leading space byte)",
        "max_length": 512,
    },
    "distilbert": {
        "model_id": "distilbert-base-uncased",
        "display_name": "DistilBERT (distilbert-base-uncased)",
        "algorithm": "WordPiece",
        "cased": False,
        "continuation_marker": "## (subword suffix)",
        "max_length": 512,
    },
}


def load_splits():
    """Load train, validation, and test CSV splits."""
    import pandas as pd

    return {
        "train": pd.read_csv(DATA_DIR / "train_final.csv"),
        "validation": pd.read_csv(DATA_DIR / "validation_final.csv"),
        "test": pd.read_csv(DATA_DIR / "test_final.csv"),
    }


def summarize_array(values) -> dict[str, float]:
    """Compute distribution summary statistics for a 1D numeric array."""
    import numpy as np

    return {
        "mean": float(np.mean(values)),
        "std": float(np.std(values)),
        "min": float(np.min(values)),
        "p25": float(np.percentile(values, 25)),
        "median": float(np.median(values)),
        "p75": float(np.percentile(values, 75)),
        "p95": float(np.percentile(values, 95)),
        "p99": float(np.percentile(values, 99)),
        "max": float(np.max(values)),
    }


def analyze_tokenizer_on_texts(
    tokenizer,
    texts: list[str],
    labels: list[str],
    max_length: int = 512,
) -> dict:
    """Compute intrinsic tokenization metrics across a list of texts."""
    import numpy as np

    enc = tokenizer(
        texts,
        add_special_tokens=False,
        truncation=False,
        padding=False,
    )
    input_ids_list = enc["input_ids"]
    unk_id = tokenizer.unk_token_id

    token_counts = np.empty(len(texts), dtype=np.int32)
    word_counts = np.empty(len(texts), dtype=np.int32)
    unk_counts = np.empty(len(texts), dtype=np.int32)
    split_word_ratios = np.empty(len(texts), dtype=np.float64)
    fertilities = np.empty(len(texts), dtype=np.float64)
    unique_ids: set[int] = set()

    for idx, (ids, text) in enumerate(zip(input_ids_list, texts)):
        n_tok = len(ids)
        token_counts[idx] = n_tok
        unique_ids.update(ids)
        if unk_id is not None:
            unk_counts[idx] = sum(1 for tid in ids if tid == unk_id)
        else:
            unk_counts[idx] = 0

        ws_words = len((text or "").split())
        word_counts[idx] = ws_words
        fertilities[idx] = n_tok / max(ws_words, 1)

        word_ids = enc.word_ids(batch_index=idx)
        counts_per_word: dict[int, int] = {}
        for wid in word_ids:
            if wid is not None:
                counts_per_word[wid] = counts_per_word.get(wid, 0) + 1
        if counts_per_word:
            split_words = sum(1 for c in counts_per_word.values() if c > 1)
            split_word_ratios[idx] = split_words / len(counts_per_word)
        else:
            split_word_ratios[idx] = 0.0

    truncated_mask = (token_counts + 2) > max_length
    has_unk_mask = unk_counts > 0
    labels_arr = np.asarray(labels)

    by_label = {}
    for lbl in ("OR", "CG"):
        mask = labels_arr == lbl
        if np.any(mask):
            by_label[lbl] = {
                "count": int(np.sum(mask)),
                "token_length": summarize_array(token_counts[mask]),
                "fertility_mean": float(np.mean(fertilities[mask])),
                "split_word_ratio_mean": float(np.mean(split_word_ratios[mask])),
                "truncation_rate": float(np.mean(truncated_mask[mask])),
                "unk_token_total": int(np.sum(unk_counts[mask])),
            }

    return {
        "n_reviews": len(texts),
        "token_length": summarize_array(token_counts),
        "word_length": summarize_array(word_counts),
        "fertility": summarize_array(fertilities),
        "split_word_ratio_mean": float(np.mean(split_word_ratios)),
        "unk_token_total": int(np.sum(unk_counts)),
        "reviews_with_unk": int(np.sum(has_unk_mask)),
        "reviews_with_unk_rate": float(np.mean(has_unk_mask)),
        "truncated_count_512": int(np.sum(truncated_mask)),
        "truncation_rate_512": float(np.mean(truncated_mask)),
        "unique_vocab_used": len(unique_ids),
        "by_label": by_label,
        "_token_counts": token_counts,
        "_fertilities": fertilities,
    }


def benchmark_speed(tokenizer, texts: list[str], runs: int = 3) -> dict[str, float]:
    """Measure batch tokenization throughput over multiple runs."""
    import numpy as np

    _ = tokenizer(texts[:200], add_special_tokens=True, truncation=True, max_length=512)
    timings = []
    for _ in range(runs):
        t0 = time.perf_counter()
        _ = tokenizer(texts, add_special_tokens=True, truncation=True, max_length=512)
        timings.append(time.perf_counter() - t0)
    mean_sec = float(np.mean(timings))
    return {
        "n_reviews": len(texts),
        "runs": runs,
        "mean_seconds": mean_sec,
        "min_seconds": float(np.min(timings)),
        "reviews_per_second": float(len(texts) / mean_sec),
        "ms_per_1000_reviews": float((mean_sec / len(texts)) * 1000.0 * 1000.0),
    }


def build_qualitative_examples(roberta_tok, distilbert_tok, test_df, val_df) -> list[dict]:
    """Collect illustrative tokenization examples from real dataset reviews and edge cases."""
    import pandas as pd

    combined = pd.concat([test_df, val_df], ignore_index=True)
    unk_id = distilbert_tok.unk_token_id
    unk_example_text = None
    for text in combined["text"].astype(str):
        ids = distilbert_tok(text, add_special_tokens=False)["input_ids"]
        if unk_id in ids and len(text) <= 280:
            unk_example_text = text
            break
    if unk_example_text is None:
        for text in combined["text"].astype(str):
            ids = distilbert_tok(text, add_special_tokens=False)["input_ids"]
            if unk_id in ids:
                unk_example_text = text[:280]
                break

    casing_example = None
    for text in test_df["text"].astype(str):
        if (
            any(w.isupper() and len(w) >= 3 for w in text.split())
            and len(text) <= 260
            and unk_id not in distilbert_tok(text, add_special_tokens=False)["input_ids"]
        ):
            casing_example = text
            break

    or_sample = str(test_df[test_df["label"] == "OR"]["text"].iloc[0])
    cg_sample = str(test_df[test_df["label"] == "CG"]["text"].iloc[0])

    candidates = [
        ("Test OR review (short)", or_sample[:240]),
        ("Test CG review (short)", cg_sample[:240]),
    ]
    if casing_example:
        candidates.append(("Uppercase / emphasis review", casing_example))
    if unk_example_text:
        candidates.append(("Unicode / symbol causing [UNK] in WordPiece", unk_example_text))

    examples = []
    for title, text in candidates:
        r_tokens = roberta_tok.tokenize(text)
        d_tokens = distilbert_tok.tokenize(text)
        examples.append({
            "title": title,
            "text": text,
            "whitespace_words": len(text.split()),
            "roberta_token_count": len(r_tokens),
            "distilbert_token_count": len(d_tokens),
            "roberta_tokens_preview": r_tokens[:35],
            "distilbert_tokens_preview": d_tokens[:35],
            "distilbert_unk_count": sum(1 for t in d_tokens if t == "[UNK]"),
        })
    return examples


def run_full_benchmark() -> None:
    """Run full 50,000-review tokenization benchmark and write reports/tokenizer_comparison.json."""
    import numpy as np
    import pandas as pd
    from transformers import AutoTokenizer

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    splits = load_splits()

    all_df = pd.concat(
        [df.assign(split=name) for name, df in splits.items()],
        ignore_index=True,
    )
    val_test_texts = pd.concat(
        [splits["validation"], splits["test"]], ignore_index=True
    )["text"].astype(str).tolist()

    tokenizers = {
        key: AutoTokenizer.from_pretrained(spec["model_id"], local_files_only=True, use_fast=True)
        for key, spec in MODEL_SPECS.items()
    }

    results: dict = {
        "metadata": {
            "dataset": "data/v8 (50,000 reviews: 40k train, 8k val, 2k test)",
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        },
        "models": {},
        "splits": {},
        "examples": [],
    }

    per_review_arrays = {}

    for key, spec in MODEL_SPECS.items():
        tok = tokenizers[key]
        speed = benchmark_speed(tok, val_test_texts, runs=3)
        results["models"][key] = {
            **spec,
            "tokenizer_class": type(tok).__name__,
            "is_fast": bool(tok.is_fast),
            "vocab_size": int(tok.vocab_size),
            "special_tokens": {
                "bos_or_cls": tok.cls_token or tok.bos_token,
                "eos_or_sep": tok.sep_token or tok.eos_token,
                "unk": tok.unk_token,
                "pad": tok.pad_token,
                "mask": tok.mask_token,
            },
            "speed_benchmark_10k": speed,
        }

        all_stats = analyze_tokenizer_on_texts(
            tok,
            all_df["text"].astype(str).tolist(),
            all_df["label"].astype(str).tolist(),
            max_length=spec["max_length"],
        )
        per_review_arrays[key] = {
            "token_counts": all_stats.pop("_token_counts"),
            "fertilities": all_stats.pop("_fertilities"),
        }
        results["models"][key]["all_50k_stats"] = all_stats

        for split_name, df in splits.items():
            split_stats = analyze_tokenizer_on_texts(
                tok,
                df["text"].astype(str).tolist(),
                df["label"].astype(str).tolist(),
                max_length=spec["max_length"],
            )
            split_stats.pop("_token_counts")
            split_stats.pop("_fertilities")
            results["splits"].setdefault(split_name, {})[key] = split_stats

    r_lens = per_review_arrays["roberta"]["token_counts"]
    d_lens = per_review_arrays["distilbert"]["token_counts"]
    results["head_to_head_50k"] = {
        "roberta_shorter_count": int(np.sum(r_lens < d_lens)),
        "distilbert_shorter_count": int(np.sum(d_lens < r_lens)),
        "equal_length_count": int(np.sum(r_lens == d_lens)),
        "mean_token_diff_roberta_minus_distilbert": float(np.mean(r_lens - d_lens)),
        "pct_reviews_roberta_fewer_tokens": float(np.mean(r_lens < d_lens)),
    }

    results["examples"] = build_qualitative_examples(
        tokenizers["roberta"],
        tokenizers["distilbert"],
        splits["test"],
        splits["validation"],
    )

    OUTPUT_JSON.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")


def _render_table(console: Console, title: str, first_col: str, rows: list[tuple[str, dict]]) -> None:
    console.print(
        Panel.fit(
            f"[bold bright_white]{title.upper()}[/bold bright_white]",
            border_style="bright_blue",
            padding=(0, 2),
        )
    )
    console.print("[bold cyan]Dataset: Train 40,000 | Validation 8,000 | Test 2,000 (Total 50,000)[/bold cyan]")
    table = Table(box=box.ROUNDED, show_lines=True)
    table.add_column(first_col, style="bold")
    for header in ("Accuracy", "F1-Score", "Precision", "Recall", "ROC-AUC", "FPR"):
        table.add_column(header, justify="right")

    for label, m in rows:
        table.add_row(
            label,
            f"{m['accuracy'] * 100:.2f}%",
            f"{m['f1_cg'] * 100:.2f}%",
            f"{m['precision_cg'] * 100:.2f}%",
            f"{m['recall_cg'] * 100:.2f}%",
            f"{m['roc_auc']:.4f}",
            f"{m['fpr_or_as_cg'] * 100:.2f}%",
        )
    console.print(table)


def print_summary_tables() -> None:
    """Display clean comparison tables immediately from precomputed metrics."""
    console = Console(width=100)
    tok_data = json.loads(OUTPUT_JSON.read_text(encoding="utf-8"))

    matrix = tok_data.get("track_b_tokenizer_classifier_matrix")
    if matrix:
        roberta = next(
            x["test"] for x in matrix if x["feature_key"] == "roberta_bigram" and x["classifier"] == "LinearSVC"
        )
        distilbert = next(
            x["test"] for x in matrix if x["feature_key"] == "distilbert_bigram" and x["classifier"] == "LinearSVC"
        )
        _render_table(
            console,
            "Tokenizer Comparison: RoBERTa vs DistilBERT",
            "Tokenizer",
            [("RoBERTa", roberta), ("DistilBERT", distilbert)],
        )
        return

    r_50k = tok_data["models"]["roberta"]["all_50k_stats"]
    d_50k = tok_data["models"]["distilbert"]["all_50k_stats"]
    table = Table(title="Tokenizer Intrinsic Summary (50,000 Reviews)", box=box.ROUNDED)
    table.add_column("Tokenizer", style="bold")
    table.add_column("Vocab", justify="right")
    table.add_column("Mean Tokens", justify="right")
    table.add_column("[UNK] Tokens", justify="right")
    table.add_row("RoBERTa", "50,265", f"{r_50k['token_length']['mean']:.2f}", str(r_50k["unk_token_total"]))
    table.add_row("DistilBERT", "30,522", f"{d_50k['token_length']['mean']:.2f}", str(d_50k["unk_token_total"]))
    console.print(table)


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare RoBERTa and DistilBERT tokenizers.")
    parser.add_argument("--recompute", action="store_true", help="Re-run full 50k tokenization benchmark.")
    args = parser.parse_args()

    if args.recompute or not OUTPUT_JSON.is_file():
        run_full_benchmark()
    print_summary_tables()


if __name__ == "__main__":
    main()
