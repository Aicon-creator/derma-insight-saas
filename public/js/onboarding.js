// Getting started: a setup checklist built from the merchant's own counts.
requireAuth();

(function () {
  const summary = document.getElementById("onboardingSummary");
  const meter = document.getElementById("onboardingMeterFill");
  const TRACKED = ["account", "data", "skinProfiles", "checkIns"];
  const n = (value) => Number(value || 0).toLocaleString("en-GB");
  const plural = (count, one, many) => `${n(count)} ${count === 1 ? one : many}`;

  function setStep(key, done, text) {
    const step = document.querySelector(`.onboarding-step[data-step="${key}"]`);
    if (!step) return;
    step.classList.toggle("is-done", Boolean(done));
    const state = step.querySelector("[data-state]");
    if (state) state.textContent = text || "";
    const heading = step.querySelector("h3");
    let label = heading.querySelector(".visually-hidden");
    if (!label) { label = document.createElement("span"); label.className = "visually-hidden"; heading.prepend(label); }
    label.textContent = done ? "Done: " : "To do: ";
  }

  function render(data) {
    const { counts, steps, shopify, platformType } = data;
    const tiktok = data.tiktok || {};
    try {
      const name = JSON.parse(localStorage.getItem("merchantData") || "null")?.ownerName;
      if (name) document.getElementById("onboardingName").textContent = `, ${String(name).split(" ")[0]}`;
    } catch { /* no saved name */ }

    // Lead with the route the merchant chose at sign-up.
    const preferred = shopify.state === "connected" || shopify.lastImportAt || platformType === "shopify" ? "shopify"
      : tiktok.state === "connected" || tiktok.lastImportAt || platformType === "tiktok" ? "tiktok" : "custom";
    document.querySelectorAll("[data-primary-for]").forEach((link) => {
      const isPrimary = link.dataset.primaryFor === preferred;
      link.classList.toggle("btn-primary", isPrimary);
      link.classList.toggle("btn-secondary", !isPrimary);
    });

    setStep("account", true, "Done.");

    let dataText;
    if (steps.data) dataText = `Done: ${plural(counts.products, "product", "products")}, ${plural(counts.customers, "customer", "customers")} and ${plural(counts.purchases, "purchase", "purchases")}.`;
    else if (shopify.state === "connected" && shopify.lastSyncStatus !== "complete") dataText = "Shopify is connected. Run your first sync in Settings.";
    else if (shopify.state === "reconnect_required") dataText = "Shopify needs reconnecting in Settings.";
    else if (tiktok.state === "connected" && tiktok.lastSyncStatus !== "complete") dataText = "TikTok Shop is connected. Run your first sync in Settings.";
    else if (tiktok.state === "reconnect_required") dataText = "TikTok Shop needs reconnecting in Settings.";
    else if (counts.products || counts.customers) dataText = `So far: ${plural(counts.products, "product", "products")} and ${plural(counts.customers, "customer", "customers")}. Import purchases to see sales.`;
    else dataText = data.sample?.loaded ? "No data of your own yet. Remove the sample data when you're ready to add it." : "No data yet.";
    setStep("data", steps.data, dataText);

    setStep("skinProfiles", steps.skinProfiles, steps.skinProfiles
      ? `Done: ${plural(counts.skinProfiles, "customer has", "customers have")} skin tags.`
      : "No skin tags yet. You can skip this step.");

    setStep("dashboard", steps.data, steps.data ? "Your dashboard has data to show." : "Available once your sales data is in.");

    setStep("checkIns", steps.checkIns, steps.checkIns
      ? `Done: ${plural(counts.checkIns, "check-in", "check-ins")} received.`
      : steps.data ? "No check-ins yet." : "Available once your sales data is in.");

    const done = TRACKED.filter((key) => steps[key]).length;
    meter.style.width = `${Math.round((done / TRACKED.length) * 100)}%`;
    summary.textContent = done === TRACKED.length
      ? "You're all set up. Check your dashboard each week to see what's changed."
      : `${done} of ${TRACKED.length} steps done. Pick up where you left off below.`;
  }

  // Sample data card: offered only to an account with no data of its own.
  const sampleCard = document.getElementById("sampleCard");
  const sampleStatus = sampleCard.querySelector("[data-sample-status]");
  const loadBtn = document.getElementById("sampleLoadBtn");
  const viewBtn = document.getElementById("sampleViewBtn");
  const removeBtn = document.getElementById("sampleRemoveBtn");

  function renderSample(sample) {
    sampleCard.hidden = !sample.loaded && !sample.canLoad;
    loadBtn.hidden = sample.loaded;
    viewBtn.hidden = !sample.loaded;
    removeBtn.hidden = !sample.loaded;
    sampleStatus.textContent = sample.loaded ? "Sample data is loaded. Every page now shows the fictional shop." : "";
  }

  async function loadSampleStatus() {
    try { renderSample(await apiRequest("/api/sample-data")); } catch { sampleCard.hidden = true; }
  }

  loadBtn.addEventListener("click", async () => {
    loadBtn.disabled = true;
    sampleStatus.textContent = "Building the sample shop…";
    try {
      const result = await apiRequest("/api/sample-data", { method: "POST" });
      renderSample({ loaded: true });
      sampleStatus.textContent = `${result.message} Added ${n(result.counts.products)} products, ${n(result.counts.customers)} customers and ${n(result.counts.purchases)} purchases.`;
      loadProgress();
      window.dispatchEvent(new CustomEvent("di:sample-data-changed"));
      viewBtn.focus();
    } catch (error) {
      sampleStatus.textContent = error.message;
    } finally { loadBtn.disabled = false; }
  });

  removeBtn.addEventListener("click", async () => {
    if (!window.confirm("Remove all sample data? Your own data isn't affected.")) return;
    removeBtn.disabled = true;
    try {
      const result = await apiRequest("/api/sample-data", { method: "DELETE" });
      await loadSampleStatus();
      sampleStatus.textContent = result.message;
      loadProgress();
      window.dispatchEvent(new CustomEvent("di:sample-data-changed"));
    } catch (error) {
      sampleStatus.textContent = error.message;
    } finally { removeBtn.disabled = false; }
  });

  function loadProgress() {
    apiRequest("/api/merchants/onboarding")
      .then(render)
      .catch((error) => {
        summary.textContent = error.message || "We couldn't check your setup. Refresh the page to try again.";
      });
  }

  loadSampleStatus();
  loadProgress();
})();
