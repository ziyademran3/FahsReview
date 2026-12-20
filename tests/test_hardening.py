"""Phase 5 hardening tests: CSP report-only, 16 MiB body limit, headers on 400/413, duplicate headers."""
from __future__ import annotations

import asyncio
import json

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from src.app import (
    CSP_REPORT_ONLY,
    MAX_REQUEST_BYTES,
    ProductionGuardMiddleware,
    RequestBodyLimitMiddleware,
    app as real_app,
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
