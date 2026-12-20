"""Phase 5 hardening tests: CSP report-only, 16 MiB body limit, headers on 400/413, duplicate headers."""
from __future__ import annotations

import asyncio
import json

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from src.app import (
    CSP_REPORT_ONLY,
    FRAME_ANCESTORS_POLICY,
    MAX_REQUEST_BYTES,
    ProductionGuardMiddleware,
    RequestBodyLimitMiddleware,
    app as real_app,
    build_security_headers,
)

EXPECTED_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    "content-security-policy-report-only": CSP_REPORT_ONLY,
}


def _run_asgi(asgi_app, method: str, path: str, headers: list[tuple[bytes, bytes]], chunks: list[bytes]):
    messages: list[dict] = []
    idx = 0

    async def receive():
        nonlocal idx
        if idx < len(chunks):
            body = chunks[idx]
            idx += 1
            return {"type": "http.request", "body": body, "more_body": idx < len(chunks)}
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        messages.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method,
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": headers,
        "client": ("127.0.0.1", 12345),
        "server": ("testserver", 80),
    }

    asyncio.run(asgi_app(scope, receive, send))
    start = next(m for m in messages if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
    resp_headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in start["headers"]}
    return start["status"], resp_headers, body


def _make_echo_app(max_bytes: int = MAX_REQUEST_BYTES) -> FastAPI:
    inner = FastAPI()

    @inner.post("/echo")
    async def echo(request: Request):
        data = await request.body()
        return {"size": len(data)}

    inner.add_middleware(RequestBodyLimitMiddleware, max_bytes=max_bytes)
    return inner


def test_csp_report_only_header_and_no_frame_ancestors():
    assert "frame-ancestors" not in CSP_REPORT_ONLY
    with TestClient(real_app) as client:
        for path in ("/", "/about", "/health"):
            resp = client.get(path)
            assert resp.status_code == 200
            for key, value in EXPECTED_HEADERS.items():
                assert resp.headers.get(key) == value, f"{path} missing/mismatched {key}"


def test_max_request_bytes_is_16_mib():
    assert MAX_REQUEST_BYTES == 16 * 1024 * 1024


def test_body_limit_accepts_exact_16_mib():
    app = _make_echo_app(MAX_REQUEST_BYTES)
    payload = b"a" * MAX_REQUEST_BYTES
    headers = [(b"content-length", str(len(payload)).encode("ascii"))]
    status, _, body = _run_asgi(app, "POST", "/echo", headers, [payload])
    assert status == 200
    assert json.loads(body)["size"] == MAX_REQUEST_BYTES


def test_body_limit_rejects_oversized_content_length_with_security_headers():
    app = _make_echo_app(MAX_REQUEST_BYTES)
    headers = [(b"content-length", str(MAX_REQUEST_BYTES + 1).encode("ascii"))]
    status, resp_headers, body = _run_asgi(app, "POST", "/echo", headers, [b"x"])
    assert status == 413
    assert "16 MiB" in json.loads(body)["detail"]
    for key, value in EXPECTED_HEADERS.items():
        assert resp_headers.get(key) == value


def test_body_limit_rejects_oversized_chunked_stream_with_security_headers():
    app = _make_echo_app(MAX_REQUEST_BYTES)
    chunk_size = 5 * 1024 * 1024
    chunks = [b"a" * chunk_size, b"b" * chunk_size, b"c" * chunk_size, b"d" * (2 * 1024 * 1024)]
    status, resp_headers, body = _run_asgi(app, "POST", "/echo", [], chunks)
    assert status == 413
    assert "16 MiB" in json.loads(body)["detail"]
    for key, value in EXPECTED_HEADERS.items():
        assert resp_headers.get(key) == value


def test_invalid_content_length_returns_400_with_security_headers():
    app = _make_echo_app(MAX_REQUEST_BYTES)
    status, resp_headers, body = _run_asgi(app, "POST", "/echo", [(b"content-length", b"not-a-number")], [b""])
    assert status == 400
    assert "Invalid Content-Length" in json.loads(body)["detail"]
    for key, value in EXPECTED_HEADERS.items():
        assert resp_headers.get(key) == value


def test_conflicting_content_length_headers_return_400_with_security_headers():
    app = _make_echo_app(MAX_REQUEST_BYTES)
    headers = [(b"content-length", b"10"), (b"content-length", b"20")]
    status, resp_headers, body = _run_asgi(app, "POST", "/echo", headers, [b"x" * 10])
    assert status == 400
    assert "Conflicting Content-Length" in json.loads(body)["detail"]
    for key, value in EXPECTED_HEADERS.items():
        assert resp_headers.get(key) == value


def test_identical_duplicate_content_length_headers_allowed():
    app = _make_echo_app(MAX_REQUEST_BYTES)
    headers = [(b"content-length", b"5"), (b"content-length", b"5")]
    status, _, body = _run_asgi(app, "POST", "/echo", headers, [b"hello"])
    assert status == 200
    assert json.loads(body)["size"] == 5


def test_multiple_x_forwarded_for_lines_joined_in_order():
    mw_one_hop = ProductionGuardMiddleware(app=None, trusted_proxy_hops=1)
    mw_two_hops = ProductionGuardMiddleware(app=None, trusted_proxy_hops=2)

    scope = {
        "headers": [
            (b"x-forwarded-for", b"10.0.0.1, 198.51.100.7"),
            (b"x-forwarded-for", b"203.0.113.9"),
        ],
        "client": ("127.0.0.1", 5555),
    }

    assert mw_one_hop._client_ip(scope) == "203.0.113.9"
    assert mw_two_hops._client_ip(scope) == "198.51.100.7"


def test_build_security_headers_default_off_exact_order():
    expected = [
        (b"x-content-type-options", b"nosniff"),
        (b"x-frame-options", b"DENY"),
        (b"referrer-policy", b"strict-origin-when-cross-origin"),
        (b"content-security-policy-report-only", CSP_REPORT_ONLY.encode("ascii")),
    ]
    assert build_security_headers(frame_embed_hf=False) == expected
    assert build_security_headers() == expected


def test_build_security_headers_frame_embed_hf_on():
    headers = build_security_headers(frame_embed_hf=True)
    header_map = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers}
    assert "x-frame-options" not in header_map
    assert header_map["x-content-type-options"] == "nosniff"
    assert header_map["referrer-policy"] == "strict-origin-when-cross-origin"
    assert header_map["content-security-policy"] == "frame-ancestors 'self' https://huggingface.co https://*.huggingface.co"
    assert header_map["content-security-policy"] == FRAME_ANCESTORS_POLICY
    assert header_map["content-security-policy-report-only"] == CSP_REPORT_ONLY


def test_frame_embed_hf_on_normal_response_via_env(monkeypatch):
    monkeypatch.setenv("FRAME_EMBED_HF", "1")
    inner = FastAPI()

    @inner.get("/ping")
    async def ping():
        return {"ok": True}

    inner.add_middleware(ProductionGuardMiddleware)
    status, resp_headers, body = _run_asgi(inner, "GET", "/ping", [], [b""])
    assert status == 200
    assert json.loads(body) == {"ok": True}
    assert "x-frame-options" not in resp_headers
    assert resp_headers["x-content-type-options"] == "nosniff"
    assert resp_headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert resp_headers["content-security-policy"] == "frame-ancestors 'self' https://huggingface.co https://*.huggingface.co"
    assert resp_headers["content-security-policy-report-only"] == CSP_REPORT_ONLY


def test_frame_embed_hf_on_body_limit_400_and_413_via_env(monkeypatch):
    monkeypatch.setenv("FRAME_EMBED_HF", "1")
    app = _make_echo_app(MAX_REQUEST_BYTES)

    status_400, headers_400, _ = _run_asgi(
        app, "POST", "/echo", [(b"content-length", b"bad")], [b""]
    )
    assert status_400 == 400
    assert "x-frame-options" not in headers_400
    assert headers_400["x-content-type-options"] == "nosniff"
    assert headers_400["referrer-policy"] == "strict-origin-when-cross-origin"
    assert headers_400["content-security-policy"] == "frame-ancestors 'self' https://huggingface.co https://*.huggingface.co"
    assert headers_400["content-security-policy-report-only"] == CSP_REPORT_ONLY

    status_413, headers_413, _ = _run_asgi(
        app, "POST", "/echo", [(b"content-length", str(MAX_REQUEST_BYTES + 1).encode("ascii"))], [b"x"]
    )
    assert status_413 == 413
    assert "x-frame-options" not in headers_413
    assert headers_413["x-content-type-options"] == "nosniff"
    assert headers_413["referrer-policy"] == "strict-origin-when-cross-origin"
    assert headers_413["content-security-policy"] == "frame-ancestors 'self' https://huggingface.co https://*.huggingface.co"
    assert headers_413["content-security-policy-report-only"] == CSP_REPORT_ONLY


def test_frame_embed_hf_non_one_values_stay_off(monkeypatch):
    for val in ("", "0", "true", "yes"):
        monkeypatch.setenv("FRAME_EMBED_HF", val)
        inner = FastAPI()

        @inner.get("/ping")
        async def ping():
            return {"ok": True}

        inner.add_middleware(ProductionGuardMiddleware)
        status, resp_headers, _ = _run_asgi(inner, "GET", "/ping", [], [b""])
        assert status == 200
        assert resp_headers["x-frame-options"] == "DENY"
        assert "content-security-policy" not in resp_headers
        assert resp_headers["content-security-policy-report-only"] == CSP_REPORT_ONLY


def test_build_security_headers_csp_enforce_all_combinations():
    # (a) both OFF: byte-for-byte identical to today
    assert build_security_headers(frame_embed_hf=False, csp_enforce=False) == [
        (b"x-content-type-options", b"nosniff"),
        (b"x-frame-options", b"DENY"),
        (b"referrer-policy", b"strict-origin-when-cross-origin"),
        (b"content-security-policy-report-only", CSP_REPORT_ONLY.encode("ascii")),
    ]

    # (b) CSP_ENFORCE=1 only
    headers_csp = build_security_headers(frame_embed_hf=False, csp_enforce=True)
    csp_keys = [k.decode("latin-1").lower() for k, _ in headers_csp]
    assert csp_keys.count("content-security-policy") == 1
    assert "content-security-policy-report-only" not in csp_keys
    assert csp_keys.count("x-frame-options") == 1
    map_csp = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers_csp}
    assert map_csp["x-frame-options"] == "DENY"
    assert map_csp["content-security-policy"] == CSP_REPORT_ONLY
    assert "frame-ancestors" not in map_csp["content-security-policy"]
    assert map_csp["x-content-type-options"] == "nosniff"
    assert map_csp["referrer-policy"] == "strict-origin-when-cross-origin"

    # (c) FRAME_EMBED_HF=1 only
    headers_frame = build_security_headers(frame_embed_hf=True, csp_enforce=False)
    frame_keys = [k.decode("latin-1").lower() for k, _ in headers_frame]
    assert frame_keys.count("content-security-policy") == 1
    assert frame_keys.count("content-security-policy-report-only") == 1
    assert "x-frame-options" not in frame_keys
    map_frame = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers_frame}
    assert map_frame["content-security-policy"] == FRAME_ANCESTORS_POLICY
    assert map_frame["content-security-policy-report-only"] == CSP_REPORT_ONLY

    # (d) both ON: ONE single merged enforcing CSP header
    headers_both = build_security_headers(frame_embed_hf=True, csp_enforce=True)
    both_keys = [k.decode("latin-1").lower() for k, _ in headers_both]
    assert both_keys.count("content-security-policy") == 1
    assert "content-security-policy-report-only" not in both_keys
    assert "x-frame-options" not in both_keys
    map_both = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in headers_both}
    assert map_both["content-security-policy"] == f"{CSP_REPORT_ONLY}; {FRAME_ANCESTORS_POLICY}"
    assert map_both["x-content-type-options"] == "nosniff"
    assert map_both["referrer-policy"] == "strict-origin-when-cross-origin"


def test_csp_enforce_only_normal_and_400_413_via_env(monkeypatch):
    monkeypatch.delenv("FRAME_EMBED_HF", raising=False)
    monkeypatch.setenv("CSP_ENFORCE", "1")

    inner = FastAPI()

    @inner.get("/ping")
    async def ping():
        return {"ok": True}

    inner.add_middleware(ProductionGuardMiddleware)
    status, resp_headers, _ = _run_asgi(inner, "GET", "/ping", [], [b""])
    assert status == 200
    assert resp_headers["x-frame-options"] == "DENY"
    assert resp_headers["content-security-policy"] == CSP_REPORT_ONLY
    assert "frame-ancestors" not in resp_headers["content-security-policy"]
    assert "content-security-policy-report-only" not in resp_headers

    app = _make_echo_app(MAX_REQUEST_BYTES)
    status_400, headers_400, _ = _run_asgi(
        app, "POST", "/echo", [(b"content-length", b"bad")], [b""]
    )
    assert status_400 == 400
    assert headers_400["x-frame-options"] == "DENY"
    assert headers_400["content-security-policy"] == CSP_REPORT_ONLY
    assert "content-security-policy-report-only" not in headers_400

    status_413, headers_413, _ = _run_asgi(
        app, "POST", "/echo", [(b"content-length", str(MAX_REQUEST_BYTES + 1).encode("ascii"))], [b"x"]
    )
    assert status_413 == 413
    assert headers_413["x-frame-options"] == "DENY"
    assert headers_413["content-security-policy"] == CSP_REPORT_ONLY
    assert "content-security-policy-report-only" not in headers_413


def test_both_flags_on_normal_and_400_413_via_env(monkeypatch):
    monkeypatch.setenv("FRAME_EMBED_HF", "1")
    monkeypatch.setenv("CSP_ENFORCE", "1")
    expected_csp = f"{CSP_REPORT_ONLY}; {FRAME_ANCESTORS_POLICY}"

    inner = FastAPI()

    @inner.get("/ping")
    async def ping():
        return {"ok": True}

    inner.add_middleware(ProductionGuardMiddleware)
    status, resp_headers, _ = _run_asgi(inner, "GET", "/ping", [], [b""])
    assert status == 200
    assert "x-frame-options" not in resp_headers
    assert "content-security-policy-report-only" not in resp_headers
    assert resp_headers["content-security-policy"] == expected_csp

    app = _make_echo_app(MAX_REQUEST_BYTES)
    status_400, headers_400, _ = _run_asgi(
        app, "POST", "/echo", [(b"content-length", b"bad")], [b""]
    )
    assert status_400 == 400
    assert "x-frame-options" not in headers_400
    assert "content-security-policy-report-only" not in headers_400
    assert headers_400["content-security-policy"] == expected_csp

    status_413, headers_413, _ = _run_asgi(
        app, "POST", "/echo", [(b"content-length", str(MAX_REQUEST_BYTES + 1).encode("ascii"))], [b"x"]
    )
    assert status_413 == 413
    assert "x-frame-options" not in headers_413
    assert "content-security-policy-report-only" not in headers_413
    assert headers_413["content-security-policy"] == expected_csp


def test_csp_enforce_non_one_values_stay_off(monkeypatch):
    monkeypatch.delenv("FRAME_EMBED_HF", raising=False)
    for val in ("", "0", "true", "yes"):
        monkeypatch.setenv("CSP_ENFORCE", val)
        inner = FastAPI()

        @inner.get("/ping")
        async def ping():
            return {"ok": True}

        inner.add_middleware(ProductionGuardMiddleware)
        status, resp_headers, _ = _run_asgi(inner, "GET", "/ping", [], [b""])
        assert status == 200
        assert resp_headers["x-frame-options"] == "DENY"
        assert "content-security-policy" not in resp_headers
        assert resp_headers["content-security-policy-report-only"] == CSP_REPORT_ONLY
