import unittest
from mean import mean_seconds


class ReaderTest(unittest.TestCase):
    def test_rolling(self):
        self.assertEqual(mean_seconds([{"seconds": v} for v in ("0", "", "18")]), 9)

    def test_flat(self):
        self.assertIsNone(mean_seconds([{"seconds": ""}]))
