const mongoose = require("mongoose");
const Customer = require("../models/Customer");
const Event = require("../models/Event");
const Merchant = require("../models/Merchant");
const Product = require("../models/Product");
const ProductCheckIn = require("../models/ProductCheckIn");
const {
  signCheckInToken, verifyCheckInToken, stageFor, summariseCheckIns, parseAnswers, toCsv
} = require("../services/checkIns");

const { ObjectId } = mongoose.Types;
const isObjectId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

function appOrigin(req) {
  const configured = process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.replace(/\/+$/, "");
  return `${req.protocol}://${req.get("host")}`;
}

function serverError(res, label, error) {
  console.error(label, error);
  return res.status(500).json({ message: "Something went wrong. Please try again." });
}

// Latest recorded purchase of each product by each customer.
async function latestPurchases(merchantId, match = {}) {
  return Event.aggregate([
    { $match: { merchantId, type: "purchase", customerId: { $ne: null }, productId: { $ne: null }, ...match } },
    { $group: { _id: { productId: "$productId", customerId: "$customerId" }, purchasedAt: { $max: "$occurredAt" } } }
  ]);
}

// Merchant: every product with recorded buyers, its check-ins and its score.
exports.listProducts = async (req, res) => {
  try {
    const merchantId = req.merchant._id;
    const [products, purchases, checkIns] = await Promise.all([
      Product.find({ merchantId }).select("title sampleData").lean(),
      latestPurchases(merchantId),
      ProductCheckIn.find({ merchantId }).select("productId customerId stage satisfaction feel wouldBuyAgain createdAt").lean()
    ]);
    const buyersByProduct = new Map();
    for (const row of purchases) {
      const key = String(row._id.productId);
      buyersByProduct.set(key, (buyersByProduct.get(key) || 0) + 1);
    }
    const checkInsByProduct = new Map();
    for (const item of checkIns) {
      const key = String(item.productId);
      if (!checkInsByProduct.has(key)) checkInsByProduct.set(key, []);
      checkInsByProduct.get(key).push(item);
    }
    const origin = appOrigin(req);
    const rows = products
      .map((product) => {
        const id = String(product._id);
        const score = summariseCheckIns(checkInsByProduct.get(id) || []);
        return {
          productId: id,
          title: product.title,
          buyers: buyersByProduct.get(id) || 0,
          score,
          sample: product.sampleData === true,
          // A fictional sample product never gets a public Verified page.
          badgeUrl: score.earned && product.sampleData !== true ? `${origin}/verified.html?p=${id}` : null
        };
      })
      .filter((row) => row.buyers > 0 || row.score.checkIns > 0)
      .sort((a, b) => b.score.buyers - a.score.buyers || b.buyers - a.buyers || a.title.localeCompare(b.title));
    res.json({ products: rows });
  } catch (error) {
    return serverError(res, "CHECK-IN LIST ERROR:", error);
  }
};

// Merchant: a CSV of personal check-in links for every buyer of one product
// with an email address, ready for an email tool.
exports.downloadLinks = async (req, res) => {
  try {
    if (!isObjectId(req.params.productId)) return res.status(404).json({ message: "Product not found" });
    const merchantId = req.merchant._id;
    const productId = new ObjectId(req.params.productId);
    const product = await Product.findOne({ _id: productId, merchantId }).select("title").lean();
    if (!product) return res.status(404).json({ message: "Product not found" });

    const purchases = await latestPurchases(merchantId, { productId });
    const customers = await Customer.find({ merchantId, _id: { $in: purchases.map((row) => row._id.customerId) } })
      .select("email firstName lastName").lean();
    const byId = new Map(customers.map((customer) => [String(customer._id), customer]));
    const origin = appOrigin(req);
    const now = Date.now();
    const rows = [];
    for (const purchase of purchases) {
      const customer = byId.get(String(purchase._id.customerId));
      if (!customer || !customer.email) continue;
      const token = signCheckInToken({ merchantId, productId, customerId: customer._id }, { now });
      const stage = stageFor(purchase.purchasedAt, now);
      rows.push([
        customer.email, customer.firstName || "", customer.lastName || "", product.title,
        new Date(purchase.purchasedAt).toISOString().slice(0, 10),
        stage ? `${stage} weeks` : "From 2 weeks after purchase",
        `${origin}/checkin.html?t=${token}`
      ]);
    }
    const csv = toCsv(["Email", "First Name", "Last Name", "Product", "Last purchase", "Check-in open", "Check-in link"], rows);
    const safeTitle = product.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "product";
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="derma-insight-check-in-links-${safeTitle}.csv"`);
    res.set("Cache-Control", "no-store");
    res.set("X-Check-In-Links", String(rows.length));
    res.send(`﻿${csv}`);
  } catch (error) {
    return serverError(res, "CHECK-IN LINKS ERROR:", error);
  }
};

async function resolveToken(token) {
  const claim = verifyCheckInToken(token);
  if (!claim) return { error: 400, message: "This check-in link isn't valid or has expired. Ask the shop for a new one." };
  const merchantId = new ObjectId(claim.merchantId);
  const productId = new ObjectId(claim.productId);
  const customerId = new ObjectId(claim.customerId);
  const [merchant, product, purchase] = await Promise.all([
    Merchant.findById(merchantId).select("businessName").lean(),
    Product.findOne({ _id: productId, merchantId }).select("title sampleData").lean(),
    Event.findOne({ merchantId, productId, customerId, type: "purchase" }).sort({ occurredAt: -1 }).select("occurredAt").lean()
  ]);
  if (!merchant || !product || !purchase) {
    return { error: 404, message: "We couldn't find this purchase. Ask the shop for a new link." };
  }
  return { merchantId, productId, customerId, merchant, product, purchasedAt: purchase.occurredAt };
}

// Public: what the check-in page needs to show. Names no customer details.
exports.getForm = async (req, res) => {
  try {
    const resolved = await resolveToken(req.query.t);
    if (resolved.error) return res.status(resolved.error).json({ message: resolved.message });
    const stage = stageFor(resolved.purchasedAt);
    const done = stage
      ? await ProductCheckIn.exists({ merchantId: resolved.merchantId, productId: resolved.productId, customerId: resolved.customerId, stage })
      : null;
    res.set("Cache-Control", "no-store");
    res.json({
      shopName: resolved.merchant.businessName,
      productTitle: resolved.product.title,
      stage,
      alreadySubmitted: Boolean(done)
    });
  } catch (error) {
    return serverError(res, "CHECK-IN FORM ERROR:", error);
  }
};

// Public: record one check-in per buyer, product and stage.
exports.submit = async (req, res) => {
  try {
    const resolved = await resolveToken(req.body?.t);
    if (resolved.error) return res.status(resolved.error).json({ message: resolved.message });
    const answers = parseAnswers(req.body);
    if (!answers) return res.status(400).json({ message: "Please answer all three questions." });
    const stage = stageFor(resolved.purchasedAt);
    if (!stage) return res.status(409).json({ message: "Check-ins open two weeks after purchase. Please come back then." });
    try {
      await ProductCheckIn.create({
        merchantId: resolved.merchantId, productId: resolved.productId, customerId: resolved.customerId,
        stage, purchasedAt: resolved.purchasedAt, ...answers,
        ...(resolved.product.sampleData === true ? { sampleData: true } : {})
      });
    } catch (error) {
      if (error?.code === 11000) return res.status(409).json({ message: `You've already checked in at ${stage} weeks. Thank you!` });
      throw error;
    }
    res.status(201).json({ message: "Thank you. Your check-in has been recorded.", stage });
  } catch (error) {
    return serverError(res, "CHECK-IN SUBMIT ERROR:", error);
  }
};

// Public: the badge page for one product, shown only once it has enough buyers.
exports.getBadge = async (req, res) => {
  try {
    if (!isObjectId(req.params.productId)) return res.status(404).json({ message: "No verified score for this product yet." });
    const product = await Product.findById(req.params.productId).select("title merchantId sampleData").lean();
    if (!product || product.sampleData === true) return res.status(404).json({ message: "No verified score for this product yet." });
    const [merchant, checkIns] = await Promise.all([
      Merchant.findById(product.merchantId).select("businessName").lean(),
      ProductCheckIn.find({ merchantId: product.merchantId, productId: product._id })
        .select("customerId stage satisfaction feel wouldBuyAgain createdAt").lean()
    ]);
    const score = summariseCheckIns(checkIns);
    if (!merchant || !score.earned) return res.status(404).json({ message: "No verified score for this product yet." });
    res.set("Cache-Control", "public, max-age=600");
    res.json({ shopName: merchant.businessName, productTitle: product.title, score });
  } catch (error) {
    return serverError(res, "CHECK-IN BADGE ERROR:", error);
  }
};
