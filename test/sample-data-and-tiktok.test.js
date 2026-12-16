const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test, mock } = require("node:test");
const mongoose = require("mongoose");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const { buildSampleShop } = require("../services/sampleData");
const { summariseCheckIns } = require("../services/checkIns");
const tiktok = require("../services/tiktokShopService");
const tiktokSync = require("../services/tiktokSync");

const EXPORT_HEADER = "Order ID,Order Status,Order Substatus,SKU ID,Seller SKU,Product Name,Variation,Quantity,Sku Quantity of return,SKU Unit Original Price,SKU Subtotal Before Discount,SKU Subtotal After Discount,Created Time,Buyer Username,Recipient,Phone #,Detail Address,Zipcode";
const DESCRIPTION_ROW = "Platform unique order ID.,Order status,Sub status,Platform SKU ID,Seller SKU,Product name,Variation,Quantity,Returned quantity,Unit price,Subtotal,Subtotal after discounts,Order created time,Buyer username,Recipient name,Phone,Address,Postcode";
const exportCsv = (rows) => [EXPORT_HEADER, DESCRIPTION_ROW, ...rows].join("\n") + "\n";

test("the sample shop is fictional, complete and labelled on every record", () => {
  const merchantId = new mongoose.Types.ObjectId();
  const now = Date.UTC(2026, 11, 16, 12);
  const shop = buildSampleShop(merchantId, { now, seed: "fixed" });
  const again = buildSampleShop(merchantId, { now, seed: "fixed" });
  assert.deepEqual(shop.customers.map((c) => c.email), again.customers.map((c) => c.email), "same seed, same shop");

  assert.equal(shop.products.length, 20);
  assert.equal(shop.customers.length, 180);
  for (const record of [...shop.products, ...shop.customers, ...shop.events, ...shop.checkIns]) {
    assert.equal(record.sampleData, true);
    assert.equal(String(record.merchantId), String(merchantId));
  }
  assert.equal(new Set(shop.customers.map((c) => c.email)).size, 180, "emails are unique");
  assert.ok(shop.customers.every((c) => c.email.endsWith("@example.com")), "no real email domains");
  assert.equal(new Set(shop.products.map((p) => p.handle)).size, 20);
  assert.ok(shop.products.every((p) => p.handle.startsWith("sample-")));
  const profiled = shop.customers.filter((c) => c.skinType).length;
  assert.ok(profiled > 80 && profiled < 140, "some customers have no skin profile, like a real shop");

  const purchases = shop.events.filter((e) => e.type === "purchase");
  assert.ok(purchases.length > 150, `enough orders to fill the dashboard (${purchases.length})`);
  assert.ok(purchases.some((e) => e.occurredAt > new Date(now - 7 * 864e5)), "sales in the last 7 days");
  assert.ok(shop.events.every((e) => e.occurredAt <= new Date(now) && e.occurredAt > new Date(now - 125 * 864e5)));
  const ordersPerBuyer = new Map();
  for (const event of purchases) ordersPerBuyer.set(String(event.customerId), (ordersPerBuyer.get(String(event.customerId)) || 0) + 1);
  assert.ok([...ordersPerBuyer.values()].filter((count) => count >= 2).length > 20, "repeat buyers to show");

  const byProduct = new Map();
  for (const item of shop.checkIns) {
    if (!byProduct.has(String(item.productId))) byProduct.set(String(item.productId), []);
    byProduct.get(String(item.productId)).push(item);
    assert.ok(item.createdAt <= new Date(now));
  }
  const scores = [...byProduct.values()].map(summariseCheckIns);
  assert.ok(scores.some((score) => score.earned), "one product shows an earned Verified score");
  assert.ok(scores.some((score) => !score.earned), "one product is still collecting check-ins");

  // No clinical or efficacy claims in names.
  const names = shop.products.map((p) => p.title).join(" ");
  assert.doesNotMatch(names, /\b(cure|heal|clinically|dermatologist|eczema|psoriasis|rosacea|prescription)\b/i);
});

test("TikTok Shop stays off until every setting is valid", () => {
  const key = crypto.randomBytes(32).toString("base64");
  const valid = { TIKTOK_SHOP_ENABLED: "true", TIKTOK_SHOP_APP_KEY: "6abc123def", TIKTOK_SHOP_APP_SECRET: "secret-value-123",
    TIKTOK_SHOP_SERVICE_ID: "7123456789", TIKTOK_SHOP_REDIRECT_URI: "https://dermainsight.co.uk/api/tiktok/callback", TIKTOK_SHOP_TOKEN_ENCRYPTION_KEY: key };
  assert.equal(tiktok.getTikTokConfig({}).configured, false);
  assert.equal(tiktok.getTikTokConfig(valid).configured, true);
  assert.equal(tiktok.getTikTokConfig({ ...valid, TIKTOK_SHOP_ENABLED: "false" }).configured, false);
  assert.equal(tiktok.getTikTokConfig({ ...valid, TIKTOK_SHOP_REDIRECT_URI: "https://dermainsight.co.uk/elsewhere" }).configured, false);
  assert.equal(tiktok.getTikTokConfig({ ...valid, TIKTOK_SHOP_REDIRECT_URI: "http://dermainsight.co.uk/api/tiktok/callback" }).configured, false);
  assert.equal(tiktok.getTikTokConfig({ ...valid, TIKTOK_SHOP_TOKEN_ENCRYPTION_KEY: "short" }).configured, false);
  const url = new URL(tiktok.buildAuthorizeUrl("a".repeat(64), tiktok.getTikTokConfig(valid)));
  assert.equal(url.origin + url.pathname, "https://services.tiktokshop.com/open/authorize");
  assert.equal(url.searchParams.get("service_id"), "7123456789");
});

test("TikTok requests are signed over the path, sorted query and body, without sign or access_token", () => {
  const secret = "s3cret";
  const params = { timestamp: "1700000000", app_key: "abc", shop_cipher: "C1", sign: "ignored", access_token: "ignored" };
  const body = JSON.stringify({ create_time_ge: 1 });
  const expected = crypto.createHmac("sha256", secret)
    .update(`${secret}/order/202309/orders/searchapp_keyabcshop_cipherC1timestamp1700000000${body}${secret}`).digest("hex");
  assert.equal(tiktok.signRequest("/order/202309/orders/search", params, body, secret), expected);
});

test("TikTok tokens are sealed per merchant and can't be moved to another account", () => {
  const key = crypto.randomBytes(32);
  const tokens = { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 1000, refreshExpiresAt: Date.now() + 9000 };
  const sealed = tiktok.sealTokens(tokens, "merchant-1", key);
  assert.doesNotMatch(sealed, /"a"|accessToken/);
  assert.deepEqual(tiktok.openTokens(sealed, "merchant-1", key), tokens);
  assert.throws(() => tiktok.openTokens(sealed, "merchant-2", key), /Reconnect TikTok Shop/);
  const parsed = tiktok.parseTokenResponse({ code: 0, data: { access_token: "x", refresh_token: "y", access_token_expire_in: 2000000000, refresh_token_expire_in: 2100000000, seller_base_region: "gb" } });
  assert.equal(parsed.tokens.expiresAt, 2000000000 * 1000);
  assert.equal(parsed.region, "GB");
  assert.throws(() => tiktok.parseTokenResponse({ code: 36004004, message: "invalid code" }), /didn't approve/);
});

test("TikTok API orders: paid lines count, cancelled lines and gifts don't, units group by SKU", () => {
  const item = (id, extra = {}) => ({ id, product_id: "1729", product_name: "Barrier Serum", sku_id: "55", sale_price: "12.50", currency: "GBP", ...extra });
  const order = tiktokSync.mapApiOrder({ id: "576461413038785752", status: "DELIVERED", create_time: 1765000000, update_time: 1765100000, user_id: "u-1",
    line_items: [item("1"), item("2"), item("3", { display_status: "CANCELLED" }), item("4", { is_gift: true, sale_price: "0" }),
      item("5", { sku_id: "56", product_name: "SPF Fluid", product_id: "1730", sale_price: "20.00" })] });
  assert.equal(order.active, true);
  const serum = order.lines.find((line) => line.key === "sku:55");
  assert.deepEqual([serum.originalQuantity, serum.quantity, serum.netAmountMinor], [4, 2, 2500]);
  assert.equal(order.lines.find((line) => line.key === "sku:56").netAmountMinor, 2000);
  assert.deepEqual(order.buyer, { kind: "user", value: "u-1" });

  const unpaid = tiktokSync.mapApiOrder({ id: "576461413038785753", status: "UNPAID", create_time: 1765000000, line_items: [item("9")] });
  assert.equal(unpaid.active, false);
  assert.equal(unpaid.lines[0].quantity, 0);
  assert.throws(() => tiktokSync.mapApiOrder({ id: "576461413038785754", status: "COMPLETED", create_time: 1765000000,
    line_items: [item("1", { currency: "EUR" })] }), /GBP only/);
  assert.throws(() => tiktokSync.mapApiOrder({ id: "bad", status: "COMPLETED", line_items: [] }), /incomplete order/);
});

test("Seller Center export: reads only order columns, handles returns, cancellations and UK dates", () => {
  const csv = exportCsv([
    "5764001,Completed,,111,SER-1,Barrier Serum,30ml,2,1,£15.00,£30.00,£27.00,14/11/2026 18:32:05,glowgetter,Jane Doe,07700900123,1 High St,CF37 1TY",
    "5764001,Completed,,222,SPF-1,SPF Fluid,50ml,1,0,£20.00,£20.00,£18.00,14/11/2026 18:32:05,glowgetter,Jane Doe,07700900123,1 High St,CF37 1TY",
    "5764002,Cancelled,,111,SER-1,Barrier Serum,30ml,1,0,£15.00,£15.00,£15.00,02/12/2026 09:01:00,someone,Sam Roe,07700900999,2 Low Rd,CF37 1AA",
    "5764003,Delivered,,111,SER-1,Barrier Serum,30ml,1,0,GBP 15.00,GBP 15.00,GBP 13.50,03/12/2026 10:00:00,GlowGetter,Jane Doe,07700900123,1 High St,CF37 1TY"
  ]);
  const snapshot = tiktokSync.parseSellerCenterExport(Buffer.from(csv), Date.UTC(2026, 11, 16));
  assert.equal(snapshot.origin, "export");
  assert.equal(snapshot.skippedRows, 1, "the description row is skipped");
  assert.equal(snapshot.orders.length, 3);
  const first = snapshot.orders.find((o) => o.orderId === "5764001");
  assert.equal(first.occurredAt.toISOString(), "2026-11-14T18:32:05.000Z");
  const serum = first.lines.find((line) => line.key === "sku:111");
  assert.deepEqual([serum.originalQuantity, serum.quantity, serum.netAmountMinor], [2, 1, 1350], "one of two returned");
  assert.equal(snapshot.orders.find((o) => o.orderId === "5764002").active, false);
  assert.equal(snapshot.orders.find((o) => o.orderId === "5764003").buyer.value, "glowgetter", "usernames match case-insensitively");
  const stored = JSON.stringify(snapshot);
  for (const personal of ["Jane Doe", "07700900123", "High St", "CF37 1TY", "Sam Roe"]) assert.ok(!stored.includes(personal), `${personal} is never read`);

  assert.throws(() => tiktokSync.parseSellerCenterExport(Buffer.from("email,first name\na@b.co,A\n")), /doesn't look like a TikTok Shop order export/);
  assert.throws(() => tiktokSync.parseSellerCenterExport(Buffer.from(exportCsv(["5764009,Completed,,1,,Serum,,1,0,€15.00,€15.00,€15.00,01/12/2026 10:00:00,x,,,,"]))), /currency other than GBP/);
  assert.throws(() => tiktokSync.parseSellerCenterExport(Buffer.from(exportCsv(["5764010,Completed,,1,,Serum,,two,0,£15.00,£15.00,£15.00,01/12/2026 10:00:00,x,,,,"]))), /Row 3: quantity/);
  // US-style dates are recognised from the file as a whole.
  const us = tiktokSync.parseExportDates(["11/14/2026 6:32:05 PM", "12/02/2026 9:01:00 AM"]);
  assert.equal(us[0].toISOString(), "2026-11-14T18:32:05.000Z");
  assert.equal(us[1].toISOString(), "2026-12-02T09:01:00.000Z");
});

test("TikTok connect and sync are refused while the API isn't configured; pages use no HTML strings", async () => {
  const names = Object.keys(process.env).filter((name) => name.startsWith("TIKTOK_SHOP_"));
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  names.forEach((name) => delete process.env[name]);
  const app = require("../server");
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const [method, route] of [["GET", "/api/tiktok/connect"], ["GET", "/api/tiktok/callback?code=x&state=y"], ["POST", "/api/tiktok/sync"]]) {
      const response = await fetch(base + route, { method });
      assert.equal(response.status, 503, route);
      assert.match((await response.json()).message, /Seller Center order export/);
    }
    assert.equal((await fetch(`${base}/api/tiktok/import`, { method: "POST" })).status, 401, "the export import needs a signed-in merchant");
    assert.equal((await fetch(`${base}/api/sample-data`, { method: "POST" })).status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    Object.assign(process.env, saved);
  }
  for (const file of ["public/js/tiktok.js", "public/js/onboarding.js"]) assert.doesNotMatch(read(file), /innerHTML/, file);
  const layout = read("public/js/layout.js");
  const banner = layout.slice(layout.indexOf("async function renderSampleBanner"), layout.indexOf("window.addEventListener('di:sample-data-changed'"));
  assert.ok(banner.length > 100);
  assert.doesNotMatch(banner, /innerHTML/);
  assert.match(read("public/signup.html"), /<option value="tiktok">TikTok Shop<\/option>/);
  assert.match(read("public/settings.html"), /id="tiktok-connection"/);
  assert.match(read(".env.example"), /TIKTOK_SHOP_ENABLED=false/);
});

const configuredUri = process.env.DI_TEST_MONGO_URI;

test("sample data loads, shows everywhere, blocks real imports and removes cleanly; TikTok export and API sync agree", { skip: !configuredUri, timeout: 90000 }, async () => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_sample_tiktok";
  const envNames = ["JWT_SECRET", "TIKTOK_SHOP_ENABLED", "TIKTOK_SHOP_APP_KEY", "TIKTOK_SHOP_APP_SECRET", "TIKTOK_SHOP_SERVICE_ID", "TIKTOK_SHOP_REDIRECT_URI", "TIKTOK_SHOP_TOKEN_ENCRYPTION_KEY"];
  const previous = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  const key = crypto.randomBytes(32);
  Object.assign(process.env, { JWT_SECRET: "isolated-sample-tiktok-jwt", TIKTOK_SHOP_ENABLED: "true", TIKTOK_SHOP_APP_KEY: "6testapp", TIKTOK_SHOP_APP_SECRET: "test-app-secret",
    TIKTOK_SHOP_SERVICE_ID: "7000000001", TIKTOK_SHOP_REDIRECT_URI: "https://example.com/api/tiktok/callback", TIKTOK_SHOP_TOKEN_ENCRYPTION_KEY: key.toString("base64") });
  const nativeFetch = global.fetch.bind(global);
  let server;
  try {
    await mongoose.connect(target.href, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.db.dropDatabase();
    const Merchant = require("../models/Merchant");
    const Customer = require("../models/Customer");
    const Event = require("../models/Event");
    const Product = require("../models/Product");
    const ShopifyOrder = require("../models/ShopifyOrder");
    const TikTokOrder = require("../models/TikTokOrder");
    const ProductCheckIn = require("../models/ProductCheckIn");
    const { initializePilotDatabase } = require("../scripts/initialize-pilot-database");
    await initializePilotDatabase(mongoose.connection.db, [Merchant, Customer, Product, Event, ShopifyOrder, ProductCheckIn], true);
    // TikTok indexes are added to an existing database by their own script.
    const { addTikTokIndexes } = require("../scripts/add-tiktok-indexes");
    assert.equal((await addTikTokIndexes(mongoose.connection.db)).status, "READY");
    assert.equal((await addTikTokIndexes(mongoose.connection.db)).status, "READY", "running it twice is safe");

    const app = require("../server");
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (endpoint, { token, json, form, ...options } = {}) => {
      const response = await nativeFetch(base + endpoint, { ...options, headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {})
      }, ...(json ? { body: JSON.stringify(json) } : form ? { body: form } : {}) });
      const text = await response.text();
      let body; try { body = JSON.parse(text); } catch { body = text; }
      return { status: response.status, body };
    };
    const password = "isolated-sample-password";
    const signup = async (email, platformType) => (await request("/api/merchants/auth/register", { method: "POST", json: {
      businessName: `Shop ${email}`, ownerName: "Owner", email, password, acceptTerms: true, platformType } })).body.token;
    const upload = (token, csv) => {
      const form = new FormData();
      form.append("file", new Blob([csv], { type: "text/csv" }), "orders.csv");
      return request("/api/tiktok/import", { method: "POST", token, form });
    };

    /* ----- sample data ----- */
    const token = await signup("sample@example.com");
    const merchantId = (await request("/api/merchants/profile", { token })).body.merchant._id;
    assert.deepEqual((await request("/api/sample-data", { token })).body, { loaded: false, loadedAt: null, canLoad: true });
    const loaded = await request("/api/sample-data", { method: "POST", token });
    assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
    assert.equal((await request("/api/sample-data", { method: "POST", token })).status, 409, "not loaded twice");
    assert.equal(await Product.countDocuments({ merchantId }), 20);
    assert.equal(await Customer.countDocuments({ merchantId }), 180);

    const overview = await request("/api/analytics/overview?range=90d", { token });
    assert.equal(overview.status, 200);
    const summary = overview.body.data?.summary || overview.body.summary || overview.body;
    assert.ok(JSON.stringify(summary).includes("totalRevenue"));
    const repeat = await request("/api/customers/repeat-buyers", { token });
    assert.equal(repeat.status, 200);

    const checkIns = await request("/api/checkins/products", { token });
    const earned = checkIns.body.products.find((p) => p.score.earned);
    assert.ok(earned && earned.sample === true && earned.badgeUrl === null, "a sample product shows its score but gets no public link");
    assert.equal((await request(`/api/checkins/badge/${earned.productId}`)).status, 404, "no public Verified page for sample products");

    const onboarding = await request("/api/merchants/onboarding", { token });
    assert.equal(onboarding.body.sample.loaded, true);
    assert.equal(onboarding.body.counts.products, 0, "the checklist counts only the merchant's own data");

    // Real data can't be mixed in while the sample shop is loaded.
    const csvForm = new FormData();
    csvForm.append("dataType", "products");
    csvForm.append("file", new Blob(["name,category,price\nReal Serum,serum,10\n"], { type: "text/csv" }), "products.csv");
    assert.equal((await request("/api/imports/csv/import", { method: "POST", token, form: csvForm })).status, 409);
    assert.equal((await upload(token, exportCsv(["5764100,Completed,,1,,Serum,,1,0,£10.00,£10.00,£10.00,01/12/2026 10:00:00,x,,,,"]))).status, 409);
    assert.equal((await request("/api/tiktok/sync", { method: "POST", token })).status, 409);

    const removed = await request("/api/sample-data", { method: "DELETE", token });
    assert.equal(removed.status, 200);
    for (const Model of [Product, Customer, Event, ProductCheckIn]) assert.equal(await Model.countDocuments({ merchantId }), 0, Model.modelName);
    assert.equal((await request("/api/sample-data", { token })).body.canLoad, true);

    // An account with its own data is never given sample data.
    await Product.create({ merchantId, title: "Own Cleanser", handle: "own-cleanser" });
    const refused = await request("/api/sample-data", { method: "POST", token });
    assert.equal(refused.status, 409);
    assert.equal(await Product.countDocuments({ merchantId }), 1);
    assert.equal((await Merchant.findById(merchantId).lean()).sampleDataLoadedAt, null, "the flag is cleared after a refusal");

    /* ----- TikTok Shop: export import ----- */
    const tt = await signup("tiktok@example.com", "tiktok");
    const ttId = (await request("/api/merchants/profile", { token: tt })).body.merchant._id;
    assert.equal((await Merchant.findById(ttId).lean()).platformType, "tiktok");
    const recent = (daysAgo) => { const d = new Date(Date.now() - daysAgo * 864e5); return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()} 10:00:00`; };
    const rows = [
      `5764200,Completed,,111,SER-1,Barrier Serum,30ml,1,0,£15.00,£15.00,£13.50,${recent(20)},glowgetter,Jane Doe,07700900123,1 High St,CF37 1TY`,
      `5764201,Delivered,,222,SPF-1,SPF Fluid,50ml,2,0,£20.00,£40.00,£36.00,${recent(10)},glowgetter,Jane Doe,07700900123,1 High St,CF37 1TY`,
      `5764202,Awaiting shipment,,111,SER-1,Barrier Serum,30ml,1,0,£15.00,£15.00,£15.00,${recent(2)},newbuyer,Sam Roe,07700900999,2 Low Rd,CF37 1AA`,
      `5764203,Cancelled,,111,SER-1,Barrier Serum,30ml,1,0,£15.00,£15.00,£15.00,${recent(1)},changedmind,Ann Lee,07700900555,3 Mid Way,CF37 1BB`
    ];
    const first = await upload(tt, exportCsv(rows));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.summary.ordersProcessed, 4);
    assert.equal(first.body.summary.excludedOrders, 1);
    assert.equal(first.body.summary.purchasesImported, 3);
    assert.equal(first.body.summary.buyersAdded, 2, "a buyer whose only order was cancelled isn't added");
    assert.equal(await Customer.countDocuments({ merchantId: ttId }), 2);
    assert.equal(await Event.countDocuments({ merchantId: ttId, source: "tiktok" }), 3);
    const everything = JSON.stringify(await Promise.all([Customer, Product, Event, TikTokOrder].map((M) => M.find({ merchantId: ttId }).lean())));
    for (const personal of ["glowgetter", "Jane Doe", "07700900123", "High St", "CF37"]) assert.ok(!everything.includes(personal), `${personal} is never stored`);

    const again = await upload(tt, exportCsv(rows));
    assert.equal(again.body.summary.purchasesImported, 0);
    assert.equal(again.body.summary.purchasesUnchanged, 3, "re-importing the same export changes nothing");
    assert.equal(await Event.countDocuments({ merchantId: ttId, source: "tiktok" }), 3);

    const repeatBuyers = await request("/api/customers/repeat-buyers", { token: tt });
    assert.match(JSON.stringify(repeatBuyers.body), /TikTok buyer/, "two orders from one TikTok buyer make a repeat buyer");

    const cancelled = await upload(tt, exportCsv([rows[0], rows[1], rows[2].replace("Awaiting shipment", "Cancelled"), rows[3]]));
    assert.equal(cancelled.body.summary.purchasesRetired, 1, "a cancelled order's sales are removed");
    assert.equal(await Event.countDocuments({ merchantId: ttId, source: "tiktok" }), 2);

    /* ----- TikTok Shop: API sync (TikTok mocked) ----- */
    await Merchant.updateOne({ _id: ttId }, { $set: { tiktokConnectionState: "connected", tiktokShopId: "7495000000", tiktokShopName: "Glow UK",
      tiktokShopCipher: "GCP_cipher", tiktokTokenCiphertext: tiktok.sealTokens({ accessToken: "acc", refreshToken: "ref",
        expiresAt: Date.now() + 864e5, refreshExpiresAt: Date.now() + 30 * 864e5 }, ttId, key) } });
    const created = Math.floor((Date.now() - 20 * 864e5) / 1000);
    const apiOrders = [
      // The same order as the export's first row, now seen through the API.
      { id: "5764200", status: "COMPLETED", create_time: created, update_time: created + 100, user_id: "tt-user-1",
        line_items: [{ id: "a1", product_id: "1729", product_name: "Barrier Serum", sku_id: "111", sale_price: "13.50", currency: "GBP" }] },
      { id: "5764300", status: "IN_TRANSIT", create_time: created + 864e2, update_time: created + 864e2, user_id: "tt-user-1",
        line_items: [{ id: "b1", product_id: "1729", product_name: "Barrier Serum", sku_id: "111", sale_price: "15.00", currency: "GBP" }] }
    ];
    const calls = [];
    mock.method(global, "fetch", async (url, options) => {
      const parsed = new URL(url);
      calls.push(parsed);
      assert.equal(parsed.hostname, "open-api.tiktokglobalshop.com", "data only goes to TikTok");
      assert.equal(options.headers["x-tts-access-token"], "acc");
      assert.equal(parsed.searchParams.get("shop_cipher"), "GCP_cipher");
      const params = Object.fromEntries(parsed.searchParams.entries());
      assert.equal(params.sign, tiktok.signRequest(parsed.pathname, params, options.body || "", "test-app-secret"), "every request is signed");
      const data = parsed.pathname.includes("/products/") ?
        { products: [{ id: "1729", title: "Barrier Serum", status: "ACTIVATE", skus: [{ price: { currency: "GBP", sale_price: "15.00" } }] }], next_page_token: "" } :
        { orders: apiOrders, next_page_token: "" };
      return new Response(JSON.stringify({ code: 0, message: "Success", data }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const synced = await request("/api/tiktok/sync", { method: "POST", token: tt });
    mock.restoreAll();
    assert.equal(synced.status, 200, JSON.stringify(synced.body));
    assert.equal(calls.length, 2);
    assert.equal(synced.body.summary.ordersProcessed, 2);
    assert.equal(synced.body.summary.buyersAdded, 0, "the API buyer is recognised as the export buyer through their shared order");
    const serum = await Product.find({ merchantId: ttId, tiktokTitleKey: "barrier serum" }).lean();
    assert.equal(serum.length, 1, "the export product gained its TikTok ID instead of being duplicated");
    assert.equal(serum[0].tiktokProductId, "1729");
    const buyer = await Customer.findOne({ merchantId: ttId, tiktokBuyerKeys: { $size: 2 } }).lean();
    assert.ok(buyer, "one customer holds both the username and user-ID references");
    assert.equal(await Event.countDocuments({ merchantId: ttId, customerId: buyer._id, source: "tiktok" }), 3);

    const exportAfterApi = await upload(tt, exportCsv([rows[0].replace("Completed", "Cancelled")]));
    assert.equal(exportAfterApi.body.summary.ordersSkipped, 1, "an export never overrides what the live connection reported");
    assert.equal((await TikTokOrder.findOne({ merchantId: ttId, tiktokOrderId: "5764200" }).lean()).origin, "api");

    const status = await request("/api/tiktok/status", { token: tt });
    assert.equal(status.body.connected, true);
    assert.equal(status.body.shopName, "Glow UK");
    assert.doesNotMatch(JSON.stringify(status.body), /"acc"|"ref"|GCP_cipher|tiktokTokenCiphertext/, "no tokens or cipher leave the server");

    const deleted = await request("/api/merchants/account", { method: "DELETE", token: tt, json: { password, confirm: "DELETE" } });
    assert.equal(deleted.status, 200);
    for (const Model of [Customer, Product, Event, TikTokOrder]) assert.equal(await Model.countDocuments({ merchantId: ttId }), 0, Model.modelName);
  } finally {
    mock.restoreAll();
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState) { await mongoose.connection.db.dropDatabase().catch(() => {}); await mongoose.disconnect(); }
    for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
