const express = require("express");
const router = express.Router();

const merchantAuthMiddleware = require("../middleware/merchantAuthMiddleware");

const protectMerchant =
  merchantAuthMiddleware.protectMerchant ||
  merchantAuthMiddleware.protect ||
  merchantAuthMiddleware;

const { getIndustryNews } = require("../controllers/newsController");

router.get("/", protectMerchant, getIndustryNews);

module.exports = router;
