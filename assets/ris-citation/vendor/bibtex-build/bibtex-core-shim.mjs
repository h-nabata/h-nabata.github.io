import { Grammar } from './node_modules/@citation-js/core/lib-mjs/util/grammar.js';
import { Translator } from './node_modules/@citation-js/core/lib-mjs/util/translator.js';
export const util = { Grammar, Translator };
const warnings = [];
export const logger = { warn(...parts) { warnings.push(parts.map(String).join(' ')); } };
export function takeWarnings() { return warnings.splice(0); }
