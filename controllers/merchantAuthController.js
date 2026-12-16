// controllers/merchantAuthController.js
const Merchant = require("../models/Merchant");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const { isAcceptablePassword, PASSWORD_RULE_MESSAGE } = require("../utils/passwordPolicy");

// Bump when the terms, privacy notice or data processing terms change materially.
const TERMS_VERSION = "2026-12-10";

const generateToken = (id, sessionVersion = 0) =>
  jwt.sign({ id, sv: sessionVersion }, process.env.JWT_SECRET, { expiresIn: "7d" });

// Signing in proves the merchant knows their password, so an unused reset
// link is no longer needed. Cancel it so it cannot be used by anyone else who
// can read the inbox. The request time stays, so the cooldown still applies.
async function cancelPendingPasswordReset(merchantId) {
  try {
    await Merchant.updateOne(
      { _id: merchantId, passwordResetTokenHash: { $exists: true } },
      { $unset: { passwordResetTokenHash: "", passwordResetExpiresAt: "" } }
    );
  } catch {
    // Never block a valid sign-in on this; the link still expires in 15 minutes.
    console.warn("PASSWORD_RESET_CANCEL_UNCONFIRMED");
  }
}

const registerMerchant = asyncHandler(async (req, res) => {
  const { businessName, ownerName, email, password, platformType, acceptTerms } = req.body;

  if (!businessName || !ownerName || !email || !password) {
    throw new AppError("All fields are required", 400);
  }

  if (!isAcceptablePassword(password)) {
    throw new AppError(PASSWORD_RULE_MESSAGE, 400);
  }

  if (acceptTerms !== true) {
    throw new AppError("Please agree to the terms to create an account.", 400);
  }

  const exists = await Merchant.findOne({ email });
  if (exists) {
    throw new AppError("Merchant already exists", 400);
  }

  const newMerchant = await Merchant.create({
    businessName,
    ownerName,
    email,
    password,
    platformType: ["shopify", "tiktok"].includes(platformType) ? platformType : "custom",
    termsVersion: TERMS_VERSION,
    termsAcceptedAt: new Date(),
  });

  res.status(201).json({
    _id: newMerchant._id,
    businessName: newMerchant.businessName,
    ownerName: newMerchant.ownerName,
    email: newMerchant.email,
    token: generateToken(newMerchant._id, newMerchant.sessionVersion),
  });
});

const loginMerchant = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const foundMerchant = await Merchant.findOne({ email });
  const isMatch = foundMerchant
    ? await bcrypt.compare(password, foundMerchant.password)
    : false;

  if (!foundMerchant || !isMatch) {
    throw new AppError("Invalid credentials", 400);
  }

  await cancelPendingPasswordReset(foundMerchant._id);

  res.json({
    _id: foundMerchant._id,
    businessName: foundMerchant.businessName,
    ownerName: foundMerchant.ownerName,
    email: foundMerchant.email,
    token: generateToken(foundMerchant._id, foundMerchant.sessionVersion),
  });
});

module.exports = { registerMerchant, loginMerchant };
