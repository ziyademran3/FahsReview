"""Generate deterministic validation-only metrics report for the frozen B1 model.

Uses ONLY data/v8/validation_final.csv and the SHA-256-verified production
loader and scoring path in src/. Does not touch any held-out evaluation split.

Usage:
    python scripts/make_validation_report.py
"""
from __future__ import annotations

import hashlib
import json
import math
import subprocess
import sys
import tracemalloc
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from scipy.stats import rankdata

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from src.app import (  # noqa: E402
    BORDERLINE_PATH,
    MODEL_INFO_PATH,
    MODEL_PATH,
    _score_batch_reviews,
    load_borderline_band,
    load_model_bundle,
)
from src.classification import (  # noqa: E402
    classify_probability,
    classify_three_category,
)
from src.text_rules import count_words  # noqa: E402

VALIDATION_PATH = PROJECT_ROOT / "data" / "v8" / "validation_final.csv"
OUT_JSON_PATH = PROJECT_ROOT / "reports" / "validation_metrics.json"
OUT_MD_PATH = PROJECT_ROOT / "reports" / "validation_metrics.md"

SEED = 42
BOOTSTRAP_RESAMPLES = 10_000
BOOTSTRAP_CHUNK_SIZE = 500
Z_95 = 1.959963984540054
LOW_N_THRESHOLD = 30
LENGTH_BINS = ((5, 30), (31, 80), (81, 150), (151, 300))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def wilson_ci(successes: int, total: int, z: float = Z_95) -> dict[str, float | None]:
    if total <= 0:
        return {"rate": None, "ci_low": None, "ci_high": None, "k": int(successes), "n": int(total)}
    p = successes / total
    denom = 1.0 + (z * z) / total
    center = (p + (z * z) / (2.0 * total)) / denom
    half = z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * total)) / total) / denom
    return {
        "rate": round(p, 6),
        "ci_low": round(max(0.0, center - half), 6),
        "ci_high": round(min(1.0, center + half), 6),
        "k": int(successes),
        "n": int(total),
    }


def roc_auc_average_ranks(y_true_bin: np.ndarray, scores: np.ndarray) -> float:
    """Rank-based Mann-Whitney U ROC-AUC with average ranks for ties."""
    pos_mask = y_true_bin == 1
    n_pos = int(pos_mask.sum())
    n_neg = int(len(y_true_bin) - n_pos)
    if n_pos == 0 or n_neg == 0:
        return float("nan")
    ranks = rankdata(scores, method="average")
    sum_pos_ranks = float(ranks[pos_mask].sum())
    return (sum_pos_ranks - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg)


def chunked_bootstrap_cis(
    y_true_bin: np.ndarray,
    y_pred_bin: np.ndarray,
    scores: np.ndarray,
    n_resamples: int = BOOTSTRAP_RESAMPLES,
    chunk_size: int = BOOTSTRAP_CHUNK_SIZE,
    seed: int = SEED,
) -> dict[str, dict[str, float]]:
    """Compute 95% percentile bootstrap CIs for ROC-AUC and F1 in bounded memory.

    Uses a single seeded Generator drawing chunks of size `chunk_size` so memory
    stays O(chunk_size * n) rather than O(n_resamples * n).
    """
    n = len(y_true_bin)
    rng = np.random.default_rng(seed)

    # Pre-sort scores once so tied groups are easy to rank with average ranks.
    order = np.argsort(scores, kind="mergesort")
    sorted_scores = scores[order]
    sorted_y = y_true_bin[order]
    sorted_pred = y_pred_bin[order]

    # Identify unique score value boundaries for exact average-rank AUC per resample.
    _, unique_starts, unique_counts = np.unique(sorted_scores, return_index=True, return_counts=True)
    n_groups = len(unique_starts)
    group_id = np.repeat(np.arange(n_groups, dtype=np.int32), unique_counts)

    auc_vals = np.empty(n_resamples, dtype=np.float64)
    f1_vals = np.empty(n_resamples, dtype=np.float64)

    done = 0
    while done < n_resamples:
        b = min(chunk_size, n_resamples - done)
        # Draw integer counts per sample index for exact multinomial bootstrap without
        # allocating a (chunk_size, n) index matrix when b is small enough.
        idx = rng.integers(0, n, size=(b, n), dtype=np.int32)

        # F1 for each resample in the chunk
        yt = sorted_y[idx]
        yp = sorted_pred[idx]
        tp = ((yt == 1) & (yp == 1)).sum(axis=1).astype(np.float64)
        fp = ((yt == 0) & (yp == 1)).sum(axis=1).astype(np.float64)
        fn = ((yt == 1) & (yp == 0)).sum(axis=1).astype(np.float64)
        denom = 2.0 * tp + fp + fn
        f1_vals[done : done + b] = np.where(denom > 0, (2.0 * tp) / denom, 0.0)

        # Exact average-rank ROC-AUC per resample using grouped counts
        for row_i in range(b):
            row_idx = idx[row_i]
            row_y = sorted_y[row_idx]
            n_pos = int(row_y.sum())
            n_neg = n - n_pos
            if n_pos == 0 or n_neg == 0:
                auc_vals[done + row_i] = np.nan
                continue
            row_groups = group_id[row_idx]
            total_per_g = np.bincount(row_groups, minlength=n_groups).astype(np.float64)
            pos_per_g = np.bincount(row_groups, weights=row_y, minlength=n_groups)
            cum_total = np.cumsum(total_per_g)
            # Average rank for each tied score group: ((cum_prev + 1) + cum_total) / 2
            avg_rank = cum_total - 0.5 * (total_per_g - 1.0)
            sum_pos_ranks = float((pos_per_g * avg_rank).sum())
            auc_vals[done + row_i] = (sum_pos_ranks - n_pos * (n_pos + 1.0) / 2.0) / (n_pos * n_neg)

        done += b

    auc_lo, auc_hi = np.nanpercentile(auc_vals, [2.5, 97.5])
    f1_lo, f1_hi = np.percentile(f1_vals, [2.5, 97.5])
    return {
        "roc_auc": {"ci_low": round(float(auc_lo), 6), "ci_high": round(float(auc_hi), 6)},
        "f1_cg": {"ci_low": round(float(f1_lo), 6), "ci_high": round(float(f1_hi), 6)},
    }


def source_group(source: str) -> str:
    if source == "legacy_kaggle":
        return "legacy_kaggle"
    if source.startswith("amazon_2023_"):
        return "amazon_2023"
    if source.startswith("Flowerly/"):
        return "Flowerly"
    if source.startswith("gemini"):
        return "gemini"
    if source.startswith("chatgpt"):
        return "chatgpt"
    if source.startswith("claude"):
        return "claude"
    if source.startswith("openrouter:particle-ai/"):
        return "particle-1"
    if source.startswith("openrouter_gemma-4-"):
        return "gemma"
    if source == "ai_synthetic":
        return "ai_synthetic"
    return "other"


def summarize_subset(df_sub: pd.DataFrame) -> dict[str, Any]:
    n = int(len(df_sub))
    or_df = df_sub[df_sub["label"] == "OR"]
    cg_df = df_sub[df_sub["label"] == "CG"]
    or_n = int(len(or_df))
    cg_n = int(len(cg_df))
    fp_n = int((or_df["pred_label"] == "CG").sum()) if or_n > 0 else 0
    tp_n = int((cg_df["pred_label"] == "CG").sum()) if cg_n > 0 else 0
    entry: dict[str, Any] = {
        "n": n,
        "or_count": or_n,
        "cg_count": cg_n,
        "low_n_warning": n < LOW_N_THRESHOLD,
        "recall_cg": wilson_ci(tp_n, cg_n) if cg_n > 0 else None,
        "fpr_or": wilson_ci(fp_n, or_n) if or_n > 0 else None,
    }
    return entry


def build_report() -> tuple[dict[str, Any], float]:
    tracemalloc.start()

    if not VALIDATION_PATH.is_file():
        raise FileNotFoundError(f"Validation split not found: {VALIDATION_PATH}")

    model, info, model_hash = load_model_bundle(MODEL_PATH, MODEL_INFO_PATH)
    threshold = float(info["selected_threshold"])
    band = load_borderline_band(
        band_path=BORDERLINE_PATH,
        selected_threshold=threshold,
        model_sha256=model_hash,
    )
    band_report = json.loads(BORDERLINE_PATH.read_text(encoding="utf-8"))

    val_sha256 = sha256_file(VALIDATION_PATH)
    df = pd.read_csv(VALIDATION_PATH)
    raw_reviews = df["text"].fillna("").astype(str).tolist()

    # Reuse the exact production batch-scoring code path.
    results, valid_indices, _valid_texts, _counts = _score_batch_reviews(
        model, threshold, band, raw_reviews
    )
    skipped_count = sum(1 for r in results if r.status != "completed")
    if skipped_count != 0:
        raise RuntimeError(f"Expected 0 skipped validation rows, got {skipped_count}")
    if len(valid_indices) != len(df):
        raise RuntimeError(f"Scored row count mismatch: {len(valid_indices)} vs {len(df)}")

    # Classify strictly using shared functions from src/classification.py.
    scores = np.array([float(r.probability_cg) for r in results], dtype=np.float64)
    pred_labels = [classify_probability(s, threshold) for s in scores]
    pred_bands = [classify_three_category(s, band["lo"], band["hi"]) for s in scores]
    word_counts = [count_words(t) for t in raw_reviews]

    df = df.copy()
    df["score_cg"] = scores
    df["pred_label"] = pred_labels
    df["pred_band"] = pred_bands
    df["word_count"] = word_counts
    df["source_group"] = df["source"].astype(str).map(source_group)

    y_true_bin = (df["label"].values == "CG").astype(np.int8)
    y_pred_bin = (df["pred_label"].values == "CG").astype(np.int8)

    tp = int(((y_true_bin == 1) & (y_pred_bin == 1)).sum())
    tn = int(((y_true_bin == 0) & (y_pred_bin == 0)).sum())
    fp = int(((y_true_bin == 0) & (y_pred_bin == 1)).sum())
    fn = int(((y_true_bin == 1) & (y_pred_bin == 0)).sum())
    n_total = len(df)
    n_pos = int(y_true_bin.sum())
    n_neg = n_total - n_pos

    roc_auc = roc_auc_average_ranks(y_true_bin, scores)
    f1_cg = (2.0 * tp) / (2.0 * tp + fp + fn) if (2 * tp + fp + fn) > 0 else 0.0
    boot_cis = chunked_bootstrap_cis(
        y_true_bin=y_true_bin,
        y_pred_bin=y_pred_bin,
        scores=scores,
        n_resamples=BOOTSTRAP_RESAMPLES,
        chunk_size=BOOTSTRAP_CHUNK_SIZE,
        seed=SEED,
    )

    overall = {
        "accuracy": wilson_ci(tp + tn, n_total),
        "precision_cg": wilson_ci(tp, tp + fp),
        "recall_cg": wilson_ci(tp, n_pos),
        "fpr_or": wilson_ci(fp, n_neg),
        "f1_cg": {
            "rate": round(f1_cg, 6),
            "ci_low": boot_cis["f1_cg"]["ci_low"],
            "ci_high": boot_cis["f1_cg"]["ci_high"],
        },
        "roc_auc": {
            "rate": round(roc_auc, 6),
            "ci_low": boot_cis["roc_auc"]["ci_low"],
            "ci_high": boot_cis["roc_auc"]["ci_high"],
        },
        "confusion_matrix": {"tn": tn, "fp": fp, "fn": fn, "tp": tp},
        "base_rate_note": (
            "Validation is balanced 50/50 (4,000 OR / 4,000 CG). Real-world precision "
            "depends on the true share of AI-generated reviews in store data."
        ),
    }

    # Three-band table
    band_rows: dict[str, dict[str, Any]] = {}
    for b_name in ("lower", "borderline", "higher"):
        b_df = df[df["pred_band"] == b_name]
        b_or = int((b_df["label"] == "OR").sum())
        b_cg = int((b_df["label"] == "CG").sum())
        band_rows[b_name] = {
            "n": int(len(b_df)),
            "or_count": b_or,
            "or_share": round(b_or / n_neg, 6) if n_neg > 0 else 0.0,
            "cg_count": b_cg,
            "cg_share": round(b_cg / n_pos, 6) if n_pos > 0 else 0.0,
        }

    outside_df = df[df["pred_band"] != "borderline"]
    outside_errors = int((outside_df["label"] != outside_df["pred_label"]).sum())
    outside_error_rate = outside_errors / len(outside_df) if len(outside_df) > 0 else 0.0
    coverage = int((df["pred_band"] == "borderline").sum()) / n_total

    ref_band = band_report["selected_band"]
    ref_cov = float(ref_band["coverage"])
    ref_err = float(ref_band["outside_band_error_rate"])
    borderline_crosscheck = {
        "computed_coverage": round(coverage, 6),
        "reference_coverage": round(ref_cov, 6),
        "coverage_abs_diff": round(abs(coverage - ref_cov), 8),
        "computed_outside_band_error_rate": round(outside_error_rate, 6),
        "reference_outside_band_error_rate": round(ref_err, 6),
        "outside_band_error_rate_abs_diff": round(abs(outside_error_rate - ref_err), 8),
        "matches_reference": (abs(coverage - ref_cov) < 1e-6 and abs(outside_error_rate - ref_err) < 1e-6),
    }

    # Per-source group & raw source breakdowns
    by_group: dict[str, dict[str, Any]] = {}
    for g_name in sorted(df["source_group"].unique()):
        by_group[g_name] = summarize_subset(df[df["source_group"] == g_name])

    by_source: dict[str, dict[str, Any]] = {}
    for s_name in sorted(df["source"].astype(str).unique()):
        by_source[s_name] = summarize_subset(df[df["source"].astype(str) == s_name])

    # Prominent FPR comparison on real (OR) reviews across source groups with OR rows
    fpr_by_or_group: dict[str, dict[str, Any]] = {}
    for g_name in ("legacy_kaggle", "amazon_2023", "Flowerly"):
        if g_name in by_group and by_group[g_name]["or_count"] > 0:
            fpr_by_or_group[g_name] = by_group[g_name]["fpr_or"]

    # Prominent AI recall (CG) comparison across CG source groups
    recall_by_cg_group: dict[str, dict[str, Any]] = {}
    for g_name in ("gemini", "chatgpt", "claude", "Flowerly", "particle-1", "gemma", "ai_synthetic", "legacy_kaggle"):
        if g_name in by_group and by_group[g_name]["cg_count"] > 0:
            stat = dict(by_group[g_name]["recall_cg"])
            stat["low_n_warning"] = by_group[g_name]["cg_count"] < LOW_N_THRESHOLD
            recall_by_cg_group[g_name] = stat

    # Calibration / reliability table (10 equal-width bins)
    brier = float(np.mean((scores - y_true_bin) ** 2))
    ece = 0.0
    calibration_bins: list[dict[str, Any]] = []
    for i in range(10):
        b_lo = i / 10.0
        b_hi = (i + 1) / 10.0
        if i < 9:
            mask = (scores >= b_lo) & (scores < b_hi)
        else:
            mask = (scores >= b_lo) & (scores <= b_hi)
        b_n = int(mask.sum())
        if b_n > 0:
            mean_s = float(scores[mask].mean())
            obs_r = float(y_true_bin[mask].mean())
            ece += (b_n / n_total) * abs(obs_r - mean_s)
        else:
            mean_s = None
            obs_r = None
        calibration_bins.append({
            "bin": f"[{b_lo:.1f}, {b_hi:.1f}{']' if i == 9 else ')'}",
            "bin_low": round(b_lo, 1),
            "bin_high": round(b_hi, 1),
            "n": b_n,
            "mean_score": round(mean_s, 6) if mean_s is not None else None,
            "observed_ai_rate": round(obs_r, 6) if obs_r is not None else None,
        })

    # Length breakdown
    length_breakdown: dict[str, dict[str, Any]] = {}
    for lo_w, hi_w in LENGTH_BINS:
        sub = df[(df["word_count"] >= lo_w) & (df["word_count"] <= hi_w)]
        length_breakdown[f"{lo_w}-{hi_w}"] = summarize_subset(sub)

    # Pre-committed rule: call a group "weaker" only if n >= 30 and its 95% CI
    # is clearly separated from the overall 95% CI.
    weaker_groups: list[dict[str, Any]] = []
    ov_rec_lo = overall["recall_cg"]["ci_low"]
    ov_fpr_hi = overall["fpr_or"]["ci_high"]
    for g_name, stats in by_group.items():
        if stats["recall_cg"] is not None and stats["cg_count"] >= LOW_N_THRESHOLD:
            if stats["recall_cg"]["ci_high"] < ov_rec_lo:
                weaker_groups.append({
                    "group": g_name,
                    "metric": "recall_cg",
                    "n": stats["cg_count"],
                    "rate": stats["recall_cg"]["rate"],
                    "ci_low": stats["recall_cg"]["ci_low"],
                    "ci_high": stats["recall_cg"]["ci_high"],
                    "overall_ci_low": ov_rec_lo,
                })
        if stats["fpr_or"] is not None and stats["or_count"] >= LOW_N_THRESHOLD:
            if stats["fpr_or"]["ci_low"] > ov_fpr_hi:
                weaker_groups.append({
                    "group": g_name,
                    "metric": "fpr_or",
                    "n": stats["or_count"],
                    "rate": stats["fpr_or"]["rate"],
                    "ci_low": stats["fpr_or"]["ci_low"],
                    "ci_high": stats["fpr_or"]["ci_high"],
                    "overall_ci_high": ov_fpr_hi,
                })

    _, peak_bytes = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    peak_mb = peak_bytes / (1024 * 1024)

    # Deterministic JSON payload: NO date, NO git_commit, NO working_tree flag.
    report: dict[str, Any] = {
        "metadata": {
            "model_name": info["model_name"],
            "model_variant": info["variant"],
            "model_sha256": model_hash,
            "threshold": threshold,
            "borderline_band": {"lo": band["lo"], "hi": band["hi"]},
            "validation_file": "data/v8/validation_final.csv",
            "validation_sha256": val_sha256,
            "row_count": n_total,
            "or_count": n_neg,
            "cg_count": n_pos,
            "skipped_count": skipped_count,
            "seed": SEED,
            "bootstrap_resamples": BOOTSTRAP_RESAMPLES,
            "bootstrap_chunk_size": BOOTSTRAP_CHUNK_SIZE,
            "low_n_threshold": LOW_N_THRESHOLD,
        },
        "warnings": [
            "Optimistic estimate: both the decision threshold (0.49) and the Borderline band [0.3875, 0.55] were selected using this validation set. These are NOT held-out or test-set results.",
            "Source and class are confounded in validation: amazon_2023 rows are 100% human (OR), while most modern LLM sources are 100% AI-generated (CG). Part of the score may reflect domain or era style rather than AI vs. human writing alone.",
            "Validation is balanced 50/50 (4,000 OR / 4,000 CG). Real-world precision depends on the actual prevalence of AI-generated reviews in store data.",
            "These metrics do not establish performance on unseen generators, non-English reviews, reviews outside 5–300 words, or deceptive human-written reviews.",
        ],
        "overall": overall,
        "three_band": {
            "bands": band_rows,
            "crosscheck": borderline_crosscheck,
        },
        "fpr_by_or_source_group": fpr_by_or_group,
        "recall_by_cg_source_group": recall_by_cg_group,
        "weaker_groups": weaker_groups,
        "by_source_group": by_group,
        "by_source": by_source,
        "calibration": {
            "brier_score": round(brier, 6),
            "ece_10bin": round(ece, 6),
            "bins": calibration_bins,
        },
        "by_length_words": length_breakdown,
    }
    return report, peak_mb


def _fmt_pct_ci(stat: dict[str, Any] | None) -> str:
    if not stat or stat.get("rate") is None:
        return "—"
    return f"{stat['rate'] * 100:.1f}% [{stat['ci_low'] * 100:.1f}%, {stat['ci_high'] * 100:.1f}%]"


def _git_info() -> tuple[str, str]:
    try:
        commit = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"], cwd=PROJECT_ROOT, text=True
        ).strip()
    except Exception:
        commit = "unknown"
    try:
        status = subprocess.check_output(
            ["git", "status", "-s"], cwd=PROJECT_ROOT, text=True
        ).strip()
        tree = "dirty" if status else "clean"
    except Exception:
        tree = "unknown"
    return commit, tree


def render_markdown(report: dict[str, Any], peak_mb: float) -> str:
    meta = report["metadata"]
    ov = report["overall"]
    cm = ov["confusion_matrix"]
    cc = report["three_band"]["crosscheck"]
    commit, tree = _git_info()

    lines = [
        "# Validation Metrics Report (Model B1 v8)",
        "",
        f"- **Generated:** {date.today().isoformat()}",
        f"- **Base commit:** `{commit}` (working tree: {tree})",
        f"- **Model:** `{meta['model_name']}` (`{meta['model_variant']}`, SHA-256 `{meta['model_sha256']}`)",
        f"- **Validation file:** `{meta['validation_file']}` (SHA-256 `{meta['validation_sha256']}`, n={meta['row_count']:,}, skipped={meta['skipped_count']})",
        f"- **Threshold:** `{meta['threshold']}` · **Borderline band:** `[{meta['borderline_band']['lo']}, {meta['borderline_band']['hi']}]`",
        f"- **Seed / Bootstrap:** `seed={meta['seed']}`, `{meta['bootstrap_resamples']:,}` resamples (chunk size `{meta['bootstrap_chunk_size']}`), peak Python memory `{peak_mb:.1f} MiB`",
        "",
        "> **Warning (optimistic):** Threshold `0.49` and Borderline band `[0.3875, 0.55]` were selected on this validation set. These are **not** held-out or test-set results.",
        "",
        "## Overall Metrics (threshold 0.49)",
        "",
        "| Metric | Value | 95% CI | Method |",
        "|---|---:|---|---|",
        f"| Accuracy | {ov['accuracy']['rate'] * 100:.1f}% | [{ov['accuracy']['ci_low'] * 100:.1f}%, {ov['accuracy']['ci_high'] * 100:.1f}%] | Wilson |",
        f"| AI Recall (CG) | {ov['recall_cg']['rate'] * 100:.1f}% | [{ov['recall_cg']['ci_low'] * 100:.1f}%, {ov['recall_cg']['ci_high'] * 100:.1f}%] | Wilson |",
        f"| False Positive Rate (OR → CG) | {ov['fpr_or']['rate'] * 100:.1f}% | [{ov['fpr_or']['ci_low'] * 100:.1f}%, {ov['fpr_or']['ci_high'] * 100:.1f}%] | Wilson |",
        f"| AI Precision (CG, 50/50 split) | {ov['precision_cg']['rate'] * 100:.1f}% | [{ov['precision_cg']['ci_low'] * 100:.1f}%, {ov['precision_cg']['ci_high'] * 100:.1f}%] | Wilson |",
        f"| AI F1 (CG) | {ov['f1_cg']['rate'] * 100:.1f}% | [{ov['f1_cg']['ci_low'] * 100:.1f}%, {ov['f1_cg']['ci_high'] * 100:.1f}%] | Bootstrap (10k) |",
        f"| ROC-AUC | {ov['roc_auc']['rate']:.4f} | [{ov['roc_auc']['ci_low']:.4f}, {ov['roc_auc']['ci_high']:.4f}] | Bootstrap (10k, avg ranks) |",
        "",
        f"Confusion matrix (rows=Actual, cols=Predicted): `TN={cm['tn']:,}`, `FP={cm['fp']:,}`, `FN={cm['fn']:,}`, `TP={cm['tp']:,}`.",
        f"*{ov['base_rate_note']}*",
        "",
        "## FPR on Real (OR) Reviews by Source Group",
        "",
        "> **Era / source confound:** `amazon_2023` contains **only** human (OR) reviews (0 CG), while most modern LLM sources contain **only** CG reviews. Lower FPR on `amazon_2023` compared to `legacy_kaggle` may partly reflect domain or era differences rather than general reliability on real store reviews.",
        "",
        "| Source Group | Real (OR) n | False Positives | FPR [95% Wilson CI] |",
        "|---|---:|---:|---|",
    ]
    for g_name in ("legacy_kaggle", "amazon_2023", "Flowerly"):
        if g_name in report["fpr_by_or_source_group"]:
            st = report["fpr_by_or_source_group"][g_name]
            lines.append(f"| `{g_name}` | {st['n']:,} | {st['k']:,} | {_fmt_pct_ci(st)} |")

    lines.extend([
        "",
        "## AI Recall (CG) by Source Group",
        "",
        "| Source Group | AI (CG) n | True Positives | Recall [95% Wilson CI] | Note |",
        "|---|---:|---:|---|---|",
    ])
    for g_name in ("gemini", "chatgpt", "claude", "Flowerly", "particle-1", "gemma", "ai_synthetic", "legacy_kaggle"):
        if g_name in report["recall_by_cg_source_group"]:
            st = report["recall_by_cg_source_group"][g_name]
            note = "low n (<30)" if st["low_n_warning"] else ""
            lines.append(f"| `{g_name}` | {st['n']:,} | {st['k']:,} | {_fmt_pct_ci(st)} | {note} |")

    lines.extend([
        "",
        "## Three-Band Breakdown",
        "",
        "| Band | Total n | True OR n (% of OR) | True CG n (% of CG) |",
        "|---|---:|---:|---:|",
    ])
    for b_name in ("lower", "borderline", "higher"):
        b = report["three_band"]["bands"][b_name]
        lines.append(
            f"| {b_name.capitalize()} | {b['n']:,} | {b['or_count']:,} ({b['or_share'] * 100:.1f}%) | {b['cg_count']:,} ({b['cg_share'] * 100:.1f}%) |"
        )
    low_b = report["three_band"]["bands"]["lower"]
    lines.extend([
        "",
        f"Note: **{low_b['cg_count']:,}** AI (CG) reviews fall in the **Lower** band (**{low_b['cg_share'] * 100:.1f}%** of all {meta['cg_count']:,} CG reviews).",
        "",
        f"Cross-check vs `reports/borderline_selection.json`: coverage `{cc['computed_coverage']:.6f}` vs `{cc['reference_coverage']:.6f}` (diff `{cc['coverage_abs_diff']:.8f}`); outside-band error rate `{cc['computed_outside_band_error_rate']:.6f}` vs `{cc['reference_outside_band_error_rate']:.6f}` (diff `{cc['outside_band_error_rate_abs_diff']:.8f}`); **matches={cc['matches_reference']}**.",
        "",
        "## Per-Source Group Breakdown",
        "",
        "| Group | n | OR | CG | AI Recall [95% CI] | OR FPR [95% CI] | Note |",
        "|---|---:|---:|---:|---|---|---|",
    ])
    for g_name, st in report["by_source_group"].items():
        note = "low n (<30)" if st["low_n_warning"] else ""
        lines.append(
            f"| `{g_name}` | {st['n']:,} | {st['or_count']:,} | {st['cg_count']:,} | {_fmt_pct_ci(st['recall_cg'])} | {_fmt_pct_ci(st['fpr_or'])} | {note} |"
        )

    lines.extend([
        "",
        "### Groups flagged as clearly weaker (n >= 30, 95% CI separated from overall CI)",
        "",
    ])
    if report["weaker_groups"]:
        for w in report["weaker_groups"]:
            lines.append(
                f"- `{w['group']}` ({w['metric']}, n={w['n']:,}): {w['rate'] * 100:.1f}% [{w['ci_low'] * 100:.1f}%, {w['ci_high'] * 100:.1f}%]"
            )
    else:
        lines.append("- None.")

    lines.extend([
        "",
        "## Reliability / Calibration (10 Bins)",
        "",
        f"Brier score: `{report['calibration']['brier_score']:.6f}` · ECE (10-bin): `{report['calibration']['ece_10bin']:.6f}`",
        "",
        "| Score Bin | n | Mean Score | Observed AI Rate |",
        "|---|---:|---:|---:|",
    ])
    for b in report["calibration"]["bins"]:
        ms = f"{b['mean_score']:.4f}" if b["mean_score"] is not None else "—"
        or_ = f"{b['observed_ai_rate']:.4f}" if b["observed_ai_rate"] is not None else "—"
        lines.append(f"| `{b['bin']}` | {b['n']:,} | {ms} | {or_} |")

    lines.extend([
        "",
        "## Word-Length Breakdown",
        "",
        "| Words | n | OR | CG | AI Recall [95% CI] | OR FPR [95% CI] |",
        "|---|---:|---:|---:|---|---|",
    ])
    for b_label, st in report["by_length_words"].items():
        lines.append(
            f"| `{b_label}` | {st['n']:,} | {st['or_count']:,} | {st['cg_count']:,} | {_fmt_pct_ci(st['recall_cg'])} | {_fmt_pct_ci(st['fpr_or'])} |"
        )

    lines.extend([
        "",
        "## Could Not Verify",
        "",
        "- Near-duplicate (fuzzy/cosine) overlap between validation and train was not checked (only exact normalized overlap).",
        "- Real-world precision under actual store base rates.",
        "- Performance on unseen LLM generators or non-English reviews.",
        "",
    ])
    return "\n".join(lines)


def main() -> None:
    report, peak_mb = build_report()
    OUT_JSON_PATH.write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    OUT_MD_PATH.write_text(
        render_markdown(report, peak_mb),
        encoding="utf-8",
    )
    ov = report["overall"]
    print(f"Wrote {OUT_JSON_PATH} and {OUT_MD_PATH} (peak Python memory: {peak_mb:.1f} MiB)")
    print(f"  Accuracy : {ov['accuracy']['rate'] * 100:.1f}% [{ov['accuracy']['ci_low'] * 100:.1f}%, {ov['accuracy']['ci_high'] * 100:.1f}%]")
    print(f"  ROC-AUC  : {ov['roc_auc']['rate']:.4f} [{ov['roc_auc']['ci_low']:.4f}, {ov['roc_auc']['ci_high']:.4f}]")
    print(f"  AI Recall: {ov['recall_cg']['rate'] * 100:.1f}% [{ov['recall_cg']['ci_low'] * 100:.1f}%, {ov['recall_cg']['ci_high'] * 100:.1f}%]")
    print(f"  OR FPR   : {ov['fpr_or']['rate'] * 100:.1f}% [{ov['fpr_or']['ci_low'] * 100:.1f}%, {ov['fpr_or']['ci_high'] * 100:.1f}%]")
    print(f"  Matches borderline_selection.json: {report['three_band']['crosscheck']['matches_reference']}")


if __name__ == "__main__":
    main()
