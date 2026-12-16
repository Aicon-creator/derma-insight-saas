const Customer = require("../models/Customer");
const Event = require("../models/Event");
const Merchant = require("../models/Merchant");
const Product = require("../models/Product");
const ProductCheckIn = require("../models/ProductCheckIn");
const asyncHandler = require("../utils/asyncHandler");

// Setup progress for the Getting started page. Counts only, never records.
const getOnboarding = asyncHandler(async (req, res) => {
  const merchantId = req.merchant._id;
  const opts = { maxTimeMS: 5000 };
  const [merchant, products, customers, purchases, skinProfiles, checkIns] = await Promise.all([
    Merchant.findById(merchantId).select("platformType shopifyConnectionState shopifyLastSyncAt shopifyLastSyncStatus").lean(),
    Product.countDocuments({ merchantId }, opts),
    Customer.countDocuments({ merchantId }, opts),
    Event.countDocuments({ merchantId, type: "purchase" }, opts),
    Customer.countDocuments({ merchantId, $or: [{ skinType: { $ne: null } }, { concern: { $ne: null } }] }, opts),
    ProductCheckIn.countDocuments({ merchantId }, opts)
  ]);
  res.set("Cache-Control", "no-store");
  res.json({
    platformType: merchant?.platformType || "custom",
    shopify: {
      state: merchant?.shopifyConnectionState || "disconnected",
      lastSyncAt: merchant?.shopifyLastSyncAt || null,
      lastSyncStatus: merchant?.shopifyLastSyncStatus || "never"
    },
    counts: { products, customers, purchases, skinProfiles, checkIns },
    steps: {
      account: true,
      data: products > 0 && purchases > 0,
      skinProfiles: skinProfiles > 0,
      checkIns: checkIns > 0
    }
  });
});

module.exports = { getOnboarding };
