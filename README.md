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

Live app: [FahsReview on Cloudflare Pages](https://fahsreview.pages.dev/) · Backend API: [FahsReview on Hugging Face Spaces](https://reviewsignal-ai-fahsreview.hf.space/)

Source code: [ziyademran3/FahsReview on GitHub](https://github.com/ziyademran3/FahsReview)

**FahsReview** is a free AI review detector for English product reviews. It scores text between `0` and `1` to estimate how closely a review's writing resembles original human-written reviews (**OR**) versus AI-generated / machine-generated reviews (**AI/CG**), and highlights the exact words and phrases that pushed the score in each direction. It is a statistical research demo — **not** a detector of whether a human review is deceptive or proof of authorship. Read [About the Model](https://fahsreview.pages.dev/about) and its limitations before interpreting any score.

## Key features

- **Single review analysis:** Paste an English product review (5–300 words) to get a Model Score, OR/AI estimate percentages, and highlighted linguistic signals toward OR and AI.
- **Multiple review analysis:** Paste up to 500 reviews (one per line) with optional duplicate removal, summary KPIs, classification breakdown, score distribution histogram, sorting/filtering, and CSV export.
- **CSV batch upload & behavioral signals:** Upload a `.csv` file (up to 2 MiB, max 500 reviews) to score reviews in bulk and inspect separate heuristic behavioral patterns — near-copy/template clusters, posting bursts, and repeated reviewer IDs.
- **Privacy-first Audit History:** Aggregate summary statistics are stored locally in your browser only; review text and optional CSV metadata (dates and reviewer IDs) are never saved or logged.
- **Transparent scoring bands:** Every score is grouped into **Lower** (`< 0.3875`), **Borderline** (`0.3875 – 0.55`), or **Higher** (`> 0.55`) around the `0.49` decision threshold.

## Who it is for

E-commerce analysts, researchers, marketplace moderators, and shoppers who want a quick, transparent check for AI-generated language patterns in English product reviews — either one review at a time or across a CSV export.

## Current model

From `reports/final_model.json` and `reports/borderline_selection.json`:

- **Model ID:** `B1` (`near_raw`, word 1–3 + char 3–5 TF-IDF + Logistic Regression)
- **Model file:** `models/b1_v8.joblib` (SHA-256 prefix `2a985401`)
- **Decision threshold:** `0.49` (scores `>= 0.49` lean AI-generated)
- **Borderline band:** `0.3875 – 0.55` (uncertain zone; review manually)

On startup, the API verifies that `models/b1_v8.joblib` matches the SHA-256 digest in `reports/final_model.json` and that `reports/borderline_selection.json` matches both the threshold and the model digest. Do not retrain or alter the frozen model just to run the website.

For model performance notes, dataset breakdown, and limitations, see [About the Model](https://fahsreview.pages.dev/about).

## Requirements

- Python 3.11 (recommended; exact pins in `requirements.txt` target Python 3.11+)
- Node.js (optional, only for running the frontend unit tests)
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

## Run tests

```powershell
.\.venv\Scripts\python.exe -m pytest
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

This demo has no user authentication. `ProductionGuardMiddleware` adds security headers (`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, and `Content-Security-Policy-Report-Only`) and `RequestBodyLimitMiddleware` includes the same security headers on `400`/`413` rejections. CSP is currently **report-only** (not enforced), and `X-Frame-Options: DENY` may need revisiting if the Hugging Face Space page relies on iframe embedding.

Rate limiting uses a sliding 60-second window keyed on `(ip, path)` for `POST /analyze` (`RATE_LIMIT_PER_MINUTE`, default `60/min`) and `POST /analyze-batch` (`BATCH_RATE_LIMIT_PER_MINUTE`, default `15/min`). Counters are stored in memory per process (bounded by `MAX_TRACKED_IPS`, default `10000`), reset on restart, and are not shared across multiple workers. Client IP extraction joins multiple `X-Forwarded-For` header lines in order and reads from the right using `TRUSTED_PROXY_HOPS` (default `1`, falling back to the socket client address). The exact number of proxy hops in front of the live Hugging Face Space is **not verified**.

## Check the API

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health

$review = @{ text = "I bought this toaster last month, and it heats evenly. The controls are simple, though the cord is shorter than I expected." } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/analyze -ContentType "application/json" -Body $review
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
- `static/` — analyzer UI, About page, CSS, fonts, icons, and client-side JS
- `scripts/` — data splitting, model training, tokenizer/model comparison, and Cloudflare Pages build script (`build_pages.py`)
- `models/b1_v8.joblib` — frozen B1 model artifact
- `reports/` — `final_model.json`, `borderline_selection.json`, `extra_models_comparison.json`, and `tokenizer_comparison.json`
- `data/v8/` — dataset split CSVs. The datasets are not distributed in this repository.
- `tests/` — Python (`pytest`) and Node.js unit tests
