const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const purchaseValueBasis = require("../utils/purchaseValueBasis");
const { describePopularRecommendation, recommendationReasonFor } = require("../controllers/recommendationController");
const Customer = require("../models/Customer");

test("average value is only called per order when every line has a source order", () => {
  assert.equal(purchaseValueBasis(0, 0), "none");
  assert.equal(purchaseValueBasis(4, 4), "order");
  assert.equal(purchaseValueBasis(4, 0), "line");
  assert.equal(purchaseValueBasis(4, 1), "mixed");
});

test("recommendation reasons describe supplied values only", () => {
  assert.match(recommendationReasonFor({ skinType: "dry", concern: "hydration" }), /recorded skin type: dry; recorded concern: hydration/);
  assert.match(recommendationReasonFor({ skinType: "oily", concern: null }), /recorded skin type: oily\./);
  assert.match(recommendationReasonFor({ skinType: null, concern: null }), /No skin profile provided/);
  for (const reason of [recommendationReasonFor({ skinType: "dry" }), recommendationReasonFor({})]) {
    assert.doesNotMatch(reason, /treat|improve|suitable for your/i, "Reasons never imply efficacy");
  }
});

test("a new customer gets no invented skin traits", () => {
  const customer = new Customer({ merchantId: "64b7f0000000000000000001", email: "x@example.com" });
  assert.equal(customer.skinType, null);
  assert.equal(customer.concern, null);
  assert.equal(customer.validateSync(), undefined, "null profile values are valid");
});

test("popular product reasons state what was recorded, whatever the volume", () => {
  assert.equal(describePopularRecommendation({ purchases: 1, revenue: 24, views: 0, conversionRate: 0 }), "Sold in the selected period.");
  assert.equal(describePopularRecommendation({ purchases: 0, addToCart: 1 }), "Added to carts more often than it was bought in the selected period.");
  assert.equal(describePopularRecommendation({ purchases: 0, views: 1 }), "Viewed but not bought in the selected period.");
  for (const product of [{ purchases: 1, revenue: 24 }, { addToCart: 1 }, { views: 1 }, {}]) {
    assert.doesNotMatch(describePopularRecommendation(product), /strong|proven|frequent|growing/i, "One event isn't a trend");
  }
});

test("dashboard labels that name Shopify orders also name TikTok Shop", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "../public", file), "utf8");
  for (const file of ["dashboard.html", "js/dashboard.js"]) {
    const labels = read(file).split("\n").filter((line) => /Shopify.*CSV/.test(line));
    assert.ok(labels.length, `${file} has order labels`);
    for (const label of labels) assert.match(label, /TikTok Shop/, label.trim());
  }
});
