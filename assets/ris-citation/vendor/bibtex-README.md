# Local BibTeX parsing dependency

`bibtex-engine.mjs` contains the BibTeX grammar, TeX/name parser and CSL mapping
from **Citation.js 0.9.0**, bundled with esbuild 0.25.12. The bundle contains readable source code; there is no runtime installation or CDN.

The dependency is intentionally assembled from the pure input modules, not the
`Cite` automatic format-detection interface. A small build-time shim exposes
the upstream `Grammar` and `Translator` utilities and collects warnings. No
DOI/URL plugins, networking utilities, persistent storage or dynamic code
evaluation are in the bundle. Entry IDs and DOI fields are treated as data.

## Sources and licenses

- [Citation.js](https://citation.js.org/),
  [source repository](https://github.com/citation-js/citation-js)
- [Official BibTeX plugin configuration](https://citation.js.org/api/0.7/plugin-bibtex_src_config.js.html)
- `@citation-js/plugin-bibtex` 0.9.0 and the three pure utility modules from
  `@citation-js/core` 0.9.0: MIT, Lars Willighagen
- `@citation-js/date` 0.5.1: MIT (as declared in its published package metadata)
- `moo` 0.5.3: BSD 3-Clause, Tim Radvan

The exact tarball URLs, npm integrity digests, input-file SHA-256 hashes and
bundle SHA-256 are in [bibtex-SOURCES.json](bibtex-SOURCES.json). Distributed
license notices are preserved in [bibtex-LICENSES.txt](bibtex-LICENSES.txt).
The date package provides an MIT declaration but no separate license file;
this is explicitly recorded rather than inventing an upstream notice.

## Rebuild

Use a Node version satisfying the pinned package's requirement (Node 22.12 or
later). From the repository root:

```bash
cd assets/ris-citation/vendor/bibtex-build
npm ci --ignore-scripts
npm run build
```

The checked-in build sources and lockfile reproduce `../bibtex-engine.mjs`.
Only the four packages above are included in the browser bundle. Other npm
dependencies of core, and esbuild itself, are build-time dependencies only.
The original upstream module files are not edited; esbuild bundles and
tree-shakes them. The source-level behavior changes described below are in
the separate application adapter `../bibtex-parser.mjs`.

After updating versions, regenerate the provenance manifest, preserve the
license notices, and run:

```bash
node --test scripts/ris-citation-tests/*.test.mjs
```

## Adapter behavior and bounds

The adapter preserves the supplied title case and marks protected BibTeX
brace groups as CSL `nocase` spans. It parses common TeX accents and basic
typography, preserves unknown commands as text with diagnostics, and never
executes TeX. `@preamble` is ignored with a warning. Common BibLaTeX fields
such as `journaltitle`, `date`, `shortjournal` and `eid` are supported through
the upstream mapping. Advanced Biber features (`xdata`, `xref`, `entryset`,
`execute`, `options`, data annotations) are not applied and produce warnings.
This is a metadata importer, not a full BibTeX/LaTeX/Biber typesetting runtime.

The parser supports braced/quoted values, nested groups, `@string`, `#`
concatenation, month macros, comments, personal and corporate names, and
forward `crossref` relationships. A referenced parent remains an input
bibliography item. Citation keys are preserved in `citation-key` and
`citation-label`; internal IDs are safe and distinct. Duplicate keys,
undefined string macros and cyclic cross-references are errors. A missing
parent produces a warning and leaves only the explicitly supplied metadata.

The adapter also bounds individual values (256 Ki UTF-16 code units), total
field/macro expansion (4 Mi code units), normalized data after crossref
inheritance (4 Mi code units), recursive grammar depth and total parser
operations. The normal browser limits remain 2 MiB source and 500 records.
These limits stop small, exponentially expanding macro or inheritance inputs
before they can consume unbounded memory. The page's Worker adds a timeout.

The adapter fixes concrete upstream integration gaps without altering the
upstream files: bare numeric identifiers retain leading zeros; percent-line
and multiline `@comment` bodies cannot produce phantom entries; corporate
names remain CSL literals; unsafe macro/field names are rejected; and
traditional `@book` → `@incollection` crossrefs inherit the container title.

Tests cover independently specified metadata, the actual three-paper demo
against the RIS output in all nine styles, source locations, malformed input,
unsafe markup, macro/crossref limits and absence of I/O calls in the bundle.
