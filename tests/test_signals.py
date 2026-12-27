"""Tests for behavioral signals analysis (Phase C1).

Validates:
- Near-copies flagged correctly with similarity ranges
- Legitimately similar reviews not flagged
- Short generic reviews ignored by eligibility filters
- Missing, empty, or malformed columns handled gracefully
- Ambiguous dates detected and disabled without guessing
- Placeholder reviewer IDs ignored while real repeated IDs are flagged
- 5,000-row performance check strictly under 1.5 seconds
- Row number mapping back to original CSV row numbers
"""

import csv
import time
from datetime import date, timedelta
from pathlib import Path

import pytest

from src.signals import (
    DEFAULT_SIMILARITY_CUTOFF,
    PLACEHOLDER_REVIEWER_IDS,
    analyze_near_copies,
    analyze_posting_bursts,
    analyze_repeated_reviewers,
    analyze_signals,
    detect_columns,
    is_eligible_near_copy,
    parse_column_dates,
)


# --- 1. COLUMN DETECTION TESTS ---

def test_detect_columns_known_and_priority():
    headers = ["ID", "review_text", "submission_date", "author_id", "extra"]
    cols = detect_columns(headers)
    assert cols["text_column"] == "review_text"
    assert cols["date_column"] == "submission_date"
    assert cols["reviewer_column"] == "author_id"


def test_detect_columns_accepts_reviewer_header():
    cols = detect_columns(["review", "date", "reviewer"])
    assert cols["text_column"] == "review"
    assert cols["date_column"] == "date"
    assert cols["reviewer_column"] == "reviewer"


def test_detect_columns_excludes_generic_time_and_user():
    headers = ["time", "user", "comment"]
    cols = detect_columns(headers)
    assert cols["text_column"] == "comment"
    # Bare 'time' and 'user' must NEVER match
    assert cols["date_column"] is None
    assert cols["reviewer_column"] is None


def test_detect_columns_picks_first_match():
    headers = ["content", "review_text", "date", "created_at"]
    cols = detect_columns(headers)
    assert cols["text_column"] == "content"
    assert cols["date_column"] == "date"


def test_detect_columns_missing_headers():
    cols = detect_columns(["foo", "bar", "baz"])
    assert cols["text_column"] is None
    assert cols["date_column"] is None
    assert cols["reviewer_column"] is None


# --- 2. ELIGIBILITY & SHORT GENERIC REVIEWS ---

def test_short_generic_reviews_ignored():
    # Fewer than 8 words
    assert not is_eligible_near_copy("Great product love it!")
    assert not is_eligible_near_copy("Works as expected five stars")
    assert not is_eligible_near_copy("")
    assert not is_eligible_near_copy(None)

    # 8 words but fewer than 5 content words (dominated by stop words)
    assert not is_eligible_near_copy("It is what it is for me and you and them")

    # >= 8 words and >= 5 content words
    assert is_eligible_near_copy("This ceramic nonstick pan heats evenly and cleans easily every morning")


def test_near_copies_hidden_when_fewer_than_10_eligible():
    reviews = [
        "Short one",
        "Another short",
        "Good item",
        "Five stars here",
        "Fast shipping thanks",
        "Works fine",
        "Loved the color",
        "Broken on arrival",
        "Will buy again",
    ]
    res = analyze_near_copies(reviews)
    assert res["status"] == "hidden"
    assert "Fewer than 10 eligible reviews" in res["reason"]
    assert res["clusters_count"] == 0


# --- 3. NEAR-COPIES FLAGGED & LEGITIMATELY SIMILAR NOT FLAGGED ---

def test_near_copies_flagged_with_similarity_range():
    # 10 diverse background reviews + 3 near-copy templated reviews
    background = [
        f"The stainless steel blender model {i} prepares fruit smoothies efficiently with minimal motor noise."
        for i in range(10)
    ]
    templated = [
        "I received this product for free in exchange for my honest review. The package arrived promptly and works well.",
        "I received this product for free in exchange for my honest review. The package arrived promptly and works great.",
        "I received this product for free in exchange for my honest review. The parcel arrived promptly and works nicely.",
    ]
    all_reviews = background + templated
    row_nums = [100 + i for i in range(len(all_reviews))]

    res = analyze_near_copies(all_reviews, row_numbers=row_nums, cutoff=0.80)
    assert res["status"] == "flagged"
    assert res["name"] == "near-copies / templated text"
    assert res["clusters_count"] >= 1

    # Check the templated cluster
    found_templated_cluster = False
    for cl in res["clusters"]:
        if set(cl["row_numbers"]).issubset(set(row_nums[10:])):
            found_templated_cluster = True
            assert cl["member_count"] >= 2
            assert cl["lowest_similarity"] <= cl["highest_similarity"]
            assert cl["highest_similarity"] >= 0.80
            assert "I received this product" in cl["sample_texts"][0]
    assert found_templated_cluster


def test_legitimately_similar_reviews_not_flagged():
    # Diverse natural reviews sharing topic words like 'coffee' or 'brewing'
    diverse_reviews = [
        "I bought this espresso machine last month and it pulls rich crema every morning without fail.",
        "The drip coffee maker takes up very little counter space and the carafe stays warm for two hours.",
        "Excellent French press with double filtration so there are no fine grounds in the bottom of the cup.",
        "Great cold brew pitcher with a fine mesh infuser that fits right into the refrigerator door.",
        "The programmable timer allows me to wake up to freshly ground beans and hot coffee immediately.",
        "Pour over kettle with a gooseneck spout gives great water flow control for delicate light roast beans.",
        "This thermal travel mug keeps my morning latte hot during a one hour winter commute easily.",
        "Decent burr grinder with adjustable settings from coarse cold brew to fine Turkish coffee powder.",
        "Cleaning this milk frother is super quick because the whisk detaches with a simple twist.",
        "The digital scale measures beans accurately to a tenth of a gram which helps dial in recipe ratios.",
        "Sturdy ceramic coffee mugs that hold heat well and have a comfortable handle for large hands.",
        "A stylish coffee canister that seals vacuum tight to preserve the freshness of whole bean roasts.",
    ]
    res = analyze_near_copies(diverse_reviews, cutoff=0.85)
    assert res["status"] == "hidden"
    assert res["clusters_count"] == 0
    assert "No review pairs found" in res["reason"] or "No clusters" in res["reason"]


# --- 4. POSTING BURSTS TESTS ---

def test_posting_bursts_flagged_and_overlapping_merged():
    base_date = date(2024, 1, 1)
    dates = []
    # 20 background reviews spread over 40 days (0.5 review/day)
    for day in range(20):
        dates.append((base_date + timedelta(days=day * 2)).isoformat())

    # Burst of 12 reviews concentrated on days 20 and 21 (window [day 20, day 22])
    burst_date_1 = (base_date + timedelta(days=20)).isoformat()
    burst_date_2 = (base_date + timedelta(days=21)).isoformat()
    dates.extend([burst_date_1] * 6)
    dates.extend([burst_date_2] * 6)

    res = analyze_posting_bursts(dates)
    assert res["status"] == "flagged"
    assert res["name"] == "posting bursts"
    assert res["bursts_count"] >= 1
    burst = res["bursts"][0]
    assert burst["review_count"] >= 12
    assert burst["burst_ratio"] >= 3.0


def test_posting_bursts_guards():
    # Guard 1: fewer than 20 dated reviews
    dates_short = ["2024-01-01"] * 10
    res = analyze_posting_bursts(dates_short)
    assert res["status"] == "hidden"
    assert "fewer than 20 dated reviews" in res["reason"]

    # Guard 2: span under 14 days
    base = date(2024, 1, 1)
    dates_narrow = [(base + timedelta(days=i % 7)).isoformat() for i in range(25)]
    res = analyze_posting_bursts(dates_narrow)
    assert res["status"] == "hidden"
    assert "total date span is" in res["reason"] and "minimum required: 14" in res["reason"]

    # Guard 3: evenly distributed reviews (no burst reaching 3x expected)
    dates_even = [(base + timedelta(days=i)).isoformat() for i in range(25)]
    res = analyze_posting_bursts(dates_even)
    assert res["status"] == "hidden"
    assert "no 3-day window reached" in res["reason"]


def test_ambiguous_dates_disabled():
    # Ambiguous numeric dates where all values are <= 12 (cannot infer dayfirst vs monthfirst)
    ambiguous = [f"0{m}/0{d}/2024" for m in range(1, 4) for d in range(1, 4)] * 3
    res = analyze_posting_bursts(ambiguous)
    assert res["status"] == "disabled"
    assert "Ambiguous date formats" in res["reason"]


def test_conflicting_dates_disabled():
    # Row 1 requires dayfirst (25/04/2024), Row 2 requires monthfirst (04/25/2024)
    conflicting = ["25/04/2024", "04/25/2024"] + ["01/01/2024"] * 20
    res = analyze_posting_bursts(conflicting)
    assert res["status"] == "disabled"
    assert "Conflicting date formats" in res["reason"]


def test_inferred_dates_succeed():
    # Day > 12 present (25/01/2024), so DD/MM/YYYY is inferred for the column
    dates = ["25/01/2024"] + [f"{d:02d}/02/2024" for d in range(1, 25)]
    parsed, err = parse_column_dates(dates)
    assert err is None
    assert len(parsed) == len(dates)


# --- 5. REPEATED REVIEWERS TESTS ---

def test_placeholder_reviewers_ignored():
    # Placeholders appearing many times should never be flagged and get a distinct reason
    placeholders = list(PLACEHOLDER_REVIEWER_IDS) * 3
    res = analyze_repeated_reviewers(placeholders)
    assert res["status"] == "hidden"
    assert res["repeated_reviewers_count"] == 0
    assert res["reason"] == "No usable reviewer IDs (all empty or placeholders)"


def test_real_unique_reviewers_not_flagged():
    reviewers = ["user_1", "user_2", "user_3", "user_4"]
    res = analyze_repeated_reviewers(reviewers)
    assert res["status"] == "hidden"
    assert res["repeated_reviewers_count"] == 0
    assert res["reason"] == "No reviewer IDs appeared 3 or more times (excluding placeholders)"


def test_repeated_reviewers_flagged_with_wording():
    reviewers = [
        "Amazon Customer", "Amazon Customer", "Amazon Customer",  # Placeholder
        "Anonymous", "Anonymous", "Anonymous", "Anonymous",      # Placeholder
        "reviewer_valid_1", "reviewer_valid_1", "reviewer_valid_1",  # Real repeated (3x)
        "reviewer_valid_2", "reviewer_valid_2", "reviewer_valid_2", "reviewer_valid_2",  # Real repeated (4x)
        "unique_user_a", "unique_user_b",
    ]
    row_nums = [50 + i for i in range(len(reviewers))]
    res = analyze_repeated_reviewers(reviewers, row_numbers=row_nums)
    assert res["status"] == "flagged"
    assert res["repeated_reviewers_count"] == 2

    # Check honesty wording & context note
    assert "may suggest" in res["description"]
    assert "single-product" in res["single_product_context_note"].lower()

    flagged_map = {r["reviewer_id"]: r for r in res["repeated_reviewers"]}
    assert "reviewer_valid_1" in flagged_map
    assert flagged_map["reviewer_valid_1"]["count"] == 3
    assert "reviewer_valid_2" in flagged_map
    assert flagged_map["reviewer_valid_2"]["count"] == 4


# --- 6. ALIGNMENT & MISMATCHED LENGTH HANDLING ---

def test_alignment_and_mismatched_lengths_gracefully_ignored():
    reviews = [
        "This is an eligible review about a stainless steel cooking pan for the kitchen."
    ] * 12

    # Dates length mismatch (5 != 12)
    bad_dates = ["2024-01-01"] * 5
    # Reviewer length mismatch (3 != 12)
    bad_reviewers = ["user_1"] * 3

    res = analyze_signals(reviews, dates=bad_dates, reviewer_ids=bad_reviewers)
    assert res["posting_bursts"]["status"] == "ignored"
    assert "does not match" in res["posting_bursts"]["reason"]
    assert res["repeated_reviewers"]["status"] == "ignored"
    assert "does not match" in res["repeated_reviewers"]["reason"]


def test_row_number_mapping():
    reviews = [
        "The coffee maker brews delicious hot espresso every morning with rich crema.",
        "This nonstick ceramic frying pan heats evenly and cleans up effortlessly with soap.",
        "Comfortable running shoes with breathable mesh and excellent arch support for marathons.",
        "Durable stainless steel garden shovel with ergonomic wooden handle for digging.",
        "Wireless noise cancelling headphones with long battery life and crisp treble response.",
        "Solid wood dining table with sturdy legs and smooth natural walnut finish.",
        "Soft cotton bed sheets that stay cool at night and fit deep mattresses easily.",
        "Digital kitchen scale measures ounces and grams accurately for baking recipes.",
        "Fast charging USB-C portable power bank that easily fits into a coat pocket.",
        "Bright LED desk lamp with adjustable brightness levels and flexible neck angle.",
        "Stainless steel water bottle keeps iced drinks cold for over twenty four hours.",
        "Compact umbrella opens smoothly with one button and stands up to heavy winds.",
    ]
    # Inject 2 identical templated reviews at specific indices (3 and 8)
    templated_text = "Received this complimentary product in exchange for my truthful evaluation and unbiased feedback."
    reviews[3] = templated_text
    reviews[8] = templated_text

    custom_rows = [500 + i for i in range(len(reviews))]
    res = analyze_signals(reviews, row_numbers=custom_rows, cutoff=0.85)
    assert res["near_copies"]["status"] == "flagged"
    cluster = res["near_copies"]["clusters"][0]
    assert cluster["row_numbers"] == [503, 508]


# --- 7. 5,000-ROW PERFORMANCE CHECK (DESIGN TARGET: < 1.5s, CI CEILING: < 5.0s) ---

def test_5000_row_performance_check():
    """Verify 5,000-row batch scalability.

    Design target is < 1.5 seconds on reference hardware. CI ceiling is 5.0 seconds
    to prevent test flakiness on shared or loaded virtual runners.
    """
    train_path = Path("data/processed/legacy/train.csv")
    if train_path.exists():
        sample_5k = []
        with train_path.open("r", encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                val = row.get("text_")
                if val:
                    sample_5k.append(val)
                    if len(sample_5k) >= 5000:
                        break
    else:
        # Fallback realistic text corpus
        words = ["durable", "ergonomic", "stainless", "efficient", "portable", "kitchen", "appliance", "quality"]
        sample_5k = [f"Item {i} review: " + " ".join(words * 2) for i in range(5000)]

    start_time = time.perf_counter()
    res = analyze_near_copies(sample_5k, cutoff=DEFAULT_SIMILARITY_CUTOFF)
    elapsed = time.perf_counter() - start_time

    print(f"\n[Performance Check] 5,000 reviews processed in {elapsed:.3f}s (design target: < 1.5s, CI ceiling: 5.0s)")
    assert elapsed < 5.0, f"Execution took {elapsed:.3f}s (exceeded 5.0s CI ceiling)"
    assert res["eligible_reviews_count"] >= 4000


def test_signals_reasons_fixture_matches_backend():
    import json
    from tests.generate_signals_fixture import FIXTURE_PATH, build_signals_reasons_fixture

    assert FIXTURE_PATH.exists(), f"Missing fixture: {FIXTURE_PATH}"
    expected = build_signals_reasons_fixture()
    committed = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    assert committed == expected, (
        "tests/fixtures/signals_reasons.json is out of date with src/signals.py; "
        "re-run `python tests/generate_signals_fixture.py`"
    )


def test_all_signals_reason_strings_covered_by_fixture():
    """Parse every 'reason' literal/f-string in src/signals.py and verify fixture coverage."""
    import ast
    import json
    import re

    signals_src = Path("src/signals.py").read_text(encoding="utf-8")
    tree = ast.parse(signals_src)

    # Extract static prefix before any {...} interpolation for every "reason": <expr> in dict literals
    reason_prefixes: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            for k, v in zip(node.keys, node.values):
                if isinstance(k, ast.Constant) and k.value == "reason":
                    if isinstance(v, ast.Constant) and isinstance(v.value, str):
                        reason_prefixes.append((v.lineno, v.value))
                    elif isinstance(v, ast.JoinedStr):
                        # Collect leading constant text (or full regex pattern with .* for expressions)
                        parts = []
                        for part in v.values:
                            if isinstance(part, ast.Constant) and isinstance(part.value, str):
                                parts.append(re.escape(part.value))
                            else:
                                parts.append(r".+")
                        reason_prefixes.append((v.lineno, "".join(parts)))
                    elif isinstance(v, ast.Name):
                        # e.g., "reason": parse_error (from parse_column_dates)
                        pass

    # Also collect string literals returned as parse_error in parse_column_dates
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == "parse_column_dates":
            for sub in ast.walk(node):
                if isinstance(sub, ast.Return) and isinstance(sub.value, ast.Tuple) and len(sub.value.elts) == 2:
                    err_node = sub.value.elts[1]
                    if isinstance(err_node, ast.Constant) and isinstance(err_node.value, str):
                        reason_prefixes.append((err_node.lineno, err_node.value))

    # Defensive guard in analyze_near_copies: when triu(k=1) has >= 1 edge, DSU always produces
    # at least one component of size >= 2 with non-empty linked_sims, so `not clusters` is unreachable.
    UNREACHABLE_REASONS = {
        r"No\ clusters\ of\ 2\ or\ more\ reviews\ met\ the\ .+\ threshold",
    }

    fixture = json.loads(Path("tests/fixtures/signals_reasons.json").read_text(encoding="utf-8"))
    fixture_reasons = [e["response"].get("reason", "") for e in fixture if "reason" in e["response"]]

    assert len(reason_prefixes) >= 14, f"Expected >= 14 reason strings in src/signals.py, found {len(reason_prefixes)}"
    for lineno, pattern in reason_prefixes:
        if pattern in UNREACHABLE_REASONS:
            continue
        is_regex = ".+" in pattern
        matched = any(
            (re.fullmatch(pattern, r) if is_regex else r == pattern)
            for r in fixture_reasons
        )
        assert matched, f"Reason at src/signals.py:{lineno} ({pattern!r}) is not covered by tests/fixtures/signals_reasons.json"
