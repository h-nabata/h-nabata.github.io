#!/usr/bin/env python3
"""Build and verify the same-origin ReShiki editor files for GitHub Pages."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import tarfile
import urllib.request


VERSION = '0.17.1'
SOURCE_COMMIT = 'df04a65472563b122e2e791e0b18a01175bdfff4'
ARCHIVE_URL = f'https://registry.npmjs.org/@ameyanagi/reshiki/-/reshiki-{VERSION}.tgz'
ARCHIVE_SHA256 = '02808be625ebe7a5e12e66bfdbc16d833e34dad9e8ddf88def2833ad0850ff60'
SOURCE_BASE = f'https://raw.githubusercontent.com/Ameyanagi/ReShiki/{SOURCE_COMMIT}'
NMR_INDEX_URL = f'{SOURCE_BASE}/data/nmr/index.tsv'
NMR_INDEX_SHA256 = 'cfd5b5c561f3ffe3ac3743e48637d2534ba8dca3bf2c16f5195b6147e7ec4c14'
NMR_LICENSE_URL = f'{SOURCE_BASE}/licenses/nmrshiftdb2/DATABASE-LICENSE.txt'
NMR_LICENSE_SHA256 = '00322cc450c2e53e305c082e1ab7454f108b7df51c0dbee0a07932666b245516'
DEST = Path(__file__).resolve().parents[1] / 'vendor' / 'reshiki'
CHUNK_BYTES = 1024 * 1024
EDITOR_WASM = 'dist/editor/reshiki_bg.wasm'
EDITOR_LOADER = 'dist/editor/reshiki.js'

TRANSPORT = '''// Load pinned gzip parts as a Wasm stream, without changing the Wasm bytes.
export async function loadWasmParts(wasmUrl, count) {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('This browser cannot decompress the ReShiki editor.');
  }
  const chunks = await Promise.all(Array.from({length: count}, async (_, index) => {
    const partUrl = `${wasmUrl.href}.gz.part${String(index).padStart(2, '0')}`;
    const response = await fetch(partUrl, {credentials: 'same-origin'});
    if (!response.ok) throw new Error(`Could not load a ReShiki editor file (${response.status}).`);
    return response.arrayBuffer();
  }));
  const stream = new Blob(chunks).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream, {headers: {'Content-Type': 'application/wasm'}});
}
'''

CSP = ("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; "
       "connect-src 'self'; worker-src 'self' blob:; img-src 'self' blob: data:; "
       "font-src 'self' blob: data:; base-uri 'none'; form-action 'none'")

LICENSE_PAGE = f'''<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>組み込み版ReShikiのライセンス | Molecule Studio</title>
<h1>組み込み版ReShiki {VERSION}のライセンス</h1>
<p>ReShikiはAmeyanagiと貢献者が開発した化学構造式エディタです。Molecule Studioは公式パッケージの作図本体を配布します。WebAssemblyは配信用にgzipで圧縮・分割し、ブラウザで元のバイト列に戻します。読み込み部分とフレームのコンテンツセキュリティ設定を変更しています。</p>
<ul>
  <li><a href="https://reshiki.com/developer/npm-package/">ReShiki公式のブラウザ版ドキュメント</a>・<a href="https://github.com/Ameyanagi/ReShiki/tree/{SOURCE_COMMIT}">対応するソースコード</a></li>
  <li><a href="dist/licenses/LICENSE">本体ライセンスの適用範囲</a>・<a href="dist/licenses/LICENSE-MIT">MIT</a>・<a href="dist/licenses/LICENSE-APACHE">Apache 2.0</a></li>
  <li><a href="dist/licenses/NOTICE">著作権および帰属表示</a>・<a href="dist/licenses/THIRD-PARTY-NOTICES.txt">第三者のライセンスと通知全文</a></li>
</ul>
<h2>NMRの参照データ</h2>
<p>ReShikiに含まれるNMR予測用の参照データには、nmrshiftdb2の情報が含まれます。派生データはnmrshiftdb2 Database Licenseに従って提供します。</p>
<ul>
  <li><a href="nmr/index.tsv" download>派生データの全件を取得（TSV）</a>・<a href="nmr/DATABASE-LICENSE.txt">データのライセンス全文</a></li>
  <li><a href="https://github.com/Ameyanagi/ReShiki/blob/{SOURCE_COMMIT}/data/nmr/README.md">原典、版、変換方法、再生成手順</a></li>
</ul>
<h2>化合物名の参照データ</h2>
<p>公式パッケージの命名ワーカーには、IUPAC Blue Book 2013のP-25.2.1表2.8から取得した保存名が含まれます。配布元はこの表のライセンスを表明していません（SPDX NOASSERTION）。Molecule Studioの組み込み版はこのワーカーを省き、画像を作図本体で生成します。公式パッケージの<a href="dist/licenses/THIRD-PARTY-NOTICES.txt">第三者通知</a>を全文掲載しています。</p>
</html>
'''


def sha256(value):
    return hashlib.sha256(value).hexdigest()


def verified_asset(path, url, expected):
    if path is None:
        with urllib.request.urlopen(url, timeout=60) as response:
            value = response.read()
    else:
        value = path.read_bytes()
    if sha256(value) != expected:
        raise ValueError(f'SHA-256 mismatch: {path or url}')
    return value


def prepare_package(archive, nmr_index, nmr_license):
    files = {}
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as package:
        for member in package.getmembers():
            path = PurePosixPath(member.name)
            if not member.isfile() or path.parts[0] != 'package' or '..' in path.parts:
                raise ValueError(f'Unexpected npm archive entry: {member.name}')
            name = str(path.relative_to('package'))
            # The worker contains the IUPAC naming table marked NOASSERTION.
            if name.startswith('dist/worker/') or name in {'src/worker.js', 'src/worker-handler.js'}:
                continue
            files[name] = package.extractfile(member).read()

    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode='wb', filename='', mtime=0) as stream:
        stream.write(files.pop(EDITOR_WASM))
    compressed = buf.getvalue()
    count = (len(compressed) + CHUNK_BYTES - 1) // CHUNK_BYTES
    for index, offset in enumerate(range(0, len(compressed), CHUNK_BYTES)):
        files[f'{EDITOR_WASM}.gz.part{index:02d}'] = compressed[offset:offset + CHUNK_BYTES]
    source = files[EDITOR_LOADER].decode('utf-8')
    url = f"new URL('{PurePosixPath(EDITOR_WASM).name}', import.meta.url)"
    if source.count(url) != 1:
        raise ValueError(f'Expected one default Wasm URL in {EDITOR_LOADER}')
    source = source.replace(url, f'loadWasmParts({url}, {count})')
    files[EDITOR_LOADER] = ('// Local transport wrapper for the pinned Wasm gzip parts.\n'
                            'import { loadWasmParts } from "../../src/wasm-transport.js";\n'
                            + source).encode('utf-8')
    files['src/wasm-transport.js'] = TRANSPORT.encode('utf-8')

    editor = files['src/editor.js'].decode('utf-8')
    start_worker = '''// Heavy jobs such as naming load their own module in a worker, on first use.
const worker = () => new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

'''
    worker_settings = '  worker,\n  available: () => typeof Worker === "function",'
    if editor.count(start_worker) != 1 or editor.count(worker_settings) != 1:
        raise ValueError('Unexpected upstream worker configuration')
    editor = editor.replace(start_worker, '').replace(worker_settings, '  available: () => false,')
    files['src/editor.js'] = editor.encode('utf-8')

    frame = files['src/frame.html'].decode('utf-8')
    scripts = list(re.finditer(r'<script type="module">\n(.*?)</script>', frame, flags=re.DOTALL))
    if len(scripts) != 1 or frame.count('<head>') != 1:
        raise ValueError('Unexpected upstream frame markup')
    script = scripts[0]
    files['src/frame.js'] = (script.group(1).rstrip() + '\n').encode('utf-8')
    frame = frame[:script.start()] + '<script type="module" src="./frame.js"></script>' + frame[script.end():]
    frame = frame.replace('<head>', f'<head>\n    <meta http-equiv="Content-Security-Policy" content="{CSP}" />')
    files['src/frame.html'] = frame.encode('utf-8')

    files['nmr/index.tsv'] = nmr_index
    files['nmr/DATABASE-LICENSE.txt'] = nmr_license
    files['LICENSES.html'] = LICENSE_PAGE.encode('utf-8')
    files['.gitattributes'] = (b'# Preserve the exact upstream license and data bytes.\n'
                              b'dist/licenses/** -text -whitespace\n'
                              b'nmr/** -text -whitespace\n')
    manifest = {
        'package': '@ameyanagi/reshiki', 'version': VERSION, 'source': SOURCE_COMMIT,
        'archive': {'url': ARCHIVE_URL, 'sha256': ARCHIVE_SHA256},
        'files': {path: sha256(contents) for path, contents in sorted(files.items())},
    }
    files['manifest.json'] = (json.dumps(manifest, indent=2) + '\n').encode('utf-8')
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', type=Path, help='Use a local copy of the pinned npm archive.')
    parser.add_argument('--nmr-index', type=Path, help='Use a local copy of the pinned NMR derivative index.')
    parser.add_argument('--nmr-license', type=Path, help='Use a local copy of the pinned NMR data license.')
    parser.add_argument('--check', action='store_true', help='Verify committed files without rewriting them.')
    args = parser.parse_args()

    files = prepare_package(
        verified_asset(args.archive, ARCHIVE_URL, ARCHIVE_SHA256),
        verified_asset(args.nmr_index, NMR_INDEX_URL, NMR_INDEX_SHA256),
        verified_asset(args.nmr_license, NMR_LICENSE_URL, NMR_LICENSE_SHA256),
    )
    existing = {path.relative_to(DEST).as_posix() for path in DEST.rglob('*') if path.is_file()}
    extra = sorted(existing.difference(files))
    if extra:
        parser.error(f'Unexpected files in {DEST}: {", ".join(extra)}')
    for path, contents in files.items():
        destination = DEST / path
        if args.check:
            if not destination.is_file() or sha256(destination.read_bytes()) != sha256(contents):
                parser.error(f'Different or missing generated file: {path}')
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(contents)
    print(f'ReShiki {VERSION}: {len(files)} files, {sum(map(len, files.values())):,} bytes')


if __name__ == '__main__':
    main()
