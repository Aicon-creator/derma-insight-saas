const Customer = require("../models/Customer");
const Product = require("../models/Product");
const Event = require("../models/Event");

const mongoose = require("mongoose");
const getAnalyticsWindow = require("../utils/analyticsWindow");
const purchaseValueBasis = require("../utils/purchaseValueBasis");

function toRoundedRate(numerator, denominator) {
  if (denominator <= 0) {
    return 0;
  }

  return Number(((numerator / denominator) * 100).toFixed(2));
}

function formatUtcDateKey(date) {
  return date.toISOString().slice(0, 10);
}

function buildDailySeries(cutoffDate, rows, end = new Date()) {
  const start = new Date(cutoffDate);
  start.setUTCHours(0, 0, 0, 0);

  const rowMap = new Map(
    rows.map((row) => [
      row._id,
      {
        revenue: Number(row.revenue || 0),
        purchases: Number(row.purchases || 0),
      },
    ])
  );
  const series = [];

  for (
    const currentDate = new Date(start);
    currentDate <= end;
    currentDate.setUTCDate(currentDate.getUTCDate() + 1)
  ) {
    const dateKey = formatUtcDateKey(currentDate);
    const row = rowMap.get(dateKey) || {
      revenue: 0,
      purchases: 0,
    };

    series.push({
      _id: dateKey,
      date: dateKey,
      revenue: Number(row.revenue.toFixed(2)),
      purchases: row.purchases,
    });
  }

  return series;
}

function getMerchantId(req) {
  const merchantId =
    req.merchant?._id ||
    req.merchant?.id ||
    req.user?._id ||
    req.user?.id ||
    req.merchantId ||
    req.userId ||
    req.auth?.merchantId ||
    req.auth?.id;

  if (!merchantId) {
    throw new Error("Merchant not authenticated");
  }

  return mongoose.Types.ObjectId.isValid(String(merchantId))
    ? new mongoose.Types.ObjectId(merchantId)
    : merchantId;
}

// Explains where the figures come from, for each store the merchant uses.
// (Sample data has its own banner on every page.)
function sourceNoteFor(merchant) {
  const notes = [];
  if (merchant.shopifyStoreDomain) notes.push("Shopify order sync does not include browsing or cart tracking. Shopify sales use discounted merchandise amounts after refunded/removed units, excluding tax, shipping and general order adjustments; they are not profit. Imported sales are refreshed when you sync.");
  if (merchant.shopifyLastImportAt) notes.push("Uploaded Shopify orders use item prices after discounts, excluding shipping. They include VAT if your store's prices do. Part refunds are spread across the order's items.");
  if (merchant.tiktokShopId || merchant.tiktokLastImportAt) notes.push("TikTok Shop sales are what buyers paid per item after discounts, excluding shipping. TikTok doesn't share browsing data or buyer emails, so TikTok buyers can't be matched to other customers.");
  return notes.length ? notes.join(" ") : null;
}

const getOverviewAnalytics = async (req, res) => {
  try {
    const merchantId = req.merchant._id;
    const period = getAnalyticsWindow(req.query.days);
    const { days, startAt: cutoffDate, endAt } = period;

    const matchStage = {
      merchantId,
      occurredAt: { $gte: cutoffDate, $lte: endAt },
    };

    // 🔥 ONE aggregation instead of multiple queries
    const stats = await Event.aggregate([
      {
        $match: matchStage,
      },
      {
        $group: {
          _id: "$customerId",
          totalEvents: { $sum: 1 },
          totalViews: {
            $sum: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          totalAddToCart: {
            $sum: { $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0] },
          },
          totalPurchases: {
            $sum: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
          purchaseIdentities: {
            $addToSet: { $cond: [{ $eq: ["$type", "purchase"] }, { $ifNull: ["$shopifyOrderId", "$tiktokOrderId", { $toString: "$_id" }] }, null] }
          },
          guestPurchaseLines: { $sum: { $cond: [{ $and: [{ $eq: ["$type", "purchase"] }, { $eq: ["$customerId", null] }] }, 1, 0] } },
          unknownProductPurchaseLines: { $sum: { $cond: [{ $and: [{ $eq: ["$type", "purchase"] }, { $eq: ["$productId", null] }] }, 1, 0] } },
          orderLinkedPurchaseLines: { $sum: { $cond: [{ $and: [{ $eq: ["$type", "purchase"] }, { $ne: [{ $ifNull: ["$shopifyOrderId", "$tiktokOrderId", null] }, null] }] }, 1, 0] } },
          purchasedUnits: { $sum: { $cond: [{ $eq: ["$type", "purchase"] }, { $ifNull: ["$quantity", 1] }, 0] } },
          totalRevenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
          viewed: {
            $max: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          purchased: {
            $max: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
        },
      },
      {
        $group: {
          _id: null,
          totalEvents: { $sum: "$totalEvents" },
          totalViews: { $sum: "$totalViews" },
          totalAddToCart: { $sum: "$totalAddToCart" },
          totalPurchases: { $sum: "$totalPurchases" },
          totalPurchaseOrders: { $sum: { $size: { $setDifference: ["$purchaseIdentities", [null]] } } },
          guestPurchaseLines: { $sum: "$guestPurchaseLines" },
          unknownProductPurchaseLines: { $sum: "$unknownProductPurchaseLines" },
          orderLinkedPurchaseLines: { $sum: "$orderLinkedPurchaseLines" },
          purchasedUnits: { $sum: "$purchasedUnits" },
          totalRevenue: { $sum: "$totalRevenue" },
          uniqueViewers: { $sum: "$viewed" },
          uniquePurchasingViewers: {
            $sum: {
              $cond: [
                { $and: [{ $gt: ["$viewed", 0] }, { $gt: ["$purchased", 0] }] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);

    const result = stats[0] || {
      totalEvents: 0,
      totalViews: 0,
      totalAddToCart: 0,
      totalPurchases: 0,
      totalRevenue: 0,
    };

    const [
      totalCustomers,
      totalProducts,
      allTimeActiveCustomerIds,
      allTimeActiveProductIds,
      selectedPeriodActiveCustomers,
      eventCoverage,
      selectedEventCoverage,
      skinTypeCounts,
    ] = await Promise.all([
      Customer.countDocuments({ merchantId }),
      Product.countDocuments({ merchantId }),
      Event.distinct("customerId", { merchantId, customerId: { $ne: null } }),
      Event.distinct("productId", { merchantId, productId: { $ne: null } }),
      Event.aggregate([
        {
          $match: { ...matchStage, customerId: { $ne: null } },
        },
        {
          $group: {
            _id: "$customerId",
          },
        },
        {
          $count: "count",
        },
      ]),
      Event.aggregate([
        {
          $match: {
            merchantId,
          },
        },
        {
          $group: {
            _id: null,
            earliestEventAt: { $min: "$occurredAt" },
            latestEventAt: { $max: "$occurredAt" },
          },
        },
      ]),
      Event.aggregate([
        { $match: matchStage },
        {
          $group: {
            _id: null,
            earliestEventAt: { $min: "$occurredAt" },
            latestEventAt: { $max: "$occurredAt" },
          },
        },
      ]),
      Customer.aggregate([
        {
          $match: {
            merchantId,
          },
        },
        {
          $group: {
            _id: "$skinType",
            count: { $sum: 1 },
          },
        },
        {
          $sort: {
            count: -1,
            _id: 1,
          },
        },
      ]),
    ]);

    const conversionRate = toRoundedRate(
      result.uniquePurchasingViewers || 0,
      result.uniqueViewers || 0
    );
    const conversionRateAnomaly =
      (result.totalPurchases || 0) > (result.totalViews || 0);

    // 🔥 Keep your insights (good feature)
    const revenueLast7 = await Event.aggregate([
      {
        $match: {
          merchantId,
          type: "purchase",
          occurredAt: {
            $gte: new Date(endAt.getTime() - 7 * 24 * 60 * 60 * 1000),
            $lte: endAt,
          },
        },
      },
      {
        $group: {
          _id: null,
          total: { $sum: { $multiply: ["$price", "$quantity"] } },
        },
      },
    ]);

    const revenueLast30 = await Event.aggregate([
      {
        $match: {
          merchantId,
          type: "purchase",
          occurredAt: {
            $gte: new Date(endAt.getTime() - 30 * 24 * 60 * 60 * 1000),
            $lte: endAt,
          },
        },
      },
      {
        $group: {
          _id: null,
          total: { $sum: { $multiply: ["$price", "$quantity"] } },
        },
      },
    ]);

    const purchaseOrders = result.totalPurchaseOrders ?? result.totalPurchases ?? 0;
    const averagePurchaseValue =
      purchaseOrders > 0
        ? Number((result.totalRevenue / purchaseOrders).toFixed(2))
        : 0;
    // "Not provided" profiles never win "top skin type" and are excluded from its
    // denominator; coverage is reported separately so the gap stays visible.
    const knownSkinTypeCounts = skinTypeCounts.filter((row) => row._id != null && row._id !== "");
    const customersWithSkinType = knownSkinTypeCounts.reduce((total, row) => total + row.count, 0);
    const topSkinTypeCount = knownSkinTypeCounts[0]?.count || 0;
    const topSkinTypes = knownSkinTypeCounts
      .filter((row) => row.count === topSkinTypeCount && row.count > 0)
      .map((row) => ({
        skinType: row._id,
        count: row.count,
        percentage: customersWithSkinType > 0 ? Number(((row.count / customersWithSkinType) * 100).toFixed(2)) : 0,
      }));
    const customersWithActivity = allTimeActiveCustomerIds.length;
    const productsWithActivity = allTimeActiveProductIds.length;
    const coverageRow = eventCoverage[0] || {};
    const selectedCoverageRow = selectedEventCoverage[0] || {};

    res.json({
      period,
      summary: {
        periodDays: days,
        totalCustomers,
        totalProducts,
        totalEvents: result.totalEvents,
        totalViews: result.totalViews,
        totalAddToCart: result.totalAddToCart,
        totalPurchases: result.totalPurchases,
        totalPurchaseOrders: purchaseOrders,
        guestPurchaseLines: result.guestPurchaseLines || 0,
        unknownProductPurchaseLines: result.unknownProductPurchaseLines || 0,
        totalRevenue: Number(result.totalRevenue.toFixed(2)),
        averagePurchaseValue,
        // "order" only when every purchase line carries a source order ID.
        // CSV rows have no order grouping, so their average is per purchase line.
        averageValueBasis: purchaseValueBasis(result.totalPurchases || 0, result.orderLinkedPurchaseLines || 0),
        orderLinkedPurchaseLines: result.orderLinkedPurchaseLines || 0,
        purchasedUnits: result.purchasedUnits || 0,
        conversionRate,
        conversionRateRaw: conversionRate,
        conversionRateAnomaly,
        conversionAvailable: (result.uniqueViewers || 0) > 0,
        sourceNote: sourceNoteFor(req.merchant),
        uniqueViewers: result.uniqueViewers || 0,
        uniquePurchasingViewers: result.uniquePurchasingViewers || 0,
        customersWithActivityInPeriod: selectedPeriodActiveCustomers[0]?.count || 0,
        conversionDefinition:
          "Unique viewers who also purchased divided by unique viewers in the selected period.",
        topSkinTypes,
        skinTypeCoverage: { known: customersWithSkinType, total: totalCustomers },

        revenueLast7Days:
          revenueLast7.length > 0
            ? Number(revenueLast7[0].total.toFixed(2))
            : 0,

        revenueLast30Days:
          revenueLast30.length > 0
            ? Number(revenueLast30[0].total.toFixed(2))
            : 0,
      },
      coverage: {
        totalCustomers,
        customersWithActivity,
        customersWithoutActivity: Math.max(totalCustomers - customersWithActivity, 0),
        totalProducts,
        productsWithActivity,
        productsWithoutActivity: Math.max(totalProducts - productsWithActivity, 0),
        eventsInSelectedPeriod: result.totalEvents || 0,
        selectedPeriodEarliestEventAt: selectedCoverageRow.earliestEventAt || null,
        selectedPeriodLatestEventAt: selectedCoverageRow.latestEventAt || null,
        // Existing date fields remain all-history coverage for API compatibility.
        earliestEventAt: coverageRow.earliestEventAt || null,
        latestEventAt: coverageRow.latestEventAt || null,
      },
    });
  } catch (error) {
    console.error("ANALYTICS ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message });
  }
};

const getTopProducts = async (req, res) => {
  try {
    const merchantId = req.merchant._id;
    const limit = Math.min(Number(req.query.limit || 5), 20);
    const period = getAnalyticsWindow(req.query.days);
    const { days, startAt: cutoffDate, endAt } = period;

    const pipeline = [
      {
        $match: {
          merchantId,
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $group: {
          _id: {
            productId: "$productId",
            type: "$type",
          },
          count: { $sum: 1 },
          revenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
        },
      },
      {
        $group: {
          _id: "$_id.productId",
          views: {
            $sum: {
              $cond: [{ $eq: ["$_id.type", "view"] }, "$count", 0],
            },
          },
          addToCart: {
            $sum: {
              $cond: [{ $eq: ["$_id.type", "add_to_cart"] }, "$count", 0],
            },
          },
          purchases: {
            $sum: {
              $cond: [{ $eq: ["$_id.type", "purchase"] }, "$count", 0],
            },
          },
          revenue: { $sum: "$revenue" },
        },
      },
      {
        $sort: {
          revenue: -1,
          purchases: -1,
          addToCart: -1,
          views: -1,
        },
      },
      { $limit: limit },
      {
        $lookup: {
          from: "products",
          localField: "_id",
          foreignField: "_id",
          as: "product",
        },
      },
      {
        $unwind: {
          path: "$product",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $project: {
          _id: 0,
          productId: "$_id",
          title: "$product.title",
          category: "$product.category",
          skinType: "$product.skinType",
          concern: "$product.concern",
          views: 1,
          addToCart: 1,
          purchases: 1,
          revenue: { $round: ["$revenue", 2] },
          conversionRate: {
            $cond: [
              { $gt: ["$views", 0] },
              {
                $round: [
                  {
                    $multiply: [
                      { $divide: ["$purchases", "$views"] },
                      100,
                    ],
                  },
                  2,
                ],
              },
              0,
            ],
          },
        },
      },
    ];

    const aggregatedTopProducts = await Event.aggregate([
      {
        $match: {
          merchantId,
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $group: {
          _id: {
            productId: "$productId",
            customerId: "$customerId",
          },
          views: {
            $sum: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          addToCart: {
            $sum: { $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0] },
          },
          purchases: {
            $sum: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
          revenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
          viewed: {
            $max: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          purchased: {
            $max: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
        },
      },
      {
        $group: {
          _id: "$_id.productId",
          views: { $sum: "$views" },
          addToCart: { $sum: "$addToCart" },
          purchases: { $sum: "$purchases" },
          revenue: { $sum: "$revenue" },
          uniqueViewers: { $sum: "$viewed" },
          uniquePurchasingViewers: {
            $sum: {
              $cond: [
                { $and: [{ $gt: ["$viewed", 0] }, { $gt: ["$purchased", 0] }] },
                1,
                0,
              ],
            },
          },
        },
      },
      {
        $sort: {
          revenue: -1,
          purchases: -1,
          addToCart: -1,
          views: -1,
        },
      },
      { $limit: limit },
      {
        $lookup: {
          from: "products",
          localField: "_id",
          foreignField: "_id",
          as: "product",
        },
      },
      {
        $unwind: {
          path: "$product",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $project: {
          _id: 0,
          productId: "$_id",
          title: "$product.title",
          category: "$product.category",
          skinType: "$product.skinType",
          concern: "$product.concern",
          views: 1,
          addToCart: 1,
          purchases: 1,
          revenue: { $round: ["$revenue", 2] },
          uniqueViewers: 1,
          uniquePurchasingViewers: 1,
        },
      },
    ]);

    const topProducts = aggregatedTopProducts.map((product) => ({
      ...product,
      conversionAvailable: (product.uniqueViewers || 0) > 0,
      conversionRate: toRoundedRate(
        product.uniquePurchasingViewers || 0,
        product.uniqueViewers || 0
      ),
      conversionRateRaw: toRoundedRate(
        product.uniquePurchasingViewers || 0,
        product.uniqueViewers || 0
      ),
    }));

    const qaWarnings = [];

    return res.json({
      periodDays: days,
      topProducts,
      qaWarnings,
    });
  } catch (error) {
    console.error("TOP PRODUCTS ANALYTICS ERROR:", error);
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

const getSkinTypeAnalytics = async (req, res) => {
  try {
    const merchantId = req.merchant._id;
    const period = getAnalyticsWindow(req.query.days);
    const { days, startAt: cutoffDate, endAt } = period;

    const pipeline = [
      {
        $match: {
          merchantId,
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $lookup: {
          from: "customers",
          localField: "customerId",
          foreignField: "_id",
          as: "customer",
        },
      },
      {
        $unwind: {
          path: "$customer",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $group: {
          _id: "$customer.skinType",
          customerIds: { $addToSet: "$customerId" },

          views: {
            $sum: {
              $cond: [{ $eq: ["$type", "view"] }, 1, 0],
            },
          },

          addToCart: {
            $sum: {
              $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0],
            },
          },

          purchases: {
            $sum: {
              $cond: [{ $eq: ["$type", "purchase"] }, 1, 0],
            },
          },

          revenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          skinType: {
            $ifNull: ["$_id", "unknown"],
          },
          customers: { $size: "$customerIds" },
          views: 1,
          addToCart: 1,
          purchases: 1,
          revenue: { $round: ["$revenue", 2] },
          conversionRate: {
            $cond: [
              { $gt: ["$views", 0] },
              {
                $round: [
                  {
                    $multiply: [
                      { $divide: ["$purchases", "$views"] },
                      100,
                    ],
                  },
                  2,
                ],
              },
              0,
            ],
          },
        },
      },
      {
        $sort: {
          revenue: -1,
          purchases: -1,
          views: -1,
        },
      },
    ];

    const aggregatedSkinTypeInsights = await Event.aggregate([
      {
        $match: {
          merchantId,
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $lookup: {
          from: "customers",
          localField: "customerId",
          foreignField: "_id",
          as: "customer",
        },
      },
      {
        $unwind: {
          path: "$customer",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $group: {
          _id: {
            skinType: "$customer.skinType",
            customerId: "$customerId",
          },
          views: {
            $sum: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          addToCart: {
            $sum: { $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0] },
          },
          purchases: {
            $sum: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
          revenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
          viewed: {
            $max: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          purchased: {
            $max: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
        },
      },
      {
        $group: {
          _id: "$_id.skinType",
          customerIds: { $addToSet: "$_id.customerId" },
          views: { $sum: "$views" },
          addToCart: { $sum: "$addToCart" },
          purchases: { $sum: "$purchases" },
          revenue: { $sum: "$revenue" },
          uniqueViewers: { $sum: "$viewed" },
          uniquePurchasingViewers: {
            $sum: {
              $cond: [
                { $and: [{ $gt: ["$viewed", 0] }, { $gt: ["$purchased", 0] }] },
                1,
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          skinType: {
            $ifNull: ["$_id", "unknown"],
          },
          customers: { $size: "$customerIds" },
          views: 1,
          addToCart: 1,
          purchases: 1,
          revenue: { $round: ["$revenue", 2] },
          uniqueViewers: 1,
          uniquePurchasingViewers: 1,
        },
      },
      {
        $sort: {
          revenue: -1,
          purchases: -1,
          views: -1,
        },
      },
    ]);

    const skinTypeInsights = aggregatedSkinTypeInsights.map((row) => ({
      ...row,
      conversionRate: toRoundedRate(
        row.uniquePurchasingViewers || 0,
        row.uniqueViewers || 0
      ),
      conversionRateRaw: toRoundedRate(
        row.uniquePurchasingViewers || 0,
        row.uniqueViewers || 0
      ),
    }));
    const qaWarnings = [];

    return res.json({
      periodDays: days,
      skinTypeInsights,
      qaWarnings,
    });
  } catch (error) {
    console.error("SKIN TYPE ANALYTICS ERROR:", error);
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

const getConcernAnalytics = async (req, res) => {
  try {
    const merchantId = req.merchant._id;
    const period = getAnalyticsWindow(req.query.days);
    const { days, startAt: cutoffDate, endAt } = period;

    const pipeline = [
      {
        $match: {
          merchantId,
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $lookup: {
          from: "customers",
          localField: "customerId",
          foreignField: "_id",
          as: "customer",
        },
      },
      {
        $unwind: {
          path: "$customer",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $group: {
          _id: "$customer.concern",
          customerIds: { $addToSet: "$customerId" },

          views: {
            $sum: {
              $cond: [{ $eq: ["$type", "view"] }, 1, 0],
            },
          },

          addToCart: {
            $sum: {
              $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0],
            },
          },

          purchases: {
            $sum: {
              $cond: [{ $eq: ["$type", "purchase"] }, 1, 0],
            },
          },

          revenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          concern: {
            $ifNull: ["$_id", "unknown"],
          },
          customers: { $size: "$customerIds" },
          views: 1,
          addToCart: 1,
          purchases: 1,
          revenue: { $round: ["$revenue", 2] },
          conversionRate: {
            $cond: [
              { $gt: ["$views", 0] },
              {
                $round: [
                  {
                    $multiply: [
                      { $divide: ["$purchases", "$views"] },
                      100,
                    ],
                  },
                  2,
                ],
              },
              0,
            ],
          },
        },
      },
      {
        $sort: {
          revenue: -1,
          purchases: -1,
          views: -1,
        },
      },
    ];

    const aggregatedConcernInsights = await Event.aggregate([
      {
        $match: {
          merchantId,
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $lookup: {
          from: "customers",
          localField: "customerId",
          foreignField: "_id",
          as: "customer",
        },
      },
      {
        $unwind: {
          path: "$customer",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $group: {
          _id: {
            concern: "$customer.concern",
            customerId: "$customerId",
          },
          views: {
            $sum: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          addToCart: {
            $sum: { $cond: [{ $eq: ["$type", "add_to_cart"] }, 1, 0] },
          },
          purchases: {
            $sum: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
          revenue: {
            $sum: {
              $cond: [
                { $eq: ["$type", "purchase"] },
                { $multiply: ["$price", "$quantity"] },
                0,
              ],
            },
          },
          viewed: {
            $max: { $cond: [{ $eq: ["$type", "view"] }, 1, 0] },
          },
          purchased: {
            $max: { $cond: [{ $eq: ["$type", "purchase"] }, 1, 0] },
          },
        },
      },
      {
        $group: {
          _id: "$_id.concern",
          customerIds: { $addToSet: "$_id.customerId" },
          views: { $sum: "$views" },
          addToCart: { $sum: "$addToCart" },
          purchases: { $sum: "$purchases" },
          revenue: { $sum: "$revenue" },
          uniqueViewers: { $sum: "$viewed" },
          uniquePurchasingViewers: {
            $sum: {
              $cond: [
                { $and: [{ $gt: ["$viewed", 0] }, { $gt: ["$purchased", 0] }] },
                1,
                0,
              ],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          concern: {
            $ifNull: ["$_id", "unknown"],
          },
          customers: { $size: "$customerIds" },
          views: 1,
          addToCart: 1,
          purchases: 1,
          revenue: { $round: ["$revenue", 2] },
          uniqueViewers: 1,
          uniquePurchasingViewers: 1,
        },
      },
      {
        $sort: {
          revenue: -1,
          purchases: -1,
          views: -1,
        },
      },
    ]);

    const concernInsights = aggregatedConcernInsights.map((row) => ({
      ...row,
      conversionRate: toRoundedRate(
        row.uniquePurchasingViewers || 0,
        row.uniqueViewers || 0
      ),
      conversionRateRaw: toRoundedRate(
        row.uniquePurchasingViewers || 0,
        row.uniqueViewers || 0
      ),
    }));
    const qaWarnings = [];

    return res.json({
      periodDays: days,
      concernInsights,
      qaWarnings,
    });
  } catch (error) {
    console.error("CONCERN ANALYTICS ERROR:", error);
    return res.status(error.statusCode || 500).json({ message: error.message });
  }
};

// GET /api/analytics/revenue-over-time
const getRevenueOverTime = async (req, res) => {
  try {
    const merchantId = req.merchant._id;
    const period = getAnalyticsWindow(req.query.days);
    const { days, startAt: cutoffDate, endAt } = period;

    const data = await Event.aggregate([
      {
        $match: {
          merchantId,
          type: "purchase",
          occurredAt: { $gte: cutoffDate, $lte: endAt },
        },
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: "%Y-%m-%d",
              date: "$occurredAt",
            },
          },
          revenue: {
            $sum: {
              $multiply: ["$price", "$quantity"],
            },
          },
          purchases: { $sum: 1 },
        },
      },
      {
        $project: {
          _id: 1,
          revenue: { $round: ["$revenue", 2] },
          purchases: 1,
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const filledData = buildDailySeries(cutoffDate, data, endAt);

    res.json({
      periodDays: days,
      period,
      data: filledData,
    });
  } catch (error) {
    console.error("REVENUE OVER TIME ERROR:", error);
    res.status(error.statusCode || 500).json({ message: error.message });
  }
};

module.exports = {
  getOverviewAnalytics,
  getTopProducts,
  getSkinTypeAnalytics,
  getConcernAnalytics,
  getRevenueOverTime,
};
