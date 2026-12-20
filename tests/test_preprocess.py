import unittest

from src.preprocess import preprocess_text
from src.text_rules import MAX_WORDS, MIN_WORDS, count_words


class PreprocessingTests(unittest.TestCase):
    def test_shared_word_count_matches_whitespace_rule(self):
        self.assertEqual(count_words("  one\ttwo\nthree four five  "), MIN_WORDS)
        self.assertEqual(count_words(None), 0)
        self.assertEqual((MIN_WORDS, MAX_WORDS), (5, 300))

    def test_near_raw_only_lowercases(self):
        text = "GREAT Value! 2 URLs: https://example.com"
        self.assertEqual(preprocess_text(text, "near_raw"), text.lower())

    def test_clean_removes_urls_symbols_numbers_and_stopwords(self):
        result = preprocess_text(
            "The 2-in-1 camera is GREAT! Visit https://example.com now.", "clean"
        )
        self.assertEqual(result, "camera great visit")

    def test_clean_stem_applies_english_snowball_stemming(self):
        result = preprocess_text("The studies were running and cats played.", "clean_stem")
        self.assertEqual(result, "studi run cat play")

    def test_unknown_variant_fails_clearly(self):
        with self.assertRaisesRegex(ValueError, "Unknown preprocessing variant"):
            preprocess_text("text", "mystery")


if __name__ == "__main__":
    unittest.main()
