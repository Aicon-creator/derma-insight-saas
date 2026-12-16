const mongoose = require("mongoose");

// The latest known state of one TikTok Shop order, so a later sync or export
// can update or retire the purchase lines it created. No addresses, phone
// numbers, names or payment details are kept.
const schema = new mongoose.Schema({
  merchantId: { type: mongoose.Schema.Types.ObjectId, ref: "Merchant", required: true },
  tiktokOrderId: { type: String, required: true },
  origin: { type: String, enum: ["api", "export"], required: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", default: null },
  occurredAt: { type: Date, required: true },
  sourceUpdatedAt: { type: Date, default: null },
  status: { type: String, required: true },
  active: { type: Boolean, required: true },
  currency: { type: String, enum: ["GBP"], required: true },
  lines: [{ _id: false, key: String, originalQuantity: Number, quantity: Number, netAmountMinor: Number }]
}, { timestamps: true, autoCreate: false, autoIndex: false });
schema.index({ merchantId: 1, tiktokOrderId: 1 }, { unique: true });

module.exports = mongoose.models.TikTokOrder || mongoose.model("TikTokOrder", schema);
