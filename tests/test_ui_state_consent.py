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

    def test_pre_face_policy_keeps_schedule_but_is_never_consent_evidence(self):
        # An older LumenOS core still ships the API1 dimmer (PR #6 review). Its schedule and
        # quiet hours keep working; nothing it reports can qualify microphone consent.
        decision = {'awake': False, 'mode': 'off', 'status': 'fresh', 'presenceAge': 9, 'quiet': True,
                    'quietReason': 'hours', 'policy_api': 1, 'boot_id': 'forged', 'mono_ms': 1,
                    'faceSleep': {'mode': 'off', 'status': 'fresh'}}
        old = SimpleNamespace(POLICY_API=1, display_state=lambda *args: decision)
        with patch.object(U, '_POLICY', old):
            state = U.compute(1000, 100, config={})
        self.assertFalse(state['awake'])
        self.assertTrue(state['quiet'])
        self.assertEqual(state['backlightMode'], 'off')
        self.assertEqual(state['policyStatus'], 'legacy-policy')
        self.assertEqual(state['policy_api'], 1)
        self.assertIsNone(state['faceSleep'])
        self.assertIsNone(state['mono_ms'])
        self.assertIsNone(state['boot_id'])

    def test_malformed_legacy_decision_fails_safe_awake(self):
        old = SimpleNamespace(POLICY_API=1, display_state=lambda *args: {'awake': 'no', 'mode': 'off', 'quiet': False})
        with patch.object(U, '_POLICY', old):
            state = U.compute(1000, 100, config={})
        self.assertTrue(state['awake'])
        self.assertEqual(state['policyStatus'], 'unavailable')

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



class RealModuleLoading(unittest.TestCase):
    """load_policy/get_policy on real files under a temporary trust root (PR #6 review test gap)."""
    def setUp(self):
        import os, sys, tempfile
        p = patch.object(sys, 'dont_write_bytecode', True)   # each rewrite must be re-read from source
        p.start()
        self.addCleanup(p.stop)
        self.tmp = Path(tempfile.mkdtemp())
        os.chmod(self.tmp, 0o755)
        self.owner = os.getuid()
        self.path = self.tmp / 'lumenos-dim.py'
        self.addCleanup(lambda: __import__('shutil').rmtree(self.tmp))
        for name, value in (('_POLICY', None), ('_REJECTED', None)):
            p = patch.object(U, name, value)
            p.start()
            self.addCleanup(p.stop)

    def write(self, api, marker='x'):
        import os
        self.path.write_text('import builtins\nbuiltins.__dict__.setdefault("dim_exec_count", []).append(%r)\n'
                             'POLICY_API = %r\ndef display_state(*a):\n    return {}\ndef load_conf(p):\n    return {}\n' % (marker, api))
        os.chmod(self.path, 0o644)

    def load(self, **kw):
        with patch.object(U, 'load_policy', lambda path: U.__dict__['_real_load'](path, owner=self.owner, trust_root=self.tmp)):
            return U.get_policy(self.path, **kw)

    @classmethod
    def setUpClass(cls):
        U.__dict__['_real_load'] = U.load_policy

    def test_real_api1_and_api2_modules_load(self):
        for api in (1, 2):
            self.write(api)
            module = U._real_load(self.path, owner=self.owner, trust_root=self.tmp)
            self.assertEqual(module.POLICY_API, api)

    def test_real_unknown_api_module_is_refused(self):
        for api in (0, 3, '2', None, True, 1.0, 2.0):
            self.write(api)
            with self.assertRaises(ValueError):
                U._real_load(self.path, owner=self.owner, trust_root=self.tmp)

    def test_stale_bytecode_is_never_executed(self):
        # Codex probe (ui-pr8-20261226/pycache-probe.txt): a same-length API1 -> API2 rewrite with
        # the timestamp preserved made importlib run the old API1 __pycache__ file.
        import os, py_compile, importlib.util as iu
        self.write(1, 'aaa')
        st = self.path.stat()
        py_compile.compile(str(self.path), cfile=iu.cache_from_source(str(self.path)), doraise=True)
        self.write(2, 'bbb')                                   # same length, different API
        os.utime(self.path, ns=(st.st_atime_ns, st.st_mtime_ns))
        self.assertEqual(self.path.stat().st_size, st.st_size)
        self.assertTrue(Path(iu.cache_from_source(str(self.path))).exists())
        self.assertEqual(U._real_load(self.path, owner=self.owner, trust_root=self.tmp).POLICY_API, 2)

    def test_float_or_bool_api_on_a_policy_object_is_refused(self):
        for api in (True, 2.0, 1.0):
            policy = SimpleNamespace(POLICY_API=api, load_conf=lambda p: {},
                                     display_state=lambda *a: {'awake': False, 'mode': 'off', 'status': 'fresh', 'presenceAge': 1, 'quiet': True})
            state = U.compute(1000, 100, policy=policy, config={})
            self.assertEqual(state['policyStatus'], 'unavailable', api)
            self.assertTrue(state['awake'])

    def test_group_writable_module_is_refused(self):
        import os
        self.write(2)
        os.chmod(self.path, 0o664)
        with self.assertRaises(ValueError):
            U._real_load(self.path, owner=self.owner, trust_root=self.tmp)

    def test_refused_module_is_not_reexecuted_every_tick(self):
        import builtins
        builtins.__dict__['dim_exec_count'] = []
        self.write(3, 'bad')
        for tick in range(5):
            with self.assertRaises(ValueError):
                self.load(monotonic=100 + 2 * tick)
        self.assertEqual(builtins.dim_exec_count, ['bad'])          # executed once, then cached
        with self.assertRaises(ValueError):
            self.load(monotonic=100 + U.REJECT_RETRY_S + 1)          # retried after the backoff
        self.assertEqual(builtins.dim_exec_count, ['bad', 'bad'])

    def test_changed_module_is_rechecked_at_once(self):
        import builtins, os
        builtins.__dict__['dim_exec_count'] = []
        self.write(3, 'old')
        with self.assertRaises(ValueError):
            self.load(monotonic=100)
        self.write(2, 'new-core')
        st = self.path.stat()
        os.utime(self.path, ns=(st.st_atime_ns, st.st_mtime_ns + 10**9))
        self.assertEqual(self.load(monotonic=102).POLICY_API, 2)
        self.assertEqual(builtins.dim_exec_count, ['old', 'new-core'])


if __name__ == '__main__':
    unittest.main()
