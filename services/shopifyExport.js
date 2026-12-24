// Turns a Shopify admin order export (CSV) into Derma Insight records, so a
// Shopify merchant can start without the live connection being switched on.
// Column meanings: https://help.shopify.com/en/manual/fulfillment/managing-orders/exporting-orders
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { parse } = require("csv-parse/sync");
const Merchant = require("../models/Merchant");
const Customer = require("../models/Customer");
const Product = require("../models/Product");
const Event = require("../models/Event");
const ShopifyOrder = require("../models/ShopifyOrder");
const AppError = require("../utils/AppError");
const { normalizedIdentityExpression } = require("./importIdentityRows");

// Stands in for the store address, which the export doesn't include. A later
// live sync recognises these records by order ID and replaces them.
const EXPORT_SOURCE = "order-export";
const MAX_ORDERS = 5000;
const MAX_EXPORT_ROWS = 20000;
const ORDER_BATCH_SIZE = 100;
const PRODUCT_BATCH_SIZE = 500;
// The same rule as the live sync: only paid orders count as sales.
const ACTIVE_STATUSES = new Set(["paid", "partially_refunded"]);

// Only these columns are read. Phone numbers, addresses, notes and payment
// references are ignored and never stored.
const COLUMNS = {
  name: "name", id: "id", email: "email", status: "financial status", currency: "currency", subtotal: "subtotal",
  refunded: "refunded amount", cancelled: "cancelled at", created: "created at", vendor: "vendor",
  billingName: "billing name", shippingName: "shipping name",
  lineName: "lineitem name", lineQuantity: "lineitem quantity", linePrice: "lineitem price", lineDiscount: "lineitem discount"
};
const REQUIRED = ["name", "id", "status", "currency", "created", "lineName", "lineQuantity", "linePrice"];

const textKey = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const eventKey = (merchantId, orderId, lineKey) => hash(`${merchantId}|shopify|${EXPORT_SOURCE}|${orderId}|${lineKey}`);
// The same rule as CSV product names, so the two routes meet on one product.
const productHandle = (title) => title.toLowerCase().replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "") ||
  `product-${hash(textKey(title)).slice(0, 8)}`;

// null when blank, NaN when it isn't an amount.
function amountMinor(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) return NaN;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

// Shopify writes "2026-11-14 18:32:05 +0000".
function exportDate(value) {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}) ?([+-]\d{2}):?(\d{2})$/.exec(String(value ?? "").trim());
  const date = match ? new Date(`${match[1]}T${match[2]}${match[3]}:${match[4]}`) : null;
  return date && Number.isFinite(date.getTime()) ? date : null;
}

// Shares a total across lines in proportion to their weights, to the penny.
function shareOut(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  let running = 0;
  let given = 0;
  return weights.map((weight) => {
    running += weight;
    const upTo = sum ? Math.round(total * running / sum) : 0;
    const share = upTo - given;
    given = upTo;
    return share;
  });
}

function parseOrderExport(buffer, now = Date.now()) {
  let rows;
  try {
    rows = parse(buffer, { bom: true, relax_column_count: true, skip_empty_lines: true, trim: true, to: MAX_EXPORT_ROWS + 2 });
  } catch { throw new AppError("This file couldn't be read as a CSV. Export the orders again from your Shopify admin and upload that file.", 400); }
  if (!rows.length) throw new AppError("This file is empty.", 400);
  const header = rows[0].map(textKey);
  const column = Object.fromEntries(Object.entries(COLUMNS).map(([field, name]) => [field, header.indexOf(name)]));
  if (REQUIRED.some((field) => column[field] < 0)) {
    throw new AppError("This doesn't look like a Shopify order export. In your Shopify admin, go to Orders, choose Export, then Export orders, and upload the CSV it gives you.", 422);
  }
  const body = rows.slice(1);
  if (!body.length) throw new AppError("No orders were found in this export.", 422);
  if (body.length > MAX_EXPORT_ROWS) throw new AppError(`This export has more than ${MAX_EXPORT_ROWS.toLocaleString("en-GB")} rows. Export a shorter date range.`, 413);

  const errors = [];
  const byName = new Map();
  const ids = new Set();
  body.forEach((row, index) => {
    const read = (field) => column[field] >= 0 ? String(row[column[field]] ?? "").trim() : "";
    const fail = (message) => { if (errors.length < 5) errors.push(`Row ${index + 2}: ${message}`); };
    const name = read("name");
    if (!name) return fail("order name is missing.");
    let order = byName.get(name);
    if (!order) {
      // The first row of an order holds its details; later rows only add items.
      const id = read("id");
      if (!/^\d{1,20}$/.test(id)) return fail("the order ID can't be read. Spreadsheet apps can shorten long IDs when they save, so upload the file exactly as Shopify gave it to you.");
      if (ids.has(id)) return fail("this order ID appears under two order names.");
      if (read("currency").toUpperCase() !== "GBP") throw new AppError("The pilot supports stores that sell in GBP. This export has another currency, and no conversion is done.", 422);
      const occurredAt = exportDate(read("created"));
      if (!occurredAt || occurredAt.getTime() > now + 300000) return fail("the created date isn't one we recognise. Upload the file exactly as Shopify gave it to you.");
      const status = textKey(read("status")).replace(/ /g, "_");
      if (!status) return fail("financial status is missing.");
      const subtotal = amountMinor(read("subtotal"));
      const refunded = amountMinor(read("refunded"));
      if (Number.isNaN(subtotal) || Number.isNaN(refunded)) return fail("the subtotal or refunded amount isn't an amount we recognise.");
      const email = textKey(read("email"));
      const person = (read("billingName") || read("shippingName")).split(/\s+/).filter(Boolean);
      order = { orderId: `gid://shopify/Order/${id}`, active: ACTIVE_STATUSES.has(status) && !read("cancelled"), occurredAt, subtotal, refunded: refunded || 0,
        buyer: email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
          ? { email, firstName: (person[0] || "").slice(0, 150), lastName: person.slice(1).join(" ").slice(0, 150) } : null, lines: new Map() };
      ids.add(id);
      byName.set(name, order);
    }
    const title = read("lineName").slice(0, 500);
    const quantity = Number(read("lineQuantity"));
    const price = amountMinor(read("linePrice"));
    const discount = amountMinor(read("lineDiscount")) ?? 0;
    if (!title) return fail("item name is missing.");
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) return fail("item quantity must be a whole number from 1.");
    if (price === null || Number.isNaN(price) || Number.isNaN(discount)) return fail("the item price or discount isn't an amount we recognise.");
    const key = textKey(title);
    const line = order.lines.get(key) || { key, title, vendor: read("vendor").slice(0, 200) || null, unitPrice: price, quantity: 0, gross: 0, net: 0 };
    line.quantity += quantity;
    line.gross += price * quantity;
    line.net += Math.max(0, price * quantity - discount);
    order.lines.set(key, line);
  });
  if (errors.length) throw new AppError(`Nothing was imported. ${errors.join(" ")}`, 422);
  if (byName.size > MAX_ORDERS) throw new AppError(`This export has more than ${MAX_ORDERS.toLocaleString("en-GB")} orders. Export a shorter date range.`, 413);

  const orders = [...byName.values()].map(({ subtotal, refunded, lines, ...order }) => {
    const items = [...lines.values()];
    const sum = (field) => items.reduce((total, line) => total + line[field], 0);
    // The subtotal is what the items sold for after every discount, so it's the
    // amount to trust. Refunds aren't itemised in the export: a part refund is
    // taken off the order and spread across its items.
    const sold = Math.min(subtotal ?? sum("net"), sum("gross"));
    const shares = shareOut(Math.max(0, sold - refunded), items.map((line) => sum("net") ? line.net : line.gross));
    return { ...order, partlyRefunded: order.active && refunded > 0,
      lines: items.map(({ gross, net, ...line }, index) => ({ ...line, netAmountMinor: shares[index] })) };
  });
  return { orders };
}

async function assertDatabaseReady() {
  let indexes;
  try { indexes = await Event.collection.indexes(); } catch { indexes = []; }
  if (!indexes.some((index) => index.unique && JSON.stringify(index.key) === JSON.stringify({ merchantId: 1, dedupeKey: 1 }))) {
    throw new AppError("Shopify order uploads aren't ready yet. Contact support to finish the database setup.", 409);
  }
  const hello = await mongoose.connection.db.command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") throw new AppError("Shopify order uploads need a database that supports transactions.", 409);
}

// The export names an item "Product - Variant". An item is matched to a product
// already in the account by its full name, then without the variant.
function planProducts(orders, existing, merchantId) {
  const byTitle = new Map();
  const byHandle = new Map();
  for (const product of existing) {
    byHandle.set(textKey(product.handle), product._id);
    // TikTok listings are kept separate, as they are for CSV products.
    if (!product.tiktokTitleKey && !product.tiktokProductId && !byTitle.has(textKey(product.title))) byTitle.set(textKey(product.title), product._id);
  }
  const knownTitles = new Map(byTitle);
  const newHandles = new Set();
  const productIds = new Map();
  const writes = [];
  for (const { lines } of orders) {
    for (const line of lines) {
      if (productIds.has(line.key)) continue;
      let handle = productHandle(line.title);
      let id = byTitle.get(line.key) || byHandle.get(handle);
      for (let end = line.key.lastIndexOf(" - "); !id && end > 0; end = line.key.lastIndexOf(" - ", end - 1)) id = knownTitles.get(line.key.slice(0, end));
      if (!id) {
        // "SPF 50" and "SPF 50+" in one export are two products, not one.
        if (newHandles.has(handle)) handle += `-${hash(line.key).slice(0, 6)}`;
        id = new mongoose.Types.ObjectId();
        writes.push({ insertOne: { document: { _id: id, merchantId, title: line.title, handle, brand: line.vendor, price: line.unitPrice / 100,
          currency: "GBP", category: "other", skinType: "all", concern: "none" } } });
        byTitle.set(line.key, id);
        newHandles.add(handle);
      }
      productIds.set(line.key, id);
    }
  }
  return { productIds, writes };
}

// Saves a batch of orders inside the caller's transaction: all of it or none.
// The transaction may retry this, so it changes nothing outside itself.
async function writeOrderBatch(orders, { merchantId, productIds, customerIds, session }) {
  const counts = { ordersProcessed: 0, ordersSkipped: 0, excludedOrders: 0, partlyRefundedOrders: 0, customersAdded: 0, purchasesImported: 0,
    purchasesUpdated: 0, purchasesUnchanged: 0, purchasesRetired: 0, guestPurchaseLines: 0 };
  const orderIds = orders.map((order) => order.orderId);
  const live = new Set((await ShopifyOrder.find({ merchantId, shopifyOrderId: { $in: orderIds } }).session(session).select("shopifyOrderId").lean())
    .map((order) => order.shopifyOrderId));
  const priorByOrder = new Map(orderIds.map((id) => [id, []]));
  for (const event of await Event.find({ merchantId, source: "shopify", shopifyStoreDomain: EXPORT_SOURCE, shopifyOrderId: { $in: orderIds } }).session(session).lean()) {
    priorByOrder.get(event.shopifyOrderId).push(event);
  }
  const added = new Map();
  const lastSeen = new Map();
  const customerWrites = [];
  const eventWrites = [];
  const retiredIds = [];
  for (const order of orders) {
    // The live connection is the better source: an export never overrides it.
    if (live.has(order.orderId)) { counts.ordersSkipped += 1; continue; }
    counts.ordersProcessed += 1;
    if (!order.active) counts.excludedOrders += 1;
    if (order.partlyRefunded) counts.partlyRefundedOrders += 1;
    const lines = order.active ? order.lines : [];
    let customerId = null;
    if (order.buyer && lines.length) {
      const { email, firstName, lastName } = order.buyer;
      customerId = customerIds.get(email) || added.get(email);
      if (!customerId) {
        customerId = new mongoose.Types.ObjectId();
        added.set(email, customerId);
        customerWrites.push({ insertOne: { document: { _id: customerId, merchantId, email, firstName, lastName, skinType: null, concern: null } } });
      }
      const seenAt = lastSeen.get(String(customerId));
      if (!seenAt || order.occurredAt > seenAt) lastSeen.set(String(customerId), order.occurredAt);
    }
    const prior = priorByOrder.get(order.orderId);
    const priorByKey = new Map(prior.map((event) => [event.dedupeKey, event]));
    const activeKeys = new Set();
    for (const line of lines) {
      const dedupeKey = eventKey(merchantId, order.orderId, line.key);
      activeKeys.add(dedupeKey);
      if (!customerId) counts.guestPurchaseLines += 1;
      const lineId = `${EXPORT_SOURCE}:${hash(line.key).slice(0, 16)}`;
      const values = { source: "shopify", shopifyStoreDomain: EXPORT_SOURCE, shopifyOrderId: order.orderId, shopifyLineItemId: lineId,
        sourceEventId: `${order.orderId}:${lineId}`, type: "purchase", customerId, productId: productIds.get(line.key), quantity: line.quantity,
        price: line.netAmountMinor / 100 / line.quantity, currency: "GBP", occurredAt: order.occurredAt };
      const before = priorByKey.get(dedupeKey);
      if (!before) {
        eventWrites.push({ insertOne: { document: { merchantId, dedupeKey, ...values } } });
        counts.purchasesImported += 1;
      } else if (Object.entries(values).every(([field, value]) => field === "occurredAt"
        ? new Date(before[field]).getTime() === value.getTime() : String(before[field] ?? "") === String(value ?? ""))) {
        counts.purchasesUnchanged += 1;
      } else {
        eventWrites.push({ updateOne: { filter: { _id: before._id, merchantId }, update: { $set: values } } });
        counts.purchasesUpdated += 1;
      }
    }
    // Orders since cancelled or refunded, and items since removed, are retired.
    for (const event of prior) if (!activeKeys.has(event.dedupeKey)) retiredIds.push(event._id);
  }
  counts.customersAdded = added.size;
  for (const [customerId, occurredAt] of lastSeen) {
    customerWrites.push({ updateOne: { filter: { _id: customerId, merchantId }, update: { $max: { lastSeenAt: occurredAt } }, timestamps: false } });
  }
  const options = { session, ordered: true, maxTimeMS: 20000 };
  if (customerWrites.length) await Customer.bulkWrite(customerWrites, options);
  if (eventWrites.length) await Event.bulkWrite(eventWrites, options);
  if (retiredIds.length) counts.purchasesRetired = (await Event.deleteMany({ _id: { $in: retiredIds }, merchantId }, { session, maxTimeMS: 20000 })).deletedCount;
  return { counts, added };
}

async function persistOrderExport({ orders }, merchantId, { leaseId, deadline }) {
  const summary = { ordersProcessed: 0, ordersSkipped: 0, excludedOrders: 0, partlyRefundedOrders: 0, productsAdded: 0, customersAdded: 0,
    purchasesImported: 0, purchasesUpdated: 0, purchasesUnchanged: 0, purchasesRetired: 0, guestPurchaseLines: 0 };
  async function checkLease(session = null) {
    if (Date.now() >= deadline) throw new AppError("The import reached its time limit. Some orders may be saved; run it again safely.", 503);
    if (!await Merchant.findOne({ _id: merchantId, shopifyLeaseId: leaseId, shopifyLeaseUntil: { $gt: new Date() } }).session(session).select("_id")) {
      throw new AppError("Another Shopify import started. Try again when it finishes.", 409);
    }
  }
  try {
    const paidOrders = orders.filter((order) => order.active);
    const existing = await Product.find({ merchantId }).select("_id title handle tiktokTitleKey tiktokProductId").lean();
    const { productIds, writes } = planProducts(paidOrders, existing, merchantId);
    for (let start = 0; start < writes.length; start += PRODUCT_BATCH_SIZE) {
      await checkLease();
      summary.productsAdded += (await Product.bulkWrite(writes.slice(start, start + PRODUCT_BATCH_SIZE), { ordered: true, maxTimeMS: 20000 })).insertedCount;
    }
    const emails = [...new Set(paidOrders.map((order) => order.buyer?.email).filter(Boolean))];
    const customerIds = new Map((await Customer.aggregate([{ $match: { merchantId } },
      { $project: { identity: normalizedIdentityExpression("email") } }, { $match: { identity: { $in: emails } } }])).map((row) => [row.identity, row._id]));
    for (let start = 0; start < orders.length; start += ORDER_BATCH_SIZE) {
      const batch = orders.slice(start, start + ORDER_BATCH_SIZE);
      const { counts, added } = await mongoose.connection.transaction(async (session) => {
        await checkLease(session);
        return writeOrderBatch(batch, { merchantId, productIds, customerIds, session });
      }, { maxCommitTimeMS: 5000, timeoutMS: 30000 });
      // Remembered and counted only once the whole batch is saved.
      for (const [email, id] of added) customerIds.set(email, id);
      for (const [name, value] of Object.entries(counts)) summary[name] += value;
    }
    return summary;
  } catch (error) {
    const safe = new AppError(error instanceof AppError ? error.message : "The import couldn't finish. Some orders may already be saved; run it again safely.",
      error instanceof AppError ? error.statusCode : 503);
    safe.syncSummary = summary;
    throw safe;
  }
}

module.exports = { EXPORT_SOURCE, parseOrderExport, persistOrderExport, assertDatabaseReady, shareOut };
