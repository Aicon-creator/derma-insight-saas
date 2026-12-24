const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const configuredUri = process.env.DI_TEST_MONGO_URI;
const HEADER = "Order ID,Order Status,SKU ID,Product Name,Quantity,Sku Quantity of return,SKU Unit Original Price,SKU Subtotal After Discount,Created Time,Buyer Username";

test("full-size imports are written in batches, all-or-nothing per batch, without double counting", { skip: !configuredUri, timeout: 60000 }, async (t) => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_batching";
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = "isolated-batching-jwt";
  let server;
  try {
    await mongoose.connect(target.href, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.db.dropDatabase();
    const [Merchant, Customer, Product, Event, TikTokOrder] = ["Merchant", "Customer", "Product", "Event", "TikTokOrder"].map((name) => require(`../models/${name}`));
    for (const Model of [Merchant, Customer, Product, Event, TikTokOrder]) { await Model.createCollection(); await Model.syncIndexes(); }
    const sync = require("../services/tiktokSync");
    const newMerchant = async (email) => (await Merchant.create({ businessName: "Batch", ownerName: "Owner", email, password: "isolated-password",
      tiktokLeaseId: "lease", tiktokLeaseUntil: new Date(Date.now() + 600000) }))._id;
    const run = (merchantId, rows) => sync.persistSnapshot(sync.parseSellerCenterExport(Buffer.from([HEADER, ...rows].join("\n"))), merchantId,
      { leaseId: "lease", deadline: Date.now() + 30000 });
    const row = (n, buyer, status = "Completed") => `${576400000 + n},${status},111,Barrier Serum,1,0,£12.00,£10.00,0${1 + (n % 9)}/12/2026 10:00:00,${buyer}`;

    // 250 orders cross two batch boundaries; the same buyer appears in every batch.
    const merchantId = await newMerchant("batch@example.com");
    const rows = Array.from({ length: 250 }, (_, n) => row(n, `buyer${n % 7}`));
    const first = await run(merchantId, rows);
    assert.equal(first.ordersProcessed, 250);
    assert.equal(first.purchasesImported, 250);
    assert.equal(first.buyersAdded, 7, "one customer per buyer, within and across batches");
    assert.equal(await Customer.countDocuments({ merchantId }), 7);
    const latest = await Event.findOne({ merchantId }).sort({ occurredAt: -1 }).lean();
    assert.equal((await Customer.findById(latest.customerId).lean()).lastSeenAt.getTime(), latest.occurredAt.getTime());
    const again = await run(merchantId, rows);
    assert.deepEqual([again.purchasesImported, again.purchasesUpdated, again.purchasesUnchanged], [0, 0, 250]);

    // A failure in the second batch saves the first and nothing of the second.
    const failing = await newMerchant("failing@example.com");
    const original = TikTokOrder.bulkWrite.bind(TikTokOrder);
    let calls = 0;
    t.mock.method(TikTokOrder, "bulkWrite", (...args) => { calls += 1; if (calls === 2) throw new Error("simulated"); return original(...args); });
    await assert.rejects(run(failing, rows), (error) => error.syncSummary.ordersProcessed === 100 && error.syncSummary.purchasesImported === 100);
    TikTokOrder.bulkWrite.mock.restore();
    assert.equal(await Event.countDocuments({ merchantId: failing }), 100, "no sales without their order record");
    const resumed = await run(failing, rows);
    assert.deepEqual([resumed.purchasesImported, resumed.purchasesUnchanged], [150, 100], "running it again finishes the job");
    assert.equal(await Event.countDocuments({ merchantId: failing }), 250);

    // CSV events: two uploads of the same file at once never double count.
    const app = require("../server");
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const signup = await fetch(`${base}/api/merchants/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ businessName: "Csv", ownerName: "Owner", email: "csv@example.com", password: "isolated-csv-password", acceptTerms: true }) });
    const token = (await signup.json()).token;
    const upload = async (dataType, csv) => {
      const form = new FormData();
      form.append("dataType", dataType);
      form.append("file", new Blob([csv], { type: "text/csv" }), "data.csv");
      const response = await fetch(`${base}/api/imports/csv/import`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await upload("customers", "email,first name,last name,skin type,concern\na@example.com,A,B,,")).status, 200);
    assert.equal((await upload("products", "name,category,price\nSerum,serum,10")).status, 200);
    const events = ["event type,customer email,product name,occurred at,amount,event id", ...Array.from({ length: 700 }, (_, n) =>
      `purchase,a@example.com,Serum,2026-12-01T10:00:00Z,10,e${n}`)].join("\n");
    const both = await Promise.all([upload("events", events), upload("events", events)]);
    assert.deepEqual(both.map((result) => result.status), [200, 200], JSON.stringify(both.map((result) => result.body)));
    assert.equal(both[0].body.importedCount + both[1].body.importedCount, 700);
    assert.ok(both.every(({ body }) => body.importedCount + body.skippedCount === 700));
    assert.equal(await Event.countDocuments({ source: { $ne: "tiktok" } }), 700);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState) { await mongoose.connection.db.dropDatabase().catch(() => {}); await mongoose.disconnect(); }
    if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
  }
});
