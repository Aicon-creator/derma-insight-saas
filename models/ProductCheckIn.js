const mongoose = require("mongoose");

// A buyer's own view of a product they bought, given through a signed link
// at 2, 4 or 8 weeks after purchase. Cosmetic satisfaction only.
const productCheckInSchema = new mongoose.Schema(
  {
    merchantId: { type: mongoose.Schema.Types.ObjectId, ref: "Merchant", required: true, index: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true, index: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
    stage: { type: Number, enum: [2, 4, 8], required: true },
    satisfaction: { type: Number, min: 1, max: 5, required: true },
    feel: { type: Number, min: 1, max: 5, required: true },
    wouldBuyAgain: { type: String, enum: ["yes", "no", "unsure"], required: true },
    purchasedAt: { type: Date, required: true },
    sampleData: { type: Boolean }
  },
  { timestamps: true }
);

productCheckInSchema.index({ merchantId: 1, productId: 1, customerId: 1, stage: 1 }, { unique: true });

module.exports = mongoose.models.ProductCheckIn || mongoose.model("ProductCheckIn", productCheckInSchema);
