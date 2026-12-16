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
    try {
      const name = JSON.parse(localStorage.getItem("merchantData") || "null")?.ownerName;
      if (name) document.getElementById("onboardingName").textContent = `, ${String(name).split(" ")[0]}`;
    } catch { /* no saved name */ }

    // Lead with the route the merchant chose at sign-up.
    const preferred = shopify.state === "connected" || platformType === "shopify" ? "shopify" : "custom";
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
    else if (counts.products || counts.customers) dataText = `So far: ${plural(counts.products, "product", "products")} and ${plural(counts.customers, "customer", "customers")}. Import purchases to see sales.`;
    else dataText = "No data yet.";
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

  apiRequest("/api/merchants/onboarding")
    .then(render)
    .catch((error) => {
      summary.textContent = error.message || "We couldn't check your setup. Refresh the page to try again.";
    });
})();
