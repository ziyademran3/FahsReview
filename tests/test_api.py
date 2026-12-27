import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException

from src.classification import classify_probability as classify_binary, classify_three_category
from src.app import (
    MAX_BATCH_REVIEWS,
    MAX_REQUEST_BYTES,
    BatchRequest,
    RequestBodyLimitMiddleware,
    ReviewRequest,
    analyze,
    analyze_batch,
    app,
    classify_probability,
    health,
    input_config,
    load_borderline_band,
    load_model_bundle,
)


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model, cls.info, cls.model_hash = load_model_bundle()
        cls.band_info = load_borderline_band(
            selected_threshold=float(cls.info["selected_threshold"]),
            model_sha256=cls.model_hash,
        )
        cls.request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
            model=cls.model, model_info=cls.info, model_hash=cls.model_hash, band_info=cls.band_info
        )))

    def test_health_reports_verified_model(self):
        response = health(self.request)
        self.assertEqual(response["status"], "ok")
        self.assertEqual(response["model_variant"], "near_raw")
        self.assertEqual(len(response["model_sha256"]), 64)

    def test_normal_case_returns_valid_prediction_and_signals(self):
        response = analyze(ReviewRequest(text="This sturdy little kettle heats water quickly and feels well made."), self.request)
        self.assertIn(response.label, {"OR", "CG"})
        self.assertGreaterEqual(response.probability, 0.0)
        self.assertLessEqual(response.probability, 1.0)
        self.assertGreaterEqual(response.probability_cg, 0.0)
        self.assertLessEqual(response.probability_cg, 1.0)
        self.assertEqual(response.threshold, self.info["selected_threshold"])
        self.assertIsInstance(response.signals_or, list)
        self.assertIsInstance(response.signals_cg, list)

    def test_classification_uses_the_same_inclusive_threshold_rule(self):
        threshold = float(self.info["selected_threshold"])
        self.assertEqual(
            classify_probability(threshold, threshold),
            ("CG", "Higher likelihood of machine-generated text", threshold),
        )
        self.assertEqual(
            classify_probability(threshold - 0.01, threshold),
            ("OR", "Lower likelihood of machine-generated text", 1.0 - (threshold - 0.01)),
        )

    def test_shared_classifiers_match_registered_boundaries(self):
        root = Path(__file__).resolve().parents[1]
        band_report = json.loads((root / "reports" / "borderline_selection.json").read_text(encoding="utf-8"))
        model_report = json.loads((root / "reports" / "final_model.json").read_text(encoding="utf-8"))
        lo = float(band_report["selected_band"]["lo"])
        hi = float(band_report["selected_band"]["hi"])
        threshold = float(model_report["selected_threshold"])
        self.assertEqual(classify_binary(threshold, threshold), "CG")
        self.assertEqual(classify_binary(threshold - 1e-8, threshold), "OR")
        self.assertEqual(classify_binary(threshold + 1e-8, threshold), "CG")
        for boundary, below_result, equal_result, above_result in (
            (lo, "lower", "borderline", "borderline"),
            (hi, "borderline", "borderline", "higher"),
            (threshold, "borderline", "borderline", "borderline"),
        ):
            self.assertEqual(classify_three_category(boundary - 1e-8, lo, hi), below_result)
            self.assertEqual(classify_three_category(boundary, lo, hi), equal_result)
            self.assertEqual(classify_three_category(boundary + 1e-8, lo, hi), above_result)

    def test_config_exposes_runtime_limits(self):
        from fastapi.testclient import TestClient

        root = Path(__file__).resolve().parents[1]
        model_report = json.loads((root / "reports" / "final_model.json").read_text(encoding="utf-8"))
        band_report = json.loads((root / "reports" / "borderline_selection.json").read_text(encoding="utf-8"))

        with TestClient(app) as client:
            response = client.get("/config")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {
            "min_words": 5,
            "max_words": 300,
            "max_batch_reviews": 500,
            "max_review_chars": 10000,
            "decision_threshold": float(model_report["selected_threshold"]),
            "borderline_low": float(band_report["selected_band"]["lo"]),
            "borderline_high": float(band_report["selected_band"]["hi"]),
        })

    def test_config_returns_503_when_app_state_missing(self):
        fake_request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace()))
        with self.assertRaises(HTTPException) as raised:
            input_config(fake_request)
        self.assertEqual(raised.exception.status_code, 503)

    def test_empty_input_is_rejected_with_exact_message(self):
        with self.assertRaises(HTTPException) as raised:
            analyze(ReviewRequest(text=""), self.request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail, "No text to analyze")

    def test_whitespace_only_input_is_rejected_with_exact_message(self):
        with self.assertRaises(HTTPException) as raised:
            analyze(ReviewRequest(text="   \t \n   "), self.request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail, "No text to analyze")

    def test_input_with_no_letters_is_rejected_with_exact_message(self):
        with self.assertRaises(HTTPException) as raised:
            analyze(ReviewRequest(text="12345 67890 2026 #$%^&* !!! ???"), self.request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail, "No text to analyze")

    def test_unsupported_script_is_rejected_with_standardized_message(self):
        with self.assertRaises(HTTPException) as raised_ar:
            analyze(ReviewRequest(text="هذا المنتج ممتاز جدا وسأشتريه مرة أخرى للمطبخ"), self.request)
        self.assertEqual(raised_ar.exception.status_code, 422)
        self.assertEqual(raised_ar.exception.detail, "Skipped: unsupported script")

        with self.assertRaises(HTTPException) as raised_ru:
            analyze(ReviewRequest(text="Это отличный продукт для кухни и дома"), self.request)
        self.assertEqual(raised_ru.exception.status_code, 422)
        self.assertEqual(raised_ru.exception.detail, "Skipped: unsupported script")

    def test_exactly_30_percent_non_latin_letters_is_accepted(self):
        # 7 Latin letters ("A b c good") + 3 Arabic letters ("محب") = 10 letters total (30.0% non-Latin)
        # Word count is 5 words, which meets MIN_WORDS.
        text = "A b c good محب"
        response = analyze(ReviewRequest(text=text), self.request)
        self.assertIn(response.label, {"OR", "CG"})
        self.assertGreaterEqual(response.probability_cg, 0.0)

    def test_more_than_30_percent_non_latin_letters_is_rejected(self):
        # 6 Latin letters ("A b good") + 5 Arabic letters ("مرحبا") = 11 letters total (45.45% non-Latin > 30%)
        text = "A b good مرحبا اليوم"
        with self.assertRaises(HTTPException) as raised:
            analyze(ReviewRequest(text=text), self.request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertEqual(raised.exception.detail, "Skipped: unsupported script")

    def test_latin_letters_with_diacritics_are_accepted(self):
        # Diacritics (é, è, ï, ç) count as Latin letters, non-Latin ratio is 0.0 <= 0.30
        text = "Café résumé naïve façade décor are very useful features for this product."
        response = analyze(ReviewRequest(text=text), self.request)
        self.assertIn(response.label, {"OR", "CG"})

    def test_too_short_input_is_rejected(self):
        with self.assertRaises(HTTPException) as raised:
            analyze(ReviewRequest(text="Very good and useful."), self.request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertIn("at least 5", raised.exception.detail)

    def test_very_long_text_over_max_length_is_rejected(self):
        with self.assertRaises(HTTPException) as raised:
            analyze(ReviewRequest(text="great " * 301), self.request)
        self.assertEqual(raised.exception.status_code, 422)
        self.assertIn("no more than 300", raised.exception.detail)

    def test_non_string_payload_is_rejected_with_structured_error(self):
        with self.assertRaises(HTTPException) as raised_int:
            analyze({"text": 12345}, self.request)
        self.assertEqual(raised_int.exception.status_code, 422)
        self.assertEqual(raised_int.exception.detail, "Review text must be a string.")

        with self.assertRaises(HTTPException) as raised_list:
            analyze({"text": ["great", "product"]}, self.request)
        self.assertEqual(raised_list.exception.status_code, 422)
        self.assertEqual(raised_list.exception.detail, "Review text must be a string.")

        with self.assertRaises(HTTPException) as raised_none:
            analyze({"text": None}, self.request)
        self.assertEqual(raised_none.exception.status_code, 422)
        self.assertEqual(raised_none.exception.detail, "Review text must be a string.")

        from pydantic import ValidationError
        with self.assertRaises(ValidationError):
            ReviewRequest(text=12345)

    def test_batch_request_respects_max_batch_reviews_boundary(self):
        from pydantic import ValidationError
        valid_review = " ".join(["word"] * 299 + ["ending"])
        payload_at_limit = BatchRequest(reviews=[valid_review] * MAX_BATCH_REVIEWS)
        self.assertEqual(len(payload_at_limit.reviews), MAX_BATCH_REVIEWS)
        with self.assertRaises(ValidationError):
            BatchRequest(reviews=[valid_review] * (MAX_BATCH_REVIEWS + 1))

    def test_analyze_batch_endpoint_boundary_500_and_501(self):
        from pydantic import ValidationError

        valid_review = ("a" * 32 + " ") * 299 + "a" * 133
        self.assertEqual(len(valid_review), 10_000)
        self.assertEqual(valid_review.count(" ") + 1, 300)
        with self.assertRaises(ValidationError):
            BatchRequest(reviews=[valid_review] * (MAX_BATCH_REVIEWS + 1))

        class FastModel:
            named_steps = {"classifier": SimpleNamespace(classes_=["CG", "OR"])}

            def predict_proba(self, texts):
                return [[0.6, 0.4] for _ in texts]

        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
            model=FastModel(),
            model_info=self.info,
            model_hash=self.model_hash,
            band_info=self.band_info,
        )))
        response = analyze_batch(BatchRequest(reviews=[valid_review] * MAX_BATCH_REVIEWS), request)
        self.assertEqual(response.analyzed_reviews, MAX_BATCH_REVIEWS)
        counts = response.three_category_counts
        self.assertEqual(counts.lower + counts.borderline + counts.higher, MAX_BATCH_REVIEWS)

    def test_request_size_limit_rejects_oversized_body(self):
        self.assertFalse(RequestBodyLimitMiddleware.is_oversized(MAX_REQUEST_BYTES, MAX_REQUEST_BYTES))
        self.assertTrue(RequestBodyLimitMiddleware.is_oversized(MAX_REQUEST_BYTES + 1, MAX_REQUEST_BYTES))

    def test_batch_processing_preserves_skipped_rows_and_continues(self):
        payload = BatchRequest(reviews=[
            "This sturdy little kettle heats water quickly and feels well made.",
            "هذا المنتج ممتاز جدا وسأشتريه مرة أخرى للمطبخ المنزلي",
            "12345 67890 2026 #$%^&* !!! ???",
            "The package arrived on time and fits well with my gear accessories.",
        ])
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 4)
        self.assertEqual(response.analyzed_reviews, 2)
        self.assertEqual(response.skipped_reviews, 2)
        self.assertEqual(response.higher_likelihood_count + response.lower_likelihood_count, 2)

        # Row 0: valid
        self.assertEqual(response.reviews[0].status, "completed")
        self.assertIn(response.reviews[0].label, {"OR", "CG"})
        self.assertIsNone(response.reviews[0].skip_reason)

        # Row 1: unsupported script
        self.assertEqual(response.reviews[1].status, "skipped")
        self.assertIsNone(response.reviews[1].label)
        self.assertEqual(response.reviews[1].skip_reason, "Skipped: unsupported script")

        # Row 2: no letters
        self.assertEqual(response.reviews[2].status, "skipped")
        self.assertIsNone(response.reviews[2].label)
        self.assertEqual(response.reviews[2].skip_reason, "No text to analyze")

        # Row 3: valid
        self.assertEqual(response.reviews[3].status, "completed")
        self.assertIn(response.reviews[3].label, {"OR", "CG"})

    def test_routes_are_registered_with_expected_methods(self):
        routes = {route.path: route.methods for route in app.routes if hasattr(route, "methods")}
        self.assertIn("GET", routes["/health"])
        self.assertIn("POST", routes["/analyze"])
        self.assertIn("POST", routes["/analyze-batch"])

    def test_batch_processing_handles_review_with_html_tags(self):
        payload = BatchRequest(reviews=[
            "The product arrived on time <script>alert('xss')</script> and works well.",
        ])
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 1)
        self.assertEqual(response.analyzed_reviews, 1)
        self.assertEqual(response.reviews[0].status, "completed")
        self.assertEqual(response.reviews[0].text, "The product arrived on time <script>alert('xss')</script> and works well.")

    def test_non_latin_detection_excludes_digits_punctuation_emoji(self):
        # English text mixed with numbers, symbols, punctuation, and emoji should succeed
        text = "Great product! Model #12345 arrived at 100% capacity 👍😊 Excellent value."
        response = analyze(ReviewRequest(text=text), self.request)
        self.assertIn(response.label, {"OR", "CG"})

        # Cyrillic / Arabic / CJK text exceeding 30% of letters should be rejected with 422
        non_latin_text = "This product was хорошая вещь и работала отлично every day."
        with self.assertRaises(HTTPException) as ctx:
            analyze(ReviewRequest(text=non_latin_text), self.request)
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertIn("unsupported script", ctx.exception.detail)

    def test_non_latin_boundary_conditions_29_and_31_percent(self):
        # 71 Latin letters + 29 non-Latin letters = 29.0% non-Latin (must pass)
        latin_71 = "The package arrived exactly on time and the device functions very nicely"  # 60 letters
        extra_latin = "extra"  # + 5 letters -> 65
        more_latin = "words"  # + 5 letters -> 70
        one_more = "a"  # + 1 letter -> 71 Latin letters
        text_29 = f"{latin_71} {extra_latin} {more_latin} {one_more} " + ("م" * 29)
        resp_29 = analyze(ReviewRequest(text=text_29), self.request)
        self.assertIn(resp_29.label, {"OR", "CG"})

        # 69 Latin letters + 31 non-Latin letters = 31.0% non-Latin (must fail with unsupported script)
        text_31 = f"{latin_71} {extra_latin} {more_latin[:-1]} " + ("م" * 31)
        with self.assertRaises(HTTPException) as ctx:
            analyze(ReviewRequest(text=text_31), self.request)
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(ctx.exception.detail, "Skipped: unsupported script")

    def test_english_with_few_non_latin_words_passes(self):
        # English review containing a single non-Latin word (~11% non-Latin letters, well under 30%)
        text = "This toaster is ممتاز and works really well every morning."
        response = analyze(ReviewRequest(text=text), self.request)
        self.assertIn(response.label, {"OR", "CG"})
        self.assertIsInstance(response.probability_cg, float)

    def test_emoji_and_digits_only_gives_no_text_message(self):
        # Text with digits, symbols, and emoji but NO letters -> gives 'No text to analyze', NOT unsupported script
        text = "12345 67890 👍😊 #@! %&* 2026"
        with self.assertRaises(HTTPException) as ctx:
            analyze(ReviewRequest(text=text), self.request)
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertEqual(ctx.exception.detail, "No text to analyze")

    def test_batch_endpoint_handles_all_non_latin_scenarios_server_side(self):
        # Server-side validation across mixed batch
        latin_71 = "The package arrived exactly on time and the device functions very nicely extra words a"
        text_29 = f"{latin_71} " + ("م" * 29)
        text_31 = f"{latin_71[:-2]} " + ("م" * 31)
        payload = BatchRequest(reviews=[
            "This sturdy little kettle heats water quickly and feels well made.", # 0: valid
            text_29,                                                              # 1: 29% non-Latin -> valid
            text_31,                                                              # 2: 31% non-Latin -> skipped (unsupported script)
            "12345 67890 👍😊 #@! %&* 2026",                                      # 3: digits/emoji only -> skipped (No text to analyze)
            "هذا تقييم رائع جدا للمنتج وتجربة ممتازة ومفيدة للغاية",             # 4: Arabic only -> skipped (unsupported script)
            "This toaster is ممتاز and works really well every morning.",         # 5: few non-Latin words -> valid
        ])
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 6)
        self.assertEqual(response.analyzed_reviews, 3)
        self.assertEqual(response.skipped_reviews, 3)

        self.assertEqual(response.reviews[0].status, "completed")
        self.assertEqual(response.reviews[1].status, "completed")
        self.assertEqual(response.reviews[2].status, "skipped")
        self.assertEqual(response.reviews[2].skip_reason, "Skipped: unsupported script")
        self.assertEqual(response.reviews[3].status, "skipped")
        self.assertEqual(response.reviews[3].skip_reason, "No text to analyze")
        self.assertEqual(response.reviews[4].status, "skipped")
        self.assertEqual(response.reviews[4].skip_reason, "Skipped: unsupported script")
        self.assertEqual(response.reviews[5].status, "completed")

    def test_scoring_output_is_identical_to_frozen_baseline(self):
        # Reference values generated from frozen B1 v8 model
        expected_references = {
            "This sturdy little kettle heats water quickly and feels well made.": {
                "label": "CG",
                "probability_cg": 0.9436096752454461,
                "probability": 0.9436096752454461,
                "threshold": 0.49,
                "classification": "higher",
            },
            "This is a great product for the money and I would recommend it to anyone.": {
                "label": "CG",
                "probability_cg": 0.9212251123676619,
                "probability": 0.9212251123676619,
                "threshold": 0.49,
                "classification": "higher",
            },
        }

        for text, expected in expected_references.items():
            response = analyze(ReviewRequest(text=text), self.request)
            self.assertEqual(response.label, expected["label"])
            self.assertEqual(response.probability_cg, expected["probability_cg"])
            self.assertEqual(response.probability, expected["probability"])
            self.assertEqual(response.threshold, expected["threshold"])
            self.assertEqual(response.classification, expected["classification"])

    def test_model_hash_mismatch_prevents_loading(self):
        with tempfile.TemporaryDirectory() as tmp:
            model_path = Path(tmp) / "model.joblib"
            info_path = Path(tmp) / "final_model.json"
            model_path.write_bytes(b"not the frozen model")
            info_path.write_text(json.dumps({"model_sha256": "0" * 64}), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "SHA-256"):
                load_model_bundle(model_path, info_path)

    # --- PHASE C2: BEHAVIORAL SIGNALS BACKEND WIRING TESTS ---

    def test_batch_signals_backward_compatibility_no_extra_fields(self):
        payload = BatchRequest(reviews=[
            "This sturdy little kettle heats water quickly and feels well made.",
            "This is a great product for the money and I would recommend it to anyone.",
        ])
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 2)
        self.assertEqual(response.analyzed_reviews, 2)
        self.assertEqual(response.skipped_reviews, 0)
        self.assertIsNotNone(response.behavioral_signals)
        self.assertEqual(response.behavioral_signals["posting_bursts"]["status"], "hidden")
        self.assertEqual(response.behavioral_signals["repeated_reviewers"]["status"], "hidden")

    def test_batch_signals_full_request_all_three_signals(self):
        from datetime import date, timedelta
        base = date(2024, 1, 1)

        # Build a batch of 24 reviews:
        # - Reviews 0 & 1 are identical near-copies
        # - Reviews are spread over 40 days, with 12 reviews clustered on days 20-21 (posting burst)
        # - Reviewer 'reviewer_xyz_99' appears 4 times (repeated reviewer)
        templated = "Received this complimentary product in exchange for my truthful evaluation and unbiased feedback."
        background = [
            f"Review item number {i} provides reliable performance and durable construction for everyday use."
            for i in range(22)
        ]
        reviews = [templated, templated] + background

        dates = []
        for i in range(12):
            dates.append((base + timedelta(days=i * 3)).isoformat())
        # Burst of 12 reviews on day 20 and 21
        for _ in range(6):
            dates.append((base + timedelta(days=20)).isoformat())
        for _ in range(6):
            dates.append((base + timedelta(days=21)).isoformat())

        reviewers = [
            "reviewer_xyz_99", "reviewer_xyz_99", "reviewer_xyz_99", "reviewer_xyz_99",
            "Amazon Customer", "Anonymous", "user_alpha", "user_beta",
        ] + [f"distinct_user_{i}" for i in range(16)]

        row_nums = [200 + i for i in range(len(reviews))]

        payload = BatchRequest(
            reviews=reviews,
            dates=dates,
            reviewer_ids=reviewers,
            row_numbers=row_nums,
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 24)
        signals = response.behavioral_signals
        self.assertIsNotNone(signals)
        self.assertGreaterEqual(signals["signals_flagged_count"], 2)

        # Near copies
        self.assertEqual(signals["near_copies"]["status"], "flagged")
        found_templated_cluster = False
        for cl in signals["near_copies"]["clusters"]:
            if 200 in cl["row_numbers"] and 201 in cl["row_numbers"]:
                found_templated_cluster = True
                break
        self.assertTrue(found_templated_cluster, "Templated review pair [200, 201] not found in clusters")

        # Posting bursts
        self.assertEqual(signals["posting_bursts"]["status"], "flagged")

        # Repeated reviewers
        self.assertEqual(signals["repeated_reviewers"]["status"], "flagged")
        flagged_ids = [r["reviewer_id"] for r in signals["repeated_reviewers"]["repeated_reviewers"]]
        self.assertIn("reviewer_xyz_99", flagged_ids)

    def test_batch_signals_mismatched_lengths_gracefully_ignored(self):
        payload = BatchRequest(
            reviews=[
                "This sturdy little kettle heats water quickly and feels well made.",
                "This is a great product for the money and I would recommend it to anyone.",
                "Another great product with durable construction and fine quality finish.",
            ],
            dates=["2024-01-01"], # length 1 != 3
            reviewer_ids=["user1", "user2"], # length 2 != 3
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 3)
        signals = response.behavioral_signals
        self.assertEqual(signals["posting_bursts"]["status"], "ignored")
        self.assertIn("does not match", signals["posting_bursts"]["reason"])
        self.assertEqual(signals["repeated_reviewers"]["status"], "ignored")
        self.assertIn("does not match", signals["repeated_reviewers"]["reason"])

    def test_batch_signals_mismatched_row_numbers_gracefully_ignored(self):
        payload = BatchRequest(
            reviews=[
                "This sturdy little kettle heats water quickly and feels well made.",
                "This is a great product for the money and I would recommend it to anyone.",
                "Another great product with durable construction and fine quality finish.",
            ],
            row_numbers=[100, 101], # length 2 != 3
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 3)
        self.assertEqual(response.analyzed_reviews, 3)
        signals = response.behavioral_signals
        self.assertIsNotNone(signals)
        self.assertEqual(signals.get("row_mapping_status"), "ignored")
        self.assertIn("does not match", signals.get("row_mapping_reason", ""))

    def test_batch_signals_ambiguous_and_malformed_dates(self):
        payload = BatchRequest(
            reviews=["This product works fine and I like using it every day."] * 20,
            dates=["03/04/2024", "05/06/2024"] * 10,
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.behavioral_signals["posting_bursts"]["status"], "disabled")
        self.assertIn("Ambiguous date formats", response.behavioral_signals["posting_bursts"]["reason"])

    def test_batch_signals_placeholder_reviewer_ids_ignored(self):
        payload = BatchRequest(
            reviews=["This product works fine and I like using it every day."] * 10,
            reviewer_ids=["Amazon Customer", "Anonymous", "unknown", "n/a", "none"] * 2,
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.behavioral_signals["repeated_reviewers"]["status"], "hidden")

    def test_batch_signals_row_numbers_mapping_with_skipped_reviews(self):
        templated = "Received this complimentary product in exchange for my truthful evaluation and unbiased feedback."
        payload = BatchRequest(
            reviews=[
                templated,                                                    # 0: valid (row 101)
                "short",                                                      # 1: skipped (row 102)
                templated,                                                    # 2: valid (row 103)
                "Another distinct review discussing coffee machines and espresso quality.", # 3: valid (row 104)
                "مرحبا",                                                      # 4: skipped (row 105)
                "Yet another distinct review about stainless steel cookware items.",        # 5: valid (row 106)
                templated,                                                    # 6: valid (row 107)
                "Fine ceramic coffee mugs with comfortable wide handles for morning brew.", # 7: valid (row 108)
                "Durable outdoor camping tent with waterproof rainfly and aluminum stakes.",# 8: valid (row 109)
                "Comfortable running sneakers with breathable mesh upper and arch support.",# 9: valid (row 110)
                "Ergonomic wireless mouse with rechargeable battery and silent click buttons.",# 10: valid (row 111)
                "Stainless steel insulated water bottle maintains cold drinks all day.",      # 11: valid (row 112)
                "Compact folding umbrella opens smoothly and resists heavy downtown winds.",  # 12: valid (row 113)
            ],
            row_numbers=[101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113],
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 13)
        self.assertEqual(response.skipped_reviews, 2)
        signals = response.behavioral_signals
        self.assertEqual(signals["near_copies"]["status"], "flagged")
        cluster_rows = signals["near_copies"]["clusters"][0]["row_numbers"]
        # Must map to the valid completed rows: 101, 103, 107 (never skipped rows 102 or 105)
        self.assertEqual(cluster_rows, [101, 103, 107])

    def test_batch_signals_exception_inside_signals_isolated(self):
        from unittest.mock import patch
        payload = BatchRequest(reviews=[
            "This sturdy little kettle heats water quickly and feels well made.",
            "This is a great product for the money and I would recommend it to anyone.",
        ])
        with patch("src.app.analyze_signals", side_effect=RuntimeError("Simulated engine failure")):
            response = analyze_batch(payload, self.request)
            # Model results are intact
            self.assertEqual(response.total_reviews, 2)
            self.assertEqual(response.analyzed_reviews, 2)
            # Signals failure was isolated
            self.assertEqual(response.behavioral_signals["status"], "unavailable")
            self.assertEqual(response.behavioral_signals["reason"], "Behavioral signals analysis temporarily unavailable.")

    def test_batch_signals_metadata_field_length_limit(self):
        from pydantic import ValidationError
        # > 100 chars in date or reviewer_id must be rejected with validation error
        with self.assertRaises(ValidationError):
            BatchRequest(
                reviews=["Valid review text that has enough words to be analyzed."],
                dates=["2024-01-01" + "x" * 95],
            )
        with self.assertRaises(ValidationError):
            BatchRequest(
                reviews=["Valid review text that has enough words to be analyzed."],
                reviewer_ids=["user_" + "x" * 96],
            )

    def test_batch_signals_privacy_nothing_written_to_disk(self):
        # Verify that running analyze_batch writes zero files to the repository
        files_before = {p: p.stat().st_mtime for p in Path(".").glob("**/*") if p.is_file() and not str(p).startswith(".git")}
        payload = BatchRequest(
            reviews=["Confidential review text that must never be written to persistent server storage."] * 10,
            dates=["2024-01-01"] * 10,
            reviewer_ids=["private_user_id"] * 10,
        )
        response = analyze_batch(payload, self.request)
        self.assertEqual(response.total_reviews, 10)
        files_after = {p: p.stat().st_mtime for p in Path(".").glob("**/*") if p.is_file() and not str(p).startswith(".git")}
        # Exactly identical files, no new files created or modified
        self.assertEqual(set(files_before.keys()), set(files_after.keys()))

    def test_html_routes_no_cache_header(self):
        from src.app import about, home

        for handler in (home, about):
            resp = handler()
            self.assertEqual(resp.headers.get("cache-control"), "no-cache")

    def test_static_assets_no_cache_and_etag_304(self):
        from unittest.mock import patch
        from src.app import NoCacheStaticFiles, STATIC_DIR

        async def _sync_run(fn, *args, **kwargs):
            return fn(*args, **kwargs)

        def _run_sync(coro):
            try:
                coro.send(None)
            except StopIteration as exc:
                return exc.value
            raise AssertionError("Coroutine unexpectedly suspended")

        static_handler = NoCacheStaticFiles(directory=STATIC_DIR)
        base_scope = {
            "type": "http",
            "method": "GET",
            "path": "/static/app.js",
            "headers": [],
        }
        with patch("anyio.to_thread.run_sync", side_effect=_sync_run):
            resp = _run_sync(static_handler.get_response("app.js", base_scope))
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.headers.get("cache-control"), "no-cache")
            etag = resp.headers.get("etag")
            self.assertTrue(etag, "StaticFiles must still emit an ETag header")

            cond_scope = {
                "type": "http",
                "method": "GET",
                "path": "/static/app.js",
                "headers": [(b"if-none-match", etag.encode("latin-1"))],
            }
            cond = _run_sync(static_handler.get_response("app.js", cond_scope))
            self.assertEqual(cond.status_code, 304)
            self.assertEqual(cond.headers.get("cache-control"), "no-cache")

    def test_favicon_route_and_files(self):
        from src.app import STATIC_DIR, favicon

        resp = favicon()
        self.assertEqual(Path(resp.path), STATIC_DIR / "icons" / "favicon.ico")
        self.assertEqual(resp.media_type, "image/x-icon")
        self.assertEqual(resp.headers.get("cache-control"), "no-cache")
        for name in (
            "icons/favicon.ico",
            "icons/favicon-48x48.png",
            "icons/favicon-96x96.png",
            "icons/favicon-192x192.png",
            "icons/apple-touch-icon.png",
            "icons/logo.svg",
            "site.webmanifest",
        ):
            asset = STATIC_DIR / name
            self.assertTrue(asset.is_file(), f"Missing {name}")
            self.assertGreater(asset.stat().st_size, 0, f"Empty {name}")

    def test_seo_site_name_and_favicon_metadata(self):
        from src.app import STATIC_DIR

        index_html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
        about_html = (STATIC_DIR / "about.html").read_text(encoding="utf-8")

        self.assertIn('"@type": "WebSite"', index_html)
        self.assertIn('"name": "Fahs Review"', index_html)
        for html in (index_html, about_html):
            self.assertIn('<meta name="robots" content="index, follow">', html)
            self.assertIn('<meta property="og:site_name" content="Fahs Review">', html)
            self.assertIn('<meta name="application-name" content="Fahs Review">', html)
            self.assertIn('<link rel="canonical"', html)
            self.assertIn('<link rel="icon" href="/favicon.ico" sizes="48x48">', html)
            self.assertIn('/static/icons/favicon-48x48.png', html)
            self.assertIn('/static/icons/favicon-96x96.png', html)
            self.assertIn('/static/icons/favicon-192x192.png', html)

    def test_seo_routes_support_get_and_head(self):
        from fastapi.testclient import TestClient
        from src.app import app

        with TestClient(app) as client:
            for path in ("/", "/about", "/favicon.ico", "/robots.txt", "/sitemap.xml"):
                get_resp = client.get(path)
                head_resp = client.head(path)
                self.assertEqual(get_resp.status_code, 200, f"GET {path} failed")
                self.assertEqual(head_resp.status_code, 200, f"HEAD {path} failed")

            sitemap_resp = client.get("/sitemap.xml")
            self.assertIn("application/xml", sitemap_resp.headers.get("content-type", ""))
            self.assertIn("<loc>https://reviewsignal-ai-fahsreview.hf.space/</loc>", sitemap_resp.text)
            self.assertIn("<loc>https://reviewsignal-ai-fahsreview.hf.space/about</loc>", sitemap_resp.text)

    def test_parse_cors_origins(self):
        from src.app import parse_cors_origins

        self.assertEqual(parse_cors_origins(None), [])
        self.assertEqual(parse_cors_origins(""), [])
        self.assertEqual(
            parse_cors_origins(" https://fahsreview.pages.dev/ , https://example.com "),
            ["https://fahsreview.pages.dev", "https://example.com"],
        )

    def test_build_pages_outputs_clean_bundle(self):
        import tempfile
        from pathlib import Path

        from scripts.build_pages import build_pages

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = build_pages(
                output_dir=Path(tmp) / "dist",
                site_url="https://fahsreview.pages.dev/",
                api_base_url="https://reviewsignal-ai-fahsreview.hf.space/",
            )
            index_html = (out_dir / "index.html").read_text(encoding="utf-8")
            about_html = (out_dir / "about.html").read_text(encoding="utf-8")
            robots = (out_dir / "robots.txt").read_text(encoding="utf-8")
            sitemap = (out_dir / "sitemap.xml").read_text(encoding="utf-8")
            headers = (out_dir / "_headers").read_text(encoding="utf-8")

            self.assertIn('<link rel="canonical" href="https://fahsreview.pages.dev/">', index_html)
            self.assertIn(
                '<meta name="api-base-url" content="https://reviewsignal-ai-fahsreview.hf.space">',
                index_html,
            )
            self.assertIn('<link rel="canonical" href="https://fahsreview.pages.dev/about">', about_html)
            self.assertIn("Sitemap: https://fahsreview.pages.dev/sitemap.xml", robots)
            self.assertIn("<loc>https://fahsreview.pages.dev/</loc>", sitemap)
            self.assertIn("<loc>https://fahsreview.pages.dev/about</loc>", sitemap)
            self.assertNotIn("rel=\"canonical\"", headers)
            self.assertTrue((out_dir / "favicon.ico").is_file())
            self.assertTrue((out_dir / "static" / "app.js").is_file())
            self.assertFalse((out_dir / "static" / "index.html").exists())
            self.assertFalse((out_dir / "static" / "about.html").exists())

    def test_redirect_to_site_url_mode(self):
        from unittest.mock import patch
        from fastapi.testclient import TestClient
        import src.app as app_mod

        with patch.object(app_mod, "REDIRECT_TO_SITE_URL", "https://fahsreview.pages.dev"):
            with TestClient(app_mod.app) as client:
                home_resp = client.get("/", follow_redirects=False)
                self.assertEqual(home_resp.status_code, 301)
                self.assertEqual(home_resp.headers["location"], "https://fahsreview.pages.dev/")
                self.assertEqual(home_resp.headers["x-robots-tag"], "noindex, nofollow")

                about_resp = client.get("/about", follow_redirects=False)
                self.assertEqual(about_resp.status_code, 301)
                self.assertEqual(about_resp.headers["location"], "https://fahsreview.pages.dev/about")

                sitemap_resp = client.get("/sitemap.xml", follow_redirects=False)
                self.assertEqual(sitemap_resp.status_code, 301)
                self.assertEqual(sitemap_resp.headers["location"], "https://fahsreview.pages.dev/sitemap.xml")

                robots_resp = client.get("/robots.txt")
                self.assertEqual(robots_resp.status_code, 200)
                self.assertIn("Disallow: /", robots_resp.text)
                self.assertEqual(robots_resp.headers["x-robots-tag"], "noindex, nofollow")

                # API endpoints must keep serving normally in redirect mode.
                config_resp = client.get("/config")
                self.assertEqual(config_resp.status_code, 200)

    def test_explain_features_omits_char_ngrams(self):
        response = analyze(
            ReviewRequest(
                text="Bought this kettle three weeks ago and it heats 2 cups quickly for the price."
            ),
            self.request,
        )
        all_terms = [
            sig.term
            for sig in (
                response.signals_or
                + response.common_signals_or
                + response.signals_cg
                + response.common_signals_cg
            )
        ]
        self.assertTrue(all(not term.startswith('chars "') for term in all_terms))


if __name__ == "__main__":
    unittest.main()
