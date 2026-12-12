const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const merchantSchema = new mongoose.Schema(
  {
    businessName: { type: String, required: true, trim: true },
    ownerName: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"],
    },
    password: { type: String, required: true, minlength: 8 },
    // Missing versions on existing accounts mean zero. A completed recovery
    // increments this value so previously issued JWTs stop authenticating.
    sessionVersion: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    // Bounded, optional recovery state. No TTL index: it would delete accounts.
    passwordResetTokenHash: { type: String, match: /^[a-f0-9]{64}$/, select: false },
    passwordResetExpiresAt: { type: Date, select: false },
    passwordResetRequestedAt: { type: Date, select: false },

    platformType: { type: String, enum: ["custom", "shopify"], default: "custom" },
    termsVersion: { type: String, default: null },
    termsAcceptedAt: { type: Date, default: null },
    shopifyStoreDomain: { type: String, default: null },
    // Legacy plaintext values are never read by the connection workflow.
    shopifyAccessToken: { type: String, default: null, select: false },
    shopifyTokenCiphertext: { type: String, default: null, select: false },
    shopifyConnectionState: { type: String, enum: ["disconnected", "connected", "reconnect_required"], default: "disconnected" },
    shopifyConnectedAt: { type: Date, default: null },
    shopifyLastSyncAt: { type: Date, default: null },
    shopifyLastSyncStatus: { type: String, enum: ["never", "running", "complete", "failed"], default: "never" },
    shopifyLastSyncSummary: { type: mongoose.Schema.Types.Mixed, default: null },
    shopifyPendingStateHash: { type: String, select: false },
    shopifyPendingShop: { type: String, select: false },
    shopifyPendingExpiresAt: { type: Date, select: false },
    shopifyLeaseId: { type: String, select: false },
    shopifyLeaseUntil: { type: Date, select: false },

    subscriptionTier: { type: String, default: "free" },
  },
  { timestamps: true }
);

merchantSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return;

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);

});

module.exports = mongoose.models.Merchant || mongoose.model("Merchant", merchantSchema);
