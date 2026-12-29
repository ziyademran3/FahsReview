"""
FahsReview — Data Reading, Cleaning & Splitting Pipeline
========================================================
Run quickly to view split summary & leakage check:
    python scripts/prepare_and_split_data.py

Run full split demo into a separate folder:
    python scripts/prepare_and_split_data.py --resplit-to demo_split
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

import pandas as pd
from rich import box
from rich.console import Console
from rich.panel import Panel
from rich.table import Table
from sklearn.model_selection import train_test_split

# ==============================================================================
# STEP 1: Project Paths & Basic Settings
# ==============================================================================
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from src.text_rules import MAX_WORDS, MIN_WORDS  # 5 to 300 words

DATA_DIR = PROJECT_ROOT / "data" / "v8"
RANDOM_SEED = 42
MODERN_LLM_WEIGHT = 3.0  # Give modern AI reviews higher weight during training


# ==============================================================================
# STEP 2: Read Data from CSV Files
# ==============================================================================
def read_data(data_dir: Path = DATA_DIR) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Load train, validation, and test CSV files."""
    train_df = pd.read_csv(data_dir / "train_final.csv")
    val_df = pd.read_csv(data_dir / "validation_final.csv")
    test_df = pd.read_csv(data_dir / "test_final.csv")
    return train_df, val_df, test_df


# ==============================================================================
# STEP 3: Clean Text & Remove Duplicates
# ==============================================================================
def normalize_text(text: str) -> str:
    """Remove HTML tags, video IDs, punctuation, and extra spaces for duplicate checking."""
    text = re.sub(r"\[\[VIDEOID:[^\]]+\]\]", " ", str(text or ""))
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"[^a-z0-9\s]", " ", text.lower())
    return re.sub(r"\s+", " ", text).strip()


def clean_and_deduplicate(df: pd.DataFrame) -> pd.DataFrame:
    """Keep valid reviews (5-300 words) and remove duplicate texts."""
    cleaned = df.copy()
    cleaned["label"] = cleaned["label"].astype(str).str.strip()
    cleaned["source"] = cleaned["source"].astype(str).str.strip()
    cleaned["text"] = cleaned["text"].astype(str).str.strip()

    # Keep only reviews between 5 and 300 words
    word_count = cleaned["text"].str.split().str.len()
    cleaned = cleaned[word_count.between(MIN_WORDS, MAX_WORDS)].copy()

    # Drop duplicate reviews after normalization
    cleaned["_norm"] = cleaned["text"].map(normalize_text)
    cleaned = cleaned[cleaned["_norm"] != ""].drop_duplicates(subset=["_norm"]).drop(columns=["_norm"])
    return cleaned.reset_index(drop=True)


# ==============================================================================
# STEP 4: Split Data into Train (80%), Validation (16%), and Test (4%)
# ==============================================================================
def _safe_stratify_key(df: pd.DataFrame, min_count: int) -> pd.Series:
    """Stratify by (label + source), falling back to label alone for very small sources."""
    key = df["label"].astype(str) + "__" + df["source"].astype(str)
    counts = key.value_counts()
    return key.where(key.map(counts) >= min_count, df["label"].astype(str))


def split_data(full_df: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """Split dataset into 80% Train, 16% Validation, and 4% Test with class/source balance."""
    total = len(full_df)
    n_test = int(round(total * 0.04))  # 2,000 out of 50,000
    n_val = int(round(total * 0.16))   # 8,000 out of 50,000

    # 4.1 First split: separate 4% Test from the remaining 96% (Train + Validation)
    train_val_df, test_df = train_test_split(
        full_df,
        test_size=n_test,
        stratify=_safe_stratify_key(full_df, min_count=3),
        random_state=RANDOM_SEED,
    )

    # 4.2 Second split: separate 16% Validation from 80% Train
    train_df, val_df = train_test_split(
        train_val_df,
        test_size=n_val,
        stratify=_safe_stratify_key(train_val_df, min_count=2),
        random_state=RANDOM_SEED,
    )

    # 4.3 Keep sample weights for training rows (3.0 for modern LLM reviews, 1.0 otherwise)
    train_df = train_df.copy()
    if "sample_weight" not in train_df.columns or train_df["sample_weight"].isna().any():
        is_modern = train_df["source"].str.startswith(("chatgpt_", "claude_", "gemini_", "openrouter_"))
        train_df["sample_weight"] = is_modern.map(lambda m: MODERN_LLM_WEIGHT if m else 1.0)

    test_df = test_df[["label", "source", "text"]].copy()
    return train_df.reset_index(drop=True), val_df.reset_index(drop=True), test_df.reset_index(drop=True)


# ==============================================================================
# STEP 5: Verify Zero Data Leakage Between Splits
# ==============================================================================
def check_no_overlap(train_df: pd.DataFrame, val_df: pd.DataFrame, test_df: pd.DataFrame) -> dict[str, int]:
    """Check that no review appears in more than one split."""
    train_set = set(train_df["text"].map(normalize_text))
    val_set = set(val_df["text"].map(normalize_text))
    test_set = set(test_df["text"].map(normalize_text))
    return {
        "train_val": len(train_set & val_set),
        "train_test": len(train_set & test_set),
        "val_test": len(val_set & test_set),
    }


# ==============================================================================
# STEP 6: Print Clean Summary Table in Terminal
# ==============================================================================
def show_summary(train_df: pd.DataFrame, val_df: pd.DataFrame, test_df: pd.DataFrame) -> None:
    """Display row counts, class balance, and leakage check."""
    console = Console(width=100)
    console.print(
        Panel.fit(
            "[bold bright_white]DATA READING, CLEANING & SPLITTING[/bold bright_white]",
            border_style="bright_blue",
            padding=(0, 2),
        )
    )

    total = len(train_df) + len(val_df) + len(test_df)
    console.print(f"[bold cyan]Total Reviews: {total:,} | Word Filter: {MIN_WORDS}–{MAX_WORDS} words[/bold cyan]")

    table = Table(box=box.ROUNDED, show_lines=True)
    table.add_column("Split", style="bold")
    table.add_column("Reviews", justify="right")
    table.add_column("Percent", justify="right")
    table.add_column("Human (OR)", justify="right")
    table.add_column("AI (CG)", justify="right")
    table.add_column("Sources", justify="right")

    for name, df in [("Train", train_df), ("Validation", val_df), ("Test", test_df)]:
        counts = df["label"].value_counts().to_dict()
        table.add_row(
            name,
            f"{len(df):,}",
            f"{len(df) / total * 100:.1f}%",
            f"{counts.get('OR', 0):,}",
            f"{counts.get('CG', 0):,}",
            str(df["source"].nunique()),
        )
    console.print(table)

    overlaps = check_no_overlap(train_df, val_df, test_df)
    console.print(
        "[bold green]Overlap / Leakage Check:[/bold green] "
        f"Train↔Test = {overlaps['train_test']} | "
        f"Val↔Test = {overlaps['val_test']} | "
        f"Train↔Val = {overlaps['train_val']}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Read, clean, and split FahsReview dataset.")
    parser.add_argument(
        "--resplit-to",
        type=Path,
        default=None,
        help="Optional output folder to run full cleaning + splitting and save new CSV files.",
    )
    args = parser.parse_args()

    train_df, val_df, test_df = read_data(DATA_DIR)

    if args.resplit_to is not None:
        all_reviews = pd.concat([train_df, val_df, test_df], ignore_index=True)
        clean_reviews = clean_and_deduplicate(all_reviews)
        train_df, val_df, test_df = split_data(clean_reviews)

        args.resplit_to.mkdir(parents=True, exist_ok=True)
        train_df.to_csv(args.resplit_to / "train_final.csv", index=False)
        val_df.to_csv(args.resplit_to / "validation_final.csv", index=False)
        test_df.to_csv(args.resplit_to / "test_final.csv", index=False)

    show_summary(train_df, val_df, test_df)


if __name__ == "__main__":
    main()
