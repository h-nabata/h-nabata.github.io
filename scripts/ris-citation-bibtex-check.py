#!/usr/bin/env python3
"""Browser acceptance checks for BibTeX import and RIS/BibTeX interoperability.

Requires Playwright, Chromium and PyYAML, as does ris-citation-browser-check.py.
Use --url to check the deployed page, or omit it for the focused local preview.
All test bibliographic data except the CI-NEB reference are synthetic fixtures.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parent.parent
SENTINEL = "LOCAL_BIBTEX_ONLY_a6720db_PRIVACY_TEST"

NEB_BIB = r"""% CI-NEB: same bibliographic data as the existing RIS regression fixture.
@article{henkelman2000,
  author = {Henkelman, Graeme and Uberuaga, Blas P. and J{\'o}nsson, Hannes},
  title = {A climbing image nudged elastic band method for finding saddle points and minimum energy paths},
  journal = {J. Chem. Phys.},
  year = {2000},
  volume = {113},
  number = {22},
  pages = {9901--9904},
  doi = {10.1063/1.1329672}
}
"""

METADATA_BIB = r"""% Synthetic input for BibTeX grammar and names.
@string{prefix = "Metadata "}
@string{suffix = "checks"}
@comment{This comment is not a reference.}
@article{metadata_fixture,
  author = {Garc{\'i}a, Mar{\'i}a and von Neumann, John and Doe, Jr., Jane and {Research and Development Group}},
  title = prefix # suffix # { for {B97M-V}, {DNA} and {eV}},
  journal = {Journal of Local Tests},
  year = {2026},
  volume = {12},
  eid = {074111},
  doi = {10.5555/local-only-test}
}
"""

CROSSREF_BIB = r"""@incollection{chapter_fixture,
  author = {Writer, Bob},
  title = {A synthetic chapter},
  pages = {10--20},
  crossref = {book_fixture}
}
@book{book_fixture,
  title = {{A Synthetic Reference Book}},
  editor = {Editor, Alice},
  year = {2024},
  publisher = {Example Press},
  address = {Tokyo}
}
"""


def load_helpers():
    path = Path(__file__).with_name("ris-citation-browser-check.py")
    spec = importlib.util.spec_from_file_location("ris_citation_browser_helpers", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Could not load the existing browser preview helpers")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def drop_files(page, files):
    transfer = page.evaluate_handle("""files => {
      const transfer = new DataTransfer();
      for (const file of files) {
        transfer.items.add(new File([file.text], file.name, {type:'text/plain'}));
      }
      return transfer;
    }""", files)
    for event in ["dragenter", "dragover", "drop"]:
        page.dispatch_event("#drop-zone", event, {"dataTransfer": transfer})
    transfer.dispose()


def csl_items(page):
    page.locator('[data-format="csl-json"]').click()
    return json.loads(page.locator("#output").inner_text())


def strip_markup(text):
    return re.sub(r"<[^>]*>", "", text)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--url")
    parser.add_argument("--browser-bin")
    parser.add_argument("--report", type=Path)
    parser.add_argument("--screenshots", type=Path)
    args = parser.parse_args()
    helpers = load_helpers()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)

    class Checks(list):
        def append(self, message):
            super().append(message)
            print("PASS", message, flush=True)

    checks = Checks()
    requests = []
    failures = []
    with helpers.target_url(args.root, args.url) as url, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.browser_bin)
        context = browser.new_context(
            viewport={"width": 1280, "height": 960}, locale="ja-JP",
            service_workers="block", color_scheme="light",
            permissions=["clipboard-read", "clipboard-write"],
        )
        context.on("request", lambda request: requests.append({
            "url": request.url, "method": request.method, "body": request.post_data or ""
        }))
        page = context.new_page()
        page.on("pageerror", lambda error: failures.append(str(error)))
        page.on("websocket", lambda socket: failures.append("Unexpected WebSocket: " + socket.url))
        page.goto(url)
        expect(page.locator("html")).to_have_attribute("data-citation-ready", "true", timeout=30000)
        page.wait_for_load_state("networkidle")
        expect(page.locator("#source")).to_have_value("")
        accepted = page.locator("#ris-files").get_attribute("accept")
        assert ".bib" in accepted and ".bibtex" in accepted, accepted
        expect(page.locator("#input-format")).to_have_value("auto")
        csp = page.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute("content")
        assert "connect-src 'none'" in csp and "script-src 'self'" in csp, csp
        checks.append("The empty page offers .bib/.bibtex input and automatic format detection under the local-only CSP")

        before_import = len(requests)
        private_bib = NEB_BIB.replace("A climbing image nudged elastic band method for finding saddle points and minimum energy paths", "{" + SENTINEL + "}")
        drop_files(page, [{"name": SENTINEL + ".bib", "text": private_bib}])
        helpers.wait_result(page, SENTINEL)
        helpers.expect_count(page, 1)
        expect(page.locator("#detected-format")).to_contain_text("BibTeX")
        assert len(requests) == before_import, requests[before_import:]
        checks.append("A real DataTransfer .bib drop converts locally with no extra request or filename/content transmission")

        page.locator("#ris-files").set_input_files({
            "name": "neb.BIBTEX", "mimeType": "application/x-bibtex", "buffer": NEB_BIB.encode()
        })
        helpers.wait_result(page, "9901")
        expect(page.locator("#ris-files")).to_have_value("")
        page.locator('[data-format="text"]').click()
        for style, expected in helpers.NEB_EXPECTED.items():
            page.select_option("#style", style)
            helpers.wait_result(page, "9901")
            actual = page.locator("#output").inner_text().strip()
            assert actual == expected, {"style": style, "expected": expected, "actual": actual}
        checks.append("The same CI-NEB paper imported from BibTeX matches all nine fixed RIS/Python reference outputs")

        page.select_option("#style", "acs")
        page.select_option("#load-mode", "replace")
        drop_files(page, [
            {"name": "neb.bib", "text": NEB_BIB},
            {"name": "b97.ris", "text": helpers.B97},
        ])
        helpers.wait_result(page, "074111")
        helpers.expect_count(page, 2)
        expect(page.locator("#detected-format")).to_contain_text("RIS")
        expect(page.locator("#detected-format")).to_contain_text("BibTeX")
        items = csl_items(page)
        assert len(items) == 2 and len({item["id"] for item in items}) == 2, items
        assert {item["issued"]["date-parts"][0][0] for item in items} == {2000, 2015}, items
        page.select_option("#load-mode", "append")
        drop_files(page, [{"name": "names.bib", "text": METADATA_BIB}])
        helpers.wait_result(page, "074111")
        helpers.expect_count(page, 3)
        items = csl_items(page)
        assert len(items) == 3 and len({item["id"] for item in items}) == 3, items
        page.select_option("#load-mode", "replace")
        checks.append("Mixed .bib/.ris files and subsequent BibTeX append preserve all references with distinct IDs")

        page.locator("#source").fill(METADATA_BIB)
        expect(page.locator("#copy")).to_be_disabled()
        page.locator("#convert").click()
        helpers.wait_result(page)
        item, = csl_items(page)
        assert item.get("citation-label") == "metadata_fixture", item
        assert strip_markup(item["title"]) == "Metadata checks for B97M-V, DNA and eV", item
        assert item.get("page", item.get("number", "")) == "074111", item
        assert item["issued"]["date-parts"][0][0] == 2026, item
        authors = item["author"]
        assert len(authors) == 4, authors
        assert authors[0]["family"] == "García" and authors[0]["given"] == "María", authors
        assert authors[1]["given"] == "John", authors
        assert (authors[1].get("non-dropping-particle", "") + " " + authors[1]["family"]).strip() == "von Neumann", authors
        assert authors[2]["family"] == "Doe" and authors[2]["given"] == "Jane" and authors[2]["suffix"].rstrip(".") == "Jr", authors
        assert authors[3] == {"literal": "Research and Development Group"}, authors
        page.locator('[data-format="text"]').click()
        expect(page.locator("#output")).to_contain_text("B97M-V")
        expect(page.locator("#output")).to_contain_text("DNA")
        expect(page.locator("#output")).to_contain_text("eV")
        expect(page.locator("#output")).to_contain_text("074111")
        checks.append("Pasted BibTeX preserves macro concatenation, citation keys, TeX accents, corporate/von/Jr names, protected capitals and article-number zeros")

        page.select_option("#input-format", "bibtex")
        page.locator("#source").fill(CROSSREF_BIB)
        page.locator("#convert").click()
        helpers.wait_result(page)
        items = csl_items(page)
        assert len(items) == 2, items
        chapter, = [item for item in items if item["type"] == "chapter"]
        assert strip_markup(chapter["container-title"]) == "A Synthetic Reference Book", chapter
        assert chapter["publisher"] == "Example Press" and chapter["issued"]["date-parts"][0][0] == 2024, chapter
        assert chapter["author"][0]["family"] == "Writer", chapter
        assert chapter["citation-label"] == "chapter_fixture", chapter
        checks.append("Explicit BibTeX mode resolves a later crossref parent while retaining the separately entered book")

        page.select_option("#input-format", "ris")
        expect(page.locator("#diagnostics")).not_to_be_empty(timeout=20000)
        expect(page.locator("#copy")).to_be_disabled()
        page.select_option("#input-format", "auto")
        helpers.wait_result(page)
        helpers.expect_count(page, 2)
        checks.append("An incompatible explicit input format is rejected and automatic detection restores the BibTeX result")

        page.select_option("#encoding", "shift_jis")
        japanese = r"""@article{japanese_fixture, author={{計算化学研究会}}, title={ローカル処理の試験}, journal={試験誌}, year={2026}, volume={1}, pages={1--2}}"""
        page.locator("#ris-files").set_input_files({
            "name": "japanese.bib", "mimeType": "text/plain", "buffer": japanese.encode("cp932")
        })
        helpers.wait_result(page, "計算化学研究会")
        item, = csl_items(page)
        assert item["author"] == [{"literal": "計算化学研究会"}], item
        page.select_option("#encoding", "utf-8")
        checks.append("The selected Shift_JIS encoding also applies to .bib files with Japanese corporate authors")

        page.locator("#source").fill(NEB_BIB)
        expect(page.locator("#copy")).to_be_disabled()
        page.locator("#convert").click()
        helpers.wait_result(page, "9901")
        page.locator('[data-format="text"]').click()
        page.locator("#copy").click()
        expect(page.locator("#status")).to_contain_text("コピーしました")
        assert "Henkelman" in page.evaluate("navigator.clipboard.readText()")
        page.locator('[data-format="latex"]').click()
        expect(page.locator("#output")).to_contain_text(r"\textit{")
        page.locator('[data-format="csl-json"]').click()
        with page.expect_download() as download:
            page.locator("#download").click()
        saved = json.loads(Path(download.value.path()).read_text())
        assert saved[0]["citation-label"] == "henkelman2000", saved
        page.locator('[data-format="html"]').click()
        page.locator("#copy").click()
        expect(page.locator("#status")).to_contain_text("書式付きの引用文献をコピーしました")
        types = page.evaluate("navigator.clipboard.read().then(items=>items.flatMap(item=>item.types))")
        assert "text/html" in types and "text/plain" in types, types
        checks.append("BibTeX results retain stale-copy protection, rich/text clipboard, LaTeX and downloadable CSL-JSON")

        malformed = NEB_BIB + '\n@article{broken, title = {Unclosed title}\n'
        drop_files(page, [{"name": "broken.bib", "text": malformed}])
        expect(page.locator("#diagnostics")).not_to_be_empty(timeout=20000)
        expect(page.locator("#copy")).to_be_disabled()
        expect(page.locator("#download")).to_be_disabled()
        checks.append("Malformed BibTeX after a valid entry shows an error instead of silently exporting partial results")

        payload = NEB_BIB.replace("A climbing image nudged elastic band method for finding saddle points and minimum energy paths",
                                 '<img src="https://example.invalid/' + SENTINEL + '" onerror="window.bibtexXss=1">Local markup test')
        drop_files(page, [{"name": "markup.bib", "text": payload}])
        helpers.wait_result(page)
        assert page.locator("#output img, #output script, #output iframe").count() == 0
        assert page.evaluate("window.bibtexXss || 0") == 0
        checks.append("Untrusted HTML contained in BibTeX cannot run scripts or request an external image")

        page.select_option("#sample", "bibtex-all")
        page.locator("#load-sample").click()
        helpers.wait_result(page, "074111")
        helpers.expect_count(page, 3)
        expect(page.locator("#source")).to_have_value(re.compile(r"@article", re.I))
        page.set_viewport_size({"width": 390, "height": 844})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if args.screenshots:
            page.screenshot(path=str(args.screenshots / "bibtex-mobile.png"), full_page=True, animations="disabled")
        page.set_viewport_size({"width": 1280, "height": 960})
        if args.screenshots:
            page.screenshot(path=str(args.screenshots / "bibtex-desktop.png"), full_page=True, animations="disabled")
        checks.append("The three-paper BibTeX demo is editable and the extended controls fit a 390px screen")

        page.locator("#source").fill(helpers.NEB)
        page.locator("#convert").click()
        helpers.wait_result(page, "9901")
        page.locator('[data-format="text"]').click()
        expect(page.locator("#detected-format")).to_have_text(re.compile(r"RIS"))
        expect(page.locator("#output")).to_have_text(helpers.NEB_EXPECTED["acs"])
        checks.append("Existing RIS paste/conversion still produces the exact ACS reference after using BibTeX")

        page.locator("#clear").click()
        expect(page.locator("#source")).to_have_value("")
        expect(page.locator("#copy")).to_be_disabled()
        state = page.evaluate("JSON.stringify({local:{...localStorage},session:{...sessionStorage}})")
        assert SENTINEL not in state
        origin = urlsplit(url)
        for request in requests:
            parsed = urlsplit(request["url"])
            if parsed.scheme in {"http", "https"}:
                assert (parsed.scheme, parsed.netloc) == (origin.scheme, origin.netloc), request
                assert request["method"] == "GET", request
            assert not request["body"] and SENTINEL not in request["url"], request
        assert not failures, failures
        checks.append("No input-bearing request, external request, browser storage persistence, WebSocket or JavaScript exception occurred")
        browser.close()

    report = {"passed": len(checks), "checks": checks, "network_requests": len(requests),
              "javascript_errors": failures, "target": url}
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(checks)} BibTeX browser acceptance checks passed")


if __name__ == "__main__":
    main()
