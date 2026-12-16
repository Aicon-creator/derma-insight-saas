const bcrypt = require("bcryptjs");
const Customer = require("../models/Customer");
const Event = require("../models/Event");
const ImportBatch = require("../models/ImportBatch");
const Merchant = require("../models/Merchant");
const Product = require("../models/Product");
const ProductCheckIn = require("../models/ProductCheckIn");
const ShopifyOrder = require("../models/ShopifyOrder");
const TikTokOrder = require("../models/TikTokOrder");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");

const free = (field) => ({ $or: [{ [field]: { $exists: false } }, { [field]: null }, { [field]: { $lte: new Date() } }] });
const noLease = () => ({ $and: [free("shopifyLeaseUntil"), free("tiktokLeaseUntil")] });

// Close the account and delete everything stored for it. The password is asked
// again so a stolen session alone can't erase a shop's data. The merchant is
// deleted last, so a failure part-way can be retried by the same merchant.
const deleteAccount = asyncHandler(async (req, res) => {
  const { password, confirm } = req.body || {};
  if (typeof password !== "string" || !password) throw new AppError("Enter your password to delete your account.", 400);
  if (confirm !== "DELETE") throw new AppError('Type DELETE to confirm.', 400);

  const merchantId = req.merchant._id;
  const merchant = await Merchant.findById(merchantId).select("password");
  if (!merchant) throw new AppError("Account not found.", 404);
  if (!(await bcrypt.compare(password, merchant.password))) throw new AppError("That password isn't right.", 400);

  // Stop syncing and sign out every session before any data is removed.
  const locked = await Merchant.findOneAndUpdate({ _id: merchantId, ...noLease() }, {
    $set: { shopifyConnectionState: "disconnected", tiktokConnectionState: "disconnected" },
    $inc: { sessionVersion: 1 },
    $unset: { shopifyTokenCiphertext: 1, shopifyAccessToken: 1, shopifyPendingStateHash: 1, shopifyPendingShop: 1,
      shopifyPendingExpiresAt: 1, passwordResetTokenHash: 1, passwordResetExpiresAt: 1,
      tiktokTokenCiphertext: 1, tiktokShopCipher: 1, tiktokPendingStateHash: 1, tiktokPendingExpiresAt: 1 }
  }, { new: true, maxTimeMS: 10000 });
  if (!locked) throw new AppError("A store sync is running. Wait for it to finish, then try again.", 409);

  const opts = { maxTimeMS: 60000 };
  for (const Model of [ProductCheckIn, Event, ShopifyOrder, TikTokOrder, Customer, Product, ImportBatch]) {
    await Model.deleteMany({ merchantId }, opts);
  }
  await Merchant.deleteOne({ _id: merchantId }, opts);
  res.set("Cache-Control", "no-store");
  res.json({ message: "Your account and all its data have been deleted." });
});

module.exports = { deleteAccount };
