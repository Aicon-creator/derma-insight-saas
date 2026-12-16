const crypto = require("node:crypto");
const Merchant = require("../models/Merchant");
const asyncHandler = require("../utils/asyncHandler");
const AppError = require("../utils/AppError");
const tiktok = require("../services/tiktokShopService");
const sync = require("../services/tiktokSync");

const COOKIE = "di_tiktok_oauth";
const LEASE_MS = 180000;
const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const noLease = () => ({ $or: [{ tiktokLeaseUntil: { $exists: false } }, { tiktokLeaseUntil: null }, { tiktokLeaseUntil: { $lte: new Date() } }] });
const cookieOptions = () => ({ httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: tiktok.CALLBACK_PATH, maxAge: 600000 });
const signedCookie = (state, secret) => `${state}.${crypto.createHmac("sha256", secret).update(`tiktok-cookie:${state}`).digest("hex")}`;
const SUMMARY_FIELDS = ["productsProcessed", "buyersAdded", "ordersProcessed", "ordersSkipped", "excludedOrders", "purchasesImported",
  "purchasesUpdated", "purchasesUnchanged", "purchasesRetired", "guestPurchaseLines", "skippedRows", "historyDays"];

function safeSummary(summary) {
  if (!summary || typeof summary !== "object") return null;
  return Object.fromEntries(SUMMARY_FIELDS.filter((key) => Number.isSafeInteger(summary[key]) && summary[key] >= 0).map((key) => [key, summary[key]]));
}

const DATA_NOTE = "Sync brings in TikTok Shop products and the last 60 days of paid orders. Sales are what buyers paid for each item after discounts, in GBP, excluding shipping. Cancelled and unpaid orders add no sales, and returns are taken off when TikTok records them. TikTok doesn't share buyer email addresses, so TikTok buyers appear as \"TikTok buyer\" with a short reference, and can't be matched to your Shopify or CSV customers.";

const getTikTokStatus = asyncHandler(async (req, res) => {
  const merchant = await Merchant.findById(req.merchant._id).select("tiktokShopId tiktokShopName tiktokConnectionState tiktokConnectedAt tiktokLastSyncAt tiktokLastSyncStatus tiktokLastSyncSummary tiktokLastImportAt +tiktokLeaseUntil").lean();
  if (!merchant) throw new AppError("Merchant not found.", 404);
  const busy = merchant.tiktokLeaseUntil && new Date(merchant.tiktokLeaseUntil) > new Date();
  res.json({
    configured: tiktok.getTikTokConfig().configured,
    connected: merchant.tiktokConnectionState === "connected",
    reconnectRequired: merchant.tiktokConnectionState === "reconnect_required",
    shopName: merchant.tiktokShopName || null,
    connectedAt: merchant.tiktokConnectedAt || null,
    lastSyncAt: merchant.tiktokLastSyncAt || null,
    lastImportAt: merchant.tiktokLastImportAt || null,
    syncStatus: busy ? "running" : merchant.tiktokLastSyncStatus === "running" ? "interrupted" : merchant.tiktokLastSyncStatus || "never",
    summary: safeSummary(merchant.tiktokLastSyncSummary),
    historyDays: sync.HISTORY_DAYS,
    dataNote: DATA_NOTE
  });
});

const connectTikTok = asyncHandler(async (req, res) => {
  const config = tiktok.requireTikTokConfig();
  await sync.assertDatabaseReady();
  const state = crypto.randomBytes(32).toString("hex");
  const merchant = await Merchant.findOneAndUpdate({ _id: req.merchant._id, ...noLease() },
    { $set: { tiktokPendingStateHash: hash(state), tiktokPendingExpiresAt: new Date(Date.now() + 600000) } },
    { new: true, maxTimeMS: 10000 });
  if (!merchant) throw new AppError("A TikTok Shop sync is running. Wait for it to finish, then try again.", 409);
  res.cookie(COOKIE, signedCookie(state, config.appSecret), cookieOptions());
  res.json({ authorizeUrl: tiktok.buildAuthorizeUrl(state, config) });
});

function readStateCookie(req) {
  const found = (req.headers.cookie || "").split(";").map((part) => part.trim()).filter((part) => part.startsWith(`${COOKIE}=`));
  if (found.length !== 1) return null;
  try { return decodeURIComponent(found[0].slice(COOKIE.length + 1)); } catch { return null; }
}

const tiktokCallback = asyncHandler(async (req, res) => {
  const config = tiktok.requireTikTokConfig();
  const { code, state } = tiktok.validateCallback(req.originalUrl);
  const cookie = readStateCookie(req);
  if (!cookie || !crypto.timingSafeEqual(Buffer.from(hash(cookie)), Buffer.from(hash(signedCookie(state, config.appSecret))))) {
    throw new AppError("TikTok Shop browser check failed. Start the connection again from Settings.", 403);
  }
  const leaseId = crypto.randomBytes(24).toString("hex");
  const merchant = await Merchant.findOneAndUpdate({ tiktokPendingStateHash: hash(state), tiktokPendingExpiresAt: { $gt: new Date() }, ...noLease() },
    { $set: { tiktokLeaseId: leaseId, tiktokLeaseUntil: new Date(Date.now() + LEASE_MS) },
      $unset: { tiktokPendingStateHash: 1, tiktokPendingExpiresAt: 1 } }, { new: true, maxTimeMS: 10000 }).select("tiktokShopId");
  if (!merchant) throw new AppError("This connection request expired, was already used, or is busy. Start again from Settings.", 409);
  res.clearCookie(COOKIE, { ...cookieOptions(), maxAge: undefined });
  try {
    const deadline = Date.now() + 30000;
    const { tokens, sellerName, region } = await tiktok.exchangeToken({ auth_code: code, grant_type: "authorized_code" }, config, deadline);
    const shops = await tiktok.getAuthorizedShops(tokens.accessToken, config, deadline);
    const shop = shops.find((item) => item.region === "GB") || null;
    if (!shop || (region && region !== "GB")) {
      throw new AppError("The pilot supports TikTok Shop UK. This seller account has no UK shop.", 422);
    }
    if (merchant.tiktokShopId && merchant.tiktokShopId !== shop.id) {
      throw new AppError("This account is linked to a different TikTok shop. Use a separate Derma Insight account for each shop.", 409);
    }
    const updated = await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId }, { $set: {
      tiktokTokenCiphertext: tiktok.sealTokens(tokens, merchant._id, config.encryptionKey), tiktokShopId: shop.id,
      tiktokShopName: shop.name || sellerName, tiktokShopCipher: shop.cipher, tiktokConnectionState: "connected", tiktokConnectedAt: new Date()
    } }, { runValidators: true, maxTimeMS: 10000 });
    if (updated.matchedCount !== 1) throw new AppError("The connection changed. Start the TikTok Shop connection again.", 409);
    res.redirect(303, "/settings.html?tiktok=connected#tiktok-connection");
  } finally {
    await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId }, { $unset: { tiktokLeaseId: 1, tiktokLeaseUntil: 1 } }, { maxTimeMS: 10000 }).catch(() => {});
  }
});

async function takeLease(merchantId, extra = {}) {
  const leaseId = crypto.randomBytes(24).toString("hex");
  const merchant = await Merchant.findOneAndUpdate({ _id: merchantId, ...extra, ...noLease() },
    { $set: { tiktokLeaseId: leaseId, tiktokLeaseUntil: new Date(Date.now() + LEASE_MS) } },
    { new: true, maxTimeMS: 10000 }).select("+tiktokTokenCiphertext +tiktokShopCipher tiktokShopId");
  return merchant ? { merchant, leaseId } : null;
}
const releaseLease = (merchantId, leaseId) => Merchant.updateOne({ _id: merchantId, tiktokLeaseId: leaseId },
  { $unset: { tiktokLeaseId: 1, tiktokLeaseUntil: 1 } }, { maxTimeMS: 10000 }).catch(() => {});

const syncTikTokData = asyncHandler(async (req, res) => {
  const config = tiktok.requireTikTokConfig();
  await sync.assertDatabaseReady();
  const lease = await takeLease(req.merchant._id, { tiktokConnectionState: "connected" });
  if (!lease) throw new AppError("Connect TikTok Shop first, or wait for the current sync to finish.", 409);
  const { merchant, leaseId } = lease;
  await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId }, { $set: { tiktokLastSyncStatus: "running" } });
  const deadline = Date.now() + 80000;
  try {
    let tokens = tiktok.openTokens(merchant.tiktokTokenCiphertext, merchant._id, config.encryptionKey);
    if (tokens.expiresAt <= Date.now() + 120000) {
      if (tokens.refreshExpiresAt <= Date.now()) {
        await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId }, { $set: { tiktokConnectionState: "reconnect_required" } });
        throw new AppError("TikTok Shop access has expired. Reconnect the shop.", 409);
      }
      ({ tokens } = await tiktok.exchangeToken({ refresh_token: tokens.refreshToken, grant_type: "refresh_token" }, config, deadline));
      const saved = await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId, tiktokConnectionState: "connected" },
        { $set: { tiktokTokenCiphertext: tiktok.sealTokens(tokens, merchant._id, config.encryptionKey) } }, { maxTimeMS: 10000 });
      if (saved.matchedCount !== 1) throw new AppError("The shop connection changed. Reconnect TikTok Shop.", 409);
    }
    const snapshot = await sync.fetchSnapshot({ accessToken: tokens.accessToken, config, shopCipher: merchant.tiktokShopCipher, deadline });
    const summary = await sync.persistSnapshot(snapshot, merchant._id, { leaseId, deadline });
    await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId },
      { $set: { tiktokLastSyncAt: new Date(), tiktokLastSyncStatus: "complete", tiktokLastSyncSummary: summary } }, { maxTimeMS: 10000 });
    res.json({ message: "TikTok Shop sync complete.", summary: safeSummary(summary) });
  } catch (error) {
    await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId },
      { $set: { tiktokLastSyncStatus: "failed", tiktokLastSyncSummary: error.syncSummary || null } }, { maxTimeMS: 10000 }).catch(() => {});
    throw error;
  } finally { await releaseLease(merchant._id, leaseId); }
});

// Seller Center order export: works without the API connection being switched on.
const importTikTokExport = asyncHandler(async (req, res) => {
  if (!req.file?.buffer?.length) throw new AppError("Choose the TikTok Shop order export (CSV) to upload.", 400);
  const snapshot = sync.parseSellerCenterExport(req.file.buffer);
  await sync.assertDatabaseReady();
  const lease = await takeLease(req.merchant._id);
  if (!lease) throw new AppError("A TikTok Shop sync or import is running. Wait for it to finish, then try again.", 409);
  const { merchant, leaseId } = lease;
  try {
    const summary = await sync.persistSnapshot(snapshot, merchant._id, { leaseId, deadline: Date.now() + 80000 });
    await Merchant.updateOne({ _id: merchant._id, tiktokLeaseId: leaseId },
      { $set: { tiktokLastImportAt: new Date() } }, { maxTimeMS: 10000 });
    res.json({ message: "TikTok Shop orders imported.", summary: safeSummary(summary) });
  } finally { await releaseLease(merchant._id, leaseId); }
});

const disconnectTikTok = asyncHandler(async (req, res) => {
  const merchant = await Merchant.findOneAndUpdate({ _id: req.merchant._id, ...noLease() }, {
    $set: { tiktokConnectionState: "disconnected" },
    $unset: { tiktokTokenCiphertext: 1, tiktokPendingStateHash: 1, tiktokPendingExpiresAt: 1 }
  }, { new: true, maxTimeMS: 10000 });
  if (!merchant) throw new AppError("Wait for the current TikTok Shop sync to finish before disconnecting.", 409);
  res.json({ message: "Disconnected. Imported orders stay in your account. To remove Derma Insight's access on TikTok's side too, deauthorise the app in TikTok Shop Seller Center." });
});

module.exports = { getTikTokStatus, connectTikTok, tiktokCallback, syncTikTokData, importTikTokExport, disconnectTikTok, safeSummary, signedCookie, DATA_NOTE };
