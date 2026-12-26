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


class Clock:
    """One fake clock: wall time starts at `wall` (maybe unset), monotonic from 0; sleep and fetches advance both."""
    def __init__(self, wall):
        self.wall, self.mono = wall, 0.0
    def advance(self, s):
        self.wall += s; self.mono += s


class MainLoopTests(unittest.TestCase):
    def run_loop(self, weather_results, tide_results=None, wall=NOW, fetch_s=0.0, set_clock_during_first_fetch=None):
        """Run main() over fetch outcomes. Returns the sleeps, the records written and the fetch log."""
        sleeps, written, log = [], [], []
        self.fetched_at, self.written_at = {}, []
        clock = Clock(wall)
        station = "8725520" if tide_results is not None else ""
        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "conditions.json")
            weathers, tides = iter(weather_results), iter(tide_results or [])

            def fetcher(name, outcomes):
                def fetch(cfg):
                    log.append(name)
                    if set_clock_during_first_fetch and len(log) == 1:
                        clock.wall = set_clock_during_first_fetch
                    clock.advance(fetch_s)
                    if not next(outcomes):
                        raise OSError(name + " not ready")
                    self.fetched_at[(name, log.count(name))] = clock.mono
                    return {"name": name, "n": log.count(name)}
                return fetch

            def sleep(s):
                written.append(json.loads(pathlib.Path(out).read_text()))
                self.written_at.append(clock.mono)
                sleeps.append(s)
                clock.advance(s)
                if len(sleeps) == len(weather_results):
                    raise SystemExit

            env = {"CONDITIONS_OUT": out, "LOCATION_CONF": os.path.join(d, "none"), "TIDE_STATION": station, "COND_PERIOD": "600"}
            with mock.patch.dict(os.environ, env), mock.patch.object(cond, "CONF", env["LOCATION_CONF"]), \
                 mock.patch.object(cond, "fetch_weather", fetcher("weather", weathers)), \
                 mock.patch.object(cond, "fetch_tide", fetcher("tide", tides)), \
                 mock.patch.object(cond.time, "time", lambda: clock.wall), \
                 mock.patch.object(cond.time, "monotonic", lambda: clock.mono), \
                 mock.patch.object(cond.time, "sleep", sleep), mock.patch.object(cond.sys, "argv", ["x"]):
                with self.assertRaises(SystemExit):
                    cond.main()
        return sleeps, written, log

    def test_boot_before_network_recovers_in_seconds_not_minutes(self):
        sleeps, written, _ = self.run_loop([False, False, True, True])
        self.assertEqual(sleeps, [15, 30, 600, 600])
        self.assertEqual([w["ok"] for w in written], [False, False, True, True])

    def test_record_is_stamped_after_the_fetch(self):
        # Boot with an unset clock; NTP sets it while the first fetch runs. The stamp must use the set clock.
        sleeps, written, _ = self.run_loop([True], wall=1000.0, fetch_s=2.0, set_clock_during_first_fetch=NOW)
        self.assertEqual(written[0]["ts"], round(NOW + 2.0, 2))
        self.assertEqual(sleeps, [600])

    def test_missing_tide_retries_without_refetching_fresh_weather(self):
        # NOAA down for four tries: only the tide is retried; weather is fetched once and carried.
        sleeps, written, log = self.run_loop([True] * 6, [False, False, False, False, True, True])
        # Tide lands at t=225; weather falls due at t=600 (its real fetch + period), and the
        # 375 s-old tide is refreshed with it.
        self.assertEqual(sleeps, [15, 30, 60, 120, 375, 600])
        self.assertEqual(log[:6], ["weather", "tide", "tide", "tide", "tide", "tide"])
        self.assertTrue(all(w["weather"]["name"] == "weather" for w in written))
        self.assertNotIn("tide", written[0])
        self.assertEqual(written[4]["tide"]["name"], "tide")

    def test_after_a_late_tide_both_sources_refresh_together(self):
        # Tide arrived on a retry 105 s after the weather: the weather's own refresh at t=600
        # fetches both, so neither is ever older than one period and they stay in step.
        sleeps, written, log = self.run_loop([True] * 6, [False, False, False, True, True, True])
        self.assertEqual(sleeps, [15, 30, 60, 495, 600, 600])
        self.assertEqual(log[-4:], ["weather", "tide", "weather", "tide"])

    def test_stale_weather_is_refetched_while_tide_is_still_failing(self):
        # Tide never arrives: retries cap at 240 s, but weather is refreshed once it is a period old.
        sleeps, written, log = self.run_loop([True] * 8, [False] * 8)
        # t = 0, 15, 45, 105, 225, 465, 600 (the retry is cut short so weather is refreshed
        # exactly at its period), 840, 1080
        self.assertEqual(sleeps, [15, 30, 60, 120, 240, 135, 240, 240])
        self.assertEqual(log.count("weather"), 2)  # t=0 and t=600; retries never refetch it
        self.assertEqual(written[6]["weather"]["n"], 2)


    def test_weather_that_stops_refreshing_is_not_republished_as_current(self):
        # Codex P1 repro: weather [ok, fail, fail...] with no tide. The old value must not be
        # stamped fresh at t=600 and t=1200; it disappears and is retried soon.
        sleeps, written, log = self.run_loop([True, False, False, False, False])
        self.assertTrue(written[0]["ok"])
        self.assertEqual(written[0]["weather"]["n"], 1)
        for w in written[1:]:
            self.assertNotIn("weather", w)
            self.assertFalse(w["ok"])
        self.assertEqual(sleeps, [600, 15, 30, 60, 120])

    def test_tide_that_stops_refreshing_is_not_republished_as_current(self):
        sleeps, written, log = self.run_loop([True] * 5, [True, False, False, False, True])
        self.assertEqual(written[0]["tide"]["n"], 1)
        for w in written[1:4]:
            self.assertNotIn("tide", w)
            self.assertEqual(w["weather"]["name"], "weather")
        self.assertEqual(written[4]["tide"]["n"], 5)
        # weather keeps its own schedule: refreshed at t=600 only, not on the tide retries
        self.assertEqual(log.count("weather"), 2)
        self.assertEqual(sleeps, [600, 15, 30, 60, 495])

    def test_published_values_are_always_younger_than_a_period(self):
        # Mixed outcomes over a long run: every published value came from a fetch less than a
        # period before the record was written (fake clock), whatever the retries do.
        weather = [True, False, True, True, False, False, True, True, True, False, True, True]
        tide = [False, True, True, False, True, False, False, True, True, True, False, True]
        sleeps, written, log = self.run_loop(weather, tide, fetch_s=3.0)
        checked = 0
        for at, w in zip(self.written_at, written):
            for key in ("weather", "tide"):
                if key in w:
                    self.assertLess(at - self.fetched_at[(key, w[key]["n"])], 600)
                    checked += 1
        self.assertGreater(checked, 10)

if __name__ == "__main__":
    unittest.main()
