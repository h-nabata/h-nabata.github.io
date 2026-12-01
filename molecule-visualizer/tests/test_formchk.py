"""HTTP and process contracts for optional Gaussian checkpoint conversion."""
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

from test_engine import CONFIG, b


TOKEN = 'formchk-test-token'
ORIGIN = 'https://h-nabata.github.io'
ROUTE = '/api/orbitals/formchk'
CHK = b'test checkpoint\x00'
FCHK = ('Hydrogen test\n'
        'SP        RHF                    STO-3G\n'
        'Number of atoms                            I                1\n'
        'Atomic numbers                             I   N=           1\n'
        '           1\n'
        'Current cartesian coordinates              R   N=           3\n'
        ' 0.00000000E+00 0.00000000E+00 0.00000000E+00\n')


@contextmanager
def serve(binary=None):
    server = b.make_server(CONFIG, TOKEN, 0, [ORIGIN], formchk_binary=binary)
    thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        server.jobs.close()
        thread.join()


def request(port, body=CHK, *, method='POST', route=ROUTE, **options):
    fields = {'Authorization': 'Bearer ' + TOKEN, 'Origin': ORIGIN,
              'Content-Type': 'application/octet-stream'}
    fields.update(options)
    conn = HTTPConnection('127.0.0.1', port, timeout=8)
    try:
        conn.request(method, route, body=body, headers=fields)
        response = conn.getresponse()
        raw = response.read()
        return response.status, json.loads(raw) if raw else {}, dict(response.headers)
    finally:
        conn.close()


class FormchkEndpoint(unittest.TestCase):
    def test_conversion_is_disabled_by_default(self):
        with serve() as port:
            _, status, _ = request(port, None, method='GET', route='/api/info')
            self.assertIs(status['gaussianFormchk'], False)
            status, response, _ = request(port)
            self.assertEqual(status, 404)
            self.assertIn('--formchk-binary', response['error'])

    def test_authenticated_preflight_and_body_limits(self):
        # Read and CORS checks do not need to run the configured executable.
        with serve('/operator-configured/formchk') as port:
            code, metadata, headers = request(port, None, method='GET', route='/api/info')
            self.assertEqual(code, 200)
            self.assertIs(metadata['gaussianFormchk'], True)
            self.assertNotIn('/operator-configured', str(metadata))
            self.assertEqual(headers['Access-Control-Allow-Origin'], ORIGIN)

            code, _, headers = request(port, None, method='OPTIONS', **{
                'Access-Control-Request-Method':'POST',
                'Access-Control-Request-Headers':'authorization, content-type',
                'Access-Control-Request-Private-Network':'true'})
            self.assertEqual(code, 204)
            self.assertEqual(headers['Access-Control-Allow-Private-Network'], 'true')
            self.assertEqual(request(port, Authorization='Bearer invalid')[0], 401)
            self.assertEqual(request(port, Origin='https://restricted.example')[0], 403)
            self.assertEqual(request(port, Host='restricted.example')[0], 403)
            self.assertEqual(request(port, **{'Content-Type':'application/json'})[0], 415)
            self.assertEqual(request(port, **{'Content-Encoding':'gzip'})[0], 415)
            self.assertEqual(request(port, **{'Content-Length':str(b.MAX_FORMCHK_BYTES+1)})[0], 413)
            self.assertEqual(request(port, **{'Content-Length':'none'})[0], 400)
            self.assertEqual(request(port, b'')[0], 413)

    @unittest.skipUnless(os.name == 'posix', 'Executable fixtures use a Python shebang.')
    def test_converts_fixed_private_filenames_without_job_history(self):
        with tempfile.TemporaryDirectory() as folder:
            marker = Path(folder)/'observed-folder'
            script = self.make_executable(folder, f"""
assert sys.argv[1:] == ['structure.chk', 'structure.fchk']
assert Path('structure.chk').read_bytes() == {CHK!r}
assert Path(os.environ['GAUSS_SCRDIR']) == Path.cwd()
assert Path(os.environ['TMPDIR']) == Path.cwd()
Path({str(marker)!r}).write_text(str(Path.cwd()))
Path('structure.fchk').write_text({FCHK!r})
""")
            with serve(script) as port:
                code, result, headers = request(port)
                self.assertEqual(code, 200)
                self.assertEqual(result, {'text': FCHK})
                self.assertEqual(headers['Cache-Control'], 'no-store')
                self.assertEqual(request(port, None, method='GET', route='/api/jobs')[1]['jobs'], [])
                self.assertFalse(Path(marker.read_text()).exists())

    @unittest.skipUnless(os.name == 'posix', 'Executable fixtures use a Python shebang.')
    def test_malformed_failed_oversized_and_timed_out_conversions(self):
        cases = [
            ("Path('structure.fchk').write_text('not an fchk')", 400, '原子座標'),
            ("sys.stderr.write('private command output'); sys.exit(11)", 400, '変換できません'),
            ("Path('structure.fchk').write_bytes(b' ' * 4096)", 400, '50MiB'),
            ("time.sleep(4)", 504, '時間内'),
        ]
        for code, expected, message in cases:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as folder:
                script = self.make_executable(folder, code)
                with patch.object(b, 'MAX_FORMCHK_BYTES', 512), patch.object(b, 'FORMCHK_TIMEOUT', .6), serve(script) as port:
                    status, result, _ = request(port)
                    self.assertEqual(status, expected)
                    self.assertIn(message, result['error'])
                    self.assertNotIn('private command output', str(result))
                    self.assertNotIn(folder, str(result))

    @unittest.skipUnless(os.name == 'posix', 'Executable fixtures use a Python shebang.')
    def test_only_one_conversion_is_allowed_at_a_time(self):
        with tempfile.TemporaryDirectory() as folder:
            marker = Path(folder)/'running'
            unblock = Path(folder)/'unblock'
            script = self.make_executable(folder, f"""
Path({str(marker)!r}).touch()
while not Path({str(unblock)!r}).exists():
    time.sleep(.02)
Path('structure.fchk').write_text({FCHK!r})
""")
            with serve(script) as port:
                results = []
                worker = threading.Thread(target=lambda: results.append(request(port)), daemon=True)
                worker.start()
                try:
                    deadline = time.monotonic() + 3
                    while not marker.exists() and time.monotonic() < deadline:
                        time.sleep(.02)
                    self.assertTrue(marker.exists())
                    self.assertEqual(request(port)[0], 409)
                finally:
                    unblock.touch()
                    worker.join(4)
                self.assertEqual(results[0][:2], (200, {'text': FCHK}))

    @staticmethod
    def make_executable(folder, code):
        executable = Path(folder)/'formchk'
        executable.write_text(f'#!{sys.executable}\nimport os, sys, time\nfrom pathlib import Path\n' + code)
        executable.chmod(0o700)
        return executable
