"""Helpers for validating and loading frozen project artifacts."""

import hashlib
from pathlib import Path

import joblib


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as artifact:
        for chunk in iter(lambda: artifact.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_verified_joblib(path: Path, expected_sha256: str):
    """Verify a frozen artifact before deserializing it with joblib."""
    if not path.is_file():
        raise RuntimeError(f"Model artifact is missing: {path}")

    actual_sha256 = sha256_file(path)
    if not expected_sha256 or actual_sha256.lower() != expected_sha256.lower():
        raise RuntimeError("Frozen model SHA-256 does not match its expected digest")

    return joblib.load(path), actual_sha256
