const mongoose = require("mongoose");

const productSchema = new mongoose.Schema(
  {
    merchantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Merchant",
      required: true,
      index: true,
    },

    title: { type: String, required: true, trim: true },
    handle: { type: String, required: true, trim: true }, // url-friendly slug
    shopifyProductId: { type: String, default: null },
    shopifyStoreDomain: { type: String, default: null },
    brand: { type: String, default: null },

    category: {
      type: String,
      enum: ["cleanser", "moisturizer", "serum", "sunscreen", "treatment", "toner", "mask", "other"],
      default: "other",
      index: true,
    },

    skinType: {
      type: String,
      enum: ["oily", "dry", "combination", "normal", "sensitive", "all"],
      default: "all",
      index: true,
    },

    concern: {
      type: String,
      enum: ["acne", "hyperpigmentation", "aging", "dullness", "texture", "hydration", "none"],
      default: "none",
      index: true,
    },

    price: { type: Number, default: 0 },
    currency: { type: String, default: "GBP" },

    imageUrl: { type: String, default: null },
    isActive: { type: Boolean, default: true },
    tiktokProductId: { type: String, default: undefined },
    // Normalised title for TikTok products imported from a Seller Center export,
    // which carries no product ID. Lets a later API sync attach the real ID.
    tiktokTitleKey: { type: String, default: undefined },
    sampleData: { type: Boolean },
  },
  { timestamps: true, autoIndex: false }
);

productSchema.index({ merchantId: 1, handle: 1 }, { unique: true, partialFilterExpression: { handle: { $type: "string" } } });
productSchema.index({ merchantId: 1, shopifyStoreDomain: 1, shopifyProductId: 1 }, {
  unique: true, partialFilterExpression: { shopifyProductId: { $type: "string" } }
});

productSchema.index({ merchantId: 1, tiktokProductId: 1 }, {
  unique: true, partialFilterExpression: { tiktokProductId: { $type: "string" } }
});

module.exports = mongoose.models.Product || mongoose.model("Product", productSchema);
