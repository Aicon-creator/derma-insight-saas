const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const { segmentCsv, segmentFileName, SEGMENT_FILE_NAMES } = require("../public/js/segment-export.js");

const customer = {
  email: "ada@example.com", firstName: "Ada", lastName: "Lovelace", skinType: "dry", concern: "hydration",
  totalSpent: 42.5, purchaseCount: 2, lastPurchaseAt: "2026-11-30T10:00:00.000Z", lastActivityAt: "2026-12-01T09:00:00.000Z"
};

test("segment CSV uses Klaviyo and Mailchimp column names and UK pounds to two decimals", () => {
  const { csv, exported, skipped } = segmentCsv([customer]);
  const [header, row] = csv.trim().split("\r\n");
  assert.equal(header, "Email,First Name,Last Name,Skin type,Concern,Total spent (GBP),Purchases,Last purchase,Last activity");
  assert.equal(row, "ada@example.com,Ada,Lovelace,dry,hydration,42.50,2,2026-11-30,2026-12-01");
  assert.equal(exported, 1); assert.equal(skipped, 0);
});

test("customers without an email address are left out and counted", () => {
  const { csv, exported, skipped } = segmentCsv([customer, { ...customer, email: null }, { ...customer, email: "  " }]);
  assert.equal(csv.trim().split("\r\n").length, 2);
  assert.equal(exported, 1); assert.equal(skipped, 2);
});

test("cells that could run as spreadsheet formulas are neutralised and quotes are escaped", () => {
  const { csv } = segmentCsv([{ ...customer, firstName: "=HYPERLINK(\"x\")", lastName: "+1", skinType: "-2", concern: "@SUM" }]);
  const row = csv.trim().split("\r\n")[1];
  assert.match(row, /,"'=HYPERLINK\(""x""\)",'\+1,'-2,'@SUM,/);
});

test("missing values export as empty cells, not 'undefined' or 'null'", () => {
  const { csv } = segmentCsv([{ email: "b@example.com" }]);
  assert.equal(csv.trim().split("\r\n")[1], "b@example.com,,,,,0.00,0,,");
  assert.equal(segmentCsv(undefined).exported, 0);
});

test("file names name the segment and the day", () => {
  assert.equal(segmentFileName("viewedNoPurchaseCustomers", new Date("2026-12-06T12:00:00Z")), "derma-insight-viewed-no-purchase-2026-12-06.csv");
  assert.equal(segmentFileName("unknown", new Date("2026-12-06T12:00:00Z")), "derma-insight-customers-2026-12-06.csv");
});

test("every export button on the segments page names a known segment and starts disabled", () => {
  const html = fs.readFileSync(path.join(__dirname, "../public/segment.html"), "utf8");
  const buttons = [...html.matchAll(/<button[^>]*data-export="([^"]+)"[^>]*>/g)];
  assert.equal(buttons.length, Object.keys(SEGMENT_FILE_NAMES).length);
  for (const [tag, key] of buttons) { assert.ok(SEGMENT_FILE_NAMES[key], key); assert.match(tag, /\bdisabled\b/); }
  assert.match(html, /agreed to receive them/);
  assert.ok(html.indexOf("segment-export.js") < html.indexOf("js/segments.js"));
});
