const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const read = (name) => fs.readFileSync(path.join(__dirname, "../public", name), "utf8");

test("pricing page states one flat price in pounds and links to sign-up", () => {
  const html = read("pricing.html");
  assert.match(html, /£29<\/span> <span class="pricing-period">a month/);
  assert.match(html, /No order limits, no credits, no annual contract/);
  assert.match(html, /href="\.\/signup\.html"/);
  assert.doesNotMatch(html, /\$\d/, "no dollar prices");
});

test("pricing page makes no clinical or efficacy claims", () => {
  const text = read("pricing.html").toLowerCase();
  for (const word of ["clinical", "diagnos", "treat", "cure", "medical", "dermatolog", "proven to"]) {
    assert.ok(!text.includes(word), word);
  }
});

test("sign-in and sign-up pages link to pricing", () => {
  for (const page of ["index.html", "signup.html"]) assert.match(read(page), /href="\.\/pricing\.html"/, page);
});
