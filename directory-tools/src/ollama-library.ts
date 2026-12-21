/**
 * Scrape the public Ollama library listing (no official registry API).
 * Search is SSR + HTMX pagination; be polite and identify ourselves.
 *
 * Count markup (as of 2026-12):
 * - Library pages: `<span>31.8M</span>` + `&nbsp;Downloads` (formerly `Pulls`)
 * - Search cards: `title="31,823,892 downloads"` plus a compact `<span>31.8M</span>`
 *   Cloud-only cards may omit the download count entirely.
 */
const UA = "ModelFactsDirectory/0.3 (+https://modelfacts.dev; weekly catalog refresh)";
const BASE = "https://ollama.com";

export interface OllamaListing {
  name: string;
  description: string;
  pulls: string;
  pulls_n: number;
  sizes: string[];
  capabilities: string[];
  updated: string;
  updated_iso: string | null;
  url: string;
}

export type CatalogPullUpdate =
  | { apply: true; value: string }
  | { apply: false; reason: "unchanged" | "unparsed" | "zero-drop" };

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchText(url: string, htmx = false): Promise<string> {
  const headers: Record<string, string> = { "user-agent": UA, accept: "text/html" };
  if (htmx) headers["HX-Request"] = "true";
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GET ${url} → ${res.status}`);
  return await res.text();
}

const COUNT_LABEL = /^(\d+(?:\.\d+)?)\s*([kmb])?$/i;

/** Parse "947.8K", "23.5M", "9,949" → integer. Unparseable input returns 0. */
export function parsePulls(raw: string): number {
  const s = raw.trim().replace(/,/g, "");
  const m = COUNT_LABEL.exec(s);
  if (!m) return 0;
  const n = Number(m[1]);
  const u = (m[2] || "").toLowerCase();
  if (u === "k") return Math.round(n * 1_000);
  if (u === "m") return Math.round(n * 1_000_000);
  if (u === "b") return Math.round(n * 1_000_000_000);
  return Math.round(n);
}

export function isPullCountLabel(raw: string): boolean {
  return COUNT_LABEL.test(raw.trim().replace(/,/g, ""));
}

/** Compact display form matching Ollama cards (`31800000` → `31.8M`). */
export function formatPullCount(n: number): string {
  if (n >= 1_000_000) {
    const v = n / 1_000_000;
    return `${v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    const v = n / 1_000;
    return `${v >= 10 ? v.toFixed(0) : v.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return String(n);
}

/**
 * Read a pull/download count from library-page or search-card HTML.
 * Returns null when the markup is missing or unparseable — never invents `"0"`.
 */
export function parsePullLabel(html: string): string | null {
  const labeled =
    /<span\s*>\s*([^<]+?)\s*<\/span>\s*<span class="hidden sm:flex">(?:&nbsp;|\u00a0|\s)*(?:Pulls|Downloads)<\/span>/i.exec(
      html,
    );
  if (labeled) {
    const label = labeled[1].trim();
    return isPullCountLabel(label) ? label : null;
  }

  const titled =
    /title="([\d,]+)\s+(?:downloads?|pulls?)"[^>]*>[\s\S]{0,500}?<span\s*>\s*([^<]+?)\s*<\/span>/i.exec(
      html,
    );
  if (titled) {
    const compact = titled[2].trim();
    if (isPullCountLabel(compact)) return compact;
    const exact = parsePulls(titled[1]);
    return exact > 0 ? formatPullCount(exact) : titled[1].replace(/,/g, "");
  }

  const exactOnly = /title="([\d,]+)\s+(?:downloads?|pulls?)"/i.exec(html);
  if (exactOnly) {
    const exact = parsePulls(exactOnly[1]);
    return exact > 0 || exactOnly[1].replace(/,/g, "") === "0" ? formatPullCount(exact) : null;
  }

  return null;
}

/**
 * Decide whether a scraped count should replace a catalog value.
 * Unparsed markup and unexpected drops to 0 keep the previous count.
 */
export function catalogPullUpdate(previous: string | undefined, scraped: string): CatalogPullUpdate {
  const next = scraped.trim();
  if (!next || !isPullCountLabel(next)) return { apply: false, reason: "unparsed" };
  const nextN = parsePulls(next);
  const prevN = previous ? parsePulls(previous) : 0;
  if (nextN === 0 && prevN > 0) return { apply: false, reason: "zero-drop" };
  if ((previous ?? "") === next) return { apply: false, reason: "unchanged" };
  return { apply: true, value: next };
}

export function parseUpdatedIso(html: string): string | null {
  const titled = /title="(?:Updated\s+)?([A-Z][a-z]{2,8}\.? \d{1,2}, \d{4}[^"]*)"/.exec(html);
  if (titled) {
    const d = new Date(titled[1]);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const rel = />\s*((?:\d+\s+(?:hour|day|week|month|year)s?\s+ago)|yesterday|today)\s*</i.exec(html);
  if (rel) return relativeToIso(rel[1]);
  const compact = /title="Updated [^"]+"\s*>\s*(\d+\s*(?:mo|[hdwy]))\s*</i.exec(html);
  if (compact) return relativeToIso(compact[1]);
  return null;
}

export function relativeToIso(raw: string, now = new Date()): string {
  const s = raw.trim().toLowerCase();
  const t = now.getTime();
  if (s === "today") return new Date(t).toISOString();
  if (s === "yesterday") return new Date(t - 86_400_000).toISOString();
  const compact = /^(\d+)\s*(h|d|w|mo|y)$/.exec(s);
  if (compact) {
    const n = Number(compact[1]);
    const unit = compact[2];
    const ms =
      unit === "h"
        ? n * 3_600_000
        : unit === "d"
          ? n * 86_400_000
          : unit === "w"
            ? n * 7 * 86_400_000
            : unit === "mo"
              ? n * 30 * 86_400_000
              : n * 365 * 86_400_000;
    return new Date(t - ms).toISOString();
  }
  const m = /^(\d+)\s+(hour|day|week|month|year)s?\s+ago$/.exec(s);
  if (!m) return now.toISOString();
  const n = Number(m[1]);
  const unit = m[2];
  const ms =
    unit === "hour"
      ? n * 3_600_000
      : unit === "day"
        ? n * 86_400_000
        : unit === "week"
          ? n * 7 * 86_400_000
          : unit === "month"
            ? n * 30 * 86_400_000
            : n * 365 * 86_400_000;
  return new Date(t - ms).toISOString();
}

export function withinMonths(iso: string | null, months: number, now = new Date()): boolean {
  if (!iso) return false;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return false;
  return now.getTime() - then <= months * 30 * 86_400_000;
}

function parseDescription(html: string): string {
  const legacy = /<p class="max-w-lg[^"]*">([\s\S]*?)<\/p>/.exec(html);
  const current = /<p class="[^"]*line-clamp-2[^"]*">([\s\S]*?)<\/p>/.exec(html);
  const summary = /id="summary-content">\s*([\s\S]*?)\s*<\/span>/.exec(html);
  return (legacy?.[1] ?? current?.[1] ?? summary?.[1] ?? "").replace(/\s+/g, " ").trim();
}

function parseSizes(html: string): string[] {
  return [
    ...new Set(
      [...html.matchAll(/text-blue-600[^"]*">\s*([0-9.]+[bkm]|e\d+b)\s*</gi)].map((m) => m[1].toLowerCase()),
    ),
  ];
}

function parseCapabilities(html: string): string[] {
  return ["vision", "tools", "thinking", "audio", "embedding", "cloud"].filter((c) =>
    new RegExp(`>${c}<`, "i").test(html),
  );
}

function listingFromHtml(name: string, html: string, description: string): OllamaListing {
  const pullStr = parsePullLabel(html) ?? "";
  const updatedRel =
    /Updated&nbsp;<\/span>\s*<span\s*>([^<]+)<\/span>/.exec(html) ??
    /title="Updated [^"]+"\s*>\s*([^<]+)\s*</.exec(html);
  return {
    name,
    description,
    pulls: pullStr,
    pulls_n: pullStr ? parsePulls(pullStr) : 0,
    sizes: parseSizes(html),
    capabilities: parseCapabilities(html),
    updated: updatedRel?.[1].trim() ?? "",
    updated_iso: parseUpdatedIso(html),
    url: `${BASE}/library/${name}`,
  };
}

function parseCard(block: string): OllamaListing | null {
  const href = /href="\/library\/([^"]+)"/.exec(block);
  if (!href) return null;
  return listingFromHtml(href[1], block, parseDescription(block));
}

export function parseSearchHtml(html: string): OllamaListing[] {
  const items: OllamaListing[] = [];
  const re = /<li\b[^>]*>[\s\S]*?<\/li>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const card = parseCard(m[0]);
    if (card) items.push(card);
  }
  return items;
}

export async function fetchSearchPages(
  sort: "popular" | "newest",
  maxPages = 12,
): Promise<OllamaListing[]> {
  const seen = new Map<string, OllamaListing>();
  for (let page = 1; page <= maxPages; page++) {
    const url = `${BASE}/search?o=${sort}${page > 1 ? `&page=${page}` : ""}`;
    const html = await fetchText(url, page > 1);
    const batch = parseSearchHtml(html);
    if (batch.length === 0) break;
    for (const item of batch) seen.set(item.name, item);
    await sleep(150);
  }
  return [...seen.values()];
}

export function parseLibraryPage(name: string, html: string): OllamaListing {
  return listingFromHtml(name, html, parseDescription(html));
}

export async function fetchLibrary(name: string): Promise<OllamaListing> {
  const html = await fetchText(`${BASE}/library/${name}`);
  return parseLibraryPage(name, html);
}

export async function pauseBetweenFetches(ms = 150): Promise<void> {
  await sleep(ms);
}

/** Library family name from a manifest ollama id (`gemma4:31b` → `gemma4`). */
export function libraryName(ollamaId: string): string {
  return ollamaId.split(":")[0];
}
