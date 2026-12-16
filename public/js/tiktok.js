// Settings: TikTok Shop connection, sync and Seller Center export import.
(function () {
  const card = document.getElementById("tiktok-connection");
  if (!card || typeof getMerchantToken !== "function" || !getMerchantToken()) return;
  const status = document.getElementById("tiktokStatus");
  const connect = document.getElementById("tiktokConnectBtn");
  const sync = document.getElementById("tiktokSyncBtn");
  const refresh = document.getElementById("tiktokRefreshBtn");
  const disconnect = document.getElementById("tiktokDisconnectBtn");
  const form = document.getElementById("tiktokImportForm");
  const file = document.getElementById("tiktokFile");
  const importBtn = document.getElementById("tiktokImportBtn");
  const result = document.getElementById("tiktokResult");
  const note = document.getElementById("tiktokDataNote");
  let state = null;
  let busy = false;

  const count = (summary, key) => Number.isSafeInteger(summary?.[key]) ? summary[key] : 0;
  const n = (summary, key) => Number.isSafeInteger(summary?.[key]) && summary[key] >= 0 ? summary[key].toLocaleString("en-GB") : "0";
  function summaryText(summary) {
    if (!summary) return "";
    const of = (key, one, many) => `${n(summary, key)} ${count(summary, key) === 1 ? one : many}`;
    const parts = [`${of("ordersProcessed", "order", "orders")} and ${of("productsProcessed", "product", "products")} processed.`,
      `${of("purchasesImported", "purchase line", "purchase lines")} added, ${n(summary, "purchasesUpdated")} updated, ${n(summary, "purchasesUnchanged")} unchanged and ${n(summary, "purchasesRetired")} cancelled or returned removed.`,
      `${of("buyersAdded", "new TikTok buyer", "new TikTok buyers")}.`];
    if (summary.excludedOrders) parts.push(`${of("excludedOrders", "unpaid, on-hold or cancelled order adds", "unpaid, on-hold or cancelled orders add")} no sales.`);
    if (summary.ordersSkipped) parts.push(`${of("ordersSkipped", "order was", "orders were")} already up to date from the live connection.`);
    if (summary.skippedRows) parts.push(`${of("skippedRows", "non-order row", "non-order rows")} skipped.`);
    return parts.join(" ");
  }

  function controls() {
    const running = busy || state?.syncStatus === "running";
    card.setAttribute("aria-busy", String(running));
    connect.disabled = running || !state?.configured;
    connect.textContent = state?.connected || state?.reconnectRequired ? "Reconnect TikTok Shop" : "Connect TikTok Shop";
    sync.disabled = Boolean(running || !state?.configured || !state?.connected);
    disconnect.disabled = Boolean(running || (!state?.connected && !state?.reconnectRequired));
    refresh.disabled = busy;
    importBtn.disabled = running;
    file.disabled = running;
  }

  async function loadStatus() {
    busy = true; controls();
    try {
      state = await apiRequest("/api/tiktok/status");
      let text;
      if (state.reconnectRequired) text = "Reconnect your TikTok shop to restore access.";
      else if (state.connected) text = `Connected to ${state.shopName || "your TikTok shop"}.`;
      else if (!state.configured) text = "The live TikTok Shop connection is being set up. Until then, import an order export from Seller Center below. It brings in the same orders and products.";
      else text = "Connect your TikTok shop, or import an order export from Seller Center.";
      if (state.syncStatus === "running") text += " A sync is running; refresh shortly.";
      if (["failed", "interrupted"].includes(state.syncStatus)) text += " The last sync didn't finish. Some orders may be saved; it's safe to sync again.";
      if (state.lastSyncAt) text += ` Last sync: ${new Date(state.lastSyncAt).toLocaleString("en-GB")}.`;
      if (state.lastImportAt) text += ` Last export import: ${new Date(state.lastImportAt).toLocaleString("en-GB")}.`;
      status.textContent = text;
      note.textContent = state.dataNote || "";
      if (state.summary && !result.textContent) result.textContent = summaryText(state.summary);
    } catch (error) {
      state = null;
      status.textContent = error.message || "TikTok Shop status couldn't be loaded. Try again.";
    } finally { busy = false; controls(); }
  }

  connect.addEventListener("click", async () => {
    if (busy || connect.disabled) return;
    busy = true; controls(); result.textContent = "Opening TikTok Shop to approve the connection…";
    try {
      const data = await apiRequest("/api/tiktok/connect");
      const url = new URL(data.authorizeUrl);
      if (url.protocol !== "https:" || url.hostname !== "services.tiktokshop.com" || url.pathname !== "/open/authorize") throw new Error("Invalid TikTok Shop authorisation address.");
      window.location.assign(url.href);
    } catch (error) { result.textContent = error.message; busy = false; controls(); }
  });

  sync.addEventListener("click", async () => {
    if (busy || sync.disabled) return;
    busy = true; controls(); result.textContent = "Syncing your TikTok shop. Keep this page open; it can take a minute…";
    let message;
    try {
      const data = await apiRequest("/api/tiktok/sync", { method: "POST" });
      message = `Sync complete. ${summaryText(data.summary)}`;
    } catch (error) {
      message = `${error.message} ${summaryText(error.responseData?.summary)}`.trim();
    } finally { busy = false; await loadStatus(); result.textContent = message; }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || !file.files?.length) { if (!file.files?.length) result.textContent = "Choose the CSV export first."; return; }
    const body = new FormData();
    body.append("file", file.files[0]);
    busy = true; controls(); result.textContent = "Importing your TikTok Shop orders…";
    let message;
    try {
      const data = await apiRequest("/api/tiktok/import", { method: "POST", body });
      message = `Import complete. ${summaryText(data.summary)}`;
      form.reset();
    } catch (error) {
      message = `${error.message} ${summaryText(error.responseData?.summary)}`.trim();
    } finally { busy = false; await loadStatus(); result.textContent = message; }
  });

  refresh.addEventListener("click", () => { if (!busy) loadStatus(); });
  disconnect.addEventListener("click", async () => {
    if (busy || disconnect.disabled) return;
    busy = true; controls();
    try {
      const data = await apiRequest("/api/tiktok/disconnect", { method: "POST" });
      busy = false; await loadStatus(); result.textContent = data.message;
    } catch (error) { result.textContent = error.message; }
    finally { busy = false; controls(); }
  });

  if (new URLSearchParams(window.location.search).get("tiktok") === "connected") result.textContent = "TikTok Shop connected. Run your first sync to bring in orders.";
  loadStatus();
})();
