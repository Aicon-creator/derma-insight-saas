// routes/tiktokRoutes.js
const express = require("express");
const multer = require("multer");
const router = express.Router();
const protectMerchant = require("../middleware/merchantAuthMiddleware");
const AppError = require("../utils/AppError");
const handlers = require("../controllers/tiktokController");
const { refuseWhileSampleData } = require("../controllers/sampleDataController");
const { getTikTokConfig, TEMPORARY_MESSAGE } = require("../services/tiktokShopService");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    const csv = /\.csv$/i.test(file.originalname || "") || ["text/csv", "application/vnd.ms-excel"].includes(file.mimetype);
    cb(csv ? null : new AppError("Upload the CSV export from TikTok Shop Seller Center. Excel files aren't supported; choose CSV when exporting.", 400), csv);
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
  // Status, export import and disconnect stay available when the API is off.
  if (["/connect", "/callback", "/sync"].includes(req.path) && !getTikTokConfig().configured) {
    return res.status(503).json({ message: TEMPORARY_MESSAGE });
  }
  next();
});
router.get("/status", protectMerchant, handlers.getTikTokStatus);
router.get("/connect", protectMerchant, refuseWhileSampleData, handlers.connectTikTok);
router.get("/callback", handlers.tiktokCallback);
router.post("/sync", protectMerchant, refuseWhileSampleData, handlers.syncTikTokData);
router.post("/import", protectMerchant, refuseWhileSampleData, handleUpload, handlers.importTikTokExport);
router.post("/disconnect", protectMerchant, handlers.disconnectTikTok);

// Upstream and driver errors can contain tokens or buyer data: never echo them.
router.use((error, req, res, next) => {
  const operational = error.isOperational === true;
  res.status(operational ? error.statusCode : 503).json({
    message: operational ? error.message : ["/sync", "/import"].includes(req.path)
      ? "The TikTok Shop import couldn't finish. Some orders may already be saved; run it again safely."
      : "TikTok Shop couldn't complete that. Retry shortly.",
    ...(error.syncSummary ? { summary: handlers.safeSummary(error.syncSummary), complete: false } : {})
  });
});

module.exports = router;
