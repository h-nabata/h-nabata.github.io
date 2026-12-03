# RIS citation converter: browser modules

The page at `/ris-citation.html` processes selected, dropped or pasted RIS data
inside the browser. No citation server or package installation is needed.

## Architecture

| File | Responsibility |
| --- | --- |
| `app.mjs` | Page controls, file reading, Worker lifecycle, copying and downloading |
| `ris-parser.mjs` | RIS records → CSL-JSON plus record/line diagnostics |
| `citation-worker.mjs` | Input limits and the complete conversion pipeline |
| `citation-renderer.mjs` | CSL engine integration, options, HTML allowlist, TeX escaping |
| `citation-data.mjs` | Nine pinned CSL styles, two English locales, character data, demo RIS |
| `vendor/citeproc.mjs` | Complete citeproc-js processor source with an ES-module wrapper |

All Worker imports are same-origin static assets loaded before its `ready`
message. Parsing and rendering do not use network, DOM or storage APIs.
The document contents are exchanged only between the page and its Worker.
The Worker independently enforces 2 MiB input, 500 RIS records and 256 KiB
custom CSL limits. Its pure `convertRequest()` export also runs in Node tests.

```javascript
const worker = new Worker('/assets/ris-citation/citation-worker.mjs', {
  type: 'module'
});
worker.onmessage = ({data}) => {
  if (data.type === 'ready') {
    worker.postMessage({
      id: 1,
      source: risText,
      style: 'acs',
      options: {journalMode: 'auto', pages: 'full', doi: 'style', title: 'style'},
      customStyleXml: null
    });
  } else {
    // Check data.ok and display data.diagnostics using textContent.
    // Successful formats: text, html, latex and csl-json.
  }
};
```

Each formatted bibliography includes `text`, `entries` and `entry_ids`.
`csl-json` contains `text`. IDs preserve associations after CSL bibliography
sorting. Worker requests and responses retain the caller's `id`; a controller
can ignore obsolete requests or terminate an obsolete Worker.

HTML output is reconstructed from a small tag/attribute/style allowlist.
TeX output escapes input text and adds only formatter-generated commands.
Independent custom CSL files must define `bibliography` and use the bundled
English locales; dependent styles, DTDs and external entities are rejected.

## Tests

From the repository root, using a current Node version with `node:test`:

```bash
node --test scripts/ris-citation-tests/*.test.mjs
```

The suite checks Python-parser parity using saved fixtures, all nine styles,
author handling, article numbers, DOI/title overrides, bibliography sorting,
custom styles, malformed/hostile markup, TeX escaping and Worker limits.
The browser renderer was also compared against 108 outputs from the original
Python demo (four input scopes × nine styles × three output formats), with
identical text, HTML and LaTeX results.

For browser checks, install Python packages `playwright` and `PyYAML` and a
Playwright Chromium browser, then run:

```bash
python scripts/ris-citation-browser-check.py
python scripts/ris-citation-custom-check.py
```

Both commands accept `--browser-bin /path/to/chromium`. The first also accepts
`--url https://h-nabata.github.io/ris-citation.html` to test the published page.
The local preview substitutes only this page's known Liquid variables and
includes; it is not a full Jekyll build. The checks cover file selection,
drag and drop, encoding, custom CSL, stale-result cancellation, copying,
downloads, narrow layouts and requests containing input data.

## Rebuild or update the bundled data

Deployment uses the checked-in `.mjs` files directly; there is no build step.
For a dependency update:

1. Obtain the desired citeproc npm tarball and immutable CSL style/locale
   revisions. Record the versions, source URLs and SHA-256 hashes in
   `vendor/SOURCES.json`. Keep the original notices and license texts.
2. For `vendor/citeproc.mjs`, prepend the existing local CommonJS `module`
   declaration to the complete `citeproc_commonjs.js` source and append the
   existing ES-module export. Do not alter the processor body.
3. Read each XML file as UTF-8 and serialize its complete contents as a JSON
   string in the `STYLES` or `LOCALES` export of `citation-data.mjs`. Standard
   JSON serialization preserves quotes, newlines and Unicode safely. Keep the
   registry filename/source mapping in sync; preserve all XML `<info>` and
   `<rights>` content. Retain the `HTML_ENTITIES` and `DEMO_RIS` exports unless
   intentionally updating those inputs too.
4. Recalculate the original/wrapped processor and data-module SHA-256 values
   in `vendor/BROWSER-BUNDLE.json`, update [SOURCES.md](SOURCES.md), and run the
   tests above. Review style-output changes before replacing expected output.
5. Check the page in a browser, including drag and drop, demo conversion,
   output copying/downloads, and the network panel during conversion.

Preserve the visible citeproc-js attribution and all files described in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) when redistributing this tool.
The original application code retains the prior tool's [MIT license](LICENSE.txt).
Third-party components keep their own licenses.
