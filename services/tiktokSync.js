// Turns TikTok Shop orders and products into Derma Insight records. Two inputs
// share one writer: the Partner API (when the connection is switched on) and a
// Seller Center order export (works today). Both produce the same snapshot.
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const { parse } = require("csv-parse/sync");
const Merchant = require("../models/Merchant");
const Customer = require("../models/Customer");
const Product = require("../models/Product");
const Event = require("../models/Event");
const TikTokOrder = require("../models/TikTokOrder");
const AppError = require("../utils/AppError");
const { hasIndex } = require("./shopifySync");
const { API_VERSION, fetchAllPages } = require("./tiktokShopService");

const HISTORY_DAYS = 60;
const MAX_ORDERS = 5000;
const MAX_EXPORT_ROWS = 20000;
// Orders saved together in one transaction. The database is a network hop away,
// so writing orders one at a time runs out of time on a busy shop's export.
const ORDER_BATCH_SIZE = 100;
const PRODUCT_BATCH_SIZE = 500;
// Paid orders that haven't been cancelled. Unpaid, on-hold and cancelled
// orders are recorded but add no sales.
const ACTIVE_API_STATUSES = new Set(["AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION", "IN_TRANSIT", "DELIVERED", "COMPLETED"]);
const INACTIVE_EXPORT_STATUSES = new Set(["unpaid", "on hold", "cancelled", "canceled", "cancellation"]);

const titleKey = (value) => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
// The buyer's TikTok user ID or username is hashed with the merchant's ID and
// never stored. The same buyer is recognised again; nobody can read it back.
const buyerKey = (merchantId, buyer) => hash(`${merchantId}|tiktok-buyer|${buyer.kind}|${buyer.value}`);
const eventKey = (merchantId, orderId, lineKey) => hash(`${merchantId}|tiktok|${orderId}|${lineKey}`);

function amountMinor(value, currency = "GBP") {
  if (currency !== "GBP") throw new AppError("The pilot supports TikTok Shop UK sales in GBP only. No currency conversion is done.", 422);
  const text = String(value ?? "").trim();
  if (!/^(0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(text)) throw new AppError("TikTok Shop returned an invalid price.", 502);
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function unixDate(value) {
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds) || seconds < 1e9 || seconds * 1000 > Date.now() + 300000) {
    throw new AppError("TikTok Shop returned an invalid order date.", 502);
  }
  return new Date(seconds * 1000);
}

/* ---------- Partner API ---------- */

function mapApiOrder(order) {
  if (typeof order?.id !== "string" || !/^\d{6,30}$/.test(order.id) || typeof order.status !== "string" || !Array.isArray(order.line_items)) {
    throw new AppError("TikTok Shop returned an incomplete order. No order changes were saved.", 502);
  }
  const active = ACTIVE_API_STATUSES.has(order.status);
  const lines = new Map();
  for (const item of order.line_items) {
    if (typeof item?.id !== "string" || typeof item.product_name !== "string") {
      throw new AppError("TikTok Shop returned an invalid order line.", 502);
    }
    const productId = typeof item.product_id === "string" && /^\d{1,30}$/.test(item.product_id) ? item.product_id : null;
    const key = typeof item.sku_id === "string" && item.sku_id ? `sku:${item.sku_id}` : productId ? `product:${productId}` : `name:${titleKey(item.product_name)}`;
    const line = lines.get(key) || { key, productId, title: item.product_name.trim().slice(0, 500), originalQuantity: 0, quantity: 0, netAmountMinor: 0 };
    // Each TikTok line item is one unit.
    line.originalQuantity += 1;
    if (active && item.display_status !== "CANCELLED" && item.is_gift !== true) {
      line.quantity += 1;
      line.netAmountMinor += amountMinor(item.sale_price, item.currency);
    }
    lines.set(key, line);
  }
  return {
    orderId: order.id, status: order.status, active,
    occurredAt: unixDate(order.create_time), updatedAt: order.update_time ? unixDate(order.update_time) : null,
    buyer: typeof order.user_id === "string" && order.user_id ? { kind: "user", value: order.user_id } : null,
    lines: [...lines.values()]
  };
}

function mapApiProduct(product) {
  if (typeof product?.id !== "string" || !/^\d{1,30}$/.test(product.id) || typeof product.title !== "string" || !product.title.trim()) {
    throw new AppError("TikTok Shop returned an invalid product.", 502);
  }
  const prices = (Array.isArray(product.skus) ? product.skus : [])
    .map((sku) => sku?.price).filter((price) => price && price.currency === "GBP")
    .map((price) => price.sale_price ?? price.tax_exclusive_price)
    .filter((value) => /^(0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(String(value ?? "")))
    .map((value) => amountMinor(value) / 100);
  return { productId: product.id, title: product.title.trim().slice(0, 500),
    price: prices.length ? Math.min(...prices) : null, isActive: product.status === "ACTIVATE" };
}

async function fetchSnapshot({ accessToken, config, shopCipher, deadline, now = Date.now() }) {
  const options = { accessToken, config, shopCipher, deadline };
  const products = await fetchAllPages(`/product/${API_VERSION}/products/search`, "products",
    { ...options, body: {}, pageSize: 100, maxItems: MAX_ORDERS });
  const since = Math.floor((now - HISTORY_DAYS * 86400000) / 1000);
  const orders = await fetchAllPages(`/order/${API_VERSION}/orders/search`, "orders",
    { ...options, body: { create_time_ge: since, create_time_lt: Math.floor(now / 1000) + 60 }, pageSize: 50, maxItems: MAX_ORDERS });
  const seen = new Set();
  for (const order of orders) {
    if (seen.has(order?.id)) throw new AppError("TikTok Shop returned the same order twice. Retry the sync.", 502);
    seen.add(order?.id);
  }
  return { origin: "api", products: products.map(mapApiProduct), orders: orders.map(mapApiOrder),
    since: new Date(since * 1000).toISOString() };
}

/* ---------- Seller Center order export ---------- */

// Only these columns are read. Names, phone numbers and addresses in the
// export are ignored and never stored.
const EXPORT_COLUMNS = {
  orderId: ["order id"],
  status: ["order status"],
  skuId: ["sku id"],
  productName: ["product name"],
  quantity: ["quantity"],
  returned: ["sku quantity of return"],
  subtotal: ["sku subtotal after discount"],
  unitPrice: ["sku unit original price"],
  created: ["created time", "order created time"],
  buyer: ["buyer username", "buyer nickname"]
};
const REQUIRED_COLUMNS = ["orderId", "status", "productName", "quantity", "created"];

function exportAmountMinor(raw) {
  let text = String(raw ?? "").trim().replace(/,/g, "");
  if (!text) return null;
  if (/[€$¥]|\b(?!GBP\b)[A-Z]{3}\b/.test(text)) throw new AppError("This export has prices in a currency other than GBP. The pilot supports TikTok Shop UK only.", 422);
  text = text.replace(/^GBP\s*/i, "").replace(/\s*GBP$/i, "").replace(/^£\s*/, "");
  if (!/^(0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(text)) return NaN;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

// Seller Center writes times like "14/11/2026 18:32:05" (UK) or "11/14/2026
// 6:32:05 PM". The day/month order is worked out from the whole file.
function parseExportDates(values) {
  const parts = values.map((value) => {
    const text = String(value ?? "").trim();
    const iso = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) ? new Date(text.replace(" ", "T") + (/[zZ]|[+-]\d{2}:?\d{2}$/.test(text) ? "" : "Z")) : null;
    if (iso) return { iso };
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/.exec(text);
    if (!match) return null;
    return { a: Number(match[1]), b: Number(match[2]), year: Number(match[3]), hour: Number(match[4] || 0),
      minute: Number(match[5] || 0), second: Number(match[6] || 0), meridiem: match[7]?.toUpperCase() || null };
  });
  const monthFirst = parts.some((p) => p && !p.iso && p.b > 12) && !parts.some((p) => p && !p.iso && p.a > 12);
  return parts.map((p) => {
    if (!p) return null;
    if (p.iso) return Number.isFinite(p.iso.getTime()) ? p.iso : null;
    const day = monthFirst ? p.b : p.a;
    const month = monthFirst ? p.a : p.b;
    let hour = p.hour;
    if (p.meridiem === "PM" && hour < 12) hour += 12;
    if (p.meridiem === "AM" && hour === 12) hour = 0;
    const date = new Date(Date.UTC(p.year, month - 1, day, hour, p.minute, p.second));
    return date.getUTCDate() === day && date.getUTCMonth() === month - 1 && hour < 24 && p.minute < 60 ? date : null;
  });
}

function parseSellerCenterExport(buffer, now = Date.now()) {
  let rows;
  try {
    rows = parse(buffer, { bom: true, relax_column_count: true, skip_empty_lines: true, trim: true, to: MAX_EXPORT_ROWS + 3 });
  } catch { throw new AppError("This file couldn't be read as a CSV. Export the orders again from TikTok Shop Seller Center and upload that file.", 400); }
  if (!rows.length) throw new AppError("This file is empty.", 400);
  const header = rows[0].map((name) => titleKey(name));
  const column = Object.fromEntries(Object.entries(EXPORT_COLUMNS).map(([field, names]) => [field, header.findIndex((name) => names.includes(name))]));
  const missing = REQUIRED_COLUMNS.filter((field) => column[field] < 0);
  if (missing.length || (column.subtotal < 0 && column.unitPrice < 0)) {
    throw new AppError("This doesn't look like a TikTok Shop order export. In Seller Center, go to Orders, choose Export, and upload the CSV it gives you.", 422);
  }
  // Seller Center adds a row describing each column under the header; any row
  // without a numeric order ID is skipped and counted.
  const body = rows.slice(1);
  if (body.length > MAX_EXPORT_ROWS) throw new AppError(`This export has more than ${MAX_EXPORT_ROWS.toLocaleString("en-GB")} rows. Export a shorter date range.`, 413);
  const read = (row, field) => column[field] >= 0 ? String(row[column[field]] ?? "").trim() : "";
  const dataRows = [];
  let skippedRows = 0;
  body.forEach((row, index) => {
    if (/^\d{6,30}$/.test(read(row, "orderId"))) dataRows.push({ row, number: index + 2 });
    else skippedRows += 1;
  });
  if (!dataRows.length) throw new AppError("No orders were found in this export.", 422);
  const dates = parseExportDates(dataRows.map(({ row }) => read(row, "created")));

  const errors = [];
  const orders = new Map();
  const products = new Map();
  dataRows.forEach(({ row, number }, index) => {
    const fail = (message) => { if (errors.length < 5) errors.push(`Row ${number}: ${message}`); };
    const orderId = read(row, "orderId");
    const status = titleKey(read(row, "status"));
    const title = read(row, "productName").slice(0, 500);
    const quantity = Number(read(row, "quantity"));
    const returnedText = read(row, "returned");
    const returned = returnedText ? Number(returnedText) : 0;
    const occurredAt = dates[index];
    if (!status) return fail("order status is missing.");
    if (!title) return fail("product name is missing.");
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) return fail("quantity must be a whole number from 1.");
    if (!Number.isSafeInteger(returned) || returned < 0 || returned > quantity) return fail("returned quantity must be between 0 and the quantity.");
    if (!occurredAt || occurredAt.getTime() > now + 86400000) return fail("created time isn't a date we recognise.");
    const subtotal = column.subtotal >= 0 ? exportAmountMinor(read(row, "subtotal")) : null;
    const unit = column.unitPrice >= 0 ? exportAmountMinor(read(row, "unitPrice")) : null;
    const lineTotal = Number.isFinite(subtotal) && subtotal !== null ? subtotal : Number.isFinite(unit) && unit !== null ? unit * quantity : NaN;
    if (!Number.isFinite(lineTotal)) return fail("price isn't a GBP amount we recognise.");

    const active = !INACTIVE_EXPORT_STATUSES.has(status);
    const skuId = read(row, "skuId");
    const key = /^\d{1,30}$/.test(skuId) ? `sku:${skuId}` : `name:${titleKey(title)}`;
    const keptUnits = active ? quantity - returned : 0;
    const order = orders.get(orderId) || { orderId, status, active, occurredAt, updatedAt: null,
      buyer: read(row, "buyer") ? { kind: "username", value: titleKey(read(row, "buyer")).slice(0, 200) } : null, lines: new Map() };
    const line = order.lines.get(key) || { key, productId: null, title, originalQuantity: 0, quantity: 0, netAmountMinor: 0 };
    line.originalQuantity += quantity;
    line.quantity += keptUnits;
    line.netAmountMinor += active ? Math.round(lineTotal * keptUnits / quantity) : 0;
    order.lines.set(key, line);
    orders.set(orderId, order);
    if (!products.has(titleKey(title))) {
      products.set(titleKey(title), { productId: null, title, isActive: true,
        price: Number.isFinite(unit) && unit !== null ? unit / 100 : Number.isFinite(subtotal) && subtotal !== null ? Math.round(subtotal / quantity) / 100 : null });
    }
  });
  if (errors.length) {
    const error = new AppError(`Nothing was imported. Fix these rows and upload again. ${errors.join(" ")}`, 422);
    error.rowErrors = errors;
    throw error;
  }
  if (orders.size > MAX_ORDERS) throw new AppError(`This export has more than ${MAX_ORDERS.toLocaleString("en-GB")} orders. Export a shorter date range.`, 413);
  return { origin: "export", products: [...products.values()],
    orders: [...orders.values()].map((order) => ({ ...order, lines: [...order.lines.values()] })), skippedRows };
}

/* ---------- Writing ---------- */

async function assertDatabaseReady() {
  const checks = [
    [Customer, { merchantId: 1, tiktokBuyerKeys: 1 }, "tiktokBuyerKeys"],
    [Product, { merchantId: 1, tiktokProductId: 1 }, "tiktokProductId"],
    [Event, { merchantId: 1, dedupeKey: 1 }, "dedupeKey"],
    [TikTokOrder, { merchantId: 1, tiktokOrderId: 1 }]
  ];
  for (const [model, key, field] of checks) {
    let indexes;
    try { indexes = await model.collection.indexes(); } catch { indexes = []; }
    if (!hasIndex(indexes, key, field)) throw new AppError("TikTok Shop imports aren't ready yet. Contact support to finish the database setup.", 409);
  }
  const hello = await mongoose.connection.db.command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") throw new AppError("TikTok Shop imports need a database that supports transactions.", 409);
}

const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "product";

// Saves a batch of orders inside the caller's transaction: all of it or none.
// Everything is read once, worked out in memory, then written once per
// collection. The transaction may retry this, so it keeps no outside state.
async function writeOrderBatch(orders, { merchantId, origin, productFor, session }) {
  const counts = { ordersProcessed: 0, ordersSkipped: 0, excludedOrders: 0, buyersAdded: 0, purchasesImported: 0,
    purchasesUpdated: 0, purchasesUnchanged: 0, purchasesRetired: 0, guestPurchaseLines: 0 };
  const orderIds = orders.map((order) => order.orderId);
  const buyerKeys = [...new Set(orders.filter((order) => order.buyer).map((order) => buyerKey(merchantId, order.buyer)))];

  const previousOrders = await TikTokOrder.find({ merchantId, tiktokOrderId: { $in: orderIds } }).session(session).lean();
  const previousById = new Map(previousOrders.map((order) => [order.tiktokOrderId, order]));
  const linkedIds = previousOrders.map((order) => order.customerId).filter(Boolean);
  const customers = await Customer.find({ merchantId, $or: [{ tiktokBuyerKeys: { $in: buyerKeys } }, { _id: { $in: linkedIds } }] })
    .session(session).select("_id tiktokBuyerKeys").lean();
  const customerByKey = new Map(customers.flatMap((customer) => (customer.tiktokBuyerKeys || []).map((key) => [key, customer._id])));
  const customerIds = new Set(customers.map((customer) => String(customer._id)));
  const priorByOrder = new Map(orderIds.map((id) => [id, []]));
  for (const event of await Event.find({ merchantId, source: "tiktok", tiktokOrderId: { $in: orderIds } }).session(session).lean()) {
    priorByOrder.get(event.tiktokOrderId).push(event);
  }

  const customerWrites = [];
  const eventWrites = [];
  const orderWrites = [];
  const retiredIds = [];
  const lastSeen = new Map();
  for (const order of orders) {
    const previous = previousById.get(order.orderId);
    // The live connection is the better source: an export never overwrites it,
    // and an older API snapshot never overwrites a newer one.
    if (previous?.origin === "api" && (origin === "export" ||
        (previous.sourceUpdatedAt && order.updatedAt && previous.sourceUpdatedAt > order.updatedAt))) {
      counts.ordersSkipped += 1;
      continue;
    }

    let customerId = null;
    if (order.buyer) {
      const key = buyerKey(merchantId, order.buyer);
      if (customerByKey.has(key)) customerId = customerByKey.get(key);
      else if (previous?.customerId && customerIds.has(String(previous.customerId))) {
        // Same order seen through the other route: same buyer.
        customerId = previous.customerId;
        customerWrites.push({ updateOne: { filter: { _id: customerId, merchantId }, update: { $addToSet: { tiktokBuyerKeys: key } } } });
      } else if (order.lines.some((line) => line.quantity > 0)) {
        // A buyer whose only order was unpaid or cancelled isn't added as a customer.
        customerId = new mongoose.Types.ObjectId();
        customerWrites.push({ insertOne: { document: { _id: customerId, merchantId, firstName: "TikTok buyer", lastName: key.slice(0, 6).toUpperCase(),
          email: null, skinType: null, concern: null, tiktokBuyerKeys: [key] } } });
        counts.buyersAdded += 1;
      }
      if (customerId) customerByKey.set(key, customerId);
    }

    const prior = priorByOrder.get(order.orderId);
    const priorByKey = new Map(prior.map((event) => [event.dedupeKey, event]));
    const activeKeys = new Set();
    for (const line of order.lines.filter((item) => item.quantity > 0)) {
      const dedupeKey = eventKey(merchantId, order.orderId, line.key);
      activeKeys.add(dedupeKey);
      if (!customerId) counts.guestPurchaseLines += 1;
      const values = { source: "tiktok", tiktokOrderId: order.orderId, tiktokLineKey: line.key, sourceEventId: `${order.orderId}:${line.key}`,
        type: "purchase", customerId, productId: productFor(line), quantity: line.quantity,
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
    // Lines now cancelled, returned or removed from this order are retired.
    for (const event of prior) if (!activeKeys.has(event.dedupeKey)) retiredIds.push(event._id);
    if (customerId && activeKeys.size) {
      const seenAt = lastSeen.get(String(customerId));
      if (!seenAt || order.occurredAt > seenAt) lastSeen.set(String(customerId), order.occurredAt);
    }
    const filter = { merchantId, tiktokOrderId: order.orderId };
    orderWrites.push({ updateOne: { filter, update: { $set: { ...filter, origin, customerId, occurredAt: order.occurredAt,
      sourceUpdatedAt: order.updatedAt, status: order.status, active: order.active, currency: "GBP",
      lines: order.lines.map(({ key, originalQuantity, quantity, netAmountMinor }) => ({ key, originalQuantity, quantity, netAmountMinor })) } }, upsert: true } });
    counts.ordersProcessed += 1;
    if (!order.active) counts.excludedOrders += 1;
  }
  for (const [customerId, occurredAt] of lastSeen) {
    customerWrites.push({ updateOne: { filter: { _id: customerId, merchantId }, update: { $max: { lastSeenAt: occurredAt } }, timestamps: false } });
  }

  // One session can only run one operation at a time, so these stay in sequence.
  const options = { session, ordered: true, maxTimeMS: 20000 };
  if (customerWrites.length) await Customer.bulkWrite(customerWrites, options);
  if (eventWrites.length) await Event.bulkWrite(eventWrites, options);
  if (orderWrites.length) await TikTokOrder.bulkWrite(orderWrites, options);
  if (retiredIds.length) {
    counts.purchasesRetired = (await Event.deleteMany({ _id: { $in: retiredIds }, merchantId }, { session, maxTimeMS: 20000 })).deletedCount;
  }
  return counts;
}

async function persistSnapshot(snapshot, merchantId, { leaseId, deadline }) {
  const summary = { productsProcessed: 0, buyersAdded: 0, ordersProcessed: 0, ordersSkipped: 0, excludedOrders: 0,
    purchasesImported: 0, purchasesUpdated: 0, purchasesUnchanged: 0, purchasesRetired: 0, guestPurchaseLines: 0,
    skippedRows: snapshot.skippedRows || 0, historyDays: snapshot.origin === "api" ? HISTORY_DAYS : null, currency: "GBP" };

  async function checkLease(session) {
    if (Date.now() >= deadline) throw new AppError("The import reached its time limit. Some orders may be saved; run it again safely.", 503);
    const query = Merchant.findOne({ _id: merchantId, tiktokLeaseId: leaseId, tiktokLeaseUntil: { $gt: new Date() } });
    if (session) query.session(session);
    if (!await query.select("_id")) throw new AppError("The TikTok Shop connection changed during the import. Try again.", 409);
  }

  try {
    // Products: matched by TikTok product ID, or by title for export rows.
    const existing = await Product.find({ merchantId, $or: [{ tiktokProductId: { $type: "string" } }, { tiktokTitleKey: { $type: "string" } }] })
      .select("_id tiktokProductId tiktokTitleKey").lean();
    const byId = new Map(existing.filter((p) => p.tiktokProductId).map((p) => [p.tiktokProductId, p]));
    const byTitle = new Map();
    for (const product of existing) if (product.tiktokTitleKey && !byTitle.has(product.tiktokTitleKey)) byTitle.set(product.tiktokTitleKey, product);
    const productIds = new Map();

    // Matching happens in memory and the writes are sent together, in order.
    const productWrites = [];
    function upsertProduct(row) {
      const key = titleKey(row.title);
      let match = row.productId ? byId.get(row.productId) : null;
      if (!match) {
        const candidate = byTitle.get(key);
        if (candidate && (!row.productId || !candidate.tiktokProductId)) match = candidate;
      }
      const set = { title: row.title, tiktokTitleKey: key, isActive: row.isActive !== false,
        ...(row.price != null ? { price: row.price } : {}), ...(row.productId ? { tiktokProductId: row.productId } : {}) };
      const _id = match?._id || new mongoose.Types.ObjectId();
      if (match) productWrites.push({ updateOne: { filter: { _id, merchantId }, update: { $set: set } } });
      else {
        productWrites.push({ insertOne: { document: { _id, merchantId, ...set, price: row.price ?? 0, currency: "GBP", brand: null,
          handle: `tiktok-${slug(row.title)}-${hash(row.productId || key).slice(0, 8)}`, category: "other", skinType: "all", concern: "none" } } });
      }
      const saved = { _id, tiktokTitleKey: key, tiktokProductId: row.productId || match?.tiktokProductId };
      if (saved.tiktokProductId) {
        byId.set(saved.tiktokProductId, saved);
        productIds.set(`id:${saved.tiktokProductId}`, _id);
      }
      byTitle.set(key, saved);
      productIds.set(`title:${key}`, _id);
    }

    const seen = new Set();
    for (const row of snapshot.products) {
      const ref = row.productId ? `id:${row.productId}` : `title:${titleKey(row.title)}`;
      if (seen.has(ref)) continue;
      seen.add(ref);
      upsertProduct(row);
    }
    // Order lines for products no longer in the catalogue still get a product.
    for (const order of snapshot.orders) {
      for (const line of order.lines) {
        if (productIds.has(line.productId ? `id:${line.productId}` : `title:${titleKey(line.title)}`)) continue;
        upsertProduct({ productId: line.productId, title: line.title, price: null, isActive: true });
      }
    }
    for (let start = 0; start < productWrites.length; start += PRODUCT_BATCH_SIZE) {
      const writes = productWrites.slice(start, start + PRODUCT_BATCH_SIZE);
      await checkLease();
      const result = await Product.bulkWrite(writes, { ordered: true, maxTimeMS: 20000 });
      if (result.insertedCount + result.matchedCount !== writes.length) throw new AppError("A product changed during the import. Run it again safely.", 409);
      summary.productsProcessed += writes.length;
    }
    const productFor = (line) => productIds.get(line.productId ? `id:${line.productId}` : `title:${titleKey(line.title)}`) || null;

    for (let start = 0; start < snapshot.orders.length; start += ORDER_BATCH_SIZE) {
      const batch = snapshot.orders.slice(start, start + ORDER_BATCH_SIZE);
      const counts = await mongoose.connection.transaction(async (session) => {
        await checkLease(session);
        return writeOrderBatch(batch, { merchantId, origin: snapshot.origin, productFor, session });
      }, { maxCommitTimeMS: 5000, timeoutMS: 30000 });
      // Counted only once the whole batch is saved.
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

module.exports = { HISTORY_DAYS, ACTIVE_API_STATUSES, mapApiOrder, mapApiProduct, fetchSnapshot, parseSellerCenterExport,
  parseExportDates, exportAmountMinor, assertDatabaseReady, persistSnapshot, buyerKey, eventKey };
