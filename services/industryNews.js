// Daily skincare industry news, read from the publishers' own RSS and Atom feeds.
//
// Every story links back to the publisher. Only links on the publisher's own
// site are kept, titles and summaries are reduced to plain text, and nothing
// is rewritten. The fetched list is cached in memory and refreshed in the
// background when it is older than REFRESH_AFTER_MS.

const SOURCES = Object.freeze([
  {
    id: "cosmetics-business",
    name: "Cosmetics Business",
    category: "industry",
    url: "https://www.cosmeticsbusiness.com/rss",
    homepage: "https://www.cosmeticsbusiness.com/",
    hosts: ["www.cosmeticsbusiness.com", "cosmeticsbusiness.com"],
    about: "UK beauty trade publication"
  },
  {
    id: "premium-beauty-news",
    name: "Premium Beauty News",
    category: "industry",
    url: "https://www.premiumbeautynews.com/spip.php?page=backend",
    homepage: "https://www.premiumbeautynews.com/en/",
    hosts: ["www.premiumbeautynews.com"],
    about: "Beauty industry trade news",
    // The feed mixes English and French versions of each story.
    keep: (item) => /^https:\/\/www\.premiumbeautynews\.com\/en\//.test(item.link)
  },
  {
    id: "global-cosmetics-news",
    name: "Global Cosmetics News",
    category: "industry",
    url: "https://www.globalcosmeticsnews.com/feed/",
    homepage: "https://www.globalcosmeticsnews.com/",
    hosts: ["www.globalcosmeticsnews.com", "globalcosmeticsnews.com"],
    about: "Cosmetics business news",
    // The site also covers general fashion and logistics stories.
    keep: (item) => /beauty|cosmetic|skin|fragrance|perfume|make-?up|personal care|toiletr|serum|spf|sun ?care|ingredient|sephora|boots|superdrug|space nk/i
      .test(`${item.title} ${item.summary}`)
  },
  {
    id: "gov-uk-news",
    name: "GOV.UK",
    category: "regulation",
    url: "https://www.gov.uk/search/news-and-communications.atom?keywords=cosmetics&order=updated-newest",
    homepage: "https://www.gov.uk/search/news-and-communications?keywords=cosmetics",
    hosts: ["www.gov.uk"],
    about: "UK government news about cosmetics",
    // A keyword search also returns unrelated government news.
    keep: (item) => /cosmetic|beauty|skin|toiletr|aesthetic|tattoo|filler|fragrance|perfume|sun ?cream|sunscreen/i
      .test(`${item.title} ${item.summary}`)
  },
  {
    id: "gov-uk-recalls",
    name: "GOV.UK Product Safety Alerts",
    category: "safety",
    url: "https://www.gov.uk/product-safety-alerts-reports-recalls.atom?product_category%5B%5D=cosmetics",
    homepage: "https://www.gov.uk/product-safety-alerts-reports-recalls?product_category%5B%5D=cosmetics",
    hosts: ["www.gov.uk"],
    about: "Office for Product Safety and Standards recalls and alerts for cosmetics"
  }
]);

const CATEGORY_LABELS = Object.freeze({
  industry: "Industry",
  regulation: "Regulation",
  safety: "Safety recalls"
});

const REFRESH_AFTER_MS = 3 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10 * 1000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS_PER_SOURCE = 12;
const MAX_TITLE = 220;
const MAX_SUMMARY = 320;
const USER_AGENT = "DermaInsightNews/1.0 (+https://dermainsight.co.uk)";

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…", pound: "£", euro: "€" };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code) => {
    if (code[0] === "#") {
      const point = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      if (!Number.isFinite(point) || point < 1 || point > 0x10ffff) return "";
      try { return String.fromCodePoint(point); } catch { return ""; }
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, code.toLowerCase()) ? NAMED_ENTITIES[code.toLowerCase()] : match;
  });
}

// Feed text may be escaped HTML, CDATA, or both. The result is plain text.
function toPlainText(raw, maxLength) {
  if (!raw) return "";
  let text = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  text = decodeEntities(text);
  text = text.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ");
  text = decodeEntities(text).replace(/<[^>]*>/g, " ");
  text = text.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").replace(/ ([.,;:!?])/g, "$1").trim();
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1).replace(/\s+\S*$/, "")}…`;
  }
  return text;
}

function firstTag(block, names) {
  for (const name of names) {
    const match = block.match(new RegExp(`<${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${name}>)`, "i"));
    if (match && match[1] && match[1].trim()) return match[1];
  }
  return "";
}

function atomLink(block) {
  const links = block.match(/<link\b[^>]*>/gi) || [];
  let fallback = "";
  for (const tag of links) {
    const href = tag.match(/\bhref\s*=\s*"([^"]*)"|\bhref\s*=\s*'([^']*)'/i);
    if (!href) continue;
    const value = href[1] ?? href[2];
    const rel = tag.match(/\brel\s*=\s*["']([^"']*)["']/i);
    if (!rel || rel[1] === "alternate") return value;
    if (!fallback) fallback = value;
  }
  return fallback;
}

// Only https links on the publisher's own site are allowed through.
function safeLink(raw, hosts) {
  const value = decodeEntities(String(raw || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim());
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || !hosts.includes(url.hostname) || url.username || url.password) return null;
  return url.href;
}

function parseDate(raw) {
  const text = toPlainText(raw, 100);
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseFeed(xml, source) {
  if (typeof xml !== "string") return [];
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  const items = [];
  const seen = new Set();
  for (const block of blocks) {
    const isAtom = /^<entry\b/i.test(block);
    const title = toPlainText(firstTag(block, ["title"]), MAX_TITLE);
    const link = safeLink(isAtom ? atomLink(block) : firstTag(block, ["link", "guid"]), source.hosts);
    if (!title || !link || seen.has(link)) continue;
    // WordPress feeds end each summary with "The post … appeared first on …".
    const summary = toPlainText(
      toPlainText(firstTag(block, isAtom ? ["summary", "content"] : ["description", "summary"]), 4000)
        .replace(/\s*The post .{0,400}? appeared first on .{0,120}?\.?$/, ""),
      MAX_SUMMARY
    );
    const publishedAt = parseDate(firstTag(block, isAtom ? ["published", "updated"] : ["pubDate", "dc:date", "published", "updated"]));
    const item = { title, link, summary: summary === title ? "" : summary, publishedAt };
    if (source.keep && !source.keep(item)) continue;
    seen.add(link);
    items.push({
      ...item,
      publishedAt: publishedAt ? publishedAt.toISOString() : null,
      sourceId: source.id,
      sourceName: source.name,
      category: source.category
    });
  }
  return items.slice(0, MAX_ITEMS_PER_SOURCE);
}

async function readLimited(response, limit) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error("Feed too large");
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text) > limit) throw new Error("Feed too large");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new Error("Feed too large");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function fetchSource(source, fetchImpl) {
  const response = await fetchImpl(source.url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9" },
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseFeed(await readLimited(response, MAX_FEED_BYTES), source);
}

function sortNewestFirst(items) {
  return items.sort((a, b) => {
    const timeA = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const timeB = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return timeB - timeA;
  });
}

function publicSource(source) {
  return { id: source.id, name: source.name, category: source.category, homepage: source.homepage, about: source.about };
}

function createNewsService({ fetchImpl = globalThis.fetch, now = () => Date.now(), sources = SOURCES, logger = console } = {}) {
  let snapshot = null;
  let inFlight = null;

  async function refresh() {
    const results = await Promise.allSettled(sources.map((source) => fetchSource(source, fetchImpl)));
    const previousBySource = new Map();
    for (const item of snapshot?.items || []) {
      if (!previousBySource.has(item.sourceId)) previousBySource.set(item.sourceId, []);
      previousBySource.get(item.sourceId).push(item);
    }
    const items = [];
    const status = sources.map((source, index) => {
      const result = results[index];
      if (result.status === "fulfilled") {
        items.push(...result.value);
        return { ...publicSource(source), ok: true, stories: result.value.length };
      }
      logger.warn?.(`NEWS FEED ${source.id} unavailable: ${result.reason?.message || result.reason}`);
      // Keep the last good stories from a source that is briefly down.
      const kept = previousBySource.get(source.id) || [];
      items.push(...kept);
      return { ...publicSource(source), ok: false, stories: kept.length };
    });
    snapshot = { items: sortNewestFirst(items), sources: status, fetchedAt: new Date(now()).toISOString(), fetchedAtMs: now() };
    return snapshot;
  }

  function startRefresh() {
    if (!inFlight) {
      inFlight = refresh().finally(() => { inFlight = null; });
    }
    return inFlight;
  }

  async function getNews() {
    if (!snapshot) {
      await startRefresh();
    } else if (now() - snapshot.fetchedAtMs > REFRESH_AFTER_MS) {
      // Serve the cached list now and refresh it for the next request.
      startRefresh().catch((error) => logger.error?.("NEWS REFRESH ERROR:", error));
    }
    const { fetchedAtMs, ...rest } = snapshot;
    return { ...rest, categories: CATEGORY_LABELS };
  }

  return { getNews, refresh: startRefresh };
}

module.exports = {
  SOURCES,
  CATEGORY_LABELS,
  REFRESH_AFTER_MS,
  parseFeed,
  toPlainText,
  safeLink,
  createNewsService
};
