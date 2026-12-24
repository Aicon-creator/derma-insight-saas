// routes/shopifyRoutes.js
const express = require("express");
const multer = require("multer");
const router = express.Router();
const protectMerchant = require("../middleware/merchantAuthMiddleware");
const AppError = require("../utils/AppError");
const handlers = require("../controllers/shopifyController");
const { refuseWhileSampleData } = require("../controllers/sampleDataController");
const { getShopifyConfig, TEMPORARY_MESSAGE } = require("../services/shopifyService");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    const csv = /\.csv$/i.test(file.originalname || "") || ["text/csv", "application/vnd.ms-excel"].includes(file.mimetype);
    cb(csv ? null : new AppError("Upload the CSV order export from your Shopify admin. Excel and zip files aren't supported.", 400), csv);
  }
});
function handleUpload(req, res, next) {
  upload.single("file")(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") return next(new AppError("The export is larger than 5 MB. Export a shorter date range.", 413));
    if (error instanceof multer.MulterError) return next(new AppError("The upload didn't work. Try again.", 400));
    return next(error);
  });
}

router.use((req, res, next) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  // The status, order-export upload and local disconnect controls always remain available.
  if (["/connect", "/callback", "/sync"].includes(req.path) && !getShopifyConfig().configured) {
    return res.status(503).json({ message: TEMPORARY_MESSAGE });
  }
  next();
});
router.get("/status", protectMerchant, handlers.getShopifyStatus);
router.get("/connect", protectMerchant, refuseWhileSampleData, handlers.connectShopify);
router.get("/callback", handlers.shopifyCallback);
router.post("/sync", protectMerchant, refuseWhileSampleData, handlers.syncShopifyData);
router.post("/import", protectMerchant, refuseWhileSampleData, handleUpload, handlers.importShopifyExport);
router.post("/disconnect", protectMerchant, handlers.disconnectShopify);

// Driver and upstream errors can include credentials and customer values.
router.use((error, req, res, next) => {
  const operational = error.isOperational === true;
  res.status(operational ? error.statusCode : 503).json({
    message: operational ? error.message : req.path === "/sync"
      ? "Shopify sync could not finish. Some records may already be saved; retry safely."
      : req.path === "/import" ? "The Shopify import couldn't finish. Some orders may already be saved; run it again safely."
      : "Shopify could not complete the operation. Retry shortly.",
    ...(error.syncSummary ? { summary: error.syncSummary, complete: false } : {})
  });
});

module.exports = router;
