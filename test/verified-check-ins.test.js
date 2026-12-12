const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");
const {
  MIN_BUYERS_FOR_BADGE, LINK_LIFETIME_MS, signCheckInToken, verifyCheckInToken, stageFor, summariseCheckIns, parseAnswers, toCsv
} = require("../services/checkIns");

const env = { JWT_SECRET: "check-in-test-secret" };
const ids = { merchantId: "507f1f77bcf86cd799439011", productId: "507f1f77bcf86cd799439012", customerId: "507f1f77bcf86cd799439013" };
const WEEK = 7 * 24 * 60 * 60 * 1000;

test("check-in links are signed, tamper-proof and expire", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const token = signCheckInToken(ids, { now, env });
  assert.deepEqual(verifyCheckInToken(token, { now, env }), { ...ids, issuedAt: now });
  assert.equal(verifyCheckInToken(token, { now, env: { JWT_SECRET: "another-secret" } }), null);
  assert.equal(verifyCheckInToken(token, { now, env: { JWT_SECRET: "x", CHECKIN_LINK_SECRET: "y" } }), null);
  const [payload, signature] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ m: ids.merchantId, p: ids.productId, c: "507f1f77bcf86cd799439099", i: now })).toString("base64url");
  assert.equal(verifyCheckInToken(`${forged}.${signature}`, { now, env }), null);
  assert.equal(verifyCheckInToken(`${payload}.`, { now, env }), null);
  assert.equal(verifyCheckInToken(payload, { now, env }), null);
  assert.equal(verifyCheckInToken(token, { now: now + LINK_LIFETIME_MS + 1, env }), null);
  assert.equal(verifyCheckInToken(undefined, { now, env }), null);
  assert.equal(verifyCheckInToken("a".repeat(500), { now, env }), null);
});

test("check-ins open at 2, 4 and 8 weeks after the latest purchase", () => {
  const bought = Date.parse("2026-10-01T00:00:00Z");
  assert.equal(stageFor(bought, bought + 13 * 24 * 3600 * 1000), null);
  assert.equal(stageFor(bought, bought + 2 * WEEK), 2);
  assert.equal(stageFor(bought, bought + 3 * WEEK + 6 * 24 * 3600 * 1000), 2);
  assert.equal(stageFor(bought, bought + 4 * WEEK), 4);
  assert.equal(stageFor(bought, bought + 8 * WEEK), 8);
  assert.equal(stageFor(bought, bought + 40 * WEEK), 8);
  assert.equal(stageFor("not a date", bought), null);
});

test("each buyer counts once, using their latest stage, and the badge needs 10 buyers", () => {
  const at = (stage, customerId, satisfaction, wouldBuyAgain = "yes") => ({ customerId, stage, satisfaction, feel: 4, wouldBuyAgain, createdAt: new Date(2026, 0, stage) });
  const checkIns = [at(2, "a", 1, "no"), at(4, "a", 5), at(2, "b", 3, "unsure")];
  const score = summariseCheckIns(checkIns);
  assert.deepEqual(score, { buyers: 2, checkIns: 3, satisfaction: 4, feel: 4, wouldBuyAgainPercent: 50, earned: false, minimumBuyers: MIN_BUYERS_FOR_BADGE });
  const many = Array.from({ length: MIN_BUYERS_FOR_BADGE }, (_, index) => at(2, `c${index}`, 4));
  assert.equal(summariseCheckIns(many).earned, true);
  assert.equal(summariseCheckIns(many.slice(1)).earned, false);
  assert.equal(summariseCheckIns([]).satisfaction, null);
});

test("answers must be whole ratings from 1 to 5 and a known choice", () => {
  assert.deepEqual(parseAnswers({ satisfaction: "5", feel: 1, wouldBuyAgain: "unsure" }), { satisfaction: 5, feel: 1, wouldBuyAgain: "unsure" });
  for (const bad of [{ satisfaction: 0, feel: 3, wouldBuyAgain: "yes" }, { satisfaction: 3.5, feel: 3, wouldBuyAgain: "yes" },
    { satisfaction: 3, feel: 6, wouldBuyAgain: "yes" }, { satisfaction: 3, feel: 3, wouldBuyAgain: "maybe" }, null]) {
    assert.equal(parseAnswers(bad), null);
  }
});

test("link CSVs neutralise spreadsheet formulas", () => {
  assert.equal(toCsv(["A", "B"], [["=HYPERLINK(1)", "x, \"y\""]]), "A,B\r\n'=HYPERLINK(1),\"x, \"\"y\"\"\"\r\n");
});

test("public pages make no efficacy claims and keep links private", () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const pages = ["public/checkin.html", "public/verified.html", "public/checkins.html"].map(read).join("\n");
  assert.doesNotMatch(pages, /clinical|clinically|dermatologist|diagnos|treat(?:s|ment)?\b|cure|heal|proven|efficacy|results in/i);
  assert.match(read("public/verified.html"), /It isn't a test of what the product does/);
  assert.match(read("public/checkin.html"), /name="robots" content="noindex"/);
  assert.match(read("public/checkin.html"), /name="referrer" content="no-referrer"/);
  for (const file of ["public/js/checkin.js", "public/js/verified.js", "public/js/checkins.js"]) assert.doesNotMatch(read(file), /innerHTML/);
});

const configuredUri = process.env.DI_TEST_MONGO_URI;

test("buyers check in through signed links and products earn the badge at 10 buyers", { skip: !configuredUri, timeout: 60000 }, async () => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_checkins";
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "isolated-check-in-jwt-secret";
  let server;
  try {
    // Build indexes explicitly, as the pilot set-up script does, rather than
    // in the background where they could race the database cleanup.
    await mongoose.connect(target.href, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.db.dropDatabase();
    const Merchant = require("../models/Merchant");
    const Customer = require("../models/Customer");
    const Event = require("../models/Event");
    const Product = require("../models/Product");
    const ShopifyOrder = require("../models/ShopifyOrder");
    const ProductCheckIn = require("../models/ProductCheckIn");
    const { initializePilotDatabase } = require("../scripts/initialize-pilot-database");
    await initializePilotDatabase(mongoose.connection.db, [Merchant, Customer, Product, Event, ShopifyOrder, ProductCheckIn], true);
    const app = require("../server");
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (endpoint, { token, json, ...options } = {}) => {
      const response = await fetch(base + endpoint, { ...options, headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {})
      }, ...(json ? { body: JSON.stringify(json) } : {}) });
      const text = await response.text();
      let body; try { body = JSON.parse(text); } catch { body = text; }
      return { status: response.status, body, headers: response.headers };
    };
    const signup = async (email) => (await request("/api/merchants/auth/register", { method: "POST", json: {
      businessName: `Shop ${email}`, ownerName: "Owner", email, password: "isolated-check-in-password", acceptTerms: true } })).body.token;
    const token = await signup("checkins@example.com");
    const otherToken = await signup("other-checkins@example.com");
    const merchantId = (await request("/api/merchants/profile", { token })).body.merchant._id;

    const product = await Product.create({ merchantId, title: "Barrier Cream", handle: "barrier-cream" });
    const fresh = await Product.create({ merchantId, title: "New Serum", handle: "new-serum" });
    const fiveWeeksAgo = new Date(Date.now() - 5 * 7 * 24 * 3600 * 1000);
    const buyers = [];
    for (let index = 0; index < 11; index += 1) {
      const customer = await Customer.create({ merchantId, email: index === 10 ? null : `buyer${index}@example.com`, firstName: index === 0 ? "=cmd" : `Buyer${index}` });
      buyers.push(customer);
      await Event.create({ merchantId, customerId: customer._id, productId: product._id, type: "purchase", price: 20, occurredAt: fiveWeeksAgo });
    }
    await Event.create({ merchantId, customerId: buyers[0]._id, productId: fresh._id, type: "purchase", price: 30, occurredAt: new Date() });

    const list = await request("/api/checkins/products", { token });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.products.map((row) => [row.title, row.buyers, row.score.buyers]), [["Barrier Cream", 11, 0], ["New Serum", 1, 0]]);
    assert.equal((await request("/api/checkins/products", { token: otherToken })).body.products.length, 0, "other merchants see nothing");
    assert.equal((await request(`/api/checkins/products/${product._id}/links.csv`, { token: otherToken })).status, 404);
    assert.equal((await request(`/api/checkins/products/${product._id}/links.csv`)).status, 401);

    const csv = await request(`/api/checkins/products/${product._id}/links.csv`, { token });
    assert.equal(csv.status, 200);
    assert.equal(csv.headers.get("x-check-in-links"), "10", "the buyer without an email is left out");
    assert.match(csv.body, /'=cmd/);
    assert.match(csv.body, /4 weeks/);
    const links = [...csv.body.matchAll(/checkin\.html\?t=([A-Za-z0-9_\-.]+)/g)].map((match) => match[1]);
    assert.equal(links.length, 10);

    const form = await request(`/api/checkins/form?t=${links[0]}`);
    assert.deepEqual(form.body, { shopName: "Shop checkins@example.com", productTitle: "Barrier Cream", stage: 4, alreadySubmitted: false });
    assert.equal((await request("/api/checkins/form?t=forged.token")).status, 400);

    assert.equal((await request("/api/checkins", { method: "POST", json: { t: links[0], satisfaction: 9, feel: 4, wouldBuyAgain: "yes" } })).status, 400);
    for (const [index, link] of links.slice(0, 9).entries()) {
      const sent = await request("/api/checkins", { method: "POST", json: { t: link, satisfaction: index < 6 ? 5 : 3, feel: 4, wouldBuyAgain: index < 6 ? "yes" : "no" } });
      assert.equal(sent.status, 201, JSON.stringify(sent.body));
    }
    const again = await request("/api/checkins", { method: "POST", json: { t: links[0], satisfaction: 1, feel: 1, wouldBuyAgain: "no" } });
    assert.equal(again.status, 409, "one check-in per buyer per stage");
    assert.equal((await request(`/api/checkins/form?t=${links[0]}`)).body.alreadySubmitted, true);

    assert.equal((await request(`/api/checkins/badge/${product._id}`)).status, 404, "no badge under 10 buyers");
    assert.equal((await request("/api/checkins", { method: "POST", json: { t: links[9], satisfaction: 4, feel: 5, wouldBuyAgain: "unsure" } })).status, 201);
    const badge = await request(`/api/checkins/badge/${product._id}`);
    assert.equal(badge.status, 200);
    assert.deepEqual(badge.body.score, { buyers: 10, checkIns: 10, satisfaction: 4.3, feel: 4.1, wouldBuyAgainPercent: 60, earned: true, minimumBuyers: 10 });
    assert.equal(/buyer\d|=cmd/i.test(JSON.stringify(badge.body)), false, "the public badge names no buyers");

    const freshLinks = await request(`/api/checkins/products/${fresh._id}/links.csv`, { token });
    const freshToken = /checkin\.html\?t=([A-Za-z0-9_\-.]+)/.exec(freshLinks.body)[1];
    assert.equal((await request(`/api/checkins/form?t=${freshToken}`)).body.stage, null);
    assert.equal((await request("/api/checkins", { method: "POST", json: { t: freshToken, satisfaction: 5, feel: 5, wouldBuyAgain: "yes" } })).status, 409, "too early");

    const after = await request("/api/checkins/products", { token });
    assert.ok(after.body.products[0].badgeUrl.endsWith(`/verified.html?p=${product._id}`));
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState) { await mongoose.connection.db.dropDatabase().catch(() => {}); await mongoose.disconnect(); }
    if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
  }
});
