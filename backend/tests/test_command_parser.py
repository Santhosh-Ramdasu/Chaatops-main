import sys
from pathlib import Path
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.command_parser import process_message


class CommandParserTests(unittest.TestCase):
    def test_images_command_is_supported(self):
        result = process_message("/images")
        self.assertTrue(result["success"])
        self.assertEqual(result["command"], "/images")

    def test_stats_command_is_supported(self):
        result = process_message("/stats")
        self.assertTrue(result["success"])
        self.assertEqual(result["command"], "/stats")

    def test_compose_command_is_supported(self):
        result = process_message("/compose up")
        self.assertTrue(result["success"])
        self.assertEqual(result["command"], "/compose up")


if __name__ == "__main__":
    unittest.main()
