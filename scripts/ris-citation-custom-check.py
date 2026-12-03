#!/usr/bin/env python3
"""Focused custom-CSL UI checks, including a deterministic delayed-read race.

Requires the same Python and browser dependencies as ris-citation-browser-check.py.
Run: python scripts/ris-citation-custom-check.py --browser-bin /path/to/chromium
The preview server and Chromium run in the same process for reliable teardown.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parent.parent
MARKER = "LOCAL_CUSTOM_CSL_CHECK_19c472"
CUSTOM = f"""<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" class="in-text">
  <info>
    <title>Local custom CSL check</title>
    <id>https://example.invalid/{MARKER}</id>
    <updated>2026-01-01T00:00:00+00:00</updated>
  </info>
  <citation><layout><text variable="title"/></layout></citation>
  <bibliography><layout prefix="{MARKER}: "><text variable="title"/></layout></bibliography>
</style>
"""
DEPENDENT = f"""<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">
  <info><title>Dependent check</title>
    <id>https://example.invalid/dependent/{MARKER}</id>
    <link rel="independent-parent" href="https://example.invalid/parent/{MARKER}"/>
  </info>
</style>
"""


def load_preview_helpers():
    path = Path(__file__).with_name("ris-citation-browser-check.py")
    spec = importlib.util.spec_from_file_location("ris_citation_browser_check", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("Could not load the browser preview helpers")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def upload_style(page, name, xml):
    page.locator("#custom-style").set_input_files(
        {"name": name, "mimeType": "application/xml", "buffer": xml.encode("utf-8")}
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--browser-bin")
    args = parser.parse_args()
    helpers = load_preview_helpers()
    checks = []
    requests = []
    errors = []

    with helpers.preview_server(args.root) as url, sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=args.browser_bin)
        context = browser.new_context(locale="ja-JP", service_workers="block")
        context.on("request", lambda request: requests.append({
            "url": request.url, "method": request.method, "body": request.post_data or ""
        }))
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("websocket", lambda socket: errors.append("Unexpected WebSocket: " + socket.url))
        page.goto(url)
        expect(page.locator("html")).to_have_attribute("data-citation-ready", "true", timeout=20000)
        page.locator("#source").fill(helpers.NEB)
        page.locator("#convert").click()
        helpers.wait_result(page, "Henkelman")
        page.locator('[data-format="text"]').click()
        page.locator(".advanced > summary").click()
        before_custom = len(requests)

        upload_style(page, "independent-check.csl", CUSTOM)
        helpers.wait_result(page, MARKER)
        expect(page.locator("#custom-state")).to_be_visible()
        expect(page.locator("#custom-name")).to_have_text("適用中：independent-check.csl")
        expect(page.locator("#output")).to_have_text(
            MARKER + ": A climbing image nudged elastic band method for finding saddle points and minimum energy paths"
        )
        checks.append("An independent custom CSL is read locally and determines the bibliography")

        page.locator("#clear-custom").click()
        helpers.wait_result(page, "Henkelman")
        expect(page.locator("#custom-state")).to_be_hidden()
        expect(page.locator("#output")).to_have_text(helpers.NEB_EXPECTED["acs"])
        checks.append("The reset button restores the selected bundled ACS style")

        upload_style(page, "independent-check.csl", CUSTOM)
        helpers.wait_result(page, MARKER)
        page.select_option("#style", "nature")
        helpers.wait_result(page, "Henkelman")
        expect(page.locator("#custom-state")).to_be_hidden()
        expect(page.locator("#output")).to_have_text(helpers.NEB_EXPECTED["nature"])
        checks.append("Choosing a bundled preset clears the active custom CSL")

        upload_style(page, "dependent-check.csl", DEPENDENT)
        expect(page.locator("#diagnostics")).to_contain_text("依存型CSL")
        expect(page.locator("#copy")).to_be_disabled()
        expect(page.locator("#custom-state")).to_be_hidden()
        checks.append("A dependent CSL is rejected without loading its remote parent")

        # Resolve the file bytes but hold the application-facing read promise.
        # This makes the style-switch race reproducible without timing sleeps.
        page.evaluate("""() => {
          const original = File.prototype.arrayBuffer;
          window.__restoreCustomRead = () => { File.prototype.arrayBuffer = original; };
          File.prototype.arrayBuffer = function() {
            if (this.name !== 'delayed-custom.csl') return original.call(this);
            return new Promise((resolve, reject) => {
              original.call(this).then(buffer => {
                window.__releaseCustomRead = () => resolve(buffer);
              }, reject);
            });
          };
        }""")
        upload_style(page, "delayed-custom.csl", CUSTOM)
        page.wait_for_function("typeof window.__releaseCustomRead === 'function'")
        expect(page.locator("#status")).to_have_text("CSLファイルを読み込んでいます…")
        page.select_option("#style", "rsc")
        # End one event-loop turn after releasing the read: the async file and
        # style handlers have resumed before we check whether the custom UI arose.
        page.evaluate("""async () => {
          window.__releaseCustomRead();
          window.__restoreCustomRead();
          await new Promise(resolve => setTimeout(resolve, 0));
        }""")
        expect(page.locator("#custom-state")).to_be_hidden()
        helpers.wait_result(page, "Henkelman")
        expect(page.locator("#output")).to_have_text(helpers.NEB_EXPECTED["rsc"])
        checks.append("A later preset selection cancels an earlier pending custom-file read")

        assert not errors, errors
        assert len(requests) == before_custom, requests[before_custom:]
        assert all(MARKER not in json.dumps(request) for request in requests), requests
        checks.append("Custom-style checks produce no network requests, WebSockets, or browser errors")
        browser.close()

    print(json.dumps({"ok": True, "checks": checks}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
