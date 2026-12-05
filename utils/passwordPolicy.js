// One password rule for sign-up and password reset.
//
// bcrypt only reads the first 72 bytes of a password and silently ignores the
// rest, so longer passwords are refused rather than quietly shortened.
// Accented letters and emoji take more than one byte each.
const PASSWORD_RULE_MESSAGE = "Use a password of 8 to 72 characters. Accented letters and emoji count as more than one.";

function isAcceptablePassword(password) {
  return typeof password === "string" &&
    password.length >= 8 &&
    password.trim().length > 0 &&
    Buffer.byteLength(password, "utf8") <= 72;
}

module.exports = { isAcceptablePassword, PASSWORD_RULE_MESSAGE };
