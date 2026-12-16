// TikTok Shop Partner API (UK): configuration, request signing, the seller
// authorisation flow and paginated reads. Hosts are fixed here, never taken
// from configuration, so app secrets and tokens only go to TikTok.
const crypto = require("node:crypto");
const AppError = require("../utils/AppError");

const AUTHORIZE_URL = "https://services.tiktokshop.com/open/authorize";
const TOKEN_HOST = "https://auth.tiktok-shops.com";
const API_HOST = "https://open-api.tiktokglobalshop.com";
const API_VERSION = "202309";
const CALLBACK_PATH = "/api/tiktok/callback";
const TEMPORARY_MESSAGE = "TikTok Shop connection isn't switched on yet. You can import a Seller Center order export instead.";

function getTikTokConfig(env = process.env) {
  const key = env.TIKTOK_SHOP_TOKEN_ENCRYPTION_KEY || "";
  const appKey = env.TIKTOK_SHOP_APP_KEY || "";
  const appSecret = env.TIKTOK_SHOP_APP_SECRET || "";
  const serviceId = env.TIKTOK_SHOP_SERVICE_ID || "";
  let redirect;
  try { redirect = new URL(env.TIKTOK_SHOP_REDIRECT_URI); } catch { /* not configured */ }
  const local = redirect && ["localhost", "127.0.0.1"].includes(redirect.hostname);
  const validRedirect = Boolean(redirect && !redirect.username && !redirect.password && !redirect.search && !redirect.hash &&
    redirect.pathname === CALLBACK_PATH &&
    (redirect.protocol === "https:" || (env.NODE_ENV !== "production" && local && redirect.protocol === "http:")));
  const validKey = /^[A-Za-z0-9+/]{43}=$/.test(key) && Buffer.from(key, "base64").length === 32;
  const configured = env.TIKTOK_SHOP_ENABLED === "true" && validRedirect && validKey &&
    /^[A-Za-z0-9]{4,64}$/.test(appKey) && appSecret.length >= 8 && /^[0-9]{4,32}$/.test(serviceId);
  return { configured, appKey, appSecret, serviceId, redirectUri: redirect?.href,
    encryptionKey: validKey ? Buffer.from(key, "base64") : null };
}

function requireTikTokConfig() {
  const config = getTikTokConfig();
  if (!config.configured) throw new AppError(TEMPORARY_MESSAGE, 503);
  return config;
}

// TikTok Shop request signature: HMAC-SHA256 keyed with the app secret over
// secret + path + sorted query (minus sign and access_token) + body + secret.
function signRequest(path, params, body, secret) {
  const query = Object.keys(params).filter((name) => name !== "sign" && name !== "access_token").sort()
    .map((name) => `${name}${params[name]}`).join("");
  const message = `${secret}${path}${query}${body || ""}${secret}`;
  return crypto.createHmac("sha256", secret).update(message).digest("hex");
}

function buildAuthorizeUrl(state, config = requireTikTokConfig()) {
  return `${AUTHORIZE_URL}?${new URLSearchParams({ service_id: config.serviceId, state })}`;
}

function validateCallback(originalUrl) {
  const params = new URL(originalUrl, "https://callback.invalid").searchParams;
  const entries = [...params.entries()];
  if (entries.length > 12 || new Set(entries.map(([name]) => name)).size !== entries.length) {
    throw new AppError("Invalid TikTok Shop callback. Start the connection again.", 400);
  }
  const code = params.get("code");
  const state = params.get("state");
  if (!/^[a-f0-9]{64}$/.test(state || "") || typeof code !== "string" || !code || code.length > 2048 || /\s/.test(code)) {
    throw new AppError("TikTok Shop connection expired or is invalid. Start it again.", 403);
  }
  return { code, state };
}

function sealTokens(tokens, merchantId, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${merchantId}|tiktok`));
  const payload = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), payload.toString("base64")].join(".");
}

function openTokens(value, merchantId, key) {
  try {
    const [version, iv, tag, payload, extra] = String(value).split(".");
    if (version !== "v1" || extra || !iv || !tag || !payload) throw new Error();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAAD(Buffer.from(`${merchantId}|tiktok`));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    const tokens = JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload, "base64")), decipher.final()]).toString("utf8"));
    if (!tokens || typeof tokens.accessToken !== "string" || !tokens.accessToken || typeof tokens.refreshToken !== "string" ||
        !tokens.refreshToken || !Number.isFinite(tokens.expiresAt) || !Number.isFinite(tokens.refreshExpiresAt)) throw new Error();
    return tokens;
  } catch { throw new AppError("Reconnect TikTok Shop to renew the shop connection.", 409); }
}

async function tiktokFetch(url, options = {}, deadline = Date.now() + 20000) {
  const remaining = deadline - Date.now();
  if (remaining < 100) throw new AppError("TikTok Shop sync reached its time limit. Retry the sync.", 503);
  let response;
  try {
    response = await fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(Math.min(20000, remaining)) });
  } catch { throw new AppError("TikTok Shop could not be reached. Retry shortly.", 503); }
  let body;
  try { body = await response.json(); } catch { throw new AppError("TikTok Shop returned an invalid response.", 502); }
  return { response, body };
}

// Token expiry fields are Unix timestamps in seconds; accept a duration too.
function expiryMs(value, now) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return number > 1e9 ? number * 1000 : now + number * 1000;
}

function parseTokenResponse(body, now = Date.now()) {
  const data = body?.data;
  if (body?.code !== 0 || !data || typeof data.access_token !== "string" || !data.access_token ||
      typeof data.refresh_token !== "string" || !data.refresh_token) {
    throw new AppError("TikTok Shop didn't approve access. Start the connection again.", 409);
  }
  const expiresAt = expiryMs(data.access_token_expire_in, now);
  const refreshExpiresAt = expiryMs(data.refresh_token_expire_in, now);
  if (!expiresAt || !refreshExpiresAt) throw new AppError("TikTok Shop returned an incomplete token. Start the connection again.", 502);
  return {
    tokens: { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt, refreshExpiresAt },
    sellerName: typeof data.seller_name === "string" ? data.seller_name.slice(0, 200) : null,
    region: typeof data.seller_base_region === "string" ? data.seller_base_region.toUpperCase() : null
  };
}

async function exchangeToken(fields, config, deadline) {
  const path = fields.refresh_token ? "/api/v2/token/refresh" : "/api/v2/token/get";
  const params = new URLSearchParams({ app_key: config.appKey, app_secret: config.appSecret, ...fields });
  const { response, body } = await tiktokFetch(`${TOKEN_HOST}${path}?${params}`, { method: "GET", headers: { Accept: "application/json" } }, deadline);
  if (response.status === 429 || response.status >= 500) throw new AppError("TikTok Shop is busy. Retry shortly.", 503);
  return parseTokenResponse(body);
}

// One signed Partner API call, with short retries when TikTok is busy.
async function tiktokApi(method, path, { accessToken, config, query = {}, body = null, deadline = Date.now() + 20000 }) {
  const json = body ? JSON.stringify(body) : "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const params = { app_key: config.appKey, timestamp: String(Math.floor(Date.now() / 1000)), ...query };
    params.sign = signRequest(path, params, json, config.appSecret);
    const { response, body: data } = await tiktokFetch(`${API_HOST}${path}?${new URLSearchParams(params)}`, {
      method, headers: { "Content-Type": "application/json", "x-tts-access-token": accessToken }, ...(json ? { body: json } : {})
    }, deadline);
    const busy = response.status === 429 || response.status >= 500 || data?.code === 36009004;
    if (busy && attempt < 2) {
      const delay = (attempt + 1) * 600;
      if (Date.now() + delay >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    if (busy) throw new AppError("TikTok Shop is busy. Retry the sync shortly.", 503);
    if (response.status === 401 || [105001, 105002, 105003, 105005].includes(data?.code)) {
      throw new AppError("TikTok Shop access has expired or been removed. Reconnect the shop.", 409);
    }
    if (response.status === 403 || data?.code === 105004) {
      throw new AppError("TikTok Shop didn't allow this data. Check the app's order and product permissions, then reconnect.", 403);
    }
    if (!response.ok || data?.code !== 0 || !data.data || typeof data.data !== "object") {
      throw new AppError("TikTok Shop couldn't complete the data request. Retry shortly.", 502);
    }
    return data.data;
  }
  throw new AppError("TikTok Shop is busy. Retry the sync shortly.", 503);
}

async function getAuthorizedShops(accessToken, config, deadline) {
  const data = await tiktokApi("GET", `/authorization/${API_VERSION}/shops`, { accessToken, config, deadline });
  if (!Array.isArray(data.shops)) throw new AppError("TikTok Shop returned no shop details.", 502);
  return data.shops.filter((shop) => shop && typeof shop.id === "string" && typeof shop.cipher === "string")
    .map((shop) => ({ id: shop.id, cipher: shop.cipher, name: typeof shop.name === "string" ? shop.name.slice(0, 200) : null,
      region: typeof shop.region === "string" ? shop.region.toUpperCase() : null }));
}

// Follows next_page_token until TikTok reports no more pages.
async function fetchAllPages(path, listName, { accessToken, config, shopCipher, body, pageSize, maxItems, deadline }) {
  const items = [];
  const seen = new Set();
  let pageToken = "";
  for (let page = 0; page < 200; page += 1) {
    const query = { shop_cipher: shopCipher, page_size: String(pageSize), ...(pageToken ? { page_token: pageToken } : {}) };
    const data = await tiktokApi("POST", path, { accessToken, config, query, body, deadline });
    const list = data[listName] ?? [];
    if (!Array.isArray(list)) throw new AppError("TikTok Shop returned incomplete page data. No complete sync was confirmed.", 502);
    items.push(...list);
    if (items.length > maxItems) throw new AppError("This shop is larger than the pilot sync limit. Contact support for a larger import.", 422);
    const next = typeof data.next_page_token === "string" ? data.next_page_token : "";
    if (!next || !list.length) return items;
    if (seen.has(next)) throw new AppError("TikTok Shop pagination couldn't advance. Retry the sync.", 502);
    seen.add(next);
    pageToken = next;
  }
  throw new AppError("This shop is larger than the pilot sync page limit.", 422);
}

module.exports = { API_VERSION, CALLBACK_PATH, TEMPORARY_MESSAGE, AUTHORIZE_URL, getTikTokConfig, requireTikTokConfig,
  signRequest, buildAuthorizeUrl, validateCallback, sealTokens, openTokens, parseTokenResponse, exchangeToken,
  tiktokApi, getAuthorizedShops, fetchAllPages };
