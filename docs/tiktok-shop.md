# TikTok Shop (UK)

Merchants who sell on TikTok Shop have two routes, both in **Settings → TikTok Shop**:

1. **Order export upload: works now.** In TikTok Shop Seller Center the merchant
   opens Orders → Export, chooses CSV and uploads the file. Only order IDs, status,
   dates, SKU IDs, product names, quantities, returned quantities, prices and the
   buyer username are read. The username is turned into a one-way hash
   immediately; names, phone numbers and addresses in the file are ignored and
   never stored. Uploading the same or a newer export again is safe: orders are
   updated, never doubled, and cancelled or returned lines are removed.
2. **Live connection: switched on once the app is approved.** The merchant clicks
   Connect, approves read-only access on TikTok, then uses Sync. It reads
   products and the last 60 days of orders. The live connection always wins over
   an export for the same order.

What the merchant gets: TikTok orders count in revenue, top products, repeat
buyers, segments and Verified check-in buyer counts. TikTok doesn't share buyer
email addresses, so TikTok buyers appear as "TikTok buyer" plus a short
reference, can't be matched to Shopify or CSV customers, and can't be sent
check-in links by email.

## Before it can be used in production

### 1. Database indexes (one-off, both routes need it)

Run once against the production database, from your own machine. It creates
three indexes and the empty `tiktokorders` collection. It doesn't read, change or
delete any document, and it's safe to run again.

```bash
npm run --silent db:add-tiktok-indexes -- --database <database name> --env-file <private env file with MONGO_URI> --confirm
```

Until this has run, uploads and syncs answer "TikTok Shop imports aren't ready
yet" and write nothing.

### 2. Apply for the TikTok Shop app (for the live connection)

1. Create a developer account at partner.tiktokshop.com, choosing the UK market.
2. Create an app (a custom app is enough for a small number of sellers; a
   public app is needed to list on the TikTok Shop App Store).
3. Request only these permissions: shop authorisation, order information (read),
   product (read).
4. Set the redirect URL exactly to
   `https://dermainsight.co.uk/api/tiktok/callback`.
5. Submit for review. TikTok will ask what the app does and how data is protected;
   the privacy page and the points above answer that.

### 3. Render settings (once the app is approved)

Add these on Render yourself; never paste them into chat or commit them:

| Name | Value |
|---|---|
| `TIKTOK_SHOP_APP_KEY` | App key from Partner Center |
| `TIKTOK_SHOP_APP_SECRET` | App secret from Partner Center |
| `TIKTOK_SHOP_SERVICE_ID` | Service ID from Partner Center |
| `TIKTOK_SHOP_REDIRECT_URI` | `https://dermainsight.co.uk/api/tiktok/callback` |
| `TIKTOK_SHOP_TOKEN_ENCRYPTION_KEY` | A new 32-byte key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `TIKTOK_SHOP_ENABLED` | `true` |

The connection stays off until every value is valid. The first live connection
should be tested with a real UK seller account before telling merchants it's
available: the API calls are covered by automated tests against TikTok's
documented formats, not yet against TikTok itself.

## Privacy notice

Before merchants use this, the privacy policy should add TikTok Shop as a data
source alongside Shopify: order and product data, plus a one-way hash of the
buyer's TikTok username or user ID.
