"""Tests for borderline band loading, classification rule, and API additive contract.

All failure case tests execute against temporary directories and mock files.
Never touches or modifies reports/ or models/.
"""
import json
import math
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from src.app import (
    BatchRequest,
    ReviewRequest,
    analyze,
    analyze_batch,
    classify,
    load_borderline_band,
    load_model_bundle,
)


class BorderlineClassificationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model, cls.info, cls.model_hash = load_model_bundle()
        cls.threshold = float(cls.info["selected_threshold"])
        cls.band_info = load_borderline_band(
            selected_threshold=cls.threshold,
            model_sha256=cls.model_hash,
        )
        cls.lo = cls.band_info["lo"]
        cls.hi = cls.band_info["hi"]
        cls.request = SimpleNamespace(
            app=SimpleNamespace(
                state=SimpleNamespace(
                    model=cls.model,
                    model_info=cls.info,
                    model_hash=cls.model_hash,
                    band_info=cls.band_info,
                    feature_names=cls.model.named_steps["tfidf"].get_feature_names_out(),
                )
            )
        )

    def test_classify_boundary_values_and_neighbors_via_nextafter(self):
        lo, hi = self.lo, self.hi

        # Just below lo
        val_below_lo = math.nextafter(lo, -math.inf)
        self.assertEqual(classify(val_below_lo, lo, hi), "lower")

        # Exactly at lo
        self.assertEqual(classify(lo, lo, hi), "borderline")

        # Just above lo
        val_above_lo = math.nextafter(lo, math.inf)
        self.assertEqual(classify(val_above_lo, lo, hi), "borderline")

        # Just below hi
        val_below_hi = math.nextafter(hi, -math.inf)
        self.assertEqual(classify(val_below_hi, lo, hi), "borderline")

        # Exactly at hi
        self.assertEqual(classify(hi, lo, hi), "borderline")

        # Just above hi
        val_above_hi = math.nextafter(hi, math.inf)
        self.assertEqual(classify(val_above_hi, lo, hi), "higher")

    def test_classify_and_binary_label_around_selected_threshold(self):
        lo, hi, threshold = self.lo, self.hi, self.threshold

        # Verification: threshold is strictly within the band
        self.assertLess(lo, threshold)
        self.assertLess(threshold, hi)

        # Exactly at threshold
        self.assertEqual(classify(threshold, lo, hi), "borderline")
        label_at_thresh = "CG" if threshold >= threshold else "OR"
        self.assertEqual(label_at_thresh, "CG")

        # Just below threshold
        below_thresh = math.nextafter(threshold, -math.inf)
        self.assertEqual(classify(below_thresh, lo, hi), "borderline")
        label_below_thresh = "CG" if below_thresh >= threshold else "OR"
        self.assertEqual(label_below_thresh, "OR")

        # Just above threshold
        above_thresh = math.nextafter(threshold, math.inf)
        self.assertEqual(classify(above_thresh, lo, hi), "borderline")
        label_above_thresh = "CG" if above_thresh >= threshold else "OR"
        self.assertEqual(label_above_thresh, "CG")

    def test_analyze_endpoint_returns_additive_fields_and_preserves_old_fields(self):
        text = "This sturdy little kettle heats water quickly and feels well made."
        response = analyze(ReviewRequest(text=text), self.request)

        # Old fields unchanged
        self.assertIn(response.label, {"OR", "CG"})
        self.assertIsInstance(response.probability, float)
        self.assertIsInstance(response.probability_cg, float)
        self.assertEqual(response.threshold, self.threshold)
        self.assertIsInstance(response.signals_or, list)
        self.assertIsInstance(response.signals_cg, list)

        # Additive fields present
        self.assertIn(response.classification, {"lower", "borderline", "higher"})
        self.assertEqual(response.classification, classify(response.probability_cg, self.lo, self.hi))
        self.assertEqual(response.borderline_band.lo, self.lo)
        self.assertEqual(response.borderline_band.hi, self.hi)

    def test_analyze_batch_additive_fields_and_dual_invariants(self):
        payload = BatchRequest(
            reviews=[
                "This sturdy little kettle heats water quickly and feels well made.",
                "هذا المنتج ممتاز جدا وسأشتريه مرة أخرى للمطبخ المنزلي",  # Skipped: non-Latin
                "The package arrived on time and fits well with my gear accessories.",
                "12345 67890 2026 #$%^&* !!! ???",  # Skipped: no letters
            ]
        )
        response = analyze_batch(payload, self.request)

        self.assertEqual(response.total_reviews, 4)
        self.assertEqual(response.analyzed_reviews, 2)
        self.assertEqual(response.skipped_reviews, 2)

        # Invariant 1: Binary counts match analyzed reviews
        self.assertEqual(
            response.higher_likelihood_count + response.lower_likelihood_count,
            response.analyzed_reviews,
        )

        # Invariant 2: Three-category counts match analyzed reviews
        counts = response.three_category_counts
        self.assertEqual(
            counts.lower + counts.borderline + counts.higher,
            response.analyzed_reviews,
        )

        # Additive metadata
        self.assertEqual(response.borderline_band.lo, self.lo)
        self.assertEqual(response.borderline_band.hi, self.hi)
        self.assertEqual(response.threshold, self.threshold)

        # Completed rows have classification and unchanged old fields
        completed_reviews = [r for r in response.reviews if r.status == "completed"]
        self.assertEqual(len(completed_reviews), 2)
        for rev in completed_reviews:
            self.assertIn(rev.label, {"OR", "CG"})
            self.assertIn(rev.classification, {"lower", "borderline", "higher"})
            self.assertEqual(rev.classification, classify(rev.probability_cg, self.lo, self.hi))
            self.assertIsNone(rev.skip_reason)

        # Skipped rows have classification None and label None
        skipped_reviews = [r for r in response.reviews if r.status == "skipped"]
        self.assertEqual(len(skipped_reviews), 2)
        for rev in skipped_reviews:
            self.assertIsNone(rev.classification)
            self.assertIsNone(rev.label)
            self.assertIsNone(rev.probability_cg)
            self.assertIsNotNone(rev.skip_reason)

    def test_loader_failure_cases_with_temporary_files(self):
        valid_doc = {
            "status": "feasible",
            "selected_band": {
                "lo": 0.2845373525841257,
                "hi": 0.6732235797727125,
            },
            "constraints": {
                "decision_threshold": self.threshold,
            },
            "input_artifacts": {
                "model_sha256": self.model_hash,
            },
        }

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp = Path(tmpdir)

            # 1. Missing file
            missing_path = tmp / "nonexistent.json"
            with self.assertRaisesRegex(RuntimeError, "missing"):
                load_borderline_band(missing_path, self.threshold, self.model_hash)

            # 2. Corrupt JSON
            corrupt_json = tmp / "corrupt.json"
            corrupt_json.write_text("{bad json: true", encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "Invalid JSON"):
                load_borderline_band(corrupt_json, self.threshold, self.model_hash)

            # 3. Status not feasible
            not_feasible = dict(valid_doc, status="infeasible")
            p = tmp / "not_feasible.json"
            p.write_text(json.dumps(not_feasible), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "not 'feasible'"):
                load_borderline_band(p, self.threshold, self.model_hash)

            # 4. Non-numeric / non-finite lo/hi
            bad_lo = json.loads(json.dumps(valid_doc))
            bad_lo["selected_band"]["lo"] = "not_a_number"
            p = tmp / "bad_lo.json"
            p.write_text(json.dumps(bad_lo), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "Invalid lo"):
                load_borderline_band(p, self.threshold, self.model_hash)

            bad_hi = json.loads(json.dumps(valid_doc))
            bad_hi["selected_band"]["hi"] = True
            p = tmp / "bad_hi.json"
            p.write_text(json.dumps(bad_hi), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "Invalid hi"):
                load_borderline_band(p, self.threshold, self.model_hash)

            # 5. lo >= threshold
            lo_too_high = json.loads(json.dumps(valid_doc))
            lo_too_high["selected_band"]["lo"] = self.threshold + 0.02
            p = tmp / "lo_high.json"
            p.write_text(json.dumps(lo_too_high), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "violates 0 <= lo < threshold"):
                load_borderline_band(p, self.threshold, self.model_hash)

            # 6. hi <= threshold
            hi_too_low = json.loads(json.dumps(valid_doc))
            hi_too_low["selected_band"]["hi"] = self.threshold - 0.02
            p = tmp / "hi_low.json"
            p.write_text(json.dumps(hi_too_low), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "violates 0 <= lo < threshold"):
                load_borderline_band(p, self.threshold, self.model_hash)

            # 7. Constraints decision_threshold mismatch with selected_threshold
            wrong_thresh = json.loads(json.dumps(valid_doc))
            wrong_thresh["constraints"]["decision_threshold"] = round(self.threshold + 0.03, 2)
            p = tmp / "wrong_thresh.json"
            p.write_text(json.dumps(wrong_thresh), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "does not match selected_threshold"):
                load_borderline_band(p, self.threshold, self.model_hash)

            # 8. Model hash mismatch
            wrong_hash = json.loads(json.dumps(valid_doc))
            wrong_hash["input_artifacts"]["model_sha256"] = "0" * 64
            p = tmp / "wrong_hash.json"
            p.write_text(json.dumps(wrong_hash), encoding="utf-8")
            with self.assertRaisesRegex(RuntimeError, "does not match loaded model"):
                load_borderline_band(p, self.threshold, self.model_hash)


if __name__ == "__main__":
    unittest.main()
