// Industry news page: headlines from named publishers, newest first.
requireAuth();

(function () {
  const list = document.getElementById("newsList");
  const empty = document.getElementById("newsEmpty");
  const updated = document.getElementById("newsUpdated");
  const sourcesList = document.getElementById("newsSources");
  const filterButtons = Array.from(document.querySelectorAll("[data-news-filter]"));
  const CATEGORY_FALLBACK = { industry: "Industry", regulation: "Regulation", safety: "Safety recalls" };

  let stories = [];
  let categories = CATEGORY_FALLBACK;
  let activeFilter = "all";

  const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" });
  const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
  const londonDay = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(date);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // Links come from the server, which only keeps https links on each
  // publisher's own site. Check again before putting one in the page.
  function isSafeLink(value) {
    try { return new URL(value).protocol === "https:"; } catch { return false; }
  }

  function describeDate(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const today = londonDay(new Date());
    const yesterday = londonDay(new Date(Date.now() - 86400000));
    const day = londonDay(date);
    if (day === today) return `Today, ${timeFormat.format(date)}`;
    if (day === yesterday) return `Yesterday, ${timeFormat.format(date)}`;
    return dayFormat.format(date);
  }

  function renderStories() {
    list.replaceChildren();
    const visible = stories.filter((story) => activeFilter === "all" || story.category === activeFilter);
    for (const story of visible) {
      if (!isSafeLink(story.link)) continue;
      const item = el("li", "news-item");
      const meta = el("p", "news-meta");
      meta.append(el("span", `news-tag news-tag-${story.category}`, categories[story.category] || story.category));
      meta.append(el("span", "news-source", story.sourceName));
      const when = describeDate(story.publishedAt);
      if (when) {
        const time = el("time", "news-date", when);
        time.dateTime = story.publishedAt;
        meta.append(time);
      }
      const heading = el("h3", "news-title");
      const link = el("a", null, story.title);
      link.href = story.link;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(el("span", "visually-hidden", ` (opens ${story.sourceName} in a new tab)`));
      heading.append(link);
      item.append(meta, heading);
      if (story.summary) item.append(el("p", "news-summary", story.summary));
      list.append(item);
    }
    const shown = list.children.length;
    empty.hidden = shown > 0;
    if (!shown) {
      empty.textContent = activeFilter === "all"
        ? "No stories are available right now. Please check back later."
        : `No ${String(categories[activeFilter] || activeFilter).toLowerCase()} stories right now.`;
    }
  }

  function renderSources(sources) {
    sourcesList.replaceChildren();
    for (const source of sources || []) {
      const item = el("li", "news-source-item");
      if (isSafeLink(source.homepage)) {
        const link = el("a", null, source.name);
        link.href = source.homepage;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        item.append(link);
      } else {
        item.append(el("strong", null, source.name));
      }
      item.append(el("span", "news-source-about", ` – ${source.about}.`));
      if (!source.ok) item.append(el("span", "news-source-down", " Couldn't be reached at the last update."));
      sourcesList.append(item);
    }
  }

  function setFilter(value) {
    activeFilter = value;
    for (const button of filterButtons) {
      button.setAttribute("aria-pressed", String(button.dataset.newsFilter === value));
    }
    renderStories();
  }

  filterButtons.forEach((button) => {
    button.addEventListener("click", () => setFilter(button.dataset.newsFilter));
  });

  async function load() {
    try {
      const data = await apiRequest("/api/news");
      stories = Array.isArray(data.items) ? data.items : [];
      categories = { ...CATEGORY_FALLBACK, ...(data.categories || {}) };
      const fetched = data.fetchedAt ? new Date(data.fetchedAt) : null;
      const todayCount = stories.filter((story) => story.publishedAt && londonDay(new Date(story.publishedAt)) === londonDay(new Date())).length;
      updated.textContent = fetched && !Number.isNaN(fetched.getTime())
        ? `Last updated: ${describeDate(data.fetchedAt)}. ${todayCount} new ${todayCount === 1 ? "story" : "stories"} today.`
        : "Updated recently.";
      renderSources(data.sources);
      renderStories();
    } catch (error) {
      updated.textContent = error.message || "Industry news is unavailable right now.";
      empty.hidden = false;
      empty.textContent = "Industry news couldn't be loaded. Please try again later.";
    } finally {
      list.setAttribute("aria-busy", "false");
    }
  }

  load();
})();
