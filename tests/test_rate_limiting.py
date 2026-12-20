"""Tests for hardened ProductionGuardMiddleware rate limiting."""
from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.app import ProductionGuardMiddleware


def _build_guarded_client(
    max_per_minute: int = 3,
    batch_max_per_minute: int = 2,
    trusted_proxy_hops: int = 1,
    max_tracked_ips: int = 10_000,
) -> tuple[TestClient, ProductionGuardMiddleware]:
    inner = FastAPI()

    @inner.post("/analyze")
    def analyze():
        return {"ok": True}

    @inner.post("/analyze-batch")
    def analyze_batch():
        return {"ok": True}

    @inner.get("/health")
    def health():
        return {"status": "ok"}

    inner.add_middleware(
        ProductionGuardMiddleware,
        max_per_minute=max_per_minute,
        batch_max_per_minute=batch_max_per_minute,
        trusted_proxy_hops=trusted_proxy_hops,
        max_tracked_ips=max_tracked_ips,
    )
    client = TestClient(inner)
    guard = inner.middleware_stack
    while guard is not None and not isinstance(guard, ProductionGuardMiddleware):
        guard = getattr(guard, "app", None) or getattr(guard, "application", None)
    return client, guard


def test_analyze_rate_limit_emits_headers_and_returns_429():
    client, _ = _build_guarded_client(max_per_minute=2, batch_max_per_minute=1)

    r1 = client.post("/analyze")
    assert r1.status_code == 200
    assert r1.headers["x-ratelimit-limit"] == "2"
    assert r1.headers["x-ratelimit-remaining"] == "1"
    assert int(r1.headers["x-ratelimit-reset"]) >= 1

    r2 = client.post("/analyze")
    assert r2.status_code == 200
    assert r2.headers["x-ratelimit-remaining"] == "0"

    r3 = client.post("/analyze")
    assert r3.status_code == 429
    assert r3.headers["x-ratelimit-limit"] == "2"
    assert r3.headers["x-ratelimit-remaining"] == "0"
    assert int(r3.headers["retry-after"]) >= 1
    assert r3.headers["x-content-type-options"] == "nosniff"
    assert "Rate limit exceeded" in r3.json()["detail"]


def test_batch_endpoint_has_stricter_independent_limit():
    client, _ = _build_guarded_client(max_per_minute=5, batch_max_per_minute=1)

    b1 = client.post("/analyze-batch")
    assert b1.status_code == 200
    assert b1.headers["x-ratelimit-limit"] == "1"
    assert b1.headers["x-ratelimit-remaining"] == "0"

    b2 = client.post("/analyze-batch")
    assert b2.status_code == 429

    # /analyze still has its own independent quota
    a1 = client.post("/analyze")
    assert a1.status_code == 200
    assert a1.headers["x-ratelimit-limit"] == "5"


def test_spoofed_leftmost_x_forwarded_for_does_not_bypass_limit():
    client, _ = _build_guarded_client(max_per_minute=2, batch_max_per_minute=1, trusted_proxy_hops=1)

    # Proxy appends the real client IP (203.0.113.9) on the right; attacker spoofs left side
    r1 = client.post("/analyze", headers={"X-Forwarded-For": "10.0.0.1, 203.0.113.9"})
    r2 = client.post("/analyze", headers={"X-Forwarded-For": "10.0.0.2, 203.0.113.9"})
    r3 = client.post("/analyze", headers={"X-Forwarded-For": "10.0.0.3, 203.0.113.9"})

    assert r1.status_code == 200
    assert r2.status_code == 200
    assert r3.status_code == 429


def test_trusted_proxy_hops_zero_ignores_x_forwarded_for():
    client, _ = _build_guarded_client(max_per_minute=1, batch_max_per_minute=1, trusted_proxy_hops=0)

    r1 = client.post("/analyze", headers={"X-Forwarded-For": "198.51.100.1"})
    r2 = client.post("/analyze", headers={"X-Forwarded-For": "198.51.100.2"})

    assert r1.status_code == 200
    assert r2.status_code == 429


def test_tracked_ips_memory_is_bounded():
    client, _ = _build_guarded_client(max_per_minute=5, batch_max_per_minute=5, max_tracked_ips=3)

    for i in range(10):
        resp = client.post("/analyze", headers={"X-Forwarded-For": f"198.51.100.{i}"})
        assert resp.status_code == 200

    # Access middleware through TestClient app build
    app_mw = client.app.middleware_stack
    while app_mw is not None and not isinstance(app_mw, ProductionGuardMiddleware):
        app_mw = getattr(app_mw, "app", None) or getattr(app_mw, "application", None)
    assert app_mw is not None
    assert len(app_mw._hits) <= 3


def test_non_positive_limit_disables_rate_limiting():
    client, _ = _build_guarded_client(max_per_minute=0, batch_max_per_minute=0)

    for _ in range(5):
        assert client.post("/analyze").status_code == 200
        assert client.post("/analyze-batch").status_code == 200
