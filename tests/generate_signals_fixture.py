"""Generate tests/fixtures/signals_reasons.json from real src/signals.py outputs.

Run directly (`python tests/generate_signals_fixture.py`) to regenerate the fixture,
or import `build_signals_reasons_fixture` from tests to verify parity.
"""

from __future__ import annotations

import json
import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.signals import (  # noqa: E402
    PLACEHOLDER_REVIEWER_IDS,
    analyze_near_copies,
    analyze_posting_bursts,
    analyze_repeated_reviewers,
    analyze_signals,
)

FIXTURE_PATH = ROOT / "tests" / "fixtures" / "signals_reasons.json"


def _diverse_reviews(count: int = 12) -> list[str]:
    topics = [
        "espresso machine pulls rich crema every morning without fail on kitchen counter",
        "ceramic frying pan heats evenly and cleans effortlessly with warm soapy water",
        "running shoes have breathable mesh and solid arch support on paved trails",
        "stainless steel garden shovel with ergonomic wooden handle for backyard digging",
        "wireless noise cancelling headphones with long battery life and crisp treble",
        "solid wood dining table with sturdy legs and smooth natural walnut finish",
        "soft cotton bed sheets stay cool at night and fit deep mattresses easily",
        "digital kitchen scale measures ounces and grams accurately for baking recipes",
        "compact portable power bank charges both phone and tablet during travel",
        "adjustable LED desk lamp provides bright flicker free lighting for reading",
        "insulated water bottle keeps iced drinks cold for twenty four hours outdoors",
        "compact folding umbrella opens smoothly with one button in heavy rainstorms",
    ]
    return [f"Review {i + 1}: {topics[i % len(topics)]}." for i in range(count)]


def build_signals_reasons_fixture() -> list[dict]:
    """Call real src/signals.py functions for every reachable status and reason."""
    entries: list[dict] = []

    # --- 1. NEAR-COPIES ---
    # 1a. Flagged
    bg = _diverse_reviews(10)
    templated = [
        "I received this complimentary product in exchange for my honest evaluation and feedback.",
        "I received this complimentary product in exchange for my honest evaluation and review.",
    ]
    entries.append({
        "id": "near_copies_flagged",
        "signal": "near_copies",
        "expected_prefix": "Pattern found:",
        "response": analyze_near_copies(bg + templated, cutoff=0.79),
    })

    # 1b. Hidden: fewer than 10 eligible reviews
    entries.append({
        "id": "near_copies_fewer_than_10",
        "signal": "near_copies",
        "expected_prefix": "Not enough data:",
        "response": analyze_near_copies(["Short text", "Another short one", "Too brief"]),
    })

    # 1c. Hidden: no pairs >= cutoff
    entries.append({
        "id": "near_copies_no_pattern",
        "signal": "near_copies",
        "expected_prefix": "Checked: no pattern found",
        "response": analyze_near_copies(_diverse_reviews(12), cutoff=0.79),
    })

    # --- 2. POSTING BURSTS ---
    base = date(2024, 1, 1)

    # 2a. Flagged
    burst_dates = [(base + timedelta(days=i * 2)).isoformat() for i in range(20)]
    burst_dates.extend([(base + timedelta(days=20)).isoformat()] * 6)
    burst_dates.extend([(base + timedelta(days=21)).isoformat()] * 6)
    entries.append({
        "id": "posting_bursts_flagged",
        "signal": "posting_bursts",
        "expected_prefix": "Pattern found:",
        "response": analyze_posting_bursts(burst_dates),
    })

    # 2b. Hidden: no date column provided
    entries.append({
        "id": "posting_bursts_no_column",
        "signal": "posting_bursts",
        "expected_prefix": "Not checked: no date column detected",
        "response": analyze_signals(_diverse_reviews(12), dates=None)["posting_bursts"],
    })

    # 2c. Ignored: length mismatch
    entries.append({
        "id": "posting_bursts_ignored_mismatch",
        "signal": "posting_bursts",
        "expected_prefix": "Ignored:",
        "response": analyze_signals(_diverse_reviews(12), dates=["2024-01-01"] * 3)["posting_bursts"],
    })

    # 2d. Disabled: no non-empty dates
    entries.append({
        "id": "posting_bursts_disabled_empty",
        "signal": "posting_bursts",
        "expected_prefix": "Not checked:",
        "response": analyze_posting_bursts(["", "   ", None]),
    })

    # 2e. Disabled: conflicting date formats
    entries.append({
        "id": "posting_bursts_disabled_conflicting",
        "signal": "posting_bursts",
        "expected_prefix": "Not checked:",
        "response": analyze_posting_bursts(["25/04/2024", "04/25/2024"] + ["01/01/2024"] * 20),
    })

    # 2f. Disabled: ambiguous date formats
    entries.append({
        "id": "posting_bursts_disabled_ambiguous",
        "signal": "posting_bursts",
        "expected_prefix": "Not checked:",
        "response": analyze_posting_bursts(["01/02/2024", "03/04/2024", "05/06/2024"]),
    })

    # 2g. Hidden: fewer than 20 dated reviews
    entries.append({
        "id": "posting_bursts_fewer_than_20_dated",
        "signal": "posting_bursts",
        "expected_prefix": "Not enough data:",
        "response": analyze_posting_bursts(["2024-01-01"] * 10),
    })

    # 2h. Hidden: span < 14 days
    narrow_dates = [(base + timedelta(days=i % 7)).isoformat() for i in range(25)]
    entries.append({
        "id": "posting_bursts_narrow_span",
        "signal": "posting_bursts",
        "expected_prefix": "Not enough data:",
        "response": analyze_posting_bursts(narrow_dates),
    })

    # 2i. Hidden: no 3-day window reached threshold (checked, no pattern found)
    even_dates = [(base + timedelta(days=i)).isoformat() for i in range(25)]
    entries.append({
        "id": "posting_bursts_no_pattern",
        "signal": "posting_bursts",
        "expected_prefix": "Checked: no pattern found",
        "response": analyze_posting_bursts(even_dates),
    })

    # --- 3. REPEATED REVIEWERS ---
    # 3a. Flagged
    entries.append({
        "id": "repeated_reviewers_flagged",
        "signal": "repeated_reviewers",
        "expected_prefix": "Pattern found:",
        "response": analyze_repeated_reviewers(["USR_A", "USR_A", "USR_A", "USR_B"]),
    })

    # 3b. Hidden: no reviewer column provided
    entries.append({
        "id": "repeated_reviewers_no_column",
        "signal": "repeated_reviewers",
        "expected_prefix": "Not checked: no reviewer ID column detected",
        "response": analyze_signals(_diverse_reviews(12), reviewer_ids=None)["repeated_reviewers"],
    })

    # 3c. Ignored: length mismatch
    entries.append({
        "id": "repeated_reviewers_ignored_mismatch",
        "signal": "repeated_reviewers",
        "expected_prefix": "Ignored:",
        "response": analyze_signals(_diverse_reviews(12), reviewer_ids=["USR_1"] * 2)["repeated_reviewers"],
    })

    # 3d. Hidden: all empty or placeholders
    entries.append({
        "id": "repeated_reviewers_all_placeholders",
        "signal": "repeated_reviewers",
        "expected_prefix": "Not checked: no usable reviewer IDs",
        "response": analyze_repeated_reviewers(sorted(PLACEHOLDER_REVIEWER_IDS) + ["", None]),
    })

    # 3e. Hidden: real usable IDs, none repeated 3+ times
    entries.append({
        "id": "repeated_reviewers_no_pattern",
        "signal": "repeated_reviewers",
        "expected_prefix": "Checked: no pattern found",
        "response": analyze_repeated_reviewers(["USR_1", "USR_2", "USR_3", "USR_4"]),
    })

    return entries


def main() -> None:
    data = build_signals_reasons_fixture()
    FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE_PATH.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(data)} entries to {FIXTURE_PATH}")


if __name__ == "__main__":
    main()
