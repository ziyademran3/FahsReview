"""Benchmark TF-IDF + LR, SVM, CNB, LGBM, and MLP on FahsReview data/v8."""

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
FINAL_MODEL_META = REPORTS_DIR / "final_model.json"
OUTPUT_JSON = REPORTS_DIR / "extra_models_comparison.json"


def load_splits():
    """Load train, validation, and test CSV splits."""
    import pandas as pd

    return (
        pd.read_csv(DATA_DIR / "train_final.csv"),
        pd.read_csv(DATA_DIR / "validation_final.csv"),
        pd.read_csv(DATA_DIR / "test_final.csv"),
    )


def encode_labels(series):
    """Map OR -> 0, CG -> 1."""
    import numpy as np

    return (series.astype(str).to_numpy() == "CG").astype(np.int32)


def compute_metrics(y_true, y_pred, y_score, y_prob=None) -> dict:
    """Compute binary classification and ranking metrics (CG is positive class 1)."""
    import numpy as np
    from sklearn.metrics import (
        accuracy_score,
        average_precision_score,
        brier_score_loss,
        confusion_matrix,
        f1_score,
        log_loss,
        precision_score,
        recall_score,
        roc_auc_score,
    )

    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    fpr = float(fp / (fp + tn)) if (fp + tn) > 0 else 0.0
    fnr = float(fn / (fn + tp)) if (fn + tp) > 0 else 0.0
    specificity = float(tn / (tn + fp)) if (tn + fp) > 0 else 0.0

    out = {
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "precision_cg": float(precision_score(y_true, y_pred, zero_division=0)),
        "recall_cg": float(recall_score(y_true, y_pred, zero_division=0)),
        "f1_cg": float(f1_score(y_true, y_pred, zero_division=0)),
        "specificity_or": specificity,
        "fpr_or_as_cg": fpr,
        "fnr_cg_as_or": fnr,
        "roc_auc": float(roc_auc_score(y_true, y_score)),
        "pr_auc": float(average_precision_score(y_true, y_score)),
        "confusion_matrix": {
            "tn": int(tn),
            "fp": int(fp),
            "fn": int(fn),
            "tp": int(tp),
        },
    }
    if y_prob is not None:
        clipped = np.clip(y_prob, 1e-7, 1.0 - 1e-7)
        out["log_loss"] = float(log_loss(y_true, clipped))
        out["brier_score"] = float(brier_score_loss(y_true, clipped))
    return out


def build_b1_vectorizer():
    """Match the exact B1 TF-IDF feature union from models/b1_v8.joblib."""
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.pipeline import FeatureUnion

    return FeatureUnion(
        transformer_list=[
            (
                "word",
                TfidfVectorizer(
                    max_features=80000,
                    min_df=2,
                    ngram_range=(1, 3),
                    sublinear_tf=True,
                ),
            ),
            (
                "char",
                TfidfVectorizer(
                    analyzer="char_wb",
                    max_features=80000,
                    min_df=2,
                    ngram_range=(3, 5),
                    sublinear_tf=True,
                ),
            ),
        ]
    )


def measure_inference_ms(model, X_test, use_proba: bool, runs: int = 10) -> float:
    """Measure average inference latency in milliseconds on X_test."""
    import numpy as np

    for _ in range(2):
        _ = model.predict_proba(X_test)[:, 1] if use_proba else model.decision_function(X_test)
    timings = []
    for _ in range(runs):
        t0 = time.perf_counter()
        _ = model.predict_proba(X_test)[:, 1] if use_proba else model.decision_function(X_test)
        timings.append((time.perf_counter() - t0) * 1000.0)
    return float(np.mean(timings))


def _evaluate_prob_model(
    label: str,
    model,
    X_val,
    y_val,
    X_test,
    y_test,
    train_seconds: float,
    threshold: float = 0.50,
    extra_meta: dict | None = None,
) -> dict:
    """Compute validation/test metrics and inference latency for a probabilistic classifier."""
    import numpy as np

    val_prob = model.predict_proba(X_val)[:, 1]
    test_prob = model.predict_proba(X_test)[:, 1]
    inf_ms = measure_inference_ms(model, X_test, use_proba=True)

    entry = {
        "model_label": label,
        "train_seconds": float(train_seconds),
        "test_inference_ms_2k": float(inf_ms),
        "validation": compute_metrics(
            y_val, (val_prob >= threshold).astype(np.int32), val_prob, val_prob
        ),
        "test": compute_metrics(
            y_test, (test_prob >= threshold).astype(np.int32), test_prob, test_prob
        ),
    }
    if extra_meta:
        entry.update(extra_meta)
    return entry


def run_benchmark() -> None:
    """Fit B1 TF-IDF features and benchmark LR, SVM, CNB, LGBM, and MLP on data/v8."""
    import numpy as np
    from lightgbm import LGBMClassifier, early_stopping
    from sklearn.linear_model import LogisticRegression
    from sklearn.naive_bayes import ComplementNB
    from sklearn.neural_network import MLPClassifier
    from sklearn.svm import LinearSVC

    from src.artifacts import load_verified_joblib
    from src.preprocess import preprocess_text

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    train_df, val_df, test_df = load_splits()
    y_train = encode_labels(train_df["label"])
    y_val = encode_labels(val_df["label"])
    y_test = encode_labels(test_df["label"])
    sample_weight = train_df["sample_weight"].fillna(1.0).to_numpy(dtype=np.float64)

    train_raw = [preprocess_text(t, "near_raw") for t in train_df["text"].astype(str)]
    val_raw = [preprocess_text(t, "near_raw") for t in val_df["text"].astype(str)]
    test_raw = [preprocess_text(t, "near_raw") for t in test_df["text"].astype(str)]

    print("Fitting B1 FeatureUnion TF-IDF...", flush=True)
    t0 = time.perf_counter()
    vec = build_b1_vectorizer()
    X_train = vec.fit_transform(train_raw).astype(np.float32)
    X_val = vec.transform(val_raw).astype(np.float32)
    X_test = vec.transform(test_raw).astype(np.float32)
    vec_seconds = time.perf_counter() - t0
    print(f"B1 TF-IDF shape: {X_train.shape}, built in {vec_seconds:.2f}s", flush=True)

    # 1. TF-IDF + LR (frozen B1 baseline @ threshold 0.49)
    meta = json.loads(FINAL_MODEL_META.read_text(encoding="utf-8"))
    frozen_model, _ = load_verified_joblib(ROOT / meta["model_path"], meta["model_sha256"])
    cg_idx = list(frozen_model.named_steps["classifier"].classes_).index("CG")
    b1_val_prob = frozen_model.predict_proba(val_raw)[:, cg_idx]
    b1_test_prob = frozen_model.predict_proba(test_raw)[:, cg_idx]
    t0 = time.perf_counter()
    lr_ref = LogisticRegression(C=5.0, max_iter=1000, random_state=42)
    lr_ref.fit(X_train, y_train, sample_weight=sample_weight)
    lr_tr_s = time.perf_counter() - t0
    best_lr = {
        "model_label": "TF-IDF + LR",
        "classifier": "LogisticRegression(C=5.0, threshold=0.49)",
        "train_seconds": float(lr_tr_s),
        "test_inference_ms_2k": measure_inference_ms(lr_ref, X_test, use_proba=True),
        "validation": compute_metrics(
            y_val, (b1_val_prob >= 0.49).astype(np.int32), b1_val_prob, b1_val_prob
        ),
        "test": compute_metrics(
            y_test, (b1_test_prob >= 0.49).astype(np.int32), b1_test_prob, b1_test_prob
        ),
    }

    # 2. TF-IDF + SVM (LinearSVC C=1.0)
    t0 = time.perf_counter()
    svm = LinearSVC(C=1.0, max_iter=5000, random_state=42)
    svm.fit(X_train, y_train, sample_weight=sample_weight)
    svm_tr_s = time.perf_counter() - t0
    svm_val_score = svm.decision_function(X_val)
    svm_test_score = svm.decision_function(X_test)
    best_svm = {
        "model_label": "TF-IDF + SVM",
        "classifier": "LinearSVC(C=1.0)",
        "train_seconds": float(svm_tr_s),
        "test_inference_ms_2k": measure_inference_ms(svm, X_test, use_proba=False),
        "validation": compute_metrics(
            y_val, (svm_val_score >= 0.0).astype(np.int32), svm_val_score, None
        ),
        "test": compute_metrics(
            y_test, (svm_test_score >= 0.0).astype(np.int32), svm_test_score, None
        ),
    }

    # 3. TF-IDF + CNB (Complement Naive Bayes) - sweep alpha on validation
    cnb_sweep = []
    best_cnb = None
    for alpha in (0.1, 0.25, 0.5, 1.0, 2.0):
        t0 = time.perf_counter()
        cnb = ComplementNB(alpha=alpha)
        cnb.fit(X_train, y_train, sample_weight=sample_weight)
        tr_s = time.perf_counter() - t0
        entry = _evaluate_prob_model(
            "TF-IDF + CNB",
            cnb,
            X_val,
            y_val,
            X_test,
            y_test,
            tr_s,
            extra_meta={"classifier": f"ComplementNB(alpha={alpha})", "alpha": alpha},
        )
        cnb_sweep.append(entry)
        if best_cnb is None or entry["validation"]["roc_auc"] > best_cnb["validation"]["roc_auc"]:
            best_cnb = entry
    print(
        f"TF-IDF + CNB  (alpha={best_cnb['alpha']}) | "
        f"val acc={best_cnb['validation']['accuracy']:.4f} | "
        f"test acc={best_cnb['test']['accuracy']:.4f} f1={best_cnb['test']['f1_cg']:.4f} auc={best_cnb['test']['roc_auc']:.4f}",
        flush=True,
    )

    # 4. TF-IDF + LGBM (LightGBM) with validation early stopping
    t0 = time.perf_counter()
    lgbm = LGBMClassifier(
        n_estimators=400,
        learning_rate=0.1,
        num_leaves=31,
        max_bin=63,
        colsample_bytree=0.1,
        subsample=0.8,
        subsample_freq=1,
        min_child_samples=20,
        random_state=42,
        n_jobs=-1,
        verbosity=-1,
    )
    lgbm.fit(
        X_train,
        y_train,
        sample_weight=sample_weight,
        eval_X=X_val,
        eval_y=y_val,
        eval_metric="binary_logloss",
        callbacks=[early_stopping(stopping_rounds=30, verbose=False)],
    )
    lgbm_tr_s = time.perf_counter() - t0
    best_lgbm = _evaluate_prob_model(
        "TF-IDF + LGBM",
        lgbm,
        X_val,
        y_val,
        X_test,
        y_test,
        lgbm_tr_s,
        extra_meta={
            "classifier": "LGBMClassifier(num_leaves=31, max_bin=63, colsample_bytree=0.1)",
            "best_iteration": int(lgbm.best_iteration_),
        },
    )
    print(
        f"TF-IDF + LGBM (iter={best_lgbm['best_iteration']}) | "
        f"val acc={best_lgbm['validation']['accuracy']:.4f} | "
        f"test acc={best_lgbm['test']['accuracy']:.4f} f1={best_lgbm['test']['f1_cg']:.4f} auc={best_lgbm['test']['roc_auc']:.4f}",
        flush=True,
    )

    # 5. TF-IDF + MLP (Multi-Layer Perceptron Neural Network)
    t0 = time.perf_counter()
    mlp = MLPClassifier(
        hidden_layer_sizes=(64,),
        activation="relu",
        alpha=1e-3,
        batch_size=512,
        learning_rate_init=1e-3,
        max_iter=20,
        early_stopping=True,
        validation_fraction=0.1,
        n_iter_no_change=4,
        random_state=42,
    )
    mlp.fit(X_train, y_train, sample_weight=sample_weight)
    mlp_tr_s = time.perf_counter() - t0
    best_mlp = _evaluate_prob_model(
        "TF-IDF + MLP",
        mlp,
        X_val,
        y_val,
        X_test,
        y_test,
        mlp_tr_s,
        extra_meta={
            "classifier": "MLPClassifier(hidden=(64,), early_stopping=True)",
            "n_iter": int(mlp.n_iter_),
        },
    )
    print(
        f"TF-IDF + MLP  (epochs={best_mlp['n_iter']}) | "
        f"val acc={best_mlp['validation']['accuracy']:.4f} | "
        f"test acc={best_mlp['test']['accuracy']:.4f} f1={best_mlp['test']['f1_cg']:.4f} auc={best_mlp['test']['roc_auc']:.4f}",
        flush=True,
    )

    output = {
        "metadata": {
            "dataset": "data/v8 (40,000 train with sample_weight, 8,000 validation, 2,000 test)",
            "feature_extractor": "B1 TF-IDF (word 1-3 + char 3-5, 160,000 features, near_raw)",
            "feature_shape": [int(X_train.shape[0]), int(X_train.shape[1])],
            "vectorize_seconds": float(vec_seconds),
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        },
        "models": {
            "lr": best_lr,
            "svm": best_svm,
            "cnb": best_cnb,
            "lgbm": best_lgbm,
            "mlp": best_mlp,
        },
        "cnb_alpha_sweep": cnb_sweep,
    }
    OUTPUT_JSON.write_text(json.dumps(output, indent=2), encoding="utf-8")


def print_summary_table() -> None:
    """Display unified comparison table across LR, SVM, CNB, LGBM, and MLP."""
    extra = json.loads(OUTPUT_JSON.read_text(encoding="utf-8"))
    models = extra["models"]

    console = Console(width=100)
    console.print(
        Panel.fit(
            "[bold bright_white]MODEL COMPARISON ON B1 TF-IDF (TEST SET: 2,000 REVIEWS)[/bold bright_white]",
            border_style="bright_blue",
            padding=(0, 2),
        )
    )
    table = Table(box=box.ROUNDED, show_lines=True)
    table.add_column("Model", style="bold", no_wrap=True)
    for header in ("Accuracy", "Precision", "Recall", "F1-Score", "ROC-AUC", "FPR"):
        table.add_column(header, justify="right")

    for key in ("lr", "svm", "cnb", "lgbm", "mlp"):
        item = models[key]
        m = item["test"]
        table.add_row(
            item["model_label"],
            f"{m['accuracy'] * 100:.2f}%",
            f"{m['precision_cg'] * 100:.2f}%",
            f"{m['recall_cg'] * 100:.2f}%",
            f"{m['f1_cg'] * 100:.2f}%",
            f"{m['roc_auc']:.4f}",
            f"{m['fpr_or_as_cg'] * 100:.2f}%",
        )
    console.print(table)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Benchmark LR, SVM, CNB, LGBM, and MLP on FahsReview data/v8."
    )
    parser.add_argument("--recompute", action="store_true", help="Re-run training & benchmark.")
    args = parser.parse_args()

    if args.recompute or not OUTPUT_JSON.is_file():
        run_benchmark()
    print_summary_table()


if __name__ == "__main__":
    main()
