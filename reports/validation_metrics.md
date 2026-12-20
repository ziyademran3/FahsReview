# Validation Metrics Report (Model B1 v8)

- **Generated:** 2026-12-19
- **Base commit:** `f63310f` (working tree: dirty)
- **Model:** `B1` (`near_raw`, SHA-256 `2a9854018b77106957af568967c218c629d08180028c3c3ec7602cd9da69934d`)
- **Validation file:** `data/v8/validation_final.csv` (SHA-256 `3c5d33cf877e611d93dbc46ed3f02a4833919070328aab699aa84bb85afcb39c`, n=8,000, skipped=0)
- **Threshold:** `0.49` · **Borderline band:** `[0.3875, 0.55]`
- **Seed / Bootstrap:** `seed=42`, `10,000` resamples (chunk size `500`), peak Python memory `149.1 MiB`

> **Warning (optimistic):** Threshold `0.49` and Borderline band `[0.3875, 0.55]` were selected on this validation set. These are **not** held-out or test-set results.

## Overall Metrics (threshold 0.49)

| Metric | Value | 95% CI | Method |
|---|---:|---|---|
| Accuracy | 93.6% | [93.1%, 94.1%] | Wilson |
| AI Recall (CG) | 92.1% | [91.2%, 92.9%] | Wilson |
| False Positive Rate (OR → CG) | 4.9% | [4.2%, 5.6%] | Wilson |
| AI Precision (CG, 50/50 split) | 95.0% | [94.2%, 95.6%] | Wilson |
| AI F1 (CG) | 93.5% | [92.9%, 94.1%] | Bootstrap (10k) |
| ROC-AUC | 0.9824 | [0.9801, 0.9847] | Bootstrap (10k, avg ranks) |

Confusion matrix (rows=Actual, cols=Predicted): `TN=3,805`, `FP=195`, `FN=316`, `TP=3,684`.
*Validation is balanced 50/50 (4,000 OR / 4,000 CG). Real-world precision depends on the true share of AI-generated reviews in store data.*

## FPR on Real (OR) Reviews by Source Group

> **Era / source confound:** `amazon_2023` contains **only** human (OR) reviews (0 CG), while most modern LLM sources contain **only** CG reviews. Lower FPR on `amazon_2023` compared to `legacy_kaggle` may partly reflect domain or era differences rather than general reliability on real store reviews.

| Source Group | Real (OR) n | False Positives | FPR [95% Wilson CI] |
|---|---:|---:|---|
| `legacy_kaggle` | 1,239 | 89 | 7.2% [5.9%, 8.8%] |
| `amazon_2023` | 2,723 | 105 | 3.9% [3.2%, 4.6%] |
| `Flowerly` | 38 | 1 | 2.6% [0.5%, 13.5%] |

## AI Recall (CG) by Source Group

| Source Group | AI (CG) n | True Positives | Recall [95% Wilson CI] | Note |
|---|---:|---:|---|---|
| `gemini` | 570 | 536 | 94.0% [91.8%, 95.7%] |  |
| `chatgpt` | 199 | 185 | 93.0% [88.5%, 95.8%] |  |
| `claude` | 53 | 46 | 86.8% [75.2%, 93.5%] |  |
| `Flowerly` | 456 | 415 | 91.0% [88.0%, 93.3%] |  |
| `particle-1` | 154 | 150 | 97.4% [93.5%, 99.0%] |  |
| `gemma` | 17 | 13 | 76.5% [52.7%, 90.4%] | low n (<30) |
| `ai_synthetic` | 193 | 172 | 89.1% [83.9%, 92.8%] |  |
| `legacy_kaggle` | 2,358 | 2,167 | 91.9% [90.7%, 92.9%] |  |

## Three-Band Breakdown

| Band | Total n | True OR n (% of OR) | True CG n (% of CG) |
|---|---:|---:|---:|
| Lower | 3,945 | 3,703 (92.6%) | 242 (6.0%) |
| Borderline | 293 | 154 (3.9%) | 139 (3.5%) |
| Higher | 3,762 | 143 (3.6%) | 3,619 (90.5%) |

Note: **242** AI (CG) reviews fall in the **Lower** band (**6.0%** of all 4,000 CG reviews).

Cross-check vs `reports/borderline_selection.json`: coverage `0.036625` vs `0.036625` (diff `0.00000000`); outside-band error rate `0.049955` vs `0.049955` (diff `0.00000000`); **matches=True**.

## Per-Source Group Breakdown

| Group | n | OR | CG | AI Recall [95% CI] | OR FPR [95% CI] | Note |
|---|---:|---:|---:|---|---|---|
| `Flowerly` | 494 | 38 | 456 | 91.0% [88.0%, 93.3%] | 2.6% [0.5%, 13.5%] |  |
| `ai_synthetic` | 193 | 0 | 193 | 89.1% [83.9%, 92.8%] | — |  |
| `amazon_2023` | 2,723 | 2,723 | 0 | — | 3.9% [3.2%, 4.6%] |  |
| `chatgpt` | 199 | 0 | 199 | 93.0% [88.5%, 95.8%] | — |  |
| `claude` | 53 | 0 | 53 | 86.8% [75.2%, 93.5%] | — |  |
| `gemini` | 570 | 0 | 570 | 94.0% [91.8%, 95.7%] | — |  |
| `gemma` | 17 | 0 | 17 | 76.5% [52.7%, 90.4%] | — | low n (<30) |
| `legacy_kaggle` | 3,597 | 1,239 | 2,358 | 91.9% [90.7%, 92.9%] | 7.2% [5.9%, 8.8%] |  |
| `particle-1` | 154 | 0 | 154 | 97.4% [93.5%, 99.0%] | — |  |

### Groups flagged as clearly weaker (n >= 30, 95% CI separated from overall CI)

- `legacy_kaggle` (fpr_or, n=1,239): 7.2% [5.9%, 8.8%]

## Reliability / Calibration (10 Bins)

Brier score: `0.049977` · ECE (10-bin): `0.021685`

| Score Bin | n | Mean Score | Observed AI Rate |
|---|---:|---:|---:|
| `[0.0, 0.1)` | 3,042 | 0.0242 | 0.0181 |
| `[0.1, 0.2)` | 487 | 0.1435 | 0.1437 |
| `[0.2, 0.3)` | 249 | 0.2447 | 0.2610 |
| `[0.3, 0.4)` | 189 | 0.3487 | 0.3280 |
| `[0.4, 0.5)` | 170 | 0.4503 | 0.4353 |
| `[0.5, 0.6)` | 173 | 0.5448 | 0.6127 |
| `[0.6, 0.7)` | 185 | 0.6549 | 0.7514 |
| `[0.7, 0.8)` | 257 | 0.7519 | 0.8794 |
| `[0.8, 0.9)` | 454 | 0.8561 | 0.9361 |
| `[0.9, 1.0]` | 2,794 | 0.9780 | 0.9943 |

## Word-Length Breakdown

| Words | n | OR | CG | AI Recall [95% CI] | OR FPR [95% CI] |
|---|---:|---:|---:|---|---|
| `5-30` | 4,068 | 2,064 | 2,004 | 87.8% [86.3%, 89.2%] | 6.0% [5.1%, 7.1%] |
| `31-80` | 2,445 | 1,259 | 1,186 | 95.7% [94.4%, 96.7%] | 4.8% [3.8%, 6.2%] |
| `81-150` | 1,000 | 448 | 552 | 97.1% [95.3%, 98.2%] | 2.0% [1.1%, 3.8%] |
| `151-300` | 487 | 229 | 258 | 98.1% [95.5%, 99.2%] | 0.4% [0.1%, 2.4%] |

## Could Not Verify

- Near-duplicate (fuzzy/cosine) overlap between validation and train was not checked (only exact normalized overlap).
- Real-world precision under actual store base rates.
- Performance on unseen LLM generators or non-English reviews.
