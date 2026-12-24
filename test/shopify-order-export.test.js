const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { parseOrderExport, shareOut, EXPORT_SOURCE } = require("../services/shopifyExport");

// Column order from Shopify's help page, including columns that must be ignored.
const HEADER = ["Name", "Email", "Financial Status", "Paid at", "Fulfillment Status", "Fulfilled at", "Accepts Marketing", "Currency", "Subtotal", "Shipping", "Taxes",
  "Total", "Discount Code", "Discount Amount", "Shipping Method", "Created at", "Lineitem quantity", "Lineitem name", "Lineitem price", "Lineitem compare at price",
  "Lineitem sku", "Billing Name", "Billing Street", "Billing Zip", "Billing Phone", "Shipping Name", "Notes", "Cancelled at", "Refunded Amount", "Vendor", "Id", "Lineitem discount", "Phone"];
const line = (values) => HEADER.map((name) => `"${String(values[name] ?? "").replace(/"/g, '""')}"`).join(",");
const order = (n, values = {}) => line({ Name: `#${1000 + n}`, Id: String(5120000000000 + n), Email: "jane@example.com", "Financial Status": "paid", Currency: "GBP",
  Subtotal: "20.00", Shipping: "3.95", Taxes: "3.99", Total: "23.95", "Created at": "2026-12-01 10:00:00 +0000", "Lineitem quantity": 1, "Lineitem name": "Barrier Serum - 30ml",
  "Lineitem price": "20.00", "Billing Name": "Jane Alice Doe", "Billing Street": "1 High St", "Billing Zip": "CF37 1TY", "Billing Phone": "07700900123", Notes: "leave by door",
  Vendor: "Glow", "Lineitem discount": "0.00", ...values });
const item = (n, values) => line({ Name: `#${1000 + n}`, Email: "jane@example.com", "Created at": "2026-12-01 10:00:00 +0000", "Lineitem discount": "0.00", ...values });
const csv = (...rows) => [HEADER.join(","), ...rows].join("\n");
const parse = (...rows) => parseOrderExport(Buffer.from(csv(...rows))).orders;
const amounts = (parsed) => parsed.lines.map((entry) => entry.netAmountMinor);

test("a Shopify export's items, discounts and refunds become exact order totals", () => {
  const [multi] = parse(order(1, { Subtotal: "45.00", "Lineitem quantity": 2 }), item(1, { "Lineitem quantity": 1, "Lineitem name": "SPF Fluid", "Lineitem price": "10.00" }));
  assert.equal(multi.orderId, "gid://shopify/Order/5120000000001", "the same identity the live connection uses");
  assert.deepEqual(amounts(multi), [3600, 900], "a £5 order discount is shared by value");
  assert.deepEqual([multi.buyer.firstName, multi.buyer.lastName], ["Jane", "Alice Doe"]);

  const [itemDiscount] = parse(order(1, { Subtotal: "25.00", "Lineitem discount": "5.00" }), item(1, { "Lineitem quantity": 1, "Lineitem name": "SPF Fluid", "Lineitem price": "10.00" }));
  assert.deepEqual(amounts(itemDiscount), [1500, 1000], "an item's own discount stays with that item");

  const [part] = parse(order(1, { "Financial Status": "partially_refunded", Subtotal: "20.00", "Refunded Amount": "5.00" }));
  assert.deepEqual([amounts(part), part.active, part.partlyRefunded], [[1500], true, true]);
  for (const inactive of [{ "Financial Status": "refunded", "Refunded Amount": "20.00" }, { "Financial Status": "pending" }, { "Financial Status": "voided" }, { "Cancelled at": "2026-12-02 10:00:00 +0000" }]) {
    assert.equal(parse(order(1, inactive))[0].active, false, JSON.stringify(inactive));
  }
  assert.equal(parse(order(1, { "Created at": "2026-07-01 10:00:00 +0100" }))[0].occurredAt.toISOString(), "2026-07-01T09:00:00.000Z");
  assert.equal(parse(order(1, { Email: "" }))[0].buyer, null, "no email means a guest");
  assert.deepEqual(shareOut(1000, [1, 1, 1]).reduce((a, b) => a + b), 1000);
  assert.deepEqual(shareOut(0, [0, 0]), [0, 0]);
});

test("files that would import wrongly are refused with a reason the merchant can act on", () => {
  assert.throws(() => parse(order(1, { Id: "5.12E+12" })), /exactly as Shopify gave it to you/, "a spreadsheet rounded the ID");
  assert.throws(() => parse(order(1, { "Created at": "01/12/2026 10:00" })), /created date/);
  assert.throws(() => parse(order(1, { Currency: "EUR" })), /GBP/);
  assert.throws(() => parse(order(1, { "Lineitem price": "abc" })), /Nothing was imported\. Row 2/);
  assert.throws(() => parseOrderExport(Buffer.from("Handle,Title\na,b")), /doesn't look like a Shopify order export/);
  assert.throws(() => parseOrderExport(Buffer.from(HEADER.join(","))), /No orders/);
  assert.throws(() => parseOrderExport(Buffer.alloc(0)), /empty/);
});

const configuredUri = process.env.DI_TEST_MONGO_URI;
test("a Shopify export uploads, updates safely and is replaced by the live connection", { skip: !configuredUri, timeout: 60000 }, async () => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_order_export";
  const names = ["JWT_SECRET", "SHOPIFY_ENABLED"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.JWT_SECRET = "isolated-order-export-jwt";
  process.env.SHOPIFY_ENABLED = "false";
  let server;
  try {
    await mongoose.connect(target.href, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
    await mongoose.connection.db.dropDatabase();
    const [Merchant, Customer, Product, Event, ShopifyOrder] = ["Merchant", "Customer", "Product", "Event", "ShopifyOrder"].map((name) => require(`../models/${name}`));
    // ShopifyOrder is left out: uploads must work before the live connection is set up.
    for (const Model of [Merchant, Customer, Product, Event]) { await Model.createCollection(); await Model.syncIndexes(); }
    const app = require("../server");
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (endpoint, { token, json, form, method = "GET" } = {}) => {
      const response = await fetch(base + endpoint, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(json ? { "Content-Type": "application/json" } : {}) },
        body: json ? JSON.stringify(json) : form });
      return { status: response.status, body: await response.json() };
    };
    const signup = async (email) => (await request("/api/merchants/auth/register", { method: "POST", json: { businessName: "Glow", ownerName: "Owner", email,
      password: "isolated-export-password", acceptTerms: true, platformType: "shopify" } })).body.token;
    const upload = (token, text, name = "orders_export_1.csv") => {
      const form = new FormData();
      form.append("file", new Blob([text], { type: name.endsWith(".csv") ? "text/csv" : "application/zip" }), name);
      return request("/api/shopify/import", { method: "POST", token, form });
    };
    const token = await signup("glow@example.com");
    const merchantId = new mongoose.Types.ObjectId((await request("/api/merchants/profile", { token })).body.merchant._id);
    const other = await signup("other@example.com");

    // Already in the account from CSV: a customer with skin tags and a base product.
    await Customer.create({ merchantId, email: "jane@example.com", firstName: "Janey", lastName: "D", skinType: "dry" });
    const serum = await Product.create({ merchantId, title: "Barrier Serum", handle: "barrier-serum", category: "serum" });

    const rows = [
      order(1, { Subtotal: "45.00", "Lineitem quantity": 2 }), item(1, { "Lineitem quantity": 1, "Lineitem name": "SPF 50", "Lineitem price": "10.00", Vendor: "Sun" }),
      order(2, { Email: "SAM@example.com", "Billing Name": "Sam Roe", "Lineitem name": "SPF 50+" }),
      order(3, { Email: "" }),
      order(4, { "Financial Status": "pending", Email: "maybe@example.com", "Lineitem name": "Never Paid Cream" })
    ];
    assert.equal((await upload(null, csv(...rows))).status, 401);
    assert.equal((await upload(token, "zip", "orders.zip")).status, 400);
    const first = await upload(token, csv(...rows));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.summary, { ordersProcessed: 4, ordersSkipped: 0, excludedOrders: 1, partlyRefundedOrders: 0, productsAdded: 2, customersAdded: 1,
      purchasesImported: 4, purchasesUpdated: 0, purchasesUnchanged: 0, purchasesRetired: 0, guestPurchaseLines: 1 });
    const jane = await Customer.findOne({ merchantId, email: "jane@example.com" }).lean();
    assert.deepEqual([jane.firstName, jane.skinType], ["Janey", "dry"], "an existing customer's details are kept");
    assert.ok(jane.lastSeenAt);
    assert.equal(await Event.countDocuments({ merchantId, productId: serum._id }), 2, "a variant counts towards its product");
    assert.equal(await Product.countDocuments({ merchantId }), 3, "SPF 50 and SPF 50+ stay separate; an unpaid product isn't added");
    const stored = JSON.stringify(await Promise.all([Customer, Product, Event].map((Model) => Model.find({ merchantId }).lean())));
    for (const personal of ["High St", "CF37", "07700900123", "leave by door"]) assert.ok(!stored.includes(personal), `${personal} is never stored`);

    const overview = await request("/api/analytics/overview?days=365", { token });
    const summary = overview.body.data?.summary || overview.body.summary;
    assert.equal(summary.totalRevenue, 85, JSON.stringify(summary));
    assert.match(JSON.stringify(overview.body), /Uploaded Shopify orders use item prices after discounts/);
    assert.equal((await request("/api/merchants/onboarding", { token })).body.steps.data, true);

    const again = await upload(token, csv(...rows));
    assert.deepEqual([again.body.summary.purchasesUnchanged, again.body.summary.purchasesImported, again.body.summary.productsAdded, again.body.summary.customersAdded], [4, 0, 0, 0]);
    const refunded = await upload(token, csv(order(2, { "Financial Status": "refunded", "Refunded Amount": "20.00", Email: "sam@example.com", "Lineitem name": "SPF 50+" })));
    assert.equal(refunded.body.summary.purchasesRetired, 1);
    assert.equal(await Event.countDocuments({ merchantId }), 3, "orders missing from a newer file are left alone");
    assert.equal(await Event.countDocuments({ merchantId: { $ne: merchantId } }), 0);

    // Another shop can upload the same order numbers without touching this one.
    assert.equal((await upload(other, csv(...rows))).body.summary.purchasesImported, 4);
    assert.equal(await Event.countDocuments({ merchantId }), 3);

    const busy = await Merchant.findByIdAndUpdate(merchantId, { $set: { shopifyLeaseId: "x", shopifyLeaseUntil: new Date(Date.now() + 60000) } });
    assert.ok(busy);
    assert.equal((await upload(token, csv(...rows))).status, 409, "one import at a time");
    await Merchant.updateOne({ _id: merchantId }, { $unset: { shopifyLeaseId: 1, shopifyLeaseUntil: 1 } });

    /* ----- the live connection takes over ----- */
    await ShopifyOrder.createCollection(); await ShopifyOrder.syncIndexes();
    const shop = "glow.myshopify.com";
    await Merchant.updateOne({ _id: merchantId }, { $set: { shopifyStoreDomain: shop, shopifyConnectionState: "connected", shopifyLeaseId: "live", shopifyLeaseUntil: new Date(Date.now() + 60000) } });
    const { persistSnapshot } = require("../services/shopifySync");
    const at = new Date("2026-12-01T10:00:00Z");
    await persistSnapshot({ since: at.toISOString(), includeTestOrders: false,
      customers: [{ id: "gid://shopify/Customer/1", email: "jane@example.com", firstName: "Jane", lastName: "Doe" }],
      products: [{ id: "gid://shopify/Product/1", title: "Barrier Serum", handle: "barrier-serum", brand: "Glow", category: "serum", price: 20, currency: "GBP", imageUrl: null, isActive: true }],
      orders: [{ id: "gid://shopify/Order/5120000000001", occurredAt: at, sourceUpdatedAt: at, customerId: "gid://shopify/Customer/1", financialStatus: "PAID", cancelled: false, test: false, currency: "GBP",
        lines: [{ id: "gid://shopify/LineItem/1", productId: "gid://shopify/Product/1", originalQuantity: 2, quantity: 2, netAmountMinor: 3000 }] }] }, merchantId, shop, "live", Date.now() + 30000);
    const sales = await Event.find({ merchantId, shopifyOrderId: "gid://shopify/Order/5120000000001" }).lean();
    assert.deepEqual(sales.map((sale) => sale.shopifyStoreDomain), [shop], "the uploaded copy is replaced, not added to");
    assert.equal(await Event.countDocuments({ merchantId, shopifyStoreDomain: EXPORT_SOURCE }), 1, "older uploaded orders stay");
    assert.equal(await Product.countDocuments({ merchantId, handle: "barrier-serum" }), 1);
    await Merchant.updateOne({ _id: merchantId }, { $unset: { shopifyLeaseId: 1, shopifyLeaseUntil: 1 } });
    const after = await upload(token, csv(...rows));
    assert.equal(after.body.summary.ordersSkipped, 1, "an upload never overrides the live connection");

    const deleted = await request("/api/merchants/account", { method: "DELETE", token, json: { password: "isolated-export-password", confirm: "DELETE" } });
    assert.equal(deleted.status, 200);
    for (const Model of [Customer, Product, Event, ShopifyOrder]) assert.equal(await Model.countDocuments({ merchantId }), 0, Model.modelName);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState) { await mongoose.connection.db.dropDatabase().catch(() => {}); await mongoose.disconnect(); }
    for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
