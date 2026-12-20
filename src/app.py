"""FastAPI service for the frozen Machine-Generation Estimator model."""
import json
import logging
import math
import os
import time
import unicodedata
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StrictStr, field_validator
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS

from .artifacts import load_verified_joblib
from .classification import classify_probability as binary_classify, classify_three_category
from .signals import DEFAULT_SIMILARITY_CUTOFF, analyze_signals
from .text_rules import MAX_WORDS, MIN_WORDS, count_words

logger = logging.getLogger("review_signal.app")

# Preserve the app module's historical import name while sharing the rule implementation.
classify = classify_three_category

PROJECT_ROOT = Path(__file__).resolve().parents[1]
MODEL_PATH = PROJECT_ROOT / "models" / "b1_v8.joblib"
MODEL_INFO_PATH = PROJECT_ROOT / "reports" / "final_model.json"
BORDERLINE_PATH = PROJECT_ROOT / "reports" / "borderline_selection.json"
MAX_BATCH_REVIEWS = 500
MAX_REVIEW_CHARS = 10_000
MAX_REQUEST_BYTES = 16 * 1024 * 1024
CSP_REPORT_ONLY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data:; "
    "font-src 'self'; "
    "connect-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "form-action 'self'"
)
FRAME_ANCESTORS_POLICY = "frame-ancestors 'self' https://huggingface.co https://*.huggingface.co"


def _env_flag_enabled(name: str) -> bool:
    return os.environ.get(name, "") == "1"


def build_security_headers(
    frame_embed_hf: bool = False,
    csp_enforce: bool = False,
) -> list[tuple[bytes, bytes]]:
    """Build security response headers for the current feature-flag settings."""
    headers: list[tuple[bytes, bytes]] = [
        (b"x-content-type-options", b"nosniff"),
    ]
    if not frame_embed_hf:
        headers.append((b"x-frame-options", b"DENY"))
    headers.append((b"referrer-policy", b"strict-origin-when-cross-origin"))
    if csp_enforce and frame_embed_hf:
        merged_policy = f"{CSP_REPORT_ONLY}; {FRAME_ANCESTORS_POLICY}"
        headers.append((b"content-security-policy", merged_policy.encode("ascii")))
    elif csp_enforce:
        headers.append((b"content-security-policy", CSP_REPORT_ONLY.encode("ascii")))
    else:
        if frame_embed_hf:
            headers.append((b"content-security-policy", FRAME_ANCESTORS_POLICY.encode("ascii")))
        headers.append((b"content-security-policy-report-only", CSP_REPORT_ONLY.encode("ascii")))
    return headers


SECURITY_HEADERS = build_security_headers(
    frame_embed_hf=_env_flag_enabled("FRAME_EMBED_HF"),
    csp_enforce=_env_flag_enabled("CSP_ENFORCE"),
)
MAX_META_FIELD_CHARS = 100
RATE_LIMIT_PER_MINUTE = int(os.environ.get("RATE_LIMIT_PER_MINUTE", "60"))
BATCH_RATE_LIMIT_PER_MINUTE = int(os.environ.get("BATCH_RATE_LIMIT_PER_MINUTE", "15"))
TRUSTED_PROXY_HOPS = int(os.environ.get("TRUSTED_PROXY_HOPS", "1"))
MAX_TRACKED_IPS = int(os.environ.get("MAX_TRACKED_IPS", "10000"))
def parse_cors_origins(raw: str | None) -> list[str]:
    """Parse comma-separated allowed CORS origins, stripping whitespace and trailing slashes."""
    if not raw:
        return []
    return [origin.strip().rstrip("/") for origin in raw.split(",") if origin.strip()]


PUBLIC_BASE_URL = os.environ.get("PUBLIC_BASE_URL", "https://reviewsignal-ai-fahsreview.hf.space").rstrip("/")
REDIRECT_TO_SITE_URL = os.environ.get("REDIRECT_TO_SITE_URL", "").strip().rstrip("/")
CORS_ALLOW_ORIGINS = parse_cors_origins(os.environ.get("CORS_ALLOW_ORIGINS"))


class ReviewRequest(BaseModel):
    text: StrictStr


class FeatureSignal(BaseModel):
    term: str
    strength: float


class BorderlineBand(BaseModel):
    lo: float
    hi: float


class ThreeCategoryCounts(BaseModel):
    lower: int
    borderline: int
    higher: int


class ReviewResponse(BaseModel):
    label: str
    probability: float
    probability_cg: float
    threshold: float
    signals_or: list[FeatureSignal]
    common_signals_or: list[FeatureSignal]
    signals_cg: list[FeatureSignal]
    common_signals_cg: list[FeatureSignal]
    classification: str
    borderline_band: BorderlineBand


class BatchRequest(BaseModel):
    reviews: list[StrictStr] = Field(..., max_length=MAX_BATCH_REVIEWS)
    dates: list[str | None] | None = Field(default=None, max_length=MAX_BATCH_REVIEWS)
    reviewer_ids: list[str | None] | None = Field(default=None, max_length=MAX_BATCH_REVIEWS)
    row_numbers: list[int] | None = Field(default=None, max_length=MAX_BATCH_REVIEWS)

    @field_validator("dates", "reviewer_ids")
    @classmethod
    def validate_meta_item_length(cls, v: list[str | None] | None) -> list[str | None] | None:
        if v is not None:
            for item in v:
                if item is not None and len(item) > MAX_META_FIELD_CHARS:
                    raise ValueError(f"Metadata field item exceeds maximum length of {MAX_META_FIELD_CHARS} characters.")
        return v


class SingleReviewResult(BaseModel):
    text: str
    status: str
    label: str | None = None
    estimate_label: str | None = None
    probability_cg: float | None = None
    skip_reason: str | None = None
    classification: str | None = None


class BatchAuditResponse(BaseModel):
    total_reviews: int
    analyzed_reviews: int
    skipped_reviews: int
    higher_likelihood_count: int
    lower_likelihood_count: int
    reviews: list[SingleReviewResult]
    three_category_counts: ThreeCategoryCounts
    borderline_band: BorderlineBand
    threshold: float
    behavioral_signals: dict[str, Any] | None = None


def load_model_bundle(model_path: Path = MODEL_PATH, info_path: Path = MODEL_INFO_PATH):
    if not model_path.is_file() or not info_path.is_file():
        raise RuntimeError("Frozen model or model metadata is missing")
    info = json.loads(info_path.read_text(encoding="utf-8"))
    model, actual_hash = load_verified_joblib(model_path, info.get("model_sha256", ""))
    return model, info, actual_hash


def load_borderline_band(
    band_path: Path = BORDERLINE_PATH,
    selected_threshold: float | None = None,
    model_sha256: str | None = None,
) -> dict[str, float]:
    if not band_path.is_file():
        raise RuntimeError(f"Borderline selection file is missing: {band_path}")
    try:
        raw = band_path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except Exception as exc:
        raise RuntimeError(f"Invalid JSON in borderline selection file: {exc}") from exc

    if not isinstance(data, dict):
        raise RuntimeError("Borderline selection file must contain a JSON object")

    if data.get("status") != "feasible":
        raise RuntimeError(f"Borderline selection status is not 'feasible': {data.get('status')}")

    selected_band = data.get("selected_band")
    if not isinstance(selected_band, dict):
        raise RuntimeError("Missing or invalid 'selected_band' in borderline selection file")

    lo = selected_band.get("lo")
    hi = selected_band.get("hi")
    if isinstance(lo, bool) or not isinstance(lo, (int, float)) or not math.isfinite(lo):
        raise RuntimeError(f"Invalid lo in borderline band: {lo}")
    if isinstance(hi, bool) or not isinstance(hi, (int, float)) or not math.isfinite(hi):
        raise RuntimeError(f"Invalid hi in borderline band: {hi}")

    lo = float(lo)
    hi = float(hi)

    if selected_threshold is None:
        raise RuntimeError("selected_threshold must be provided to validate borderline band")

    selected_threshold = float(selected_threshold)
    if not (0.0 <= lo < selected_threshold < hi <= 1.0):
        raise RuntimeError(
            f"Borderline band [{lo}, {hi}] violates 0 <= lo < threshold ({selected_threshold}) < hi <= 1"
        )

    constraints = data.get("constraints")
    if not isinstance(constraints, dict) or "decision_threshold" not in constraints:
        raise RuntimeError("Missing 'constraints.decision_threshold' in borderline selection file")
    decision_threshold = float(constraints["decision_threshold"])
    if decision_threshold != selected_threshold:
        raise RuntimeError(
            f"Band decision_threshold ({decision_threshold}) does not match selected_threshold ({selected_threshold})"
        )

    if model_sha256 is not None:
        artifacts = data.get("input_artifacts")
        if not isinstance(artifacts, dict) or "model_sha256" not in artifacts:
            raise RuntimeError("Missing 'input_artifacts.model_sha256' in borderline selection file")
        band_model_hash = artifacts["model_sha256"]
        if band_model_hash != model_sha256:
            raise RuntimeError(
                f"Band model SHA-256 ({band_model_hash}) does not match loaded model ({model_sha256})"
            )

    return {"lo": lo, "hi": hi}


def validate_review(text: str) -> str:
    if not isinstance(text, str):
        raise HTTPException(status_code=422, detail="Review text must be a string.")
    cleaned = text.strip()
    if len(cleaned) > MAX_REVIEW_CHARS:
        raise HTTPException(status_code=422, detail=f"Review must contain no more than {MAX_REVIEW_CHARS} characters.")
    normalized = unicodedata.normalize("NFC", cleaned)
    letters = [char for char in normalized if unicodedata.category(char).startswith("L")]
    if not letters:
        raise HTTPException(status_code=422, detail="No text to analyze")
    non_latin_count = sum(1 for char in letters if "LATIN" not in unicodedata.name(char, "").upper())
    if (non_latin_count / len(letters)) > 0.30:
        raise HTTPException(status_code=422, detail="Skipped: unsupported script")
    word_count = count_words(cleaned)
    if word_count < MIN_WORDS:
        raise HTTPException(status_code=422, detail=f"Review must contain at least {MIN_WORDS} words.")
    if word_count > MAX_WORDS:
        raise HTTPException(status_code=422, detail=f"Review must contain no more than {MAX_WORDS} words.")
    return cleaned


@asynccontextmanager
async def lifespan(app: FastAPI):
    model, info, model_hash = load_model_bundle()
    classifier = model.named_steps.get("classifier")
    if classifier is not None and not hasattr(classifier, "multi_class"):
        classifier.multi_class = "auto"
    threshold = float(info["selected_threshold"])
    band_info = load_borderline_band(
        selected_threshold=threshold,
        model_sha256=model_hash,
    )
    app.state.model = model
    app.state.model_info = info
    app.state.model_hash = model_hash
    app.state.band_info = band_info
    app.state.feature_names = model.named_steps["tfidf"].get_feature_names_out()
    yield


app = FastAPI(
    title="Machine-Generation Estimator API",
    version="1.1.0",
    description="Estimates whether an English review resembles original human text (OR) or machine-generated text (CG).",
    lifespan=lifespan,
)


class RequestBodyTooLarge(Exception):
    pass


class RequestBodyLimitMiddleware:
    """Reject HTTP request bodies larger than the configured byte limit."""

    def __init__(
        self,
        app,
        max_bytes: int,
        security_headers: list[tuple[bytes, bytes]] | None = None,
    ):
        self.application = app
        self.max_bytes = max_bytes
        self.security_headers = (
            list(security_headers)
            if security_headers is not None
            else build_security_headers(
                frame_embed_hf=_env_flag_enabled("FRAME_EMBED_HF"),
                csp_enforce=_env_flag_enabled("CSP_ENFORCE"),
            )
        )

    @staticmethod
    def is_oversized(content_length: int, max_bytes: int) -> bool:
        return content_length > max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.application(scope, receive, send)
            return

        cl_values = [
            v.decode("latin-1").strip()
            for k, v in scope.get("headers", [])
            if k.lower() == b"content-length"
        ]
        if cl_values:
            if len(set(cl_values)) > 1:
                await self._reject(send, status=400, detail="Conflicting Content-Length headers.")
                return
            try:
                parsed_length = int(cl_values[0])
            except ValueError:
                await self._reject(send, status=400, detail="Invalid Content-Length header.")
                return
            if parsed_length < 0:
                await self._reject(send, status=400, detail="Invalid Content-Length header.")
                return
            if self.is_oversized(parsed_length, self.max_bytes):
                await self._reject(send)
                return

        received = 0

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise RequestBodyTooLarge
            return message

        try:
            await self.application(scope, limited_receive, send)
        except RequestBodyTooLarge:
            await self._reject(send)

    def _limit_message(self) -> str:
        if self.max_bytes % (1024 * 1024) == 0:
            return f"Request body exceeds the {self.max_bytes // (1024 * 1024)} MiB limit."
        return f"Request body exceeds the {self.max_bytes} byte limit."

    async def _reject(self, send, status: int = 413, detail: str | None = None):
        if detail is None:
            detail = self._limit_message()
        body = json.dumps({"detail": detail}).encode("utf-8")
        await send({
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode("ascii")),
                *self.security_headers,
            ],
        })
        await send({"type": "http.response.body", "body": body})


class ProductionGuardMiddleware:
    """Add security headers and per-IP rate limiting on analysis endpoints."""

    WINDOW_SECONDS = 60.0
    SECURITY_HEADERS = SECURITY_HEADERS

    def __init__(
        self,
        app,
        max_per_minute: int = RATE_LIMIT_PER_MINUTE,
        batch_max_per_minute: int = BATCH_RATE_LIMIT_PER_MINUTE,
        trusted_proxy_hops: int = TRUSTED_PROXY_HOPS,
        max_tracked_ips: int = MAX_TRACKED_IPS,
        security_headers: list[tuple[bytes, bytes]] | None = None,
    ):
        self.SECURITY_HEADERS = (
            list(security_headers)
            if security_headers is not None
            else build_security_headers(
                frame_embed_hf=_env_flag_enabled("FRAME_EMBED_HF"),
                csp_enforce=_env_flag_enabled("CSP_ENFORCE"),
            )
        )
        self.application = app
        self.max_per_minute = max_per_minute
        self.batch_max_per_minute = batch_max_per_minute
        self.trusted_proxy_hops = trusted_proxy_hops
        self.max_tracked_ips = max(1, max_tracked_ips)
        self.rate_limits = {
            "/analyze": max_per_minute,
            "/analyze-batch": batch_max_per_minute,
        }
        self._hits: dict[tuple[str, str], deque[float]] = defaultdict(deque)

    def _client_ip(self, scope) -> str:
        if self.trusted_proxy_hops > 0:
            xff_values = [
                v.decode("latin-1")
                for k, v in scope.get("headers", [])
                if k.lower() == b"x-forwarded-for"
            ]
            if xff_values:
                combined = ", ".join(xff_values)
                parts = [p.strip() for p in combined.split(",") if p.strip()]
                if parts:
                    return parts[-min(self.trusted_proxy_hops, len(parts))]
        client = scope.get("client")
        return client[0] if client else "unknown"

    def _prune_buckets(self, now: float) -> None:
        stale_keys = []
        for key, bucket in self._hits.items():
            while bucket and (now - bucket[0]) >= self.WINDOW_SECONDS:
                bucket.popleft()
            if not bucket:
                stale_keys.append(key)
        for key in stale_keys:
            del self._hits[key]
        while len(self._hits) > self.max_tracked_ips:
            oldest_key = next(iter(self._hits))
            del self._hits[oldest_key]

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.application(scope, receive, send)
            return

        path = scope.get("path", "")
        method = scope.get("method", "GET")
        limit = self.rate_limits.get(path, 0) if method == "POST" else 0
        rate_headers: list[tuple[bytes, bytes]] = []

        if limit > 0:
            now = time.monotonic()
            ip = self._client_ip(scope)
            key = (ip, path)
            bucket = self._hits[key]
            while bucket and (now - bucket[0]) >= self.WINDOW_SECONDS:
                bucket.popleft()

            if len(self._hits) > self.max_tracked_ips:
                self._prune_buckets(now)
                bucket = self._hits[key]

            if len(bucket) >= limit:
                reset_seconds = max(1, math.ceil(self.WINDOW_SECONDS - (now - bucket[0])))
                body = b'{"detail":"Rate limit exceeded. Please wait a minute and try again."}'
                await send({
                    "type": "http.response.start",
                    "status": 429,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"content-length", str(len(body)).encode("ascii")),
                        (b"retry-after", str(reset_seconds).encode("ascii")),
                        (b"x-ratelimit-limit", str(limit).encode("ascii")),
                        (b"x-ratelimit-remaining", b"0"),
                        (b"x-ratelimit-reset", str(reset_seconds).encode("ascii")),
                        *self.SECURITY_HEADERS,
                    ],
                })
                await send({"type": "http.response.body", "body": body})
                return

            bucket.append(now)
            if len(self._hits) > self.max_tracked_ips:
                self._prune_buckets(now)

            remaining = max(0, limit - len(bucket))
            reset_seconds = max(1, math.ceil(self.WINDOW_SECONDS - (now - bucket[0])))
            rate_headers = [
                (b"x-ratelimit-limit", str(limit).encode("ascii")),
                (b"x-ratelimit-remaining", str(remaining).encode("ascii")),
                (b"x-ratelimit-reset", str(reset_seconds).encode("ascii")),
            ]

        async def send_with_security_headers(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                existing = {k.lower() for k, _ in headers}
                for key_hdr, val in [*self.SECURITY_HEADERS, *rate_headers]:
                    if key_hdr not in existing:
                        headers.append((key_hdr, val))
                message = {**message, "headers": headers}
            await send(message)

        await self.application(scope, receive, send_with_security_headers)


app.add_middleware(
    ProductionGuardMiddleware,
    max_per_minute=RATE_LIMIT_PER_MINUTE,
    batch_max_per_minute=BATCH_RATE_LIMIT_PER_MINUTE,
    trusted_proxy_hops=TRUSTED_PROXY_HOPS,
    max_tracked_ips=MAX_TRACKED_IPS,
)
app.add_middleware(RequestBodyLimitMiddleware, max_bytes=MAX_REQUEST_BYTES)
if CORS_ALLOW_ORIGINS:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=CORS_ALLOW_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type"],
        expose_headers=[
            "Retry-After",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-RateLimit-Reset",
        ],
    )


@app.get("/config", include_in_schema=False)
def input_config(request: Request):
    info = getattr(request.app.state, "model_info", None)
    band = getattr(request.app.state, "band_info", None)
    if not isinstance(info, dict) or not isinstance(band, dict):
        raise HTTPException(status_code=503, detail="Model configuration is not loaded.")
    if "selected_threshold" not in info or "lo" not in band or "hi" not in band:
        raise HTTPException(status_code=503, detail="Model configuration is not loaded.")
    return {
        "min_words": MIN_WORDS,
        "max_words": MAX_WORDS,
        "max_batch_reviews": MAX_BATCH_REVIEWS,
        "max_review_chars": MAX_REVIEW_CHARS,
        "decision_threshold": float(info["selected_threshold"]),
        "borderline_low": float(band["lo"]),
        "borderline_high": float(band["hi"]),
    }


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    error_messages = []
    for error in exc.errors():
        loc = " -> ".join(str(l) for l in error.get("loc", []) if l != "body")
        msg = error.get("msg", "Invalid value")
        error_messages.append(f"{loc}: {msg}" if loc else msg)
    return JSONResponse(
        status_code=422,
        content={"detail": "; ".join(error_messages) if error_messages else "Invalid request payload."},
    )

class NoCacheStaticFiles(StaticFiles):
    """Serve static assets with Cache-Control: no-cache so ETag revalidation runs on reload."""

    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        if response.status_code in (200, 304):
            response.headers["Cache-Control"] = "no-cache"
        return response


STATIC_DIR = PROJECT_ROOT / "static"
app.mount("/static", NoCacheStaticFiles(directory=STATIC_DIR), name="static")


def _redirect_response(target_path: str) -> RedirectResponse:
    return RedirectResponse(
        url=f"{REDIRECT_TO_SITE_URL}{target_path}",
        status_code=301,
        headers={"X-Robots-Tag": "noindex, nofollow"},
    )


@app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
def home():
    if REDIRECT_TO_SITE_URL:
        return _redirect_response("/")
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.api_route("/about", methods=["GET", "HEAD"], include_in_schema=False)
def about():
    if REDIRECT_TO_SITE_URL:
        return _redirect_response("/about")
    return FileResponse(STATIC_DIR / "about.html", headers={"Cache-Control": "no-cache"})


@app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
def favicon():
    return FileResponse(
        STATIC_DIR / "icons" / "favicon.ico",
        media_type="image/x-icon",
        headers={"Cache-Control": "no-cache"},
    )


@app.api_route("/robots.txt", methods=["GET", "HEAD"], include_in_schema=False)
def robots_txt():
    if REDIRECT_TO_SITE_URL:
        return PlainTextResponse(
            "User-agent: *\nDisallow: /\n",
            headers={"Cache-Control": "public, max-age=3600", "X-Robots-Tag": "noindex, nofollow"},
        )
    content = f"User-agent: *\nAllow: /\nSitemap: {PUBLIC_BASE_URL}/sitemap.xml\n"
    return PlainTextResponse(content, headers={"Cache-Control": "public, max-age=3600"})


@app.api_route("/sitemap.xml", methods=["GET", "HEAD"], include_in_schema=False)
def sitemap_xml():
    if REDIRECT_TO_SITE_URL:
        return _redirect_response("/sitemap.xml")
    content = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"  <url>\n    <loc>{PUBLIC_BASE_URL}/</loc>\n  </url>\n"
        f"  <url>\n    <loc>{PUBLIC_BASE_URL}/about</loc>\n  </url>\n"
        "</urlset>\n"
    )
    return Response(
        content=content,
        media_type="application/xml; charset=utf-8",
        headers={"Cache-Control": "public, max-age=3600"},
    )


def explain_features(model, text: str, feature_names=None, limit: int = 4):
    """Return strongest local TF-IDF contributions toward OR and CG.

    LogisticRegression's binary coefficient points toward classes_[1]; each
    active feature contributes its TF-IDF value multiplied by that coefficient.
    These are score contributions, not causal explanations or probabilities.
    """
    vectorizer = model.named_steps["tfidf"]
    classifier = model.named_steps["classifier"]
    if feature_names is None:
        feature_names = vectorizer.get_feature_names_out()

    active_features = vectorizer.transform([text]).tocsr()
    coefficients = classifier.coef_[0]
    toward = {
        label: {"content": [], "common": []}
        for label in ("OR", "CG")
    }
    negative_class, positive_class = classifier.classes_

    for index, value in zip(active_features.indices, active_features.data):
        contribution = float(value * coefficients[index])
        if contribution == 0:
            continue
        label = positive_class if contribution > 0 else negative_class
        if label in toward:
            raw_term = str(feature_names[index])
            prefix, sep, bare_term = raw_term.partition("__")
            is_char_ngram = sep and prefix.startswith("char")
            display_term = f'chars "{bare_term}"' if is_char_ngram else (bare_term if sep else raw_term)
            tokens = display_term.split()
            group = (
                "common"
                if (not is_char_ngram) and tokens and all(token in ENGLISH_STOP_WORDS for token in tokens)
                else "content"
            )
            toward[label][group].append(
                FeatureSignal(term=display_term, strength=abs(contribution))
            )

    for label in toward:
        for group in toward[label]:
            toward[label][group].sort(key=lambda signal: signal.strength, reverse=True)
            toward[label][group] = toward[label][group][:limit]
    return toward


def classify_probability(probability_cg: float, threshold: float) -> tuple[str, str, float]:
    """Apply the shared CG threshold and return label, display label, confidence."""
    label = binary_classify(probability_cg, threshold)
    if label == "CG":
        return "CG", "Higher likelihood of machine-generated text", probability_cg
    return "OR", "Lower likelihood of machine-generated text", 1.0 - probability_cg


@app.get("/health")
def health(request: Request):
    model = getattr(request.app.state, "model", None)
    if model is None:
        raise HTTPException(status_code=503, detail="Model is not loaded.")
    return {
        "status": "ok",
        "model_variant": request.app.state.model_info["variant"],
        "model_sha256": request.app.state.model_hash,
    }


def _get_band_info(request: Request) -> dict[str, float]:
    """Return the cached borderline band or load and validate it from disk."""
    band = getattr(request.app.state, "band_info", None)
    if band is not None:
        return band
    info = request.app.state.model_info
    return load_borderline_band(
        selected_threshold=float(info["selected_threshold"]),
        model_sha256=getattr(request.app.state, "model_hash", None),
    )


def _cg_index(model) -> int:
    return list(model.named_steps["classifier"].classes_).index("CG")


def _score_batch_reviews(
    model,
    threshold: float,
    band: dict[str, float],
    raw_reviews: list[StrictStr],
) -> tuple[list[SingleReviewResult], list[int], list[str], dict[str, int]]:
    """Validate reviews and score valid entries in a single vectorized batch."""
    results: list[SingleReviewResult | None] = [None] * len(raw_reviews)
    valid_indices: list[int] = []
    valid_texts: list[str] = []

    for idx, raw in enumerate(raw_reviews):
        raw_str = raw if isinstance(raw, str) else str(raw)
        try:
            valid_text = validate_review(raw_str)
        except HTTPException as exc:
            results[idx] = SingleReviewResult(
                text=raw_str, status="skipped", skip_reason=str(exc.detail), classification=None
            )
            continue
        except Exception:
            results[idx] = SingleReviewResult(
                text=raw_str, status="skipped", skip_reason="Skipped: invalid row", classification=None
            )
            continue
        valid_indices.append(idx)
        valid_texts.append(valid_text)

    counts = {"higher": 0, "lower": 0, "cat_lower": 0, "cat_borderline": 0, "cat_higher": 0}
    if valid_texts:
        cg_idx = _cg_index(model)
        probs = [float(row[cg_idx]) for row in model.predict_proba(valid_texts)]
        for idx, valid_text, prob_cg in zip(valid_indices, valid_texts, probs):
            label, est_label, _ = classify_probability(prob_cg, threshold)
            counts["higher" if label == "CG" else "lower"] += 1
            item_class = classify_three_category(prob_cg, band["lo"], band["hi"])
            counts[f"cat_{item_class}"] += 1
            results[idx] = SingleReviewResult(
                text=valid_text,
                status="completed",
                label=label,
                estimate_label=est_label,
                probability_cg=prob_cg,
                classification=item_class,
            )

    return [r for r in results if r is not None], valid_indices, valid_texts, counts


def _align_optional_array(
    values: list[Any] | None,
    total_len: int,
    valid_indices: list[int],
    label: str,
) -> tuple[list[Any] | None, str | None]:
    """Align an optional metadata array to valid_indices or return a mismatch reason."""
    if values is None:
        return None, None
    if len(values) != total_len:
        return None, f"{label} array length ({len(values)}) does not match reviews count ({total_len})"
    return [values[i] for i in valid_indices], None


def _compute_batch_signals(
    payload: BatchRequest,
    valid_indices: list[int],
    valid_reviews: list[str],
) -> dict[str, Any]:
    """Run behavioral signals analysis with metadata alignment and graceful fallback."""
    total_len = len(payload.reviews)
    filtered_row_numbers, row_err = _align_optional_array(payload.row_numbers, total_len, valid_indices, "Row numbers")
    if filtered_row_numbers is None:
        filtered_row_numbers = [i + 1 for i in valid_indices]
    filtered_dates, dates_err = _align_optional_array(payload.dates, total_len, valid_indices, "Dates")
    filtered_reviewers, reviewers_err = _align_optional_array(payload.reviewer_ids, total_len, valid_indices, "Reviewer IDs")

    try:
        raw_signals = analyze_signals(
            reviews=valid_reviews,
            dates=filtered_dates,
            reviewer_ids=filtered_reviewers,
            row_numbers=filtered_row_numbers,
            cutoff=DEFAULT_SIMILARITY_CUTOFF,
        )
        if dates_err:
            raw_signals["posting_bursts"] = {
                "status": "ignored", "name": "posting bursts", "reason": dates_err, "bursts_count": 0, "bursts": [],
            }
        if reviewers_err:
            raw_signals["repeated_reviewers"] = {
                "status": "ignored", "name": "repeated reviewers", "reason": reviewers_err,
                "repeated_reviewers_count": 0, "repeated_reviewers": [],
            }
        if row_err:
            raw_signals["row_mapping_status"] = "ignored"
            raw_signals["row_mapping_reason"] = row_err
        raw_signals["signals_flagged_count"] = sum(
            1 for sig in (raw_signals.get("near_copies"), raw_signals.get("posting_bursts"), raw_signals.get("repeated_reviewers"))
            if isinstance(sig, dict) and sig.get("status") == "flagged"
        )
        return raw_signals
    except Exception as exc:
        logger.warning("Behavioral signals calculation failed: %s", type(exc).__name__)
        return {
            "status": "unavailable",
            "name": "behavioral signals",
            "reason": "Behavioral signals analysis temporarily unavailable.",
            "disclaimer": "Behavioral signals are patterns that may suggest manipulation, human review needed. They are never proof, never combined into the model score, and never constitute a single 'fake' verdict.",
        }


@app.post("/analyze", response_model=ReviewResponse)
def analyze(payload: ReviewRequest, request: Request):
    if not isinstance(payload, ReviewRequest):
        if isinstance(payload, dict):
            raw_text = payload.get("text")
            if not isinstance(raw_text, str):
                raise HTTPException(status_code=422, detail="Review text must be a string.")
            payload = ReviewRequest(text=raw_text)
        elif hasattr(payload, "text"):
            if not isinstance(payload.text, str):
                raise HTTPException(status_code=422, detail="Review text must be a string.")
            payload = ReviewRequest(text=payload.text)
        else:
            raise HTTPException(status_code=422, detail="Invalid request payload.")
    text = validate_review(payload.text)
    info = request.app.state.model_info
    model = request.app.state.model
    band = _get_band_info(request)
    probability_cg = float(model.predict_proba([text])[0][_cg_index(model)])
    threshold = float(info["selected_threshold"])
    label, _, confidence = classify_probability(probability_cg, threshold)
    classification = classify_three_category(probability_cg, band["lo"], band["hi"])
    signals = explain_features(
        model,
        text,
        feature_names=getattr(request.app.state, "feature_names", None),
    )
    return ReviewResponse(
        label=label,
        probability=confidence,
        probability_cg=probability_cg,
        threshold=threshold,
        signals_or=signals["OR"]["content"],
        common_signals_or=signals["OR"]["common"],
        signals_cg=signals["CG"]["content"],
        common_signals_cg=signals["CG"]["common"],
        classification=classification,
        borderline_band=BorderlineBand(**band),
    )


@app.post("/analyze-batch", response_model=BatchAuditResponse)
def analyze_batch(payload: BatchRequest, request: Request):
    if not payload.reviews:
        raise HTTPException(status_code=422, detail="No reviews provided in batch.")

    model = request.app.state.model
    threshold = float(request.app.state.model_info["selected_threshold"])
    band = _get_band_info(request)
    results, valid_indices, valid_reviews, counts = _score_batch_reviews(model, threshold, band, payload.reviews)
    behavioral_signals = _compute_batch_signals(payload, valid_indices, valid_reviews)

    return BatchAuditResponse(
        total_reviews=len(results),
        analyzed_reviews=len(valid_reviews),
        skipped_reviews=len(results) - len(valid_reviews),
        higher_likelihood_count=counts["higher"],
        lower_likelihood_count=counts["lower"],
        reviews=results,
        three_category_counts=ThreeCategoryCounts(
            lower=counts["cat_lower"],
            borderline=counts["cat_borderline"],
            higher=counts["cat_higher"],
        ),
        borderline_band=BorderlineBand(**band),
        threshold=threshold,
        behavioral_signals=behavioral_signals,
    )
