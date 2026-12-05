const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const publicDir = path.join(__dirname, "../public");

// Pages must not load scripts from other sites: a changed or compromised CDN
// file would run with access to the merchant's session token.
test("pages load scripts only from this app", () => {
  const pages = fs.readdirSync(publicDir).filter((name) => name.endsWith(".html"));
  assert.ok(pages.length > 0);
  for (const page of pages) {
    const html = fs.readFileSync(path.join(publicDir, page), "utf8");
    for (const [, src] of html.matchAll(/<script[^>]*\ssrc=["']([^"']+)["']/gi)) {
      assert.doesNotMatch(src, /^(?:[a-z]+:)?\/\//i, `${page} loads a third-party script: ${src}`);
    }
  }
});

test("vendored Chart.js is the unmodified 4.6.2 build", () => {
  const file = fs.readFileSync(path.join(publicDir, "js/vendor/chart-4.6.2.umd.min.js"));
  assert.equal(crypto.createHash("sha256").update(file).digest("hex"), "3f288f4f26882c26b58931fb586a9b4f30370b5de38d69dc005b0bd05b08e113");
});
