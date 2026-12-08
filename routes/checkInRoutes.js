const express = require("express");
const rateLimit = require("express-rate-limit");
const router = express.Router();

const merchantAuthMiddleware = require("../middleware/merchantAuthMiddleware");
const protectMerchant =
  merchantAuthMiddleware.protectMerchant ||
  merchantAuthMiddleware.protect ||
  merchantAuthMiddleware;

const controller = require("../controllers/checkInController");

const isProduction = process.env.NODE_ENV === "production";
// Shoppers open these pages without signing in, so limit them separately.
const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isProduction ? 60 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many requests. Please try again later." }
});

router.get("/products", protectMerchant, controller.listProducts);
router.get("/products/:productId/links.csv", protectMerchant, controller.downloadLinks);
router.get("/form", publicLimiter, controller.getForm);
router.post("/", publicLimiter, controller.submit);
router.get("/badge/:productId", publicLimiter, controller.getBadge);

module.exports = router;
