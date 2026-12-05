"""python3 -m unittest discover -s sidecar  (no WhisperX needed)"""
import unittest

from transcribe import FILLER_PROMPTS, to_words


def aligned(text, words):
    return {"segments": [{"text": text, "start": 0.0, "end": 10.0,
                          "words": [{"word": w, "start": i * 0.1, "end": i * 0.1 + 0.05, "score": 0.9} for i, w in enumerate(words)]}]}


class ToWords(unittest.TestCase):
    def test_marks_the_spaces_whisperx_drops_in_japanese(self):
        out = to_words(aligned("VS Codeを開く", list("VSCodeを開く")), "ja")
        self.assertEqual([w["text"] for w in out if w.get("spaced")], ["C"])

    def test_english_output_is_unchanged(self):
        out = to_words(aligned("Hi there.", ["Hi", "there."]))
        self.assertEqual(out, [
            {"id": "w0", "text": "Hi", "startUs": 0, "endUs": 50000, "seg": 0, "conf": 0.9},
            {"id": "w1", "text": "there.", "startUs": 100000, "endUs": 150000, "seg": 0, "conf": 0.9},
        ])

    def test_japanese_is_primed_with_japanese_fillers(self):
        self.assertIn("えー", FILLER_PROMPTS["ja"])


if __name__ == "__main__":
    unittest.main()
