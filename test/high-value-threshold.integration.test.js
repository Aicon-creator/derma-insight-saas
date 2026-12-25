const assert = require("node:assert/strict");
const { test } = require("node:test");
const mongoose = require("mongoose");
const Customer = require("../models/Customer");
const Event = require("../models/Event");
const { getCustomerSegments } = require("../controllers/segmentController");
const configuredUri = process.env.DI_TEST_MONGO_URI;

// Order uploads store line total / quantity as the unit price, so a £100.00
// customer can add up to 99.99999999999999 in the database.
test("a customer who spent exactly the threshold is high value, and a penny less is not", { skip: !configuredUri, timeout: 60000 }, async () => {
  assert.match(configuredUri, /^mongodb:\/\/127\.0\.0\.1:\d+\/derma_insight_shopify_test_[a-z0-9_]+(?:\?|$)/);
  const target = new URL(configuredUri); target.pathname += "_high_value";
  try {
    await mongoose.connect(target.href, { autoIndex: false, autoCreate: false, serverSelectionTimeoutMS: 10000 });
    const merchantId = new mongoose.Types.ObjectId();
    const ids = { exact: new mongoose.Types.ObjectId(), under: new mongoose.Types.ObjectId() };
    await Customer.collection.insertMany(Object.entries(ids).map(([name, _id]) => (
      { _id, merchantId, firstName: name, lastName: "Buyer", email: `${name}@example.com` })));
    const purchases = (customerId, lines) => lines.map(([total, quantity]) => (
      { merchantId, customerId, type: "purchase", price: total / quantity, quantity, occurredAt: new Date(Date.now() - 86400000) }));
    await Event.collection.insertMany([
      ...purchases(ids.exact, [[1.94, 2], [36.66, 3], [61.4, 3]]),
      ...purchases(ids.under, [[1.94, 2], [36.66, 3], [61.39, 3]])
    ]);
    const [stored] = await Event.aggregate([{ $match: { customerId: ids.exact } },
      { $group: { _id: null, total: { $sum: { $multiply: ["$price", "$quantity"] } } } }]);
    assert.ok(stored.total < 100, "The fixture must reproduce the shortfall this test guards against");

    const response = { status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    await getCustomerSegments({ merchant: { _id: merchantId }, query: { highValue: "100" } }, response);
    assert.equal(response.statusCode, undefined, JSON.stringify(response.body));
    assert.deepEqual(response.body.highValueCustomers.map(customer => [customer.firstName, customer.totalSpent]), [["exact", 100]]);
    assert.equal(response.body.summary.highValueCustomers, 1);
    assert.equal(response.body.activeCustomers.find(customer => customer.firstName === "under").totalSpent, 99.99);
  } finally {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
