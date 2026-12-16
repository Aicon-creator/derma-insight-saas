const express = require("express");
const router = express.Router();
const protectMerchant = require("../middleware/merchantAuthMiddleware");
const { getSampleDataStatus, loadSampleData, removeSampleData } = require("../controllers/sampleDataController");

// Available in production: the sample shop is fictional, clearly labelled and
// only added to an account with no data of its own.
router.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
router.get("/", protectMerchant, getSampleDataStatus);
router.post("/", protectMerchant, loadSampleData);
router.delete("/", protectMerchant, removeSampleData);

module.exports = router;
