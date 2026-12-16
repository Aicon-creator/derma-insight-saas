const mongoose = require("mongoose");

const customerSchema = new mongoose.Schema(
  {
    merchantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Merchant",
      required: true,
      index: true,
    },

    firstName: { type: String, default: "Test" },
    lastName: { type: String, default: "Customer" },
    email: { type: String, default: null },
    shopifyCustomerId: { type: String, default: null },
    shopifyStoreDomain: { type: String, default: null },

    skinType: {
      type: String,
      // null = not provided by the merchant. Never default to a guessed trait.
      enum: ["oily", "dry", "combination", "normal", "sensitive"],
      default: null,
      index: true,
    },

    concern: {
      type: String,
      enum: ["acne", "hyperpigmentation", "aging", "dullness", "texture", "hydration"],
      default: null,
      index: true,
    },

    lastSeenAt: { type: Date, default: null },
    // TikTok Shop doesn't share buyer emails. A buyer is recognised by one-way
    // hashes of their TikTok identity; the raw ID or username is never stored.
    tiktokBuyerKeys: { type: [String], default: undefined },
    // Fictional records added by "Load sample data", removed in one click.
    sampleData: { type: Boolean },
  },
  { timestamps: true, autoIndex: false }
);

customerSchema.index({ merchantId: 1, email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string" } } });
customerSchema.index({ merchantId: 1, shopifyStoreDomain: 1, shopifyCustomerId: 1 }, {
  unique: true, partialFilterExpression: { shopifyCustomerId: { $type: "string" } }
});

customerSchema.index({ merchantId: 1, tiktokBuyerKeys: 1 }, {
  unique: true, partialFilterExpression: { tiktokBuyerKeys: { $type: "string" } }
});

module.exports = mongoose.models.Customer || mongoose.model("Customer", customerSchema);
