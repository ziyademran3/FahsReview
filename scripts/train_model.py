"""
FahsReview — Main Model Training Script (TF-IDF + Logistic Regression)
====================================================================
Evaluate the saved production model quickly (~2s):
    python scripts/train_model.py

Train the full model from scratch on 40,000 reviews (~40s):
    python scripts/train_model.py --retrain
    (also accepts --verify-only)

Optionally save a newly trained copy without altering models/b1_v8.joblib:
    python scripts/train_model.py --retrain --save-to models/b1_retrained.joblib
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from rich import box
from rich.console import Console
from rich.panel import Panel
from rich.table import Table
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score, precision_score, recall_score, roc_auc_score
from sklearn.pipeline import FeatureUnion, Pipeline

# ==============================================================================
# STEP 1: Project Paths & Frozen B1 Hyperparameters (from reports/final_model.json)
# ==============================================================================
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from src.artifacts import load_verified_joblib
from src.preprocess import preprocess_text

DATA_DIR = PROJECT_ROOT / "data" / "v8"
FINAL_MODEL_JSON = PROJECT_ROOT / "reports" / "final_model.json"

VARIANT = "near_raw"
WORD_NGRAM_RANGE = (1, 3)
CHAR_NGRAM_RANGE = (3, 5)
MAX_FEATURES_PER_VIEW = 80_000
MIN_DF = 2
LOGREG_C = 5.0
MAX_ITER = 1000
RANDOM_STATE = 42
DECISION_THRESHOLD = 0.49


# ==============================================================================
# STEP 2: Load & Preprocess Train / Validation / Test Data
# ==============================================================================
def load_eval_data() -> tuple[int, list[str], np.ndarray, list[str], np.ndarray]:
    """Load validation and test CSV splits for fast evaluation, plus training row count."""
    train_count = len(pd.read_csv(DATA_DIR / "train_final.csv", usecols=["label"]))
    val_df = pd.read_csv(DATA_DIR / "validation_final.csv")
    test_df = pd.read_csv(DATA_DIR / "test_final.csv")

    X_val = [preprocess_text(t, VARIANT) for t in val_df["text"].astype(str)]
    y_val = val_df["label"].astype(str).to_numpy()
    X_test = [preprocess_text(t, VARIANT) for t in test_df["text"].astype(str)]
    y_test = test_df["label"].astype(str).to_numpy()
    return train_count, X_val, y_val, X_test, y_test


def load_and_preprocess() -> tuple[list[str], np.ndarray, np.ndarray, list[str], np.ndarray, list[str], np.ndarray]:
    """Load CSV splits and apply the 'near_raw' text preprocessing variant."""
    train_df = pd.read_csv(DATA_DIR / "train_final.csv")
    val_df = pd.read_csv(DATA_DIR / "validation_final.csv")
    test_df = pd.read_csv(DATA_DIR / "test_final.csv")

    X_train = [preprocess_text(t, VARIANT) for t in train_df["text"].astype(str)]
    y_train = train_df["label"].astype(str).to_numpy()
    sample_weight = train_df["sample_weight"].fillna(1.0).to_numpy(dtype=np.float64)

    X_val = [preprocess_text(t, VARIANT) for t in val_df["text"].astype(str)]
    y_val = val_df["label"].astype(str).to_numpy()

    X_test = [preprocess_text(t, VARIANT) for t in test_df["text"].astype(str)]
    y_test = test_df["label"].astype(str).to_numpy()

    return X_train, y_train, sample_weight, X_val, y_val, X_test, y_test


# ==============================================================================
# STEP 3: Build B1 Pipeline (Word 1-3 + Char 3-5 TF-IDF + Logistic Regression)
# ==============================================================================
def build_b1_pipeline() -> Pipeline:
    """Create the exact scikit-learn Pipeline used by FahsReview B1."""
    tfidf_features = FeatureUnion(
        transformer_list=[
            (
                "word",
                TfidfVectorizer(
                    ngram_range=WORD_NGRAM_RANGE,
                    max_features=MAX_FEATURES_PER_VIEW,
                    min_df=MIN_DF,
                    sublinear_tf=True,
                ),
            ),
            (
                "char",
                TfidfVectorizer(
                    analyzer="char_wb",
                    ngram_range=CHAR_NGRAM_RANGE,
                    max_features=MAX_FEATURES_PER_VIEW,
                    min_df=MIN_DF,
                    sublinear_tf=True,
                ),
            ),
        ]
    )

    classifier = LogisticRegression(
        C=LOGREG_C,
        max_iter=MAX_ITER,
        random_state=RANDOM_STATE,
    )

    return Pipeline(steps=[("tfidf", tfidf_features), ("classifier", classifier)])


# ==============================================================================
# STEP 4: Evaluate Model on Validation (8,000) & Test (2,000)
# ==============================================================================
def evaluate_split(model: Pipeline, texts: list[str], labels: np.ndarray, threshold: float = DECISION_THRESHOLD) -> dict:
    """Score one dataset split using the project's 0.49 AI-detection threshold."""
    cg_idx = list(model.named_steps["classifier"].classes_).index("CG")
    prob_cg = model.predict_proba(texts)[:, cg_idx]
    y_true = (labels == "CG").astype(np.int32)
    y_pred = (prob_cg >= threshold).astype(np.int32)

    tn_mask = (y_true == 0) & (y_pred == 0)
    fp_mask = (y_true == 0) & (y_pred == 1)
    fpr = float(fp_mask.sum() / max((tn_mask.sum() + fp_mask.sum()), 1))

    return {
        "n_reviews": len(texts),
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "f1": float(f1_score(y_true, y_pred)),
        "precision": float(precision_score(y_true, y_pred)),
        "recall": float(recall_score(y_true, y_pred)),
        "roc_auc": float(roc_auc_score(y_true, prob_cg)),
        "fpr": fpr,
    }


# ==============================================================================
# STEP 5: Print Clean Summary Table
# ==============================================================================
def print_results(val_metrics: dict, test_metrics: dict, elapsed_sec: float | None, train_count: int) -> None:
    """Print model summary and evaluation table."""
    console = Console(width=100)
    console.print(
        Panel.fit(
            "[bold bright_white]TF-IDF + LR MODEL EVALUATION[/bold bright_white]",
            border_style="bright_blue",
            padding=(0, 2),
        )
    )
    console.print(
        f"[bold cyan]Dataset:[/bold cyan] Train {train_count:,} | Validation {val_metrics['n_reviews']:,} | Test {test_metrics['n_reviews']:,}\n"
        f"[bold cyan]Model:[/bold cyan] TF-IDF (Words + Characters) + Logistic Regression | "
        f"[bold cyan]Threshold:[/bold cyan] {DECISION_THRESHOLD}"
    )

    table = Table(box=box.ROUNDED, show_lines=True)
    table.add_column("Split", style="bold")
    table.add_column("Reviews", justify="right")
    table.add_column("Accuracy", justify="right")
    table.add_column("F1-Score", justify="right")
    table.add_column("Precision", justify="right")
    table.add_column("Recall", justify="right")
    table.add_column("ROC-AUC", justify="right")
    table.add_column("FPR", justify="right")

    for name, m in [("Validation", val_metrics), ("Test", test_metrics)]:
        table.add_row(
            name,
            f"{m['n_reviews']:,}",
            f"{m['accuracy'] * 100:.2f}%",
            f"{m['f1'] * 100:.2f}%",
            f"{m['precision'] * 100:.2f}%",
            f"{m['recall'] * 100:.2f}%",
            f"{m['roc_auc']:.4f}",
            f"{m['fpr'] * 100:.2f}%",
        )
    console.print(table)
    if elapsed_sec is not None:
        console.print(f"[dim]Finished in {elapsed_sec:.2f}s[/dim]")


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate or retrain the main TF-IDF + Logistic Regression model.")
    parser.add_argument(
        "--retrain",
        "--verify-only",
        dest="retrain",
        action="store_true",
        help="Train the TF-IDF + Logistic Regression model from scratch on the 40k training set.",
    )
    parser.add_argument(
        "--save-to",
        type=Path,
        default=None,
        help="Optional path to save the trained pipeline (never overwrites frozen b1_v8.joblib unless specified).",
    )
    args = parser.parse_args()

    t0 = time.perf_counter()

    if args.retrain:
        X_train, y_train, sample_weight, X_val, y_val, X_test, y_test = load_and_preprocess()
        train_count = len(X_train)
        print(f"Training TF-IDF + LR model on {train_count:,} reviews...")
        model = build_b1_pipeline()
        model.fit(X_train, y_train, classifier__sample_weight=sample_weight)

        if args.save_to is not None:
            args.save_to.parent.mkdir(parents=True, exist_ok=True)
            joblib.dump(model, args.save_to)
            print(f"Saved trained model to {args.save_to}")
    else:
        train_count, X_val, y_val, X_test, y_test = load_eval_data()
        meta = json.loads(FINAL_MODEL_JSON.read_text(encoding="utf-8"))
        model, _ = load_verified_joblib(PROJECT_ROOT / meta["model_path"], meta["model_sha256"])

    val_metrics = evaluate_split(model, X_val, y_val)
    test_metrics = evaluate_split(model, X_test, y_test)
    elapsed = time.perf_counter() - t0

    print_results(val_metrics, test_metrics, elapsed, train_count)


if __name__ == "__main__":
    main()
