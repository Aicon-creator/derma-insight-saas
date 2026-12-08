const crypto = require("node:crypto");

const MIN_BUYERS_FOR_BADGE = 10;
const LINK_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const OBJECT_ID = /^[a-f0-9]{24}$/;

// Links are signed with their own key, derived from JWT_SECRET unless
// CHECKIN_LINK_SECRET is set. Changing either key invalidates links already sent.
function signingKey(env = process.env) {
  const base = env.CHECKIN_LINK_SECRET || env.JWT_SECRET;
  if (!base) throw new Error("CHECKIN_LINK_SECRET or JWT_SECRET is required");
  return crypto.createHmac("sha256", base).update("derma-insight:check-in-links:v1").digest();
}

function signCheckInToken({ merchantId, productId, customerId }, { now = Date.now(), env } = {}) {
  const payload = Buffer.from(JSON.stringify({ m: String(merchantId), p: String(productId), c: String(customerId), i: now })).toString("base64url");
  const signature = crypto.createHmac("sha256", signingKey(env)).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function verifyCheckInToken(token, { now = Date.now(), env } = {}) {
  if (typeof token !== "string" || token.length > 400) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const expected = crypto.createHmac("sha256", signingKey(env)).update(payload).digest();
  let given;
  try { given = Buffer.from(signature, "base64url"); } catch { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  let data;
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (!data || ![data.m, data.p, data.c].every((id) => typeof id === "string" && OBJECT_ID.test(id))) return null;
  if (!Number.isSafeInteger(data.i) || data.i > now + 60000 || now - data.i > LINK_LIFETIME_MS) return null;
  return { merchantId: data.m, productId: data.p, customerId: data.c, issuedAt: data.i };
}

// Weeks since the buyer's latest recorded purchase of the product decide which
// check-in is open: 2, 4 or 8 weeks. Under two weeks is too early.
function stageFor(purchasedAt, now = Date.now()) {
  const weeks = Math.floor((now - new Date(purchasedAt).getTime()) / WEEK_MS);
  if (!Number.isFinite(weeks) || weeks < 2) return null;
  if (weeks < 4) return 2;
  if (weeks < 8) return 4;
  return 8;
}

// One voice per buyer: each buyer's most recent check-in counts once.
function summariseCheckIns(checkIns) {
  const latest = new Map();
  for (const item of checkIns) {
    const key = String(item.customerId);
    const current = latest.get(key);
    if (!current || item.stage > current.stage || (item.stage === current.stage && new Date(item.createdAt) > new Date(current.createdAt))) {
      latest.set(key, item);
    }
  }
  const buyers = [...latest.values()];
  const count = buyers.length;
  if (!count) return { buyers: 0, checkIns: checkIns.length, satisfaction: null, feel: null, wouldBuyAgainPercent: null, earned: false, minimumBuyers: MIN_BUYERS_FOR_BADGE };
  const average = (field) => Math.round((buyers.reduce((sum, item) => sum + item[field], 0) / count) * 10) / 10;
  return {
    buyers: count,
    checkIns: checkIns.length,
    satisfaction: average("satisfaction"),
    feel: average("feel"),
    wouldBuyAgainPercent: Math.round((buyers.filter((item) => item.wouldBuyAgain === "yes").length / count) * 100),
    earned: count >= MIN_BUYERS_FOR_BADGE,
    minimumBuyers: MIN_BUYERS_FOR_BADGE
  };
}

function parseAnswers(body) {
  const rating = (value) => {
    const number = Number(value);
    return Number.isInteger(number) && number >= 1 && number <= 5 ? number : null;
  };
  const satisfaction = rating(body?.satisfaction);
  const feel = rating(body?.feel);
  const wouldBuyAgain = ["yes", "no", "unsure"].includes(body?.wouldBuyAgain) ? body.wouldBuyAgain : null;
  if (satisfaction === null || feel === null || wouldBuyAgain === null) return null;
  return { satisfaction, feel, wouldBuyAgain };
}

const FORMULA_START = /^[=+\-@\t\r]/;
function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (FORMULA_START.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
function toCsv(header, rows) {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

module.exports = {
  MIN_BUYERS_FOR_BADGE,
  LINK_LIFETIME_MS,
  signCheckInToken,
  verifyCheckInToken,
  stageFor,
  summariseCheckIns,
  parseAnswers,
  toCsv
};
