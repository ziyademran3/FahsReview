"""Shared probability thresholds and prediction rules."""


def is_cg(probability: float, threshold: float) -> bool:
    """Apply the project's inclusive CG threshold to one probability."""
    return float(probability) >= float(threshold)


def classify_probability(probability: float, threshold: float) -> str:
    """Return the primary binary label using the inclusive operating threshold."""
    return "CG" if is_cg(probability, threshold) else "OR"


def classify_three_category(probability: float, lo: float, hi: float) -> str:
    """Classify a score against the closed Borderline band [lo, hi]."""
    score = float(probability)
    lower = float(lo)
    upper = float(hi)
    if lower > upper:
        raise ValueError("Borderline band lower bound must not exceed upper bound")
    if score < lower:
        return "lower"
    if score <= upper:
        return "borderline"
    return "higher"
