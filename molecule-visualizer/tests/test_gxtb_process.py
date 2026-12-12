"""Exercise g-xTB process control without requiring a native binary."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from test_engine import b, WATER


class GXTBProcess(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)

    def run_child(self, source, timeout=10):
        return b.run_gxtb_process([sys.executable, '-I', '-c', source], self.work, timeout)

    def test_exit_code_and_combined_output(self):
        code, output = self.run_child(
            "import sys; print('out', flush=True); print('err', file=sys.stderr); sys.exit(13)")
        self.assertEqual(code, 13)
        self.assertEqual(output.splitlines(), ['out', 'err'])

    def test_pidfd_unavailable_falls_back_without_relaunching(self):
        with patch.object(os, 'pidfd_open', create=True, side_effect=PermissionError) as pidfd:
            code, output = self.run_child(
                "from pathlib import Path; Path('once').touch(exist_ok=False); print('done')")
        pidfd.assert_called_once()
        self.assertEqual((code, output.strip()), (0, 'done'))

    def test_timeout_kills_and_reaps_before_returning(self):
        start = subprocess.Popen
        children = []

        def record(*args, **kwargs):
            children.append(start(*args, **kwargs))
            return children[-1]

        with patch.object(subprocess, 'Popen', side_effect=record):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.run_child('import time; time.sleep(15)', timeout=.05)
        self.assertEqual(len(children), 1)
        self.assertIsNotNone(children[0].returncode)
        self.assertNotEqual(children[0].returncode, 0)

    def test_binary_tail_is_bounded_and_preserves_scf_diagnostic(self):
        code, output = self.run_child(
            "import sys; sys.stdout.buffer.write(b'x'*2000000 + b'\\xffSCF not converged')")
        self.assertEqual(code, 0)
        self.assertEqual(len(output), 16000)
        self.assertTrue(output.endswith('\ufffdSCF not converged'))
        engine = b.GXTBEngine(b.validate(WATER, 'gxtb'),
                              {'binary': 'unused', 'evaluationTimeout': 10}, self.work)
        with patch.object(b, 'run_gxtb_process', return_value=(code, output)):
            with self.assertRaisesRegex(b.SCFConvergenceError, 'SCF not converged'):
                engine(0, WATER['images'][0])
        self.assertEqual(list(self.work.glob('image-*')), [])


if __name__ == '__main__':
    unittest.main()
