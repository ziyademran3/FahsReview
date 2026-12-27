"""Behavioral signals for batch CSV review uploads.

Analyzes patterns across reviews in a batch (near-copies, posting bursts,
and repeated reviewers). Behavioral signals are patterns that may suggest
manipulation, human review needed; they are never proof, never merged into
the model score, and never produce a single 'fake' verdict.

Threshold selection & methodology note:
The 0.79 default was chosen by a pre-written rule on the Amazon OR data
(train+validation) with the next non-identical pairs at 0.785 and 0.778.
Recall 69.5% was measured only on light synonym-substitution edits (200 pairs,
seed 42), and the signal detects near-copies, not paraphrases.
"""

from __future__ import annotations

import re
from collections import Counter
from datetime import date, timedelta
from typing import Any, Sequence

import numpy as np
from scipy.sparse import triu
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, TfidfVectorizer

# --- CONSTANTS & THRESHOLDS ---

DEFAULT_SIMILARITY_CUTOFF = 0.79
MIN_NEAR_COPY_WORDS = 8
MIN_NEAR_COPY_CONTENT_WORDS = 5
MIN_ELIGIBLE_FOR_NEAR_COPY = 10

MIN_BURST_DATED_REVIEWS = 20
MIN_BURST_SPAN_DAYS = 14
BURST_WINDOW_DAYS = 3
BURST_MIN_REVIEWS = 5
BURST_MULTIPLIER = 3.0

MIN_REPEATED_REVIEWER_COUNT = 3

PLACEHOLDER_REVIEWER_IDS: frozenset[str] = frozenset({
    "amazon customer",
    "anonymous",
    "unknown",
    "n/a",
    "none",
    "guest",
    "customer",
    "reviewer",
    "user",
    "-",
    "null",
    "",
})

# Known headers in order of priority; generic "time" and "user" are strictly excluded.
KNOWN_TEXT_HEADERS: tuple[str, ...] = (
    "text_",
    "review_text",
    "review",
    "text",
    "content",
    "body",
    "review_body",
    "comment",
    "comments",
)

KNOWN_DATE_HEADERS: tuple[str, ...] = (
    "review_date",
    "date",
    "submission_date",
    "created_at",
    "timestamp",
    "post_date",
    "posted_at",
    "review_timestamp",
    "published_at",
)

KNOWN_REVIEWER_HEADERS: tuple[str, ...] = (
    "reviewer_id",
    "reviewer",
    "author_id",
    "user_id",
    "reviewer_name",
    "author",
    "profile_id",
    "customer_id",
    "account_id",
)

STOP_WORDS_SET: frozenset[str] = frozenset(ENGLISH_STOP_WORDS)
STRIP_PUNCTUATION: str = ".,!?;:\"'()[]{}-_/#*~`"

# Date parsing regexes
ISO_REGEX = re.compile(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?")
TEXT_MONTH_REGEX = re.compile(
    r"^(?:(\d{1,2})[-/\s]+([a-zA-Z]+)[-/\s]+(\d{4})|([a-zA-Z]+)[-/\s]+(\d{1,2})(?:st|nd|rd|th)?,?[-/\s]+(\d{4}))$"
)
NUMERIC_DMY_REGEX = re.compile(r"^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$")

MONTH_NAME_MAP: dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}


# --- COLUMN DETECTION ---

def detect_columns(headers: Sequence[str]) -> dict[str, str | None]:
    """Detect known text, date, and reviewer columns from CSV headers.

    Uses the first matching header in CSV order. Generic headers 'time' and
    'user' are never matched.
    """
    text_col: str | None = None
    date_col: str | None = None
    reviewer_col: str | None = None

    # Match in header order
    for h in headers:
        norm = h.strip().lower()
        if text_col is None and norm in KNOWN_TEXT_HEADERS:
            text_col = h
        if date_col is None and norm in KNOWN_DATE_HEADERS:
            date_col = h
        if reviewer_col is None and norm in KNOWN_REVIEWER_HEADERS:
            reviewer_col = h

    return {
        "text_column": text_col,
        "date_column": date_col,
        "reviewer_column": reviewer_col,
    }


# --- ELIGIBILITY & CLUSTERING HELPERS ---

def is_eligible_near_copy(text: str | None) -> bool:
    """Check if review has at least 8 words and at least 5 content words."""
    if not text:
        return False
    words = text.split()
    if len(words) < MIN_NEAR_COPY_WORDS:
        return False
    content_count = 0
    for w in words:
        cleaned = w.strip(STRIP_PUNCTUATION).lower()
        if cleaned and cleaned not in STOP_WORDS_SET and not cleaned.isnumeric():
            content_count += 1
            if content_count >= MIN_NEAR_COPY_CONTENT_WORDS:
                return True
    return False


class DisjointSetUnion:
    """Disjoint Set Union (Union-Find) with path compression and rank."""

    def __init__(self, n: int):
        self.parent = list(range(n))
        self.rank = [0] * n

    def find(self, x: int) -> int:
        if self.parent[x] != x:
            self.parent[x] = self.find(self.parent[x])
        return self.parent[x]

    def union(self, x: int, y: int) -> None:
        rx, ry = self.find(x), self.find(y)
        if rx == ry:
            return
        if self.rank[rx] < self.rank[ry]:
            self.parent[rx] = ry
        elif self.rank[rx] > self.rank[ry]:
            self.parent[ry] = rx
        else:
            self.parent[ry] = rx
            self.rank[rx] += 1


# --- SIGNAL 1: NEAR-COPY REVIEWS ---

def analyze_near_copies(
    reviews: Sequence[str | None],
    row_numbers: Sequence[int] | None = None,
    cutoff: float = DEFAULT_SIMILARITY_CUTOFF,
) -> dict[str, Any]:
    """Detect clusters of near-copy or templated text across reviews.

    Uses per-batch TF-IDF (unigrams + bigrams, English stop words removed)
    and sparse cosine similarity. Avoids dense O(n^2) memory.
    """
    if row_numbers is None:
        row_numbers = [i + 1 for i in range(len(reviews))]

    eligible_indices: list[int] = []
    eligible_texts: list[str] = []
    eligible_rows: list[int] = []

    for idx, (rev, row_num) in enumerate(zip(reviews, row_numbers)):
        if is_eligible_near_copy(rev):
            eligible_indices.append(idx)
            eligible_texts.append(str(rev))
            eligible_rows.append(row_num)

    eligible_count = len(eligible_indices)
    if eligible_count < MIN_ELIGIBLE_FOR_NEAR_COPY:
        return {
            "status": "hidden",
            "name": "near-copies / templated text",
            "reason": (
                f"Fewer than {MIN_ELIGIBLE_FOR_NEAR_COPY} eligible reviews "
                f"with at least {MIN_NEAR_COPY_WORDS} words and {MIN_NEAR_COPY_CONTENT_WORDS} content words "
                f"(found {eligible_count})"
            ),
            "eligible_reviews_count": eligible_count,
            "clusters_count": 0,
            "clusters": [],
        }

    # Fit TF-IDF per batch (dtype float32 for high throughput and reduced memory)
    vectorizer = TfidfVectorizer(ngram_range=(1, 2), stop_words="english", dtype=np.float32)
    tfidf_matrix = vectorizer.fit_transform(eligible_texts)

    # Sparse dot product (cosine similarity)
    sim_csr = tfidf_matrix.dot(tfidf_matrix.T)

    # In-place sparse thresholding to prevent dense O(N^2) memory
    sim_csr.data[sim_csr.data < cutoff] = 0
    sim_csr.eliminate_zeros()

    # Upper triangle excluding self-similarity diagonal
    sim_triu = triu(sim_csr, k=1).tocoo()

    if len(sim_triu.data) == 0:
        return {
            "status": "hidden",
            "name": "near-copies / templated text",
            "reason": f"No review pairs found with pairwise similarity >= {cutoff:.2f}",
            "eligible_reviews_count": eligible_count,
            "clusters_count": 0,
            "clusters": [],
        }

    # Form connected components (clusters)
    dsu = DisjointSetUnion(eligible_count)
    edges: list[tuple[int, int, float]] = []

    for u, v, sim_val in zip(sim_triu.row, sim_triu.col, sim_triu.data):
        dsu.union(int(u), int(v))
        edges.append((int(u), int(v), float(sim_val)))

    components: dict[int, list[int]] = {}
    for idx in range(eligible_count):
        root = dsu.find(idx)
        components.setdefault(root, []).append(idx)

    # Report clusters with at least 2 members
    clusters: list[dict[str, Any]] = []
    for root, members in components.items():
        if len(members) < 2:
            continue
        member_set = set(members)
        linked_sims = [sim_val for u, v, sim_val in edges if u in member_set and v in member_set]
        if not linked_sims:
            continue

        cluster_rows = [eligible_rows[m] for m in members]
        clusters.append({
            "member_count": len(members),
            "lowest_similarity": round(min(linked_sims), 4),
            "highest_similarity": round(max(linked_sims), 4),
            "row_numbers": sorted(cluster_rows),
            "sample_texts": [eligible_texts[m][:120] for m in members[:3]],
        })

    # Sort clusters by member count descending, then highest similarity descending
    clusters.sort(key=lambda c: (c["member_count"], c["highest_similarity"]), reverse=True)

    if not clusters:
        return {
            "status": "hidden",
            "name": "near-copies / templated text",
            "reason": f"No clusters of 2 or more reviews met the {cutoff:.2f} threshold",
            "eligible_reviews_count": eligible_count,
            "clusters_count": 0,
            "clusters": [],
        }

    return {
        "status": "flagged",
        "name": "near-copies / templated text",
        "description": "Clusters of reviews sharing near-identical or templated text patterns that may suggest manipulation, human review needed.",
        "cutoff": cutoff,
        "eligible_reviews_count": eligible_count,
        "clusters_count": len(clusters),
        "clusters": clusters,
    }


# --- SIGNAL 2: POSTING BURSTS ---

def parse_column_dates(raw_dates: Sequence[Any]) -> tuple[list[tuple[int, date]], str | None]:
    """Parse dates from column with whole-column ambiguity inference.

    Returns (parsed_pairs, error_reason). Never guesses ambiguous dates.
    """
    cleaned: list[tuple[int, str]] = []
    for idx, d in enumerate(raw_dates):
        if d is not None:
            s = str(d).strip()
            if s:
                cleaned.append((idx, s))

    if not cleaned:
        return [], "No non-empty date values found in column"

    dayfirst_votes = 0
    monthfirst_votes = 0
    numeric_rows = []

    for idx, text in cleaned:
        if ISO_REGEX.match(text) or TEXT_MONTH_REGEX.match(text):
            continue
        m_num = NUMERIC_DMY_REGEX.match(text)
        if m_num:
            n1 = int(m_num.group(1))
            n2 = int(m_num.group(2))
            numeric_rows.append((idx, n1, n2, int(m_num.group(3))))
            if n1 > 12 and n2 <= 12:
                dayfirst_votes += 1
            elif n2 > 12 and n1 <= 12:
                monthfirst_votes += 1

    inferred_order: str | None = None
    if numeric_rows:
        if dayfirst_votes > 0 and monthfirst_votes > 0:
            return [], "Conflicting date formats in date column (both DD/MM and MM/DD detected)"
        elif dayfirst_votes > 0 and monthfirst_votes == 0:
            inferred_order = "dayfirst"
        elif monthfirst_votes > 0 and dayfirst_votes == 0:
            inferred_order = "monthfirst"
        else:
            return [], "Ambiguous date formats (cannot determine day/month order without guessing)"

    parsed: list[tuple[int, date]] = []
    for idx, text in cleaned:
        m_iso = ISO_REGEX.match(text)
        if m_iso:
            y, m, d = int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))
            try:
                parsed.append((idx, date(y, m, d)))
                continue
            except ValueError:
                pass

        m_text = TEXT_MONTH_REGEX.match(text)
        if m_text:
            if m_text.group(1):
                d = int(m_text.group(1))
                m_str = m_text.group(2).lower()
                y = int(m_text.group(3))
            else:
                m_str = m_text.group(4).lower()
                d = int(m_text.group(5))
                y = int(m_text.group(6))
            if m_str in MONTH_NAME_MAP:
                try:
                    parsed.append((idx, date(y, MONTH_NAME_MAP[m_str], d)))
                    continue
                except ValueError:
                    pass

        m_num = NUMERIC_DMY_REGEX.match(text)
        if m_num and inferred_order:
            n1 = int(m_num.group(1))
            n2 = int(m_num.group(2))
            y = int(m_num.group(3))
            if y < 100:
                y += 2000 if y < 70 else 1900
            d, m = (n1, n2) if inferred_order == "dayfirst" else (n2, n1)
            try:
                parsed.append((idx, date(y, m, d)))
                continue
            except ValueError:
                pass

    return parsed, None


def analyze_posting_bursts(
    dates: Sequence[Any] | None,
    row_numbers: Sequence[int] | None = None,
) -> dict[str, Any]:
    """Detect posting bursts across reviews in an optional date column.

    Requires ALL guards:
    1. >= 20 dated reviews
    2. Total span >= 14 days
    3. >= 5 reviews in a 3-day window
    4. >= 3x expected count for that window
    Overlapping windows are merged.
    """
    if dates is None:
        return {
            "status": "hidden",
            "name": "posting bursts",
            "reason": "No date column provided",
            "bursts_count": 0,
            "bursts": [],
        }

    if row_numbers is None:
        row_numbers = [i + 1 for i in range(len(dates))]

    parsed_pairs, parse_error = parse_column_dates(dates)
    if parse_error:
        return {
            "status": "disabled",
            "name": "posting bursts",
            "reason": parse_error,
            "bursts_count": 0,
            "bursts": [],
        }

    dated_count = len(parsed_pairs)
    # Guard 1: At least 20 dated reviews
    if dated_count < MIN_BURST_DATED_REVIEWS:
        return {
            "status": "hidden",
            "name": "posting bursts",
            "reason": f"Guard failed: fewer than {MIN_BURST_DATED_REVIEWS} dated reviews (found {dated_count})",
            "dated_reviews_count": dated_count,
            "bursts_count": 0,
            "bursts": [],
        }

    # Sort chronologically
    dated_items = sorted(parsed_pairs, key=lambda x: x[1])
    all_dates = [d for _, d in dated_items]
    min_date = all_dates[0]
    max_date = all_dates[-1]
    total_span_days = (max_date - min_date).days

    # Guard 2: Total date span >= 14 days
    if total_span_days < MIN_BURST_SPAN_DAYS:
        return {
            "status": "hidden",
            "name": "posting bursts",
            "reason": f"Guard failed: total date span is {total_span_days} days (minimum required: {MIN_BURST_SPAN_DAYS} days)",
            "dated_reviews_count": dated_count,
            "span_days": total_span_days,
            "bursts_count": 0,
            "bursts": [],
        }

    expected_per_day = dated_count / max(total_span_days, 1)
    expected_per_3day = expected_per_day * BURST_WINDOW_DAYS
    threshold_count = max(BURST_MIN_REVIEWS, expected_per_3day * BURST_MULTIPLIER)

    # Find candidate 3-day burst windows [d, d + 2 days]
    burst_windows: list[dict[str, Any]] = []
    window_delta = timedelta(days=BURST_WINDOW_DAYS - 1)

    for i, (orig_idx, start_d) in enumerate(dated_items):
        end_d = start_d + window_delta
        # Collect reviews falling in [start_d, end_d]
        in_window_rows = []
        for j in range(i, dated_count):
            row_idx, cur_d = dated_items[j]
            if cur_d <= end_d:
                in_window_rows.append(row_numbers[row_idx])
            else:
                break

        if len(in_window_rows) >= threshold_count:
            burst_windows.append({
                "start_date": start_d,
                "end_date": end_d,
                "row_numbers": in_window_rows,
            })

    if not burst_windows:
        return {
            "status": "hidden",
            "name": "posting bursts",
            "reason": f"Guard failed: no 3-day window reached {threshold_count:.1f} reviews (>= 5 and >= 3x expected rate)",
            "dated_reviews_count": dated_count,
            "span_days": total_span_days,
            "bursts_count": 0,
            "bursts": [],
        }

    # Merge overlapping windows
    merged: list[dict[str, Any]] = []
    curr = burst_windows[0].copy()
    curr_rows = set(curr["row_numbers"])

    for w in burst_windows[1:]:
        if w["start_date"] <= curr["end_date"]:
            # Overlaps or touches
            if w["end_date"] > curr["end_date"]:
                curr["end_date"] = w["end_date"]
            curr_rows.update(w["row_numbers"])
        else:
            curr["row_numbers"] = sorted(curr_rows)
            merged.append(curr)
            curr = w.copy()
            curr_rows = set(curr["row_numbers"])

    curr["row_numbers"] = sorted(curr_rows)
    merged.append(curr)

    # Finalize merged window metrics
    burst_results = []
    for m in merged:
        s_date = m["start_date"]
        e_date = m["end_date"]
        count = len(m["row_numbers"])
        span = (e_date - s_date).days + 1
        expected = expected_per_day * span
        ratio = count / max(expected, 0.001)
        burst_results.append({
            "start_date": s_date.isoformat(),
            "end_date": e_date.isoformat(),
            "review_count": count,
            "expected_count": round(expected, 1),
            "burst_ratio": round(ratio, 2),
            "row_numbers": m["row_numbers"],
        })

    return {
        "status": "flagged",
        "name": "posting bursts",
        "description": "Unusual volume spikes in short time spans that may suggest coordinated posting activity, human review needed.",
        "dated_reviews_count": dated_count,
        "span_days": total_span_days,
        "bursts_count": len(burst_results),
        "bursts": burst_results,
    }


# --- SIGNAL 3: REPEATED REVIEWERS ---

def analyze_repeated_reviewers(
    reviewer_ids: Sequence[Any] | None,
    row_numbers: Sequence[int] | None = None,
) -> dict[str, Any]:
    """Detect repeated reviewer IDs appearing 3 or more times.

    Treats as meaningful only for single-product files. Ignores standard
    anonymous placeholders.
    """
    if reviewer_ids is None:
        return {
            "status": "hidden",
            "name": "repeated reviewers",
            "reason": "No reviewer ID column provided",
            "repeated_reviewers_count": 0,
            "repeated_reviewers": [],
        }

    if row_numbers is None:
        row_numbers = [i + 1 for i in range(len(reviewer_ids))]

    # Map cleaned reviewer ID to list of row numbers and display name
    id_to_rows: dict[str, list[int]] = {}
    id_to_display: dict[str, str] = {}

    for rev_id, row_num in zip(reviewer_ids, row_numbers):
        if rev_id is None:
            continue
        raw_str = str(rev_id).strip()
        norm = raw_str.lower()
        if not norm or norm in PLACEHOLDER_REVIEWER_IDS:
            continue
        id_to_rows.setdefault(norm, []).append(row_num)
        if norm not in id_to_display:
            id_to_display[norm] = raw_str

    if not id_to_rows:
        return {
            "status": "hidden",
            "name": "repeated reviewers",
            "reason": "No usable reviewer IDs (all empty or placeholders)",
            "repeated_reviewers_count": 0,
            "repeated_reviewers": [],
        }

    repeated = []
    for norm_id, rows in id_to_rows.items():
        if len(rows) >= MIN_REPEATED_REVIEWER_COUNT:
            repeated.append({
                "reviewer_id": id_to_display[norm_id],
                "count": len(rows),
                "row_numbers": sorted(rows),
            })

    repeated.sort(key=lambda r: r["count"], reverse=True)

    if not repeated:
        return {
            "status": "hidden",
            "name": "repeated reviewers",
            "reason": f"No reviewer IDs appeared {MIN_REPEATED_REVIEWER_COUNT} or more times (excluding placeholders)",
            "repeated_reviewers_count": 0,
            "repeated_reviewers": [],
        }

    return {
        "status": "flagged",
        "name": "repeated reviewers",
        "description": "Reviewer IDs appearing 3 or more times; patterns that may suggest manipulation, human review needed. Meaningful primarily for single-product uploads.",
        "single_product_context_note": "Treated as meaningful primarily for reviews of a single-product upload (repeated reviews across different products are common and expected).",
        "repeated_reviewers_count": len(repeated),
        "repeated_reviewers": repeated,
    }


# --- TOP-LEVEL ORCHESTRATION ---

def analyze_signals(
    reviews: Sequence[str | None],
    dates: Sequence[Any] | None = None,
    reviewer_ids: Sequence[Any] | None = None,
    row_numbers: Sequence[int] | None = None,
    cutoff: float = DEFAULT_SIMILARITY_CUTOFF,
) -> dict[str, Any]:
    """Run behavioral signals analysis across a batch of reviews.

    Returns near-copies, posting bursts, and repeated reviewers.
    If dates or reviewer_ids length does not match reviews length,
    the mismatched signal is ignored rather than raising an error.
    """
    total_reviews = len(reviews)
    if row_numbers is None:
        row_numbers = [i + 1 for i in range(total_reviews)]

    # 1. Near-copies (always analyzed)
    near_copies = analyze_near_copies(reviews, row_numbers=row_numbers, cutoff=cutoff)

    # 2. Posting bursts (optional, requires length alignment)
    if dates is not None:
        if len(dates) != total_reviews:
            posting_bursts = {
                "status": "ignored",
                "name": "posting bursts",
                "reason": f"Length of date column ({len(dates)}) does not match reviews count ({total_reviews})",
                "bursts_count": 0,
                "bursts": [],
            }
        else:
            posting_bursts = analyze_posting_bursts(dates, row_numbers=row_numbers)
    else:
        posting_bursts = {
            "status": "hidden",
            "name": "posting bursts",
            "reason": "No date column provided",
            "bursts_count": 0,
            "bursts": [],
        }

    # 3. Repeated reviewers (optional, requires length alignment)
    if reviewer_ids is not None:
        if len(reviewer_ids) != total_reviews:
            repeated_reviewers = {
                "status": "ignored",
                "name": "repeated reviewers",
                "reason": f"Length of reviewer column ({len(reviewer_ids)}) does not match reviews count ({total_reviews})",
                "repeated_reviewers_count": 0,
                "repeated_reviewers": [],
            }
        else:
            repeated_reviewers = analyze_repeated_reviewers(reviewer_ids, row_numbers=row_numbers)
    else:
        repeated_reviewers = {
            "status": "hidden",
            "name": "repeated reviewers",
            "reason": "No reviewer ID column provided",
            "repeated_reviewers_count": 0,
            "repeated_reviewers": [],
        }

    # Count signals flagged
    signals_flagged_count = sum(
        1 for sig in (near_copies, posting_bursts, repeated_reviewers)
        if sig.get("status") == "flagged"
    )

    return {
        "disclaimer": "Behavioral signals are patterns that may suggest manipulation, human review needed. They are never proof, never combined into the model score, and never constitute a single 'fake' verdict.",
        "total_reviews": total_reviews,
        "signals_flagged_count": signals_flagged_count,
        "near_copies": near_copies,
        "posting_bursts": posting_bursts,
        "repeated_reviewers": repeated_reviewers,
    }
