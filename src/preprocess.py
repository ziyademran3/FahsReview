"""Text preprocessing variants for the Fake Review Detector."""
import re
from functools import lru_cache

from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS

VARIANTS = ("near_raw", "clean", "clean_stem")


def _clean_tokens(text: str) -> list[str]:
    text = (text or "").casefold()
    text = re.sub(r"https?://\S+|www\.\S+", " ", text)
    text = re.sub(r"<[^>]*>", " ", text)
    text = re.sub(r"[^a-z\s]", " ", text)
    return [token for token in text.split() if token not in ENGLISH_STOP_WORDS]


@lru_cache(maxsize=1)
def _stemmer():
    # Snowball's English stemmer is algorithmic and needs no downloaded corpus.
    from nltk.stem.snowball import SnowballStemmer

    return SnowballStemmer("english")


def preprocess_text(text: str, variant: str) -> str:
    """Transform one review according to one of the three preregistered forms."""
    if variant == "near_raw":
        return (text or "").lower()
    if variant == "clean":
        return " ".join(_clean_tokens(text))
    if variant == "clean_stem":
        stemmer = _stemmer()
        return " ".join(stemmer.stem(token) for token in _clean_tokens(text))
    raise ValueError(f"Unknown preprocessing variant {variant!r}; choose from {VARIANTS}")
