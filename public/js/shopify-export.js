// Settings: upload an order export from the Shopify admin.
(function () {
  const form = document.getElementById("shopifyImportForm");
  if (!form || typeof getMerchantToken !== "function" || !getMerchantToken()) return;
  const file = document.getElementById("shopifyFile");
  const button = document.getElementById("shopifyImportBtn");
  const result = document.getElementById("shopifyImportResult");
  let busy = false;

  function summaryText(summary) {
    if (!summary) return "";
    const n = (key) => Number.isSafeInteger(summary[key]) && summary[key] >= 0 ? summary[key] : 0;
    const of = (key, one, many) => `${n(key).toLocaleString("en-GB")} ${n(key) === 1 ? one : many}`;
    const parts = [`${of("ordersProcessed", "order", "orders")} checked: ${of("purchasesImported", "purchase line", "purchase lines")} added, ` +
      `${n("purchasesUpdated").toLocaleString("en-GB")} updated, ${n("purchasesUnchanged").toLocaleString("en-GB")} unchanged and ${n("purchasesRetired").toLocaleString("en-GB")} refunded or cancelled removed.`,
      `${of("customersAdded", "new customer", "new customers")} and ${of("productsAdded", "new product", "new products")}.`];
    if (n("excludedOrders")) parts.push(`${of("excludedOrders", "unpaid, refunded or cancelled order adds", "unpaid, refunded or cancelled orders add")} no sales.`);
    if (n("partlyRefundedOrders")) parts.push(`${of("partlyRefundedOrders", "part-refunded order was", "part-refunded orders were")} reduced by the refund.`);
    if (n("guestPurchaseLines")) parts.push(`${of("guestPurchaseLines", "purchase line has", "purchase lines have")} no customer email.`);
    if (n("ordersSkipped")) parts.push(`${of("ordersSkipped", "order was", "orders were")} already up to date from the live connection.`);
    return parts.join(" ");
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!file.files?.length) { result.textContent = "Choose the CSV export first."; return; }
    const body = new FormData();
    body.append("file", file.files[0]);
    busy = true; button.disabled = true; form.setAttribute("aria-busy", "true");
    result.textContent = "Importing your Shopify orders…";
    try {
      const data = await apiRequest("/api/shopify/import", { method: "POST", body });
      result.textContent = `Import complete. ${summaryText(data.summary)}`;
      form.reset();
    } catch (error) {
      result.textContent = `${error.message} ${summaryText(error.responseData?.summary)}`.trim();
    } finally { busy = false; button.disabled = false; form.setAttribute("aria-busy", "false"); }
  });
})();
