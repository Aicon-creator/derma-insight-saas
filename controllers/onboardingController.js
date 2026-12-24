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
  // Sample records are left out: the checklist tracks the merchant's own setup.
  const own = { merchantId, sampleData: { $ne: true } };
  const [merchant, products, customers, purchases, skinProfiles, checkIns] = await Promise.all([
    Merchant.findById(merchantId).select("platformType shopifyConnectionState shopifyLastSyncAt shopifyLastSyncStatus shopifyLastImportAt tiktokConnectionState tiktokLastSyncAt tiktokLastSyncStatus tiktokLastImportAt sampleDataLoadedAt").lean(),
    Product.countDocuments(own, opts),
    Customer.countDocuments(own, opts),
    Event.countDocuments({ ...own, type: "purchase" }, opts),
    Customer.countDocuments({ ...own, $or: [{ skinType: { $ne: null } }, { concern: { $ne: null } }] }, opts),
    ProductCheckIn.countDocuments(own, opts)
  ]);
  res.set("Cache-Control", "no-store");
  res.json({
    platformType: merchant?.platformType || "custom",
    shopify: {
      state: merchant?.shopifyConnectionState || "disconnected",
      lastSyncAt: merchant?.shopifyLastSyncAt || null,
      lastSyncStatus: merchant?.shopifyLastSyncStatus || "never",
      lastImportAt: merchant?.shopifyLastImportAt || null
    },
    tiktok: {
      state: merchant?.tiktokConnectionState || "disconnected",
      lastSyncAt: merchant?.tiktokLastSyncAt || null,
      lastSyncStatus: merchant?.tiktokLastSyncStatus || "never",
      lastImportAt: merchant?.tiktokLastImportAt || null
    },
    sample: { loaded: Boolean(merchant?.sampleDataLoadedAt) },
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
