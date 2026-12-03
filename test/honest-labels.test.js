const assert = require("node:assert/strict");
const { test } = require("node:test");
const { purchaseValueBasis } = require("../controllers/analyticsController");
const { recommendationReasonFor } = require("../controllers/recommendationController");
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
