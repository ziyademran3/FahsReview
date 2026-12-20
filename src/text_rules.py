"""Shared input-length rules used by preparation and the API."""

MIN_WORDS = 5
MAX_WORDS = 300


def count_words(text: str | None) -> int:
    """Count whitespace-delimited words, matching the project data rule."""
    return len((text or "").split())
