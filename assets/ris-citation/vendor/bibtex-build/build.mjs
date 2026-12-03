import {build} from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const buildRoot = path.dirname(fileURLToPath(import.meta.url));
process.chdir(buildRoot);
const output = '../bibtex-engine.mjs';
const result = await build({absWorkingDir:buildRoot, entryPoints:['bibtex-engine-entry.mjs'], bundle:true, format:'esm', platform:'browser', target:'es2022', outfile:output, metafile:true, legalComments:'inline', alias:{'@citation-js/core':fileURLToPath(new URL('./bibtex-core-shim.mjs',import.meta.url))}, banner:{js:'/* Citation.js 0.9.0 BibTeX grammar/value/mapping modules. MIT.\n * Bundled with only pure Grammar/Translator helpers; no I/O plugins.\n * See bibtex-SOURCES.json and bibtex-LICENSES.txt. */'}});
// The source manifest is maintained in ../bibtex-SOURCES.json.
console.log('bytes', fs.statSync(output).size);
