"""Unit tests for lumenos-conditions.py retry timing (python3 -m unittest discover -s tests -p 'test_*.py')."""
import importlib.util
import json
import os
import pathlib
import tempfile
import unittest
from unittest import mock

SRC = pathlib.Path(__file__).resolve().parent.parent / "lumenos-conditions.py"
spec = importlib.util.spec_from_file_location("lumenos_conditions", SRC)
cond = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cond)

NOW = 1798243200.0  # 2026-12-26, a set clock
CFG = {"TIDE_STATION": "0000000"}
CFG_NO_TIDE = {"TIDE_STATION": ""}
FULL = {"ok": True, "weather": {}, "tide": {}}


class NextDelayTests(unittest.TestCase):
    def test_complete_result_waits_the_full_period(self):
        self.assertEqual(cond.next_delay(FULL, CFG, NOW, 600, 0), 600)

    def test_failed_fetch_retries_soon_and_backs_off(self):
        rec = {"ok": False}
        self.assertEqual([cond.next_delay(rec, CFG, NOW, 600, n) for n in range(7)],
                         [15, 30, 60, 120, 240, 240, 240])

    def test_retry_never_later_than_period(self):
        self.assertEqual(cond.next_delay({"ok": False}, CFG, NOW, 20, 4), 20)

    def test_missing_tide_is_retried_when_a_station_is_configured(self):
        self.assertEqual(cond.next_delay({"ok": True, "weather": {}}, CFG, NOW, 600, 0), 15)

    def test_no_station_configured_means_weather_alone_is_complete(self):
        self.assertEqual(cond.next_delay({"ok": True, "weather": {}}, CFG_NO_TIDE, NOW, 600, 0), 600)

    def test_unset_clock_is_retried_even_when_data_arrived(self):
        self.assertEqual(cond.next_delay(FULL, CFG, 1_000.0, 600, 0), 15)


class MainLoopTests(unittest.TestCase):
    def run_loop(self, results, clock):
        """Run main() over fetch outcomes; returns the sleeps it asked for and the records written."""
        sleeps, written = [], []
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "conditions.json")
            fetches = iter(results)

            def weather(cfg):
                ok = next(fetches)
                if not ok:
                    raise OSError("dns not ready")
                return {"temp": "70°"}

            def sleep(s):
                written.append(json.loads(pathlib.Path(out).read_text()))
                sleeps.append(s)
                if len(sleeps) == len(results):
                    raise SystemExit

            env = {"CONDITIONS_OUT": out, "LOCATION_CONF": os.path.join(d, "none"), "TIDE_STATION": "", "COND_PERIOD": "600"}
            with mock.patch.dict(os.environ, env), mock.patch.object(cond, "CONF", env["LOCATION_CONF"]), \
                 mock.patch.object(cond, "fetch_weather", weather), \
                 mock.patch.object(cond.time, "time", side_effect=clock), \
                 mock.patch.object(cond.time, "sleep", sleep), mock.patch.object(cond.sys, "argv", ["x"]):
                with self.assertRaises(SystemExit):
                    cond.main()
        return sleeps, written

    def test_boot_before_network_recovers_in_seconds_not_minutes(self):
        sleeps, written = self.run_loop([False, False, True, True], iter([NOW] * 10))
        self.assertEqual(sleeps, [15, 30, 600, 600])
        self.assertEqual([w["ok"] for w in written], [False, False, True, True])

    def test_record_is_stamped_after_the_fetch(self):
        # The clock was set while the first fetch ran: the stamp must use the set clock.
        sleeps, written = self.run_loop([True], iter([NOW, NOW]))
        self.assertEqual(written[0]["ts"], round(NOW, 2))


if __name__ == "__main__":
    unittest.main()
