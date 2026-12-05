const express = require("express");
const router = express.Router();

const {
  registerMerchant,
  loginMerchant,
} = require("../controllers/merchantAuthController");
const { recoveryStatus, forgotPassword, resetPassword } = require("../controllers/passwordRecoveryController");
const authLimiter = require("../middleware/rateLimiter");
const { recoveryStatusLimiter, requestResetLimiter, completeResetLimiter } = require("../middleware/passwordRecoveryRateLimiter");

// The sign-in limit covers only sign-up and sign-in. Recovery has its own
// limits, so a merchant who has just reset a password can still sign in.
router.post("/register", authLimiter, registerMerchant);
router.post("/login", authLimiter, loginMerchant);
router.use(["/password-recovery", "/forgot-password", "/reset-password"], (req, res, next) => {
  res.set("Cache-Control", "no-store");
  res.set("Referrer-Policy", "no-referrer");
  next();
});
router.get("/password-recovery", recoveryStatusLimiter, recoveryStatus);
router.post("/forgot-password", requestResetLimiter, forgotPassword);
router.post("/reset-password", completeResetLimiter, resetPassword);

module.exports = router;
