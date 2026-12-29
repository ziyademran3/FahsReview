---
title: FahsReview
emoji: 🔍
colorFrom: blue
colorTo: red
sdk: gradio
python_version: "3.11"
app_file: app.py
app_port: 7860
---

# FahsReview — AI & Fake Review Detector

- **Live App (Frontend):** [fahsreview.pages.dev](https://fahsreview.pages.dev/)
- **Backend API:** [reviewsignal-ai-fahsreview.hf.space](https://reviewsignal-ai-fahsreview.hf.space/)
- **Source Code:** [ziyademran3/FahsReview on GitHub](https://github.com/ziyademran3/FahsReview)

**FahsReview** is an AI review detector for English product reviews. It scores text between `0` and `1` to estimate how closely a review's writing resembles original human-written reviews (**OR**) versus AI-generated / machine-generated reviews (**AI/CG**), and highlights the exact words and phrases that pushed the score in each direction. It is a statistical research demo — **not** a detector of whether a human review is deceptive or proof of authorship. Read [About the Model](https://fahsreview.pages.dev/about) and its limitations before interpreting any score.

## Key features

- **Single review analysis:** Paste an English product review (5–300 words) to get a Model Score, OR/AI verdict donut and percentages, and highlighted linguistic signals toward OR and AI.
- **Multiple review analysis:** Paste up to 500 reviews (one per line) with optional duplicate removal, summary KPIs, classification breakdown, score distribution histogram, sorting/filtering, row inspection, and CSV export.
- **CSV batch upload & behavioral signals:** Upload a `.csv` file (up to 2 MiB, max 500 reviews) to score reviews in bulk and inspect separate heuristic behavioral patterns — near-copy/template clusters, posting bursts, and repeated reviewer IDs.
- **Privacy-first Audit History & Light/Dark UI:** Aggregate summary statistics are stored locally in your browser (`localStorage`) only; review text and optional CSV metadata (dates and reviewer IDs) are never saved or logged. Includes a light/dark theme toggle.
- **Transparent scoring bands:** Every score is grouped into **Lower** (`< 0.3875`), **Borderline** (`0.3875 – 0.55`), or **Higher** (`> 0.55`) around the `0.49` decision threshold.

## Who it is for

E-commerce analysts, researchers, marketplace moderators, and shoppers who want a quick, transparent check for AI-generated language patterns in English product reviews — either one review at a time or across a CSV export.

## Model & evaluation

From `reports/final_model.json` and `reports/borderline_selection.json`:

- **Model ID:** `B1` (`near_raw`, word 1–3 + char 3–5 TF-IDF + Logistic Regression, `C=5.0`)
- **Model file:** `models/b1_v8.joblib` (SHA-256 prefix `2a985401`)
- **Decision threshold:** `0.49` (scores `>= 0.49` lean AI-generated)
- **Borderline band:** `0.3875 – 0.55` (uncertain zone; review manually)
- **Dataset (50,000 English reviews, 5–300 words):** 40,000 train (20k OR / 20k AI) · 8,000 validation (4k OR / 4k AI) · 2,000 test (1k OR / 1k AI)
- **Final test set (2,000 reviews):** `96.0%` accuracy · `0.9927` ROC-AUC · `95.7%` AI recall · `3.7%` false-positive rate
- **Validation set (8,000 reviews):** `93.6%` accuracy · `0.9824` ROC-AUC · `92.1%` AI recall · `4.9%` false-positive rate

On startup, the API verifies that `models/b1_v8.joblib` matches the SHA-256 digest in `reports/final_model.json` and that `reports/borderline_selection.json` matches both the threshold and the model digest. Do not retrain or alter the frozen model just to run the website. Additional model and tokenizer benchmark reports are stored in `reports/extra_models_comparison.json` and `reports/tokenizer_comparison.json`.

For full dataset breakdown, model notes, and limitations, see [About the Model](https://fahsreview.pages.dev/about).

## Deployment architecture

- **Frontend (Cloudflare Pages):** Static UI bundle generated into `dist/` via `scripts/build_pages.py` and deployed to `https://fahsreview.pages.dev/`, pointing API requests to Hugging Face Spaces via `<meta name="api-base-url">`.
- **Backend API (Hugging Face Spaces):** FastAPI inference service served on `https://reviewsignal-ai-fahsreview.hf.space/` via `app.py` / `src/app.py`, configured with `CORS_ALLOW_ORIGINS` for the Pages origin and optional `REDIRECT_TO_SITE_URL` (`301` redirect for direct Space page visits).

## Requirements

- Python 3.11 (recommended; exact pins in `requirements.txt` target Python 3.11+)
- Node.js (optional, for running the frontend unit tests and Wrangler CLI deployments)
- The frozen model file `models/b1_v8.joblib` and metadata in `reports/` (included in the repository)
- Note: `gradio` and `spaces` are intentionally not listed in `requirements.txt` because Hugging Face Spaces installs them from the `sdk: gradio` front-matter setting; local runs use `uvicorn src.app:app` directly.

## Run locally

`app.py` is the Hugging Face Spaces entry point (it registers `@spaces.GPU` via Gradio on an internal port and serves the FastAPI app on port 7860). For **local development**, run the FastAPI app directly with Uvicorn:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn src.app:app --host 127.0.0.1 --port 8000
```

Open these addresses in a browser:

- Review analyzer: <http://127.0.0.1:8000/>
- About the model: <http://127.0.0.1:8000/about>
- API health: <http://127.0.0.1:8000/health>
- Interactive API docs: <http://127.0.0.1:8000/docs>

## Build & evaluation scripts

- **Build Cloudflare Pages bundle (`dist/`):**
  ```powershell
  python scripts/build_pages.py
  ```
- **Model evaluation, data check, and benchmarks** (fast precomputed/verified checks by default; dataset CSVs in `data/v8/` are local and not committed to Git):
  ```powershell
  python scripts/train_model.py              # Evaluate frozen B1 model (pass --retrain to fit from scratch)
  python scripts/prepare_and_split_data.py   # Print split stats and train/val/test overlap check
  python scripts/compare_extra_models.py     # Print LR / SVM / CNB / LGBM / MLP comparison (pass --recompute to re-run)
  python scripts/compare_tokenizers.py       # Print RoBERTa vs DistilBERT tokenizer comparison (pass --recompute to re-run)
  ```

## Run tests

```powershell
python -m pytest
node tests/test_csv_parser.js
node tests/test_csv_animation.js
node tests/test_history.js
node tests/test_navigation_animation.js
node tests/test_results_ui.js
```

## Input limits & privacy

- The `/config` endpoint supplies the UI's limits: **5–300 words** per review, at most **500 reviews** per batch, and **10,000 characters** per review. Request bodies are capped at **16 MiB**, and CSV uploads are capped at **2 MiB** in the browser.
- **Audit History** stores only counts, aggregate score statistics, model version, date, and classification mode in browser `localStorage`; it never stores review text. History stays on your device and is not sent to the server.
- Optional **date** and **reviewer ID** columns in CSV uploads are sent with the reviews only to compute request-scoped behavioral signals. They are not stored, logged, saved in Audit History, or included in Export CSV.
- Behavioral signals (near-copy clusters, posting bursts, repeated reviewer IDs) are heuristic patterns for manual review; they never change the model score and are not proof of manipulation. They were tested on limited or synthetic data and have not been validated on real store exports.

## Hosting & rate limiting

This demo has no user authentication. `ProductionGuardMiddleware` adds security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY` unless `FRAME_EMBED_HF=1`, `Referrer-Policy`, and `Content-Security-Policy-Report-Only` or enforced `Content-Security-Policy` when `CSP_ENFORCE=1`), and `RequestBodyLimitMiddleware` includes the same security headers on `400`/`413` rejections.

Rate limiting uses a sliding 60-second window keyed on `(ip, path)` for `POST /analyze` (`RATE_LIMIT_PER_MINUTE`, default `60/min`) and `POST /analyze-batch` (`BATCH_RATE_LIMIT_PER_MINUTE`, default `15/min`). Counters are stored in memory per process (bounded by `MAX_TRACKED_IPS`, default `10000`), reset on restart, and are not shared across multiple workers. Client IP extraction joins multiple `X-Forwarded-For` header lines in order and reads from the right using `TRUSTED_PROXY_HOPS` (default `1`, falling back to the socket client address). The exact number of proxy hops in front of the live Hugging Face Space is **not verified**.

## Check the API

```powershell
Invoke-RestMethod https://reviewsignal-ai-fahsreview.hf.space/health

$review = @{ text = "I bought this toaster last month, and it heats evenly. The controls are simple, though the cord is shorter than I expected." } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri https://reviewsignal-ai-fahsreview.hf.space/analyze -ContentType "application/json" -Body $review
```

Each `/analyze` response includes `signals_or`, `common_signals_or`, `signals_cg`, and `common_signals_cg`: the strongest local TF-IDF × Logistic Regression feature contributions in each direction. These are score contributions for readability, not probabilities or causal proof.

## Repository layout

- `app.py` — Hugging Face Spaces entry point
- `src/app.py` — FastAPI backend, validation, middleware, and HTML routes
- `src/artifacts.py` — SHA-256 verification and safe artifact loader
- `src/classification.py` — shared binary threshold and three-category Borderline band rules
- `src/preprocess.py` — text preprocessing variants (`near_raw`, `clean`, `clean_stem`)
- `src/signals.py` — batch behavioral signals (near-copies, posting bursts, repeated reviewers)
- `src/text_rules.py` — shared word-count bounds (`MIN_WORDS`, `MAX_WORDS`)
- `static/` — analyzer UI, About page, CSS, self-hosted fonts, icons, and client-side JS
- `scripts/` — data splitting, model training/evaluation, tokenizer/model comparison, and Cloudflare Pages build script (`build_pages.py`)
- `models/b1_v8.joblib` — frozen B1 model artifact
- `reports/` — `final_model.json`, `borderline_selection.json`, `extra_models_comparison.json`, and `tokenizer_comparison.json`
- `data/v8/` — dataset split CSVs (not distributed in this repository)
- `tests/` — Python (`pytest`) and Node.js unit tests
