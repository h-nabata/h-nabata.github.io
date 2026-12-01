"""Test the optional local ReShiki drawing endpoint over HTTP."""
from contextlib import contextmanager
from http.client import HTTPConnection
import base64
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


TOKEN = 'reshiki-test-token'
ORIGIN = 'https://h-nabata.github.io'
ROUTE = '/api/drawings/reshiki'
SOURCE = 'A molecule\n  Test\n\nV2000\nM  END\n'
CDXML = '<?xml version="1.0"?><CDXML><page/></CDXML>'
DEFAULT_PAYLOAD = {'from': 'mol', 'to': 'cdxml', 'data': SOURCE}


@contextmanager
def serve(binary=None):
    server = b.make_server(CONFIG, TOKEN, 0, [ORIGIN], reshiki_binary=binary)
    thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        server.jobs.close()
        thread.join()


def request(port, data=DEFAULT_PAYLOAD, *, method='POST', route=ROUTE, **headers):
    fields = {'Authorization': f'Bearer {TOKEN}', 'Origin': ORIGIN, 'Content-Type': 'application/json'}
    fields.update(headers)
    with_data = json.dumps(data).encode('utf-8') if data is not None else None
    connection = HTTPConnection('127.0.0.1', port, timeout=8)
    try:
        connection.request(method, route, body=with_data, headers=fields)
        response = connection.getresponse()
        raw = response.read()
        return response.status, json.loads(raw) if raw else {}, dict(response.headers)
    finally:
        connection.close()


class ReShikiEndpoint(unittest.TestCase):
    def test_disabled_by_default(self):
        with serve() as port:
            result = request(port, None, method='GET', route='/api/info')
            self.assertIs(result[1]['reshikiDrawing'], False)
            code, result, _ = request(port)
            self.assertEqual(code, 404)
            self.assertIn('--reshiki-binary', result['error'])

    def test_only_authenticated_valid_bounded_conversions_are_allowed(self):
        with serve('/unavailable/reshiki') as port:
            code, result, headers = request(port, None, method='GET', route='/api/info')
            self.assertEqual(code, 200)
            self.assertIs(result['reshikiDrawing'], True)
            self.assertNotIn('/unavailable', str(result))
            self.assertEqual(headers['Access-Control-Allow-Origin'], ORIGIN)
            code, _, headers = request(port, None, method='OPTIONS', **{
                'Access-Control-Request-Method': 'POST',
                'Access-Control-Request-Headers': 'Authorization, Content-Type',
                'Access-Control-Request-Private-Network': 'true',
            })
            self.assertEqual(code, 204)
            self.assertEqual(headers['Access-Control-Allow-Private-Network'], 'true')
            self.assertEqual(request(port, Authorization='Bearer wrong')[0], 401)
            self.assertEqual(request(port, Origin='https://unapproved.example')[0], 403)
            self.assertEqual(request(port, Host='unapproved.example')[0], 403)
            self.assertEqual(request(port, **{'Content-Type': 'text/plain'})[0], 415)
            self.assertEqual(request(port, **{'Content-Length': str(b.MAX_BODY + 1)})[0], 413)
            for data in [
                [], {'data': SOURCE}, {**DEFAULT_PAYLOAD, 'path': 'local.mol'},
                {**DEFAULT_PAYLOAD, 'from': 'smiles'}, {**DEFAULT_PAYLOAD, 'to': 'cdx'},
                {**DEFAULT_PAYLOAD, 'from': 'cdxml', 'to': 'pdf'},
                {**DEFAULT_PAYLOAD, 'to': []}, {**DEFAULT_PAYLOAD, 'data': ''},
                {**DEFAULT_PAYLOAD, 'data': 'mol\x00'},
            ]:
                with self.subTest(data=data):
                    self.assertEqual(request(port, data)[0], 400)
            with patch.object(b, 'MAX_DRAWING_INPUT', 1):
                self.assertEqual(request(port)[0], 413)

    @unittest.skipUnless(os.name == 'posix', 'Executable fixtures use a Python shebang.')
    def test_transfers_only_data_and_formats_and_removes_conversion_files(self):
        with tempfile.TemporaryDirectory() as folder:
            marker = Path(folder)/'observed-directory'
            png = b'\x89PNG\r\n\x1a\n' + bytes(12)
            pdf = b'%PDF-1.7\n'
            svg = '<svg xmlns="http://www.w3.org/2000/svg"><path/></svg>'
            script = self.make_executable(folder, f"""
assert len(sys.argv[1:]) == 7
assert sys.argv[1:4] == ['--cli', 'convert', '-']
assert sys.argv[4] == '--from'
assert sys.argv[6] == '--to'
assert Path(os.environ['TMPDIR']) == Path.cwd()
source = sys.stdin.read()
assert source == ({CDXML!r} if sys.argv[5] == 'cdxml' else {SOURCE!r})
Path({str(marker)!r}).write_text(str(Path.cwd()))
sys.stdout.buffer.write({{'png': {png!r}, 'pdf': {pdf!r}, 'svg': {svg.encode()!r},
                          'cdxml': {CDXML.encode()!r}, 'mol': {SOURCE.encode()!r}}}[sys.argv[7]])
""")
            with serve(script) as port:
                for target, result in {
                    'cdxml': {'text': CDXML}, 'svg': {'text': svg},
                    'png': {'base64': base64.b64encode(png).decode('ascii')},
                    'pdf': {'base64': base64.b64encode(pdf).decode('ascii')},
                    'mol': {'text': SOURCE},
                }.items():
                    with self.subTest(target=target):
                        payload = ({'from': 'cdxml', 'to': 'mol', 'data': CDXML} if target == 'mol'
                                   else {**DEFAULT_PAYLOAD, 'to': target})
                        code, received, headers = request(port, payload)
                        self.assertEqual((code, received), (200, result))
                        self.assertEqual(headers['Cache-Control'], 'no-store')
                        self.assertFalse(Path(marker.read_text()).exists())
                self.assertEqual(request(port, None, method='GET', route='/api/jobs')[1]['jobs'], [])

    @unittest.skipUnless(os.name == 'posix', 'Executable fixtures use a Python shebang.')
    def test_errors_do_not_include_private_paths_or_subprocess_stderr(self):
        cases = [
            ("sys.stdout.write('invalid CDXML')", 400, '形式と一致'),
            ("sys.stderr.write('private stderr'); sys.exit(2)", 400, '変換できません'),
            ("sys.stdout.write('X' * 4000)", 400, '16 MiB'),
            ("time.sleep(4)", 504, '時間内'),
        ]
        for code, expected, message in cases:
            with self.subTest(code=code), tempfile.TemporaryDirectory() as folder:
                script = self.make_executable(folder, code)
                with patch.object(b, 'MAX_DRAWING_OUTPUT', 512), patch.object(b, 'RESHIKI_TIMEOUT', .6):
                    with serve(script) as port:
                        status, result, _ = request(port)
                self.assertEqual(status, expected)
                self.assertIn(message, result['error'])
                self.assertNotIn('private stderr', str(result))
                self.assertNotIn(folder, str(result))

    @unittest.skipUnless(os.name == 'posix', 'Executable fixtures use a Python shebang.')
    def test_only_one_drawing_conversion_runs_at_once(self):
        with tempfile.TemporaryDirectory() as folder:
            running = Path(folder)/'running'
            unblock = Path(folder)/'unblock'
            script = self.make_executable(folder, f"""
Path({str(running)!r}).touch()
while not Path({str(unblock)!r}).exists():
    time.sleep(.02)
sys.stdout.write({CDXML!r})
""")
            with serve(script) as port:
                results = []
                worker = threading.Thread(target=lambda: results.append(request(port)), daemon=True)
                worker.start()
                try:
                    deadline = time.monotonic() + 3
                    while not running.exists() and time.monotonic() < deadline:
                        time.sleep(.02)
                    self.assertTrue(running.exists())
                    self.assertEqual(request(port)[0], 409)
                finally:
                    unblock.touch()
                    worker.join(4)
                self.assertEqual(results[0][:2], (200, {'text': CDXML}))

    @staticmethod
    def make_executable(folder, code):
        executable = Path(folder)/'reshiki'
        executable.write_text(f'#!{sys.executable}\nimport os, sys, time\nfrom pathlib import Path\n' + code)
        executable.chmod(0o700)
        return executable
