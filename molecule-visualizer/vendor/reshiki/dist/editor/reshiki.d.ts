/* tslint:disable */
/* eslint-disable */

/**
 * Warnings also displayed in the editor's status line after a load.
 */
export class LoadResult {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    warnings: string[];
}

/**
 * Add a TrueType or OpenType font (or collection) for drawing, measuring and
 * export, before or after `mount`. Text whose own font lacks a glyph falls
 * back to it. The font is kept in browser storage and added again on a later
 * visit once drawn text lacks a glyph; adding the same font again changes
 * nothing. Returns how many faces it holds.
 */
export function addFont(bytes: Uint8Array): number;

/**
 * Stop the editor. Its canvas stays until the page removes it.
 */
export function destroy(): void;

/**
 * Whether any tab has unsaved changes.
 */
export function isDirty(): boolean;

/**
 * Replace the drawing in front with `data` read as `format`: `rsk`, `mol`,
 * `smiles`, `inchi`, `cdxml`, `cdx`, `rxn`, `rsmi` or `auto`.
 */
export function load(data: Uint8Array, format: string): Promise<LoadResult>;

/**
 * Start the editor in `element`, which it fills, showing `data` read as
 * `format` when given. `on_missing_font` is called with "ja", "ko" or "zh",
 * once for each, the first time text in that language has characters no
 * loaded font draws. With `sync_title`, the page's title follows the
 * document's, as the desktop window's does. A page can mount one editor; put
 * further editors in iframes.
 */
export function mount(element: Element, data: Uint8Array | null | undefined, format: string | null | undefined, on_missing_font: Function | null | undefined, sync_title: boolean): Promise<void>;

/**
 * Call `callback` after each edit to the drawing in front, or stop with none.
 */
export function onChange(callback?: Function | null): void;

/**
 * Call `callback` with `true` when a tab gains unsaved changes and `false`
 * when none has any left, or stop with none.
 */
export function onDirtyChange(callback?: Function | null): void;

/**
 * Call `callback` with the title, `Name • — ReShiki` while it has unsaved
 * changes, whenever it changes, or stop with none.
 */
export function onTitleChange(callback?: Function | null): void;

/**
 * The drawing in front as `format`: `rsk`, `mol`, `smiles`, `inchi`, `cdxml`,
 * `cdx`, `rxn`, `rsmi`, or a figure (`svg`, `png` or `pdf`) as Export makes it.
 */
export function save(format: string): Promise<Uint8Array>;

/**
 * Run naming and export jobs in workers that `factory` returns: a new
 * module `Worker` running `worker.js` each time, made on first use.
 */
export function setWorker(factory: Function, render?: boolean | null): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_get_loadresult_warnings: (a: number, b: number) => void;
    readonly __wbg_loadresult_free: (a: number, b: number) => void;
    readonly __wbg_set_loadresult_warnings: (a: number, b: number, c: number) => void;
    readonly addFont: (a: number, b: number, c: number) => void;
    readonly destroy: (a: number) => void;
    readonly isDirty: () => number;
    readonly load: (a: number, b: number, c: number, d: number) => number;
    readonly mount: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly onChange: (a: number) => void;
    readonly onDirtyChange: (a: number) => void;
    readonly onTitleChange: (a: number) => void;
    readonly save: (a: number, b: number) => number;
    readonly setWorker: (a: number, b: number) => void;
    readonly main: (a: number, b: number) => number;
    readonly __wasm_bindgen_func_elem_16652: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_16652_15: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_3372: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_3374: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_16: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_17: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_18: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_19: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_20: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_21: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_22: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_23: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3374_24: (a: number, b: number, c: number) => void;
    readonly __wasm_bindgen_func_elem_3377: (a: number, b: number) => number;
    readonly __wasm_bindgen_func_elem_36028: (a: number, b: number) => void;
    readonly __wbindgen_export: (a: number, b: number) => number;
    readonly __wbindgen_export2: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_export3: (a: number) => void;
    readonly __wbindgen_export4: (a: number, b: number) => void;
    readonly __wbindgen_export5: (a: number, b: number, c: number) => void;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
