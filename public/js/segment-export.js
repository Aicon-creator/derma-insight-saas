// Builds CSV files from customer lists the segments page has already loaded.
// Columns use the names Klaviyo and Mailchimp recognise on import.
(function (root) {
  const SEGMENT_FILE_NAMES = {
    activeCustomers: "active-customers",
    repeatBuyers: "repeat-buyers",
    viewedNoPurchaseCustomers: "viewed-no-purchase",
    highValueCustomers: "high-value-customers",
    inactiveCustomers: "inactive-customers",
    noActivityCustomers: "no-activity-yet",
  };

  const COLUMNS = [
    "Email", "First Name", "Last Name", "Skin type", "Concern",
    "Total spent (GBP)", "Purchases", "Last purchase", "Last activity",
  ];

  // A cell starting with one of these can run as a formula in a spreadsheet.
  const FORMULA_START = /^[=+\-@\t\r]/;

  function csvCell(value) {
    let text = value == null ? "" : String(value);
    if (FORMULA_START.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function isoDay(value) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
  }

  function hasEmail(customer) {
    return typeof customer?.email === "string" && customer.email.trim().includes("@");
  }

  function segmentCsv(customers) {
    const list = Array.isArray(customers) ? customers : [];
    const withEmail = list.filter(hasEmail);
    const rows = withEmail.map((customer) => [
      customer.email.trim(),
      customer.firstName || "",
      customer.lastName || "",
      customer.skinType || "",
      customer.concern || "",
      Number(customer.totalSpent || 0).toFixed(2),
      Number(customer.purchaseCount || 0),
      isoDay(customer.lastPurchaseAt),
      isoDay(customer.lastActivityAt),
    ]);
    const lines = [COLUMNS, ...rows].map((row) => row.map(csvCell).join(","));
    return {
      csv: `${lines.join("\r\n")}\r\n`,
      exported: withEmail.length,
      skipped: list.length - withEmail.length,
    };
  }

  function segmentFileName(segmentKey, now = new Date()) {
    const name = SEGMENT_FILE_NAMES[segmentKey] || "customers";
    return `derma-insight-${name}-${isoDay(now)}.csv`;
  }

  const api = { segmentCsv, segmentFileName, SEGMENT_FILE_NAMES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SegmentExport = api;
})(this);
