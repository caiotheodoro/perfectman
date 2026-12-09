import os
import random
import sys
import unittest

sys.path.insert(0, os.path.dirname(__file__))
from order_rule import round_robin_mask, seeded_random_mask


class OrderRuleReferenceTest(unittest.TestCase):
    def test_round_robin_reference_order(self):
        self.assertEqual(
            round_robin_mask(2, 3),
            [[True, False], [False, True], [True, False]],
        )

    def test_seeded_random_reference_is_repeatable(self):
        first = seeded_random_mask(2, 3, random.Random(17).random)
        second = seeded_random_mask(2, 3, random.Random(17).random)
        self.assertEqual(first, second)
        self.assertTrue(all(sum(row) == 1 for row in first))


if __name__ == "__main__":
    unittest.main()
