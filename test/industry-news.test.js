const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { SOURCES, REFRESH_AFTER_MS, parseFeed, toPlainText, safeLink, createNewsService } = require("../services/industryNews");

const source = (id) => SOURCES.find((item) => item.id === id);

const RSS = `<?xml version="1.0"?><rss><channel>
<title>Cosmetics Business</title><link>https://www.cosmeticsbusiness.com/</link>
<item><title><![CDATA[Saie expands to Sephora Europe &amp; more]]></title>
<link>https://www.cosmeticsbusiness.com/saie-expands</link>
<description>&lt;p&gt;The brand &lt;strong&gt;grows&lt;/strong&gt;.&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;</description>
<pubDate>Tue, 08 Dec 2026 12:17:00 +0000</pubDate></item>
<item><title>Off-site link</title><link>https://evil.example/phish</link><pubDate>Tue, 08 Dec 2026 12:00:00 +0000</pubDate></item>
<item><title>Script link</title><link>javascript:alert(1)</link></item>
<item><title>Plain http</title><link>http://www.cosmeticsbusiness.com/insecure</link></item>
<item><title>Duplicate</title><link>https://www.cosmeticsbusiness.com/saie-expands</link></item>
<item><title>Older story</title><link>https://www.cosmeticsbusiness.com/older</link><pubDate>not a date</pubDate></item>
</channel></rss>`;

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><title>GOV.UK</title>
<link rel="self" href="https://www.gov.uk/search.atom"/>
<entry><title>Cosmetic cowboys crackdown continues with new restrictions</title>
<link rel="alternate" type="text/html" href="https://www.gov.uk/government/news/cosmetic-cowboys"/>
<updated>2026-10-21T08:58:00+01:00</updated><summary type="html">New rules for non-surgical cosmetic procedures.</summary></entry>
<entry><title>Career Insight: From Pupil Barrister to HMRC Lawyer</title>
<link rel="alternate" type="text/html" href="https://www.gov.uk/government/case-studies/career-insight"/>
<updated>2026-11-20T11:17:19+00:00</updated><summary type="html"/></entry>
</feed>`;

test("RSS items become plain text with publisher-only https links", () => {
  const items = parseFeed(RSS, source("cosmetics-business"));
  assert.deepEqual(items.map((item) => item.title), ["Saie expands to Sephora Europe & more", "Older story"]);
  assert.equal(items[0].summary, "The brand grows.");
  assert.equal(items[0].publishedAt, "2026-12-08T12:17:00.000Z");
  assert.equal(items[0].sourceName, "Cosmetics Business");
  assert.equal(items[0].category, "industry");
  assert.equal(items[1].publishedAt, null);
});

test("Atom entries use the alternate link and source filters drop unrelated news", () => {
  const items = parseFeed(ATOM, source("gov-uk-news"));
  assert.equal(items.length, 1);
  assert.equal(items[0].link, "https://www.gov.uk/government/news/cosmetic-cowboys");
  assert.equal(items[0].category, "regulation");
  assert.equal(items[0].summary, "New rules for non-surgical cosmetic procedures.");
});

test("WordPress boilerplate is removed from summaries", () => {
  const xml = `<rss><channel><item><title>Cosmetics news</title><link>https://www.globalcosmeticsnews.com/a/</link>
    <description><![CDATA[<p>Beauty brand expands.</p><p>The post <a href="https://www.globalcosmeticsnews.com/a/">Cosmetics news</a> appeared first on <a href="https://www.globalcosmeticsnews.com">Global Cosmetics News</a>.</p>]]></description></item></channel></rss>`;
  assert.equal(parseFeed(xml, source("global-cosmetics-news"))[0].summary, "Beauty brand expands.");
});

test("Premium Beauty News keeps only the English versions", () => {
  const xml = `<rss><channel>
    <item><title>English</title><link>https://www.premiumbeautynews.com/en/story,1</link></item>
    <item><title>Français</title><link>https://www.premiumbeautynews.com/fr/histoire,2</link></item>
  </channel></rss>`;
  assert.deepEqual(parseFeed(xml, source("premium-beauty-news")).map((item) => item.title), ["English"]);
});

test("links and text are sanitised", () => {
  const hosts = ["www.gov.uk"];
  assert.equal(safeLink("https://www.gov.uk/a?b=1&amp;c=2", hosts), "https://www.gov.uk/a?b=1&c=2");
  assert.equal(safeLink("https://user:pw@www.gov.uk/a", hosts), null);
  assert.equal(safeLink("https://www.gov.uk.evil.example/a", hosts), null);
  assert.equal(safeLink("data:text/html,hi", hosts), null);
  assert.equal(toPlainText("&lt;img src=x onerror=alert(1)&gt;Hello &#8220;you&#8221; &#0;", 100), "Hello “you”");
  assert.equal(toPlainText("word ".repeat(200), 30).length <= 30, true);
});

function fakeFetch(bodies) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const body = bodies[url];
    if (body instanceof Error) throw body;
    if (body == null) return { ok: false, status: 503, headers: new Map() };
    return { ok: true, status: 200, headers: new Map(), text: async () => body };
  };
  return { impl, calls };
}

test("the service merges sources newest first, caches, and refreshes in the background", async () => {
  const sources = [source("cosmetics-business"), source("gov-uk-news")];
  const { impl, calls } = fakeFetch({ [sources[0].url]: RSS, [sources[1].url]: ATOM });
  let clock = Date.parse("2026-12-08T13:00:00Z");
  const service = createNewsService({ fetchImpl: impl, now: () => clock, sources, logger: {} });

  const first = await service.getNews();
  assert.deepEqual(first.items.map((item) => item.title), ["Saie expands to Sephora Europe & more", "Cosmetic cowboys crackdown continues with new restrictions", "Older story"]);
  assert.equal(first.fetchedAt, "2026-12-08T13:00:00.000Z");
  assert.equal(first.sources.every((item) => item.ok), true);
  assert.equal("fetchedAtMs" in first, false);
  assert.equal(calls.length, 2);

  await service.getNews();
  assert.equal(calls.length, 2, "a fresh cache is not refetched");

  clock += REFRESH_AFTER_MS + 1;
  const stale = await service.getNews();
  assert.equal(stale.fetchedAt, "2026-12-08T13:00:00.000Z", "stale news is served while refreshing");
  await service.refresh();
  assert.equal(calls.length, 4);
});

test("a source that fails keeps its last good stories and is reported as unavailable", async () => {
  const sources = [source("cosmetics-business"), source("gov-uk-news")];
  const bodies = { [sources[0].url]: RSS, [sources[1].url]: ATOM };
  const { impl } = fakeFetch(bodies);
  let clock = 0;
  const warnings = [];
  const service = createNewsService({ fetchImpl: impl, now: () => clock, sources, logger: { warn: (message) => warnings.push(message) } });
  await service.getNews();
  bodies[sources[1].url] = new Error("timeout");
  delete bodies[sources[0].url];
  clock += REFRESH_AFTER_MS + 1;
  await service.refresh();
  const news = await service.getNews();
  assert.equal(news.items.length, 3);
  assert.deepEqual(news.sources.map((item) => item.ok), [false, false]);
  assert.equal(warnings.length, 2);
});

test("oversized feeds are rejected", async () => {
  const sources = [source("cosmetics-business")];
  const impl = async () => ({ ok: true, status: 200, headers: new Map([["content-length", String(5 * 1024 * 1024)]]), text: async () => RSS });
  const service = createNewsService({ fetchImpl: impl, sources, logger: {} });
  const news = await service.getNews();
  assert.equal(news.items.length, 0);
  assert.equal(news.sources[0].ok, false);
});

test("every source is https and its homepage is on its own site", () => {
  for (const item of SOURCES) {
    const feed = new URL(item.url);
    assert.equal(feed.protocol, "https:");
    assert.ok(item.hosts.includes(feed.hostname), item.id);
    assert.ok(item.hosts.includes(new URL(item.homepage).hostname), item.id);
  }
});

test("the news page is signed-in only, links out safely and names the publishers", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/news.html"), "utf8");
  const script = fs.readFileSync(path.join(__dirname, "../public/js/news.js"), "utf8");
  const routes = fs.readFileSync(path.join(__dirname, "../routes/newsRoutes.js"), "utf8");
  assert.match(html, /data-di-active-nav="news"/);
  assert.match(html, /doesn't write, edit or check them/);
  assert.match(script, /requireAuth\(\)/);
  assert.match(script, /rel = "noopener noreferrer"/);
  assert.doesNotMatch(script, /innerHTML/);
  assert.match(routes, /router\.get\("\/", protectMerchant, getIndustryNews\)/);
});
