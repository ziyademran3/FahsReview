"""Tests for reports/validation_metrics.json and its parity with static/about.html."""
from __future__ import annotations

import hashlib
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPORT_JSON_PATH = ROOT / "reports" / "validation_metrics.json"
FINAL_MODEL_PATH = ROOT / "reports" / "final_model.json"
BORDERLINE_PATH = ROOT / "reports" / "borderline_selection.json"
VALIDATION_CSV_PATH = ROOT / "data" / "v8" / "validation_final.csv"
SCRIPT_PATH = ROOT / "scripts" / "make_validation_report.py"
ABOUT_HTML_PATH = ROOT / "static" / "about.html"


def _fmt_pct(val: float) -> str:
    return f"{val * 100:.1f}%"


def _fmt_auc(val: float) -> str:
    return f"{val:.4f}"


class ValidationReportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = json.loads(REPORT_JSON_PATH.read_text(encoding="utf-8"))
        cls.final_model = json.loads(FINAL_MODEL_PATH.read_text(encoding="utf-8"))
        cls.borderline = json.loads(BORDERLINE_PATH.read_text(encoding="utf-8"))
        cls.about_html = ABOUT_HTML_PATH.read_text(encoding="utf-8")

    def test_metadata_is_deterministic_and_matches_frozen_artifacts(self):
        meta = self.report["metadata"]
        for forbidden_key in ("date", "git_commit", "working_tree"):
            self.assertNotIn(forbidden_key, meta)

        self.assertEqual(meta["model_sha256"], self.final_model["model_sha256"])
        self.assertEqual(meta["threshold"], float(self.final_model["selected_threshold"]))
        self.assertEqual(meta["borderline_band"]["lo"], float(self.borderline["selected_band"]["lo"]))
        self.assertEqual(meta["borderline_band"]["hi"], float(self.borderline["selected_band"]["hi"]))
        self.assertEqual(meta["row_count"], 8000)
        self.assertEqual(meta["skipped_count"], 0)
        self.assertEqual(meta["seed"], 42)
        self.assertEqual(meta["bootstrap_resamples"], 10000)

    @unittest.skipUnless(
        VALIDATION_CSV_PATH.exists(),
        "data/v8/validation_final.csv not present locally (datasets are not distributed in this repository)",
    )
    def test_validation_csv_sha256_matches_report(self):
        meta = self.report["metadata"]
        actual_val_sha = hashlib.sha256(VALIDATION_CSV_PATH.read_bytes()).hexdigest()
        self.assertEqual(meta["validation_sha256"], actual_val_sha)

    def test_script_never_references_held_out_test_split(self):
        script_src = SCRIPT_PATH.read_text(encoding="utf-8")
        self.assertNotIn("test_final", script_src)

    def test_counts_sum_to_validation_total(self):
        n = self.report["metadata"]["row_count"]
        cm = self.report["overall"]["confusion_matrix"]
        self.assertEqual(cm["tn"] + cm["fp"] + cm["fn"] + cm["tp"], n)

        bands = self.report["three_band"]["bands"]
        self.assertEqual(sum(b["n"] for b in bands.values()), n)
        self.assertEqual(sum(b["or_count"] for b in bands.values()), 4000)
        self.assertEqual(sum(b["cg_count"] for b in bands.values()), 4000)
        self.assertTrue(self.report["three_band"]["crosscheck"]["matches_reference"])

        self.assertEqual(sum(b["n"] for b in self.report["calibration"]["bins"]), n)
        self.assertEqual(sum(b["n"] for b in self.report["by_length_words"].values()), n)
        self.assertEqual(sum(g["n"] for g in self.report["by_source_group"].values()), n)
        self.assertEqual(sum(s["n"] for s in self.report["by_source"].values()), n)
        self.assertEqual(sum(r["n"] for r in self.report["recall_by_cg_source_group"].values()), 4000)
        self.assertEqual(
            set(self.report["recall_by_cg_source_group"].keys()),
            {"gemini", "chatgpt", "claude", "Flowerly", "particle-1", "gemma", "ai_synthetic", "legacy_kaggle"},
        )

    def test_all_metrics_and_cis_in_unit_interval(self):
        ov = self.report["overall"]
        for key in ("accuracy", "precision_cg", "recall_cg", "fpr_or", "f1_cg", "roc_auc"):
            stat = ov[key]
            for field in ("rate", "ci_low", "ci_high"):
                self.assertGreaterEqual(stat[field], 0.0, f"{key}.{field}")
                self.assertLessEqual(stat[field], 1.0, f"{key}.{field}")
            self.assertLessEqual(stat["ci_low"], stat["rate"], key)
            self.assertLessEqual(stat["rate"], stat["ci_high"], key)

        for section in ("by_source_group", "by_source", "by_length_words"):
            for name, entry in self.report[section].items():
                for metric in ("recall_cg", "fpr_or"):
                    stat = entry[metric]
                    if stat is None:
                        continue
                    self.assertGreaterEqual(stat["ci_low"], 0.0, f"{section}.{name}.{metric}")
                    self.assertLessEqual(stat["ci_high"], 1.0, f"{section}.{name}.{metric}")
                    self.assertLessEqual(stat["ci_low"], stat["rate"])
                    self.assertLessEqual(stat["rate"], stat["ci_high"])

        cal = self.report["calibration"]
        self.assertGreaterEqual(cal["brier_score"], 0.0)
        self.assertLessEqual(cal["brier_score"], 1.0)
        self.assertGreaterEqual(cal["ece_10bin"], 0.0)
        self.assertLessEqual(cal["ece_10bin"], 1.0)

    def test_about_html_matches_validation_report_exactly(self):
        ov = self.report["overall"]
        acc = ov["accuracy"]
        auc = ov["roc_auc"]
        rec = ov["recall_cg"]
        fpr = ov["fpr_or"]

        expected_val_row = (
            f"{_fmt_pct(acc['rate'])} [{_fmt_pct(acc['ci_low'])}–{_fmt_pct(acc['ci_high'])}] accuracy · "
            f"{_fmt_auc(auc['rate'])} [{_fmt_auc(auc['ci_low'])}–{_fmt_auc(auc['ci_high'])}] ROC-AUC · "
            f"{_fmt_pct(rec['rate'])} [{_fmt_pct(rec['ci_low'])}–{_fmt_pct(rec['ci_high'])}] AI recall"
        )
        expected_fpr_row = (
            f"{_fmt_pct(fpr['rate'])} [{_fmt_pct(fpr['ci_low'])}–{_fmt_pct(fpr['ci_high'])}] "
            f"(real flagged as AI; threshold chosen on this set)"
        )

        val_match = re.search(
            r'<span>Validation set \(8,000, optimistic\)</span><span>([^<]+)</span>',
            self.about_html,
        )
        self.assertIsNotNone(val_match, "Validation row not found in static/about.html")
        self.assertEqual(val_match.group(1), expected_val_row)

        fpr_match = re.search(
            r'<span>False positive rate \(validation\)</span><span>([^<]+)</span>',
            self.about_html,
        )
        self.assertIsNotNone(fpr_match, "FPR row not found in static/about.html")
        self.assertEqual(fpr_match.group(1), expected_fpr_row)

        test_match = re.search(
            r'<span>Final test set \(2,000\)</span><span>([^<]+)</span>',
            self.about_html,
        )
        self.assertIsNotNone(test_match, "Final test set row not found in static/about.html")
        self.assertEqual(test_match.group(1), "Pending re-evaluation")

        self.assertNotIn("precision</span>", self.about_html.lower())

        # Verify Limitations bullet matches legacy_kaggle FPR and overall FPR from JSON
        lk_fpr = self.report["fpr_by_or_source_group"]["legacy_kaggle"]
        expected_lim_fragment = (
            f"<code>legacy_kaggle</code> subset had a higher false-positive rate "
            f"({_fmt_pct(lk_fpr['rate'])} [{_fmt_pct(lk_fpr['ci_low'])}–{_fmt_pct(lk_fpr['ci_high'])}], n={lk_fpr['n']:,}) "
            f"than the overall figure ({_fmt_pct(fpr['rate'])} [{_fmt_pct(fpr['ci_low'])}–{_fmt_pct(fpr['ci_high'])}])."
        )
        self.assertIn(expected_lim_fragment, self.about_html)


if __name__ == "__main__":
    unittest.main()
