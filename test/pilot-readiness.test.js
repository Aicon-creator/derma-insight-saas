const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const LEGAL = ["privacy.html", "terms.html", "data-processing.html", "security.html", "contact.html"];
const PUBLIC = ["index.html", "signup.html", "pricing.html", "forgot-password.html", "reset-password.html", ...LEGAL];

test("every public page links to the privacy notice and contact page", () => {
  for (const page of PUBLIC) {
    const html = read(`public/${page}`);
    assert.match(html, /<footer class="site-footer"/, page);
    for (const link of ["privacy.html", "terms.html", "contact.html", "data-processing.html", "security.html"]) assert.match(html, new RegExp(`href="\\./${link}`), `${page} → ${link}`);
  }
  for (const page of ["checkin.html", "verified.html"]) assert.match(read(`public/${page}`), /href="\.\/privacy\.html#checkins"/, page);
});

test("legal pages load the shared business details and have no live placeholders", () => {
  for (const page of LEGAL) {
    const html = read(`public/${page}`);
    assert.match(html, /<script src="\.\/js\/site-info\.js"><\/script>/, page);
    assert.doesNotMatch(html, /lorem|TODO|\[insert/i, page);
    assert.match(html, /<title>[^<]+\| Derma Insight<\/title>/, page);
  }
  const script = read("public/js/site-info.js");
  assert.doesNotMatch(script, /innerHTML/);
  assert.match(script, /noopener noreferrer/);
});

test("pricing is £15 a month with no VAT added, and the terms agree", () => {
  const pricing = read("public/pricing.html");
  assert.match(pricing, /£15<\/span> <span class="pricing-period">a month/);
  assert.doesNotMatch(pricing, /VAT/, "not VAT-registered, so no VAT wording");
  assert.doesNotMatch(pricing, /£29/);
  assert.match(read("public/terms.html"), /£15 a month, billed monthly/);
  assert.match(read("public/terms.html"), /not registered for VAT/);
});

test("sign-up asks for agreement to the terms and sends it to the server", () => {
  assert.match(read("public/signup.html"), /<input type="checkbox" id="acceptTerms"[^>]*required/);
  assert.match(read("public/js/signup.js"), /acceptTerms\n/);
  assert.match(read("public/js/signup.js"), /onboarding\.html/);
  assert.doesNotMatch(read("public/signup.html"), /Tosin/);
});

test("marketing and product pages make no clinical or efficacy claims", () => {
  for (const page of ["onboarding.html", "contact.html", "pricing.html", "signup.html", "index.html"]) {
    const text = read(`public/${page}`).toLowerCase();
    for (const word of ["clinical", "diagnos", "cure", "dermatologist", "proven to", "heals"]) assert.ok(!text.includes(word), `${page}: ${word}`);
  }
});

test("onboarding and account deletion pages build no HTML from data", () => {
  for (const file of ["public/js/onboarding.js", "public/js/account-delete.js"]) assert.doesNotMatch(read(file), /innerHTML/);
  assert.match(read("public/js/layout.js"), /onboarding\.html/);
});

const configuredUri = process.env.DI_TEST_MONGO_URI;

test("onboarding progress counts the merchant's own data, and deleting an account removes all of it", { skip: !configuredUri, timeout: 60000 }, async () => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_readiness";
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "isolated-readiness-jwt-secret";
  let server;
  try {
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
      return { status: response.status, body };
    };
    const password = "isolated-readiness-password";
    const signup = async (email) => (await request("/api/merchants/auth/register", { method: "POST", json: {
      businessName: `Shop ${email}`, ownerName: "Owner", email, password, acceptTerms: true } })).body.token;
    const token = await signup("ready@example.com");
    const otherToken = await signup("other-ready@example.com");
    const merchantId = (await request("/api/merchants/profile", { token })).body.merchant._id;
    const otherId = (await request("/api/merchants/profile", { token: otherToken })).body.merchant._id;

    assert.equal((await request("/api/merchants/onboarding")).status, 401);
    const empty = await request("/api/merchants/onboarding", { token });
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body.steps, { account: true, data: false, skinProfiles: false, checkIns: false });

    const product = await Product.create({ merchantId, title: "Barrier Cream", handle: "barrier-cream" });
    const customer = await Customer.create({ merchantId, email: "buyer@example.com", skinType: "dry" });
    await Event.create({ merchantId, customerId: customer._id, productId: product._id, type: "purchase", price: 20, occurredAt: new Date(Date.now() - 30 * 864e5) });
    await ProductCheckIn.create({ merchantId, productId: product._id, customerId: customer._id, stage: 4, satisfaction: 5, feel: 4, wouldBuyAgain: "yes", purchasedAt: new Date() });
    const otherProduct = await Product.create({ merchantId: otherId, title: "Other Serum", handle: "other-serum" });

    const full = await request("/api/merchants/onboarding", { token });
    assert.deepEqual(full.body.steps, { account: true, data: true, skinProfiles: true, checkIns: true });
    assert.deepEqual(full.body.counts, { products: 1, customers: 1, purchases: 1, skinProfiles: 1, checkIns: 1 });
    assert.equal((await request("/api/merchants/onboarding", { token: otherToken })).body.counts.products, 1, "each shop sees only its own counts");

    const wrong = await request("/api/merchants/account", { method: "DELETE", token, json: { password: "not-the-password", confirm: "DELETE" } });
    assert.equal(wrong.status, 400);
    const unconfirmed = await request("/api/merchants/account", { method: "DELETE", token, json: { password } });
    assert.equal(unconfirmed.status, 400);
    assert.equal(await Product.countDocuments({ merchantId }), 1, "nothing is deleted without the password and confirmation");

    const deleted = await request("/api/merchants/account", { method: "DELETE", token, json: { password, confirm: "DELETE" } });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    for (const Model of [Merchant, Customer, Product, Event, ProductCheckIn]) {
      const filter = Model === Merchant ? { _id: merchantId } : { merchantId };
      assert.equal(await Model.countDocuments(filter), 0, Model.modelName);
    }
    assert.equal((await request("/api/merchants/profile", { token })).status, 401, "the old session no longer works");
    assert.equal((await request("/api/merchants/auth/login", { method: "POST", json: { email: "ready@example.com", password } })).status, 400);
    assert.ok(await Product.exists({ _id: otherProduct._id }), "other shops are untouched");
    assert.equal((await request("/api/merchants/profile", { token: otherToken })).status, 200);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState) { await mongoose.connection.db.dropDatabase().catch(() => {}); await mongoose.disconnect(); }
    if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
  }
});

test("browsers get a readable 404 page, API clients get JSON, and the old user sign-up is gone", async () => {
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/no-such-page`, { headers: { Accept: "text/html" } });
    assert.equal(page.status, 404);
    assert.match(await page.text(), /Page not found/);
    const api = await fetch(`${base}/api/no-such-route`, { headers: { Accept: "text/html" } });
    assert.equal(api.status, 404);
    assert.match(api.headers.get("content-type"), /json/);
    const legacy = await fetch(`${base}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "x", email: "x@example.com", password: "password123" }) });
    assert.equal(legacy.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
