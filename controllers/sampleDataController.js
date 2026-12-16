const Customer = require("../models/Customer");
const Event = require("../models/Event");
const Merchant = require("../models/Merchant");
const Product = require("../models/Product");
const ProductCheckIn = require("../models/ProductCheckIn");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const { buildSampleShop, CUSTOMER_COUNT, HISTORY_DAYS } = require("../services/sampleData");

const OPTIONS = { maxTimeMS: 30000 };
const REAL = { sampleData: { $ne: true } };

async function hasRealData(merchantId) {
  const found = await Promise.all([Customer, Product, Event, ProductCheckIn].map((Model) =>
    Model.exists({ merchantId, ...REAL }).maxTimeMS(10000)));
  return found.some(Boolean);
}

async function removeSampleRecords(merchantId) {
  const sampleProducts = await Product.find({ merchantId, sampleData: true }).select("_id").lean();
  // Check-ins answered through a sample product's link go with that product.
  await ProductCheckIn.deleteMany({ merchantId, $or: [{ sampleData: true }, { productId: { $in: sampleProducts.map((p) => p._id) } }] }, OPTIONS);
  await Event.deleteMany({ merchantId, sampleData: true }, OPTIONS);
  await Customer.deleteMany({ merchantId, sampleData: true }, OPTIONS);
  await Product.deleteMany({ merchantId, sampleData: true }, OPTIONS);
}

const getSampleDataStatus = asyncHandler(async (req, res) => {
  const merchant = await Merchant.findById(req.merchant._id).select("sampleDataLoadedAt").lean();
  const loaded = Boolean(merchant?.sampleDataLoadedAt);
  res.set("Cache-Control", "no-store");
  res.json({
    loaded,
    loadedAt: merchant?.sampleDataLoadedAt || null,
    canLoad: !loaded && !(await hasRealData(req.merchant._id))
  });
});

const loadSampleData = asyncHandler(async (req, res) => {
  const merchantId = req.merchant._id;
  // Claim first: while the flag is set, imports and store syncs are refused,
  // so real data can't arrive between the check below and the inserts.
  const claimed = await Merchant.findOneAndUpdate({ _id: merchantId, sampleDataLoadedAt: null },
    { $set: { sampleDataLoadedAt: new Date() } }, { new: true, maxTimeMS: 10000 });
  if (!claimed) throw new AppError("Sample data is already loaded.", 409);
  try {
    if (await hasRealData(merchantId)) {
      throw new AppError("Sample data can only be added to an account with no data of its own, so the two never mix.", 409);
    }
    const shop = buildSampleShop(merchantId);
    await Product.insertMany(shop.products, { ordered: true });
    await Customer.insertMany(shop.customers, { ordered: true });
    await Event.insertMany(shop.events, { ordered: false });
    await ProductCheckIn.insertMany(shop.checkIns, { ordered: false });
    res.set("Cache-Control", "no-store");
    res.status(201).json({
      message: "Sample data loaded. Explore the dashboard, then remove it when you're ready to add your own.",
      counts: { products: shop.products.length, customers: shop.customers.length, events: shop.events.length,
        purchases: shop.events.filter((event) => event.type === "purchase").length, checkIns: shop.checkIns.length },
      historyDays: HISTORY_DAYS
    });
  } catch (error) {
    // Leave the account as it was: no half-loaded sample shop.
    await removeSampleRecords(merchantId).catch(() => {});
    await Merchant.updateOne({ _id: merchantId }, { $set: { sampleDataLoadedAt: null } }, { maxTimeMS: 10000 }).catch(() => {});
    throw error instanceof AppError ? error : new AppError("Sample data couldn't be loaded. Please try again.", 503);
  }
});

const removeSampleData = asyncHandler(async (req, res) => {
  const merchantId = req.merchant._id;
  await removeSampleRecords(merchantId);
  await Merchant.updateOne({ _id: merchantId }, { $set: { sampleDataLoadedAt: null } }, { maxTimeMS: 10000 });
  res.set("Cache-Control", "no-store");
  res.json({ message: "Sample data removed. Your account is empty and ready for your own data." });
});

// Used on routes that bring in real data: imports, store connections and syncs.
// The signed-in merchant record (loaded by protectMerchant) already holds the flag.
const refuseWhileSampleData = (req, res, next) => {
  if (req.merchant?.sampleDataLoadedAt) {
    res.set("Cache-Control", "no-store");
    return res.status(409).json({ message: "Your account is showing sample data. Remove it first (from Getting started or the banner at the top of the page), then add your own data." });
  }
  next();
};

module.exports = { getSampleDataStatus, loadSampleData, removeSampleData, refuseWhileSampleData, removeSampleRecords, CUSTOMER_COUNT };
