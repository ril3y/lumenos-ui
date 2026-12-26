"""Shipped UI policy bridge: API2 evidence, cached legacy policy and safe availability fallback."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('released_ui_state_consent', ROOT / 'lumenos-ui-state.py')
U = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(U)


class ConsentBridge(unittest.TestCase):
    def setUp(self):
        self.light = patch.object(U, 'read_json', return_value=None)
        self.light.start()
        self.addCleanup(self.light.stop)

    def test_face_aware_decision_carries_exact_kernel_evidence(self):
        frame = {'schema': 1, 'boot_id': '11111111-2222-4333-8444-555555555555',
                 'generation': 'a' * 32, 'seq': 7, 'mono_ms': 99000, 'valid_for_ms': 3000,
                 'active': True, 'asleep': True, 'page': 'home', 'why': 'sleep', 'wake': 'none', 'mode': 'off'}
        decision = {'awake': False, 'mode': 'off', 'status': 'fresh', 'presenceAge': 1,
                    'quiet': True, 'quietReason': 'face-sleep', 'boot_id': frame['boot_id'], 'mono_ms': 100000,
                    'faceSleep': {'mode': 'off', 'status': 'fresh', 'why': 'sleep', 'frame': frame}}
        policy = SimpleNamespace(POLICY_API=2, display_state=lambda *args: decision)
        state = U.compute(1000, 100, policy=policy, config={})
        self.assertEqual(state['policy_api'], 2)
        self.assertEqual(state['policyStatus'], 'shared-policy')
        self.assertFalse(state['awake'])
        self.assertEqual(state['mono_ms'], 100000)
        self.assertEqual(state['boot_id'], frame['boot_id'])
        self.assertEqual(state['faceSleep']['frame'], frame)

    def test_cached_pre_face_policy_cannot_report_shared_policy(self):
        old = SimpleNamespace(POLICY_API=1, display_state=lambda *args: self.fail('old module executed'))
        with patch.object(U, '_POLICY', old):
            state = U.compute(1000, 100, config={})
        self.assertTrue(state['awake'])
        self.assertEqual(state['policyStatus'], 'unavailable')
        self.assertIsNone(state['faceSleep'])
        self.assertIsNone(state['mono_ms'])
        self.assertIsNone(state['boot_id'])

    def test_unavailable_policy_keeps_pixels_awake_without_consent_evidence(self):
        with patch.object(U, 'get_policy', side_effect=PermissionError):
            state = U.compute(1000, 100)
        self.assertTrue(state['awake'])
        self.assertEqual(state['policyStatus'], 'unavailable')
        self.assertIsNone(state['faceSleep'])

    def test_live_compute_delegates_observation_clock_and_never_restamps_it(self):
        seen = []

        def observe(config, wall, mono):
            seen.append((wall, mono))
            return {'awake': True, 'mode': 'full', 'status': 'fresh', 'presenceAge': 0,
                    'quiet': False, 'boot_id': 'kernel-boot', 'mono_ms': 100150,
                    'faceSleep': {'status': 'fresh', 'mode': 'pass'}}

        policy = SimpleNamespace(POLICY_API=2, display_state=observe)
        with patch.object(U.time, 'time', return_value=1000), \
                patch.object(U.time, 'monotonic', return_value=100):
            state = U.compute(policy=policy, config={})
        self.assertEqual(seen, [(None, None)])
        self.assertEqual(state['mono_ms'], 100150)


if __name__ == '__main__':
    unittest.main()
