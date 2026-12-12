const assert = require("node:assert/strict");
const { test } = require("node:test");
const mongoose = require("mongoose");
const Merchant = require("../models/Merchant");
const Customer = require("../models/Customer");
const Product = require("../models/Product");
const Event = require("../models/Event");
const ShopifyOrder = require("../models/ShopifyOrder");
const { initializePilotDatabase } = require("../scripts/initialize-pilot-database");
const configuredUri = process.env.DI_TEST_MONGO_URI;

// A merchant with sales but no skin profiles must be able to import, and the
// dashboard must never turn "not provided" into a trait or a winning segment.
test("blank skin profiles import as not provided and stay out of skin-type groups", { skip: !configuredUri, timeout: 60000 }, async () => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_blank_profile";
  const previous = { NODE_ENV: process.env.NODE_ENV, JWT_SECRET: process.env.JWT_SECRET };
  process.env.NODE_ENV = "production"; process.env.JWT_SECRET = "isolated-blank-profile-jwt-secret";
  let server;
  try {
    await mongoose.connect(target.href, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
    await initializePilotDatabase(mongoose.connection.db, [Merchant, Customer, Product, Event, ShopifyOrder], true);
    const app = require("../server"); server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    async function request(endpoint, { token, json, ...options } = {}) {
      const response = await fetch(base + endpoint, { ...options, headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {})
      }, ...(json ? { body: JSON.stringify(json) } : {}) });
      return { status: response.status, body: await response.json() };
    }
    const signup = await request("/api/merchants/auth/register", { method: "POST", json: {
      businessName: "Blank Profile Test", ownerName: "Test Owner", email: "blank-profile@example.com", password: "isolated-pilot-password", acceptTerms: true
    } });
    assert.equal(signup.status, 201, JSON.stringify(signup.body));
    const token = signup.body.token;
    async function upload(type, contents, operation = "import") {
      const body = new FormData(); body.append("dataType", type);
      body.append("file", new Blob([contents], { type: "text/csv" }), `${type}.csv`);
      return request(`/api/imports/csv/${operation}`, { method: "POST", token, body });
    }
    const header = "email,first name,last name,skin type,concern\n";

    // Blank cells pass; a non-empty invalid value is still rejected with its row and column.
    const withInvalid = header + "ada@example.com,Ada,Stone,oily,acne\nben@example.com,Ben,Reed,,\ncat@example.com,Cat,Lee,waxy,\n";
    const rejected = await upload("customers", withInvalid, "preview");
    assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
    assert.deepEqual(rejected.body.errors.map(error => [error.row, error.column]), [[4, "skin type"]]);

    // Names remain required even though profile values are optional.
    const noName = await upload("customers", header + "dan@example.com,,Moss,,\n", "preview");
    assert.ok(noName.body.errors.some(error => error.row === 2 && error.column === "first name"));

    const customers = header + "ada@example.com,Ada,Stone,oily,acne\nben@example.com,Ben,Reed,,\n";
    const imported = await upload("customers", customers);
    assert.equal(imported.status, 200, JSON.stringify(imported.body)); assert.equal(imported.body.importedCount, 2);
    const ben = await Customer.findOne({ email: "ben@example.com" }).lean();
    assert.equal(ben.skinType, null, "A blank skin type is stored as not provided, never a default trait");
    assert.equal(ben.concern, null);
    assert.equal((await upload("customers", customers)).body.importedCount, 0, "Replay adds no customers");

    assert.equal((await upload("products", "name,category,price\nSerum,serum,20\nCleanser,cleanser,12\nToner,toner,9\n")).status, 200);
    const ago = days => new Date(Date.now() - days * 86400000).toISOString();
    // Ben has no profile but buys two lines in one basket; CSV has no order grouping.
    const events = "event type,customer email,product name,occurred at,amount,event id,quantity,currency,session id\n" +
      `purchase,ben@example.com,Serum,${ago(1)},16,bp-1,2,GBP,\n` +
      `purchase,ben@example.com,Cleanser,${ago(1)},12,bp-2,1,GBP,\n` +
      `purchase,ada@example.com,Cleanser,${ago(3)},12,bp-3,1,GBP,\n` +
      // A product Ben has not bought, so his recommendation list is not empty.
      `view,ada@example.com,Toner,${ago(2)},,bp-4,,,\n`;
    const eventImport = await upload("events", events);
    assert.equal(eventImport.status, 200, JSON.stringify(eventImport.body)); assert.equal(eventImport.body.importedCount, 4);
    const eventReplay = await upload("events", events);
    assert.equal(eventReplay.status, 200, JSON.stringify(eventReplay.body));
    assert.equal(eventReplay.body.importedCount, 0, "Replaying the same events file adds no events");

    const overview = await request("/api/analytics/overview?days=7", { token });
    assert.equal(overview.status, 200);
    const summary = overview.body.summary;
    assert.equal(summary.totalRevenue, 56, "£16 × 2 + £12 + £12 once, after a replay; blank-profile sales still count");
    assert.equal(summary.totalPurchases, 3); assert.equal(summary.purchasedUnits, 4);
    assert.deepEqual(summary.skinTypeCoverage, { known: 1, total: 2 });
    assert.deepEqual(summary.topSkinTypes.map(row => [row.skinType, row.percentage]), [["oily", 100]]);
    assert.equal(summary.averageValueBasis, "line", "CSV purchases are labelled per line, not per order");
    assert.equal(summary.orderLinkedPurchaseLines, 0);

    const segments = await request("/api/segments?inactiveDays=30", { token });
    assert.equal(segments.status, 200);
    assert.deepEqual(segments.body.skinTypeSegments, { oily: 1 });
    assert.deepEqual(segments.body.profileCoverage, { skinTypeKnown: 1, concernKnown: 1, total: 2 });

    const forBen = await request(`/api/recommendations/for-customer/${ben._id}`, { token });
    assert.equal(forBen.status, 200, JSON.stringify(forBen.body));
    assert.ok(forBen.body.recommendations.length > 0, "All-skin-type products are still recommended without a profile");
    for (const item of forBen.body.recommendations) {
      assert.match(item.recommendationReason, /No skin profile provided/);
    }

    // A later import fills profile values that are still "not provided", but
    // never overwrites a recorded value, and adds no customers.
    const later = header + "ada@example.com,Ada,Stone,dry,hydration\nben@example.com,Ben,Reed,dry,\n";
    const filled = await upload("customers", later);
    assert.equal(filled.status, 200, JSON.stringify(filled.body));
    assert.equal(filled.body.importedCount, 0);
    assert.equal(filled.body.skippedCount, 2);
    assert.equal(filled.body.profilesUpdatedCount, 1, "Only Ben had an empty field to fill");
    const benAfter = await Customer.findOne({ email: "ben@example.com" }).lean();
    assert.equal(benAfter.skinType, "dry");
    assert.equal(benAfter.concern, null, "A blank cell leaves the field not provided");
    const adaAfter = await Customer.findOne({ email: "ada@example.com" }).lean();
    assert.equal(adaAfter.skinType, "oily", "A recorded value is never overwritten");
    assert.equal(adaAfter.concern, "acne");
    assert.equal((await upload("customers", later)).body.profilesUpdatedCount, 0, "Replaying the fill changes nothing");
    const segmentsAfter = await request("/api/segments?inactiveDays=30", { token });
    assert.deepEqual(segmentsAfter.body.profileCoverage, { skinTypeKnown: 2, concernKnown: 1, total: 2 });
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
