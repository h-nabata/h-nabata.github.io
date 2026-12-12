#!/usr/bin/env python3
"""Focused browser acceptance checks for the client-only RIS citation page.

Requires Playwright, a Chromium browser and PyYAML for the local Jekyll preview.
Run from the repository: python scripts/ris-citation-browser-check.py
An explicit --browser-bin can select an installed system Chromium.
Use --url https://.../ris-citation.html to test a deployed page without a server.
The local preview supports only this page's known Liquid substitutions and
refuses to serve a document with unresolved Liquid. It is not a Jekyll build.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import html
import json
from pathlib import Path
import re
import threading
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SENTINEL = "LOCAL_ONLY_7f2a63c9_PRIVACY_TEST"

NEB = """TY  - JOUR
AU  - Henkelman, Graeme
AU  - Uberuaga, Blas P.
AU  - Jónsson, Hannes
TI  - A climbing image nudged elastic band method for finding saddle points and minimum energy paths
JO  - The Journal of Chemical Physics
JA  - J. Chem. Phys.
PY  - 2000
VL  - 113
IS  - 22
SP  - 9901
EP  - 9904
DO  - 10.1063/1.1329672
ER  -
"""

B97 = """TY  - JOUR
AU  - Mardirossian, Narbe
AU  - Head-Gordon, Martin
TI  - Mapping the genome of meta-generalized gradient approximation density functionals: The search for B97M-V
JO  - The Journal of Chemical Physics
JA  - J. Chem. Phys.
PY  - 2015
VL  - 142
IS  - 7
SP  - 074111
DO  - https://doi.org/10.1063/1.4907719
ER  -
"""

NINE_AUTHORS = """TY  - JOUR
AU  - Batzner, Simon
AU  - Musaelian, Albert
AU  - Sun, Lixin
AU  - Geiger, Mario
AU  - Mailoa, Jonathan P.
AU  - Kornbluth, Mordechai
AU  - Molinari, Nicola
AU  - Smidt, Tess E.
AU  - Kozinsky, Boris
TI  - E(3)-equivariant graph neural networks for data-efficient and accurate interatomic potentials
JO  - Nature Communications
JA  - Nat. Commun.
PY  - 2022
VL  - 13
SP  - 2453
DO  - 10.1038/s41467-022-29939-5
ER  -
"""

# Fixed references from the pre-existing Python converter and its pinned CSL
# versions. These do not call the browser implementation to compute expectations.
NEB_EXPECTED = {
    "acs": "(1) Henkelman, G.; Uberuaga, B. P.; Jónsson, H. A Climbing Image Nudged Elastic Band Method for Finding Saddle Points and Minimum Energy Paths. J. Chem. Phys. 2000, 113 (22), 9901–9904. https://doi.org/10.1063/1.1329672",
    "nature": "1. Henkelman, G., Uberuaga, B. P. & Jónsson, H. A climbing image nudged elastic band method for finding saddle points and minimum energy paths. J. Chem. Phys. 113, 9901–9904 (2000).",
    "rsc": "1 G. Henkelman, B. P. Uberuaga and H. Jónsson, J. Chem. Phys., 2000, 113, 9901–9904.",
    "rsc-titles": "1 G. Henkelman, B. P. Uberuaga and H. Jónsson, A climbing image nudged elastic band method for finding saddle points and minimum energy paths, J. Chem. Phys., 2000, 113, 9901–9904.",
    "aip": "1 G. Henkelman, B.P. Uberuaga, and H. Jónsson, “A climbing image nudged elastic band method for finding saddle points and minimum energy paths,” J. Chem. Phys. 113(22), 9901–9904 (2000).",
    "science": "1.  G. Henkelman, B. P. Uberuaga, H. Jónsson, A climbing image nudged elastic band method for finding saddle points and minimum energy paths. J. Chem. Phys. 113, 9901–9904 (2000).",
    "elsevier-numeric": "[1] G. Henkelman, B.P. Uberuaga, H. Jónsson, A climbing image nudged elastic band method for finding saddle points and minimum energy paths, J. Chem. Phys. 113 (2000) 9901–9904. https://doi.org/10.1063/1.1329672.",
    "elsevier-harvard": "Henkelman, G., Uberuaga, B.P., Jónsson, H., 2000. A climbing image nudged elastic band method for finding saddle points and minimum energy paths. J. Chem. Phys. 113, 9901–9904. https://doi.org/10.1063/1.1329672",
    "elsevier-vancouver": "[1] Henkelman G, Uberuaga BP, Jónsson H. A climbing image nudged elastic band method for finding saddle points and minimum energy paths. J Chem Phys 2000;113:9901–4. https://doi.org/10.1063/1.1329672.",
}


def render_local_page(root: Path) -> str:
    import yaml

    page = (root / "ris-citation.html").read_text(encoding="utf-8")
    match = re.match(r"^---\s*\n(.*?)\n---\s*\n(.*)$", page, re.S)
    if not match:
        if "{{" in page or "{%" in page:
            raise RuntimeError("No valid front matter; refusing partial Liquid rendering")
        return page
    metadata = yaml.safe_load(match.group(1)) or {}
    content = match.group(2)
    layout = (root / "_layouts" / (metadata["layout"] + ".html")).read_text(encoding="utf-8")
    page = layout.replace("{{ content }}", content)
    includes = {"header.html", "main-menu-links.html", "site-footer.html"}
    include_pattern = r"{%\s*include\s+([\w.-]+)(.*?)%}"
    argument_pattern = re.compile(r"\s+([\w]+)=(?:\"([^\"]*)\"|'([^']*)'|(true|false))(?=\s|$)")

    def include(match, ancestors=()):
        name, arguments = match.groups()
        if name not in includes:
            raise RuntimeError("Preview does not support include: " + name)
        if name in ancestors:
            raise RuntimeError("Recursive include in preview: " + name)
        source = (root / "_includes" / name).read_text(encoding="utf-8")
        if name == "site-footer.html":
            values = {}
            position = 0
            while arguments[position:].strip():
                argument = argument_pattern.match(arguments, position)
                if not argument:
                    raise RuntimeError("Unsupported footer include arguments: " + arguments)
                key, double_quoted, single_quoted, boolean = argument.groups()
                if key not in {"label", "date", "display_date", "citation_tool"} or key in values:
                    raise RuntimeError("Unsupported or repeated footer argument: " + key)
                if (key == "citation_tool") != (boolean is not None):
                    raise RuntimeError("Incorrect type for footer argument: " + key)
                values[key] = (boolean == "true") if boolean is not None else (
                    double_quoted if double_quoted is not None else single_quoted)
                position = argument.end()
            if not {"label", "date", "display_date"}.issubset(values):
                raise RuntimeError("Footer preview requires label, date and display_date")
            source = re.sub(r"{%\s*if\s+include\.citation_tool\s*%}(.*?){%\s*endif\s*%}",
                            lambda condition: condition.group(1) if values.get("citation_tool", False) else "",
                            source, flags=re.S)
            source = re.sub(r"{{\s*include\.(label|date|display_date)\s*}}",
                            lambda variable: values[variable.group(1)], source)
        elif arguments.strip():
            raise RuntimeError("Preview does not support arguments for include: " + name)
        if name == "header.html":
            if metadata.get("extra_menu") == "notes":
                raise RuntimeError("The citation preview does not support the notes menu")
            source = re.sub(r"{%\s*if\s+page\.extra_menu\s*==\s*(['\"])notes\1\s*%}.*?{%\s*endif\s*%}",
                            "", source, flags=re.S)
        return re.sub(include_pattern, lambda nested: include(nested, ancestors + (name,)),
                      source, flags=re.S)

    page = re.sub(include_pattern, include, page, flags=re.S)
    page = re.sub(r"{{\s*(['\"])(.*?)\1\s*\|\s*relative_url\s*}}", lambda m: m.group(2), page)
    variables = {"site.url": "https://h-nabata.github.io", "page.url": "/ris-citation.html"}
    variables.update({"page." + key: str(value) for key, value in metadata.items()})

    def variable(match):
        key, escape = match.groups()
        if key not in variables:
            raise RuntimeError("Preview does not support variable: " + key)
        value = variables[key]
        return html.escape(value, quote=True) if escape else value

    page = re.sub(r"{{\s*([\w.]+)\s*(\|\s*escape\s*)?}}", variable, page)
    if "{{" in page or "{%" in page:
        raise RuntimeError("Unresolved Liquid in preview; use an actual Jekyll build or extend known substitutions")
    return page


@contextmanager
def preview_server(root: Path):
    document = render_local_page(root).encode("utf-8")

    class Handler(SimpleHTTPRequestHandler):
        def do_GET(self):
            if urlsplit(self.path).path in {"/", "/ris-citation.html"}:
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(document)))
                self.end_headers()
                self.wfile.write(document)
            else:
                super().do_GET()

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Handler, directory=str(root)))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}/ris-citation.html"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


@contextmanager
def target_url(root: Path, url: str | None):
    if url:
        yield url
    else:
        with preview_server(root) as local_url:
            yield local_url


def wait_result(page, contains: str | None = None):
    expect(page.locator("#copy")).to_be_enabled(timeout=20000)
    if contains:
        expect(page.locator("#output")).to_contain_text(contains)


def expect_count(page, count: int):
    expect(page.locator("#count")).to_contain_text(re.compile(rf"(?<!\d){count}(?!\d)"))


def drop_files(page, files: list[dict]):
    transfer = page.evaluate_handle("""files => {
      const transfer = new DataTransfer();
      for (const file of files) transfer.items.add(new File([file.text], file.name, {type:'application/x-research-info-systems'}));
      return transfer;
    }""", files)
    page.dispatch_event("#drop-zone", "dragenter", {"dataTransfer": transfer})
    page.dispatch_event("#drop-zone", "dragover", {"dataTransfer": transfer})
    page.dispatch_event("#drop-zone", "drop", {"dataTransfer": transfer})
    transfer.dispose()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--url")
    parser.add_argument("--browser-bin")
    parser.add_argument("--screenshots", type=Path)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    class CheckLog(list):
        def append(self, message):
            super().append(message)
            print("PASS", message, flush=True)

    checks = CheckLog()
    failures = []
    network = []
    with target_url(args.root, args.url) as url, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.browser_bin)
        context = browser.new_context(viewport={"width": 1280, "height": 960}, locale="ja-JP",
                                      color_scheme="light", service_workers="block",
                                      permissions=["clipboard-read", "clipboard-write"])
        context.on("request", lambda request: network.append({"url": request.url,
                   "method": request.method, "body": request.post_data or ""}))
        page = context.new_page()
        # Enable interception before the first keyboard event; some externally
        # supplied Chromium builds race a just-added expect_file_chooser listener.
        page.on("filechooser", lambda chooser: None)
        page.on("pageerror", lambda error: failures.append(str(error)))
        page.on("websocket", lambda socket: failures.append("Unexpected WebSocket: " + socket.url))
        page.goto(url)
        expect(page.locator("html")).to_have_attribute("data-citation-ready", "true", timeout=20000)
        expect(page.locator("#copy")).to_be_disabled()
        expect(page.locator("#source")).to_have_value("")
        checks.append("Empty initial state is ready without automatic sample conversion")

        before_demo = len(network)
        page.select_option("#sample", "all")
        page.locator("#load-sample").click()
        wait_result(page, "074111")
        expect_count(page, 3)
        assert len(network) == before_demo, network[before_demo:]
        page.locator("#clear").click()
        expect(page.locator("#source")).to_have_value("")
        checks.append("The explicit three-paper demo converts entirely from preloaded local assets")

        # A native keyboard-triggered file chooser must work without drag input.
        page.locator("#drop-zone").focus()
        with page.expect_file_chooser() as chooser:
            page.keyboard.press("Enter")
        chooser.value.set_files({"name": "neb.ris", "mimeType": "text/plain", "buffer": NEB.encode()})
        wait_result(page, "9901")
        expect_count(page, 1)
        checks.append("Keyboard drop zone opens native chooser and converts a RIS file")

        page.locator('[data-format="text"]').click()
        for key, expected_reference in NEB_EXPECTED.items():
            page.select_option("#style", key)
            wait_result(page, "9901")
            actual = page.locator("#output").text_content().strip()
            assert actual == expected_reference, {"style": key, "expected": expected_reference, "actual": actual}
        page.select_option("#style", "acs")
        wait_result(page, "Henkelman")
        page.locator('[data-format="html"]').click()
        checks.append("All nine browser presets exactly match fixed Python-converter reference outputs")

        privacy_text = NEB.replace("A climbing image nudged elastic band method for finding saddle points and minimum energy paths", SENTINEL)
        start_private = len(network)
        drop_files(page, [{"name": SENTINEL + ".ris", "text": privacy_text}])
        wait_result(page, SENTINEL)
        assert len(page.locator("#output").inner_text()) > len(SENTINEL)
        assert len(network) == start_private, network[start_private:]
        checks.append("DataTransfer drag-and-drop reads local file and updates the citation")

        # Identical filenames must trigger fresh reads, not reuse stale content.
        payload = {"name": "same.ris", "mimeType": "text/plain", "buffer": NEB.encode()}
        page.locator("#ris-files").set_input_files(payload)
        wait_result(page, "2000")
        expect(page.locator("#ris-files")).to_have_value("")
        payload["buffer"] = NEB.replace("PY  - 2000", "PY  - 2001").encode()
        page.locator("#ris-files").set_input_files(payload)
        wait_result(page, "2001")
        expect(page.locator("#ris-files")).to_have_value("")
        expect_count(page, 1)
        checks.append("Re-selecting the same filename rereads its contents")

        page.select_option("#load-mode", "replace")
        drop_files(page, [{"name": "neb.ris", "text": NEB}, {"name": "b97.ris", "text": B97}])
        wait_result(page, "074111")
        expect_count(page, 2)
        page.select_option("#load-mode", "append")
        drop_files(page, [{"name": "nine.ris", "text": NINE_AUTHORS}])
        wait_result(page, "Kozinsky")
        expect_count(page, 3)
        page.select_option("#load-mode", "replace")
        checks.append("Multiple-file replacement and explicit append preserve all records")

        # The replacement action keeps a single, non-persistent undo point.
        previous = page.input_value("#source")
        page.select_option("#sample", "neb")
        page.click("#load-sample")
        expect_count(page, 1)
        page.click("#restore-source")
        wait_result(page, "Kozinsky")
        expect_count(page, 3)
        assert page.input_value("#source") == previous
        expect(page.locator("#restore-source")).to_be_hidden()
        for bad, reason in (("  ", "空です"), ("missing citations", "見つかりません")):
            drop_files(page, [{"name": "ok.ris", "text": B97}, {"name": "bad.txt", "text": bad}])
            expect(page.locator("#diagnostics")).to_contain_text(reason)
            expect(page.locator("#copy")).to_be_disabled()
            assert page.input_value("#source") == previous
        page.click("#convert")
        wait_result(page, "Kozinsky")
        checks.append("Undo recovers the previous bibliography; empty or unrecognized batch files cannot silently disappear")

        invalid = "TY  - JOUR\nTI  - No metadata\nER  -\n" * 30 + "TY  - BAD\nTI  - Unsupported\nER  -"
        page.locator("#source").fill(invalid)
        page.locator("#source").evaluate("el => { el.scrollTop = 0 }")
        page.click("#convert")
        expect(page.locator("#diagnostics li").first).to_contain_text("BAD")
        expect(page.locator("#diagnostics li")).to_have_count(100)
        page.locator("#diagnostics li").first.locator("button").click()
        selected = page.locator("#source").evaluate("el => el.value.slice(el.selectionStart, el.selectionEnd)")
        assert selected == "TY  - BAD", selected
        page.wait_for_function("document.getElementById('source').scrollTop > 0", timeout=2000)
        page.locator("#diagnostics details > button").click()
        assert page.locator("#diagnostics li").count() > 100
        page.locator("#source").fill(previous)
        page.click("#convert")
        wait_result(page, "Kozinsky")
        expect_count(page, 3)
        checks.append("All diagnostics remain reachable, errors come first, and source navigation selects the correct line")

        style_keys = page.locator("#style option").evaluate_all("els => els.map(e=>e.value).filter(v=>v!=='custom')")
        assert len(style_keys) == 9, style_keys
        for key in style_keys:
            page.select_option("#style", key)
            wait_result(page, "074111")
        checks.append("All nine citation styles render the same data including leading-zero article ID")
        page.select_option("#style", "nature")
        wait_result(page, "et al.")
        expect(page.locator("#output")).not_to_contain_text("Kozinsky")
        page.select_option("#style", "science")
        wait_result(page, "Kozinsky")
        checks.append("Nature truncates the nine-author paper while Science retains the complete author list")

        page.locator('[data-format="latex"]').click()
        expect(page.locator("#output")).to_contain_text(r"\textbf{113}")
        page.locator('[data-format="csl-json"]').click()
        expect(page.locator("#output")).to_contain_text('"page": "074111"')
        page.locator('[data-format="text"]').click()
        page.locator("#copy").click()
        expect(page.locator("#status")).to_contain_text("テキストをコピーしました。")
        copied = page.evaluate("navigator.clipboard.readText()")
        assert "074111" in copied and "Kozinsky" in copied
        with page.expect_download() as download:
            page.locator("#download").click()
        assert download.value.suggested_filename.endswith(".txt"), download.value.suggested_filename
        assert "074111" in Path(download.value.path()).read_text(encoding="utf-8")
        page.locator('[data-format="html"]').click()
        page.locator("#copy").click()
        expect(page.locator("#status")).to_contain_text("書式付きの引用文献をコピーしました。")
        types = page.evaluate("navigator.clipboard.read().then(items=>items.flatMap(item=>item.types))")
        assert "text/plain" in types and "text/html" in types, types
        checks.append("LaTeX/CSL-JSON tabs, text/rich clipboard and output download work")

        # Dirty source must not keep a previously rendered bibliography copyable.
        page.locator("#source").fill(NEB.replace("PY  - 2000", "PY  - 2002"))
        expect(page.locator("#copy")).to_be_disabled()
        page.locator("#convert").click()
        wait_result(page, "2002")
        checks.append("Pasted/edited source requires conversion before copying")

        # Trigger conversion then edit immediately; stale worker results cannot win.
        page.locator("#source").fill(NEB * 120)
        page.locator("#convert").click()
        page.locator("#source").fill(NEB.replace("PY  - 2000", "PY  - 2003"))
        expect(page.locator("#copy")).to_be_disabled()
        page.locator("#convert").click()
        wait_result(page, "2003")
        expect_count(page, 1)
        checks.append("Editing during conversion cancels or ignores the older worker result")

        if page.locator("#encoding").count():
            page.select_option("#encoding", "shift_jis")
            japanese = NEB.replace("Henkelman, Graeme", "{計算化学研究会}")
            page.locator("#ris-files").set_input_files({"name": "cp932.ris", "mimeType": "text/plain",
                                                       "buffer": japanese.encode("cp932", errors="replace")})
            wait_result(page, "計算化学研究会")
            page.select_option("#encoding", "utf-8")
            checks.append("Explicit Shift_JIS decoding preserves a Japanese corporate author")

        payload = NEB.replace("A climbing image nudged elastic band method for finding saddle points and minimum energy paths",
                              '<img src="https://example.invalid/' + SENTINEL + '" onerror="window.risXss=1"><script>window.risXss=2</script>')
        drop_files(page, [{"name": "untrusted.ris", "text": payload}])
        wait_result(page)
        assert page.locator("#output img, #output script, #output iframe").count() == 0
        assert page.evaluate("window.risXss || 0") == 0
        checks.append("Untrusted bibliographic markup cannot execute scripts or load external images")

        page.locator("#source").fill("This is not RIS")
        page.locator("#convert").click()
        expect(page.locator("#diagnostics")).not_to_be_empty(timeout=15000)
        expect(page.locator("#copy")).to_be_disabled()
        checks.append("Invalid text produces diagnostics and disables stale-result copying")

        drop_files(page, [{"name": "too-many-records.ris", "text": NEB * 501}])
        expect(page.locator("#diagnostics")).to_contain_text("500", timeout=20000)
        expect(page.locator("#copy")).to_be_disabled()
        checks.append("The 500-record bound is enforced inside the conversion worker")

        # A rejected import must be visible and must never be uploaded.
        page.locator("#ris-files").set_input_files({"name": "oversize.ris", "mimeType": "text/plain",
                                                   "buffer": b"x" * (2 * 1024 * 1024 + 1)})
        expect(page.locator("#status")).to_contain_text(re.compile("2|大き|上限|制限|超"))
        expect(page.locator("#copy")).to_be_disabled()
        checks.append("Oversized files are rejected locally")

        drop_files(page, [{"name": "neb.ris", "text": NEB}])
        wait_result(page, "9901")
        if args.screenshots:
            page.screenshot(path=str(args.screenshots / "ris-citation-desktop.png"), full_page=True, animations="disabled")
        page.set_viewport_size({"width": 390, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if args.screenshots:
            page.screenshot(path=str(args.screenshots / "ris-citation-mobile.png"), full_page=True, animations="disabled")
        page.emulate_media(color_scheme="dark")
        if args.screenshots:
            page.screenshot(path=str(args.screenshots / "ris-citation-dark.png"), full_page=True, animations="disabled")
        checks.append("390px responsive layout has no horizontal overflow; light and dark screenshots captured when requested")

        page.locator("#clear").click()
        expect(page.locator("#source")).to_have_value("")
        expect(page.locator("#copy")).to_be_disabled()
        persistence = page.evaluate("({local:JSON.stringify(localStorage),session:JSON.stringify(sessionStorage)})")
        assert SENTINEL not in persistence["local"] + persistence["session"]
        checks.append("Clear removes active input; no bibliography contents retained in browser storage")

        origin = urlsplit(url)
        for request in network:
            parsed = urlsplit(request["url"])
            if parsed.scheme in {"http", "https"}:
                assert (parsed.scheme, parsed.netloc) == (origin.scheme, origin.netloc), request
                assert request["method"] == "GET", request
            assert SENTINEL not in request["url"] + request["body"], request
            assert not request["body"], request
        private_requests = network[start_private:]
        assert not failures, failures
        checks.append("Network trace: only same-origin GET assets, no transmitted RIS filename/content, no WebSocket or JavaScript errors")
        browser.close()

    report = {"checks": checks, "passed": len(checks), "network_requests": len(network),
              "requests_after_private_file": len(private_requests), "javascript_errors": failures}
    if args.report:
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(checks)} browser acceptance checks passed")


if __name__ == "__main__":
    main()
