import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  catalogPullUpdate,
  parseLibraryPage,
  parsePullLabel,
  parsePulls,
  parseSearchHtml,
  parseUpdatedIso,
} from "./ollama-library.js";

const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/ollama");

function fixture(name: string): string {
  return readFileSync(resolve(fixtures, name), "utf8");
}

describe("parsePulls", () => {
  it("parses compact Ollama labels", () => {
    assert.equal(parsePulls("947.8K"), 947_800);
    assert.equal(parsePulls("23.5M"), 23_500_000);
    assert.equal(parsePulls("9,949"), 9949);
    assert.equal(parsePulls("0"), 0);
  });
});

describe("parsePullLabel", () => {
  it("reads the legacy Pulls label", () => {
    assert.equal(parsePullLabel(fixture("search-card-pulls.html")), "24.6M");
    assert.equal(parsePullLabel(fixture("library-pulls.html")), "24.6M");
  });

  it("reads a Downloads label on cards and library pages", () => {
    assert.equal(parsePullLabel(fixture("search-card-downloads-label.html")), "473.6K");
    assert.equal(parsePullLabel(fixture("library-gemma4-downloads.html")), "31.8M");
    assert.equal(parsePullLabel(fixture("library-deepseek-v4-flash-downloads.html")), "473.6K");
  });

  it("reads current search cards that only expose a downloads title", () => {
    assert.equal(parsePullLabel(fixture("search-card-downloads-title.html")), "31.8M");
  });

  it("returns null when a cloud card omits the count", () => {
    assert.equal(parsePullLabel(fixture("search-card-cloud-no-count.html")), null);
  });

  it("returns null for unrelated markup instead of inventing 0", () => {
    assert.equal(parsePullLabel("<div>no count here</div>"), null);
    assert.equal(parsePullLabel('<span class="hidden sm:flex">&nbsp;Downloads</span>'), null);
  });
});

describe("parseSearchHtml", () => {
  it("parses current gemma4 search cards without defaulting to 0", () => {
    const [card] = parseSearchHtml(fixture("search-card-downloads-title.html"));
    assert.equal(card?.name, "gemma4");
    assert.equal(card?.pulls, "31.8M");
    assert.equal(card?.pulls_n, 31_800_000);
    assert.match(card?.description ?? "", /Gemma 4 models/);
    assert.equal(card?.updated, "2mo");
    assert.ok(card?.updated_iso);
    assert.deepEqual(card?.sizes, ["e2b", "e4b", "12b", "26b", "31b"]);
  });

  it("leaves pulls empty when a card has no download count", () => {
    const [card] = parseSearchHtml(fixture("search-card-cloud-no-count.html"));
    assert.equal(card?.name, "deepseek-v4.1-flash");
    assert.equal(card?.pulls, "");
    assert.equal(card?.pulls_n, 0);
  });

  it("still parses legacy Pulls cards", () => {
    const [card] = parseSearchHtml(fixture("search-card-pulls.html"));
    assert.equal(card?.pulls, "24.6M");
    assert.equal(card?.updated, "3 weeks ago");
  });
});

describe("parseLibraryPage", () => {
  it("reads live-style Downloads markup", () => {
    const gemma = parseLibraryPage("gemma4", fixture("library-gemma4-downloads.html"));
    assert.equal(gemma.pulls, "31.8M");
    assert.equal(gemma.pulls_n, 31_800_000);

    const flash = parseLibraryPage("deepseek-v4-flash", fixture("library-deepseek-v4-flash-downloads.html"));
    assert.equal(flash.pulls, "473.6K");
    assert.equal(flash.pulls_n, 473_600);
  });

  it("does not write 0 when the count cannot be parsed", () => {
    const listing = parseLibraryPage("missing", "<html><body>retired</body></html>");
    assert.equal(listing.pulls, "");
    assert.equal(listing.pulls_n, 0);
  });
});

describe("parseUpdatedIso", () => {
  it("reads library and search date titles", () => {
    const libraryIso = parseUpdatedIso(fixture("library-gemma4-downloads.html"));
    assert.ok(libraryIso?.startsWith("2026-10-12"));
    const searchIso = parseUpdatedIso(fixture("search-card-downloads-title.html"));
    assert.ok(searchIso?.startsWith("2026-10-12"));
  });
});

describe("catalogPullUpdate", () => {
  it("applies a newly scraped compact count", () => {
    assert.deepEqual(catalogPullUpdate("24.6M", "31.8M"), { apply: true, value: "31.8M" });
    assert.deepEqual(catalogPullUpdate("444.7K", "473.6K"), { apply: true, value: "473.6K" });
  });

  it("keeps the previous count when markup cannot be parsed", () => {
    assert.deepEqual(catalogPullUpdate("24.6M", ""), { apply: false, reason: "unparsed" });
    assert.deepEqual(catalogPullUpdate("24.6M", "n/a"), { apply: false, reason: "unparsed" });
  });

  it("refuses to overwrite a known count with 0", () => {
    assert.deepEqual(catalogPullUpdate("24.6M", "0"), { apply: false, reason: "zero-drop" });
    assert.deepEqual(catalogPullUpdate("20M", "0"), { apply: false, reason: "zero-drop" });
  });

  it("allows a first-time zero and leaves unchanged values alone", () => {
    assert.deepEqual(catalogPullUpdate(undefined, "0"), { apply: true, value: "0" });
    assert.deepEqual(catalogPullUpdate("31.8M", "31.8M"), { apply: false, reason: "unchanged" });
  });
});
