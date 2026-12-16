const { parseArgs } = require("node:util");
const mongoose = require("mongoose");
const { connectionSettings } = require("./lib/database-access");

// Adds the four indexes TikTok Shop imports need to an EXISTING database.
// It creates the empty TikTokOrder collection if missing and builds indexes;
// it never reads, changes or deletes a document. Safe to run more than once.
const TARGETS = [
  ["customers", { merchantId: 1, tiktokBuyerKeys: 1 }, { unique: true, partialFilterExpression: { tiktokBuyerKeys: { $type: "string" } } }],
  ["products", { merchantId: 1, tiktokProductId: 1 }, { unique: true, partialFilterExpression: { tiktokProductId: { $type: "string" } } }],
  ["tiktokorders", { merchantId: 1, tiktokOrderId: 1 }, { unique: true }]
];

async function addTikTokIndexes(db) {
  const hello = await db.command({ hello: 1 });
  if (!hello.setName && hello.msg !== "isdbgrid") throw new Error("TRANSACTION_TARGET_REQUIRED");
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  const results = [];
  for (const [collection, key, options] of TARGETS) {
    if (!names.has(collection)) { await db.createCollection(collection); names.add(collection); }
    const name = await db.collection(collection).createIndex(key, options);
    results.push({ collection, index: name });
  }
  // Purchase lines already rely on the existing { merchantId, dedupeKey } index.
  const eventIndexes = names.has("events") ? await db.collection("events").indexes() : [];
  const dedupeReady = eventIndexes.some((index) => index.unique && JSON.stringify(index.key) === JSON.stringify({ merchantId: 1, dedupeKey: 1 }));
  return { status: dedupeReady ? "READY" : "EVENTS_INDEX_MISSING", documentsChanged: false, database: db.databaseName, indexes: results };
}

async function main() {
  let client;
  try {
    const { values } = parseArgs({ options: { database: { type: "string" }, "env-file": { type: "string" }, confirm: { type: "boolean" } } });
    if (!values.confirm) throw new Error("CONFIRM_REQUIRED");
    const settings = connectionSettings(values);
    client = new mongoose.mongo.MongoClient(settings.uri, { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 120000 });
    await client.connect();
    console.log(JSON.stringify(await addTikTokIndexes(client.db(settings.database)), null, 2));
  } catch (error) {
    const known = ["CONFIRM_REQUIRED", "TRANSACTION_TARGET_REQUIRED"];
    console.log(JSON.stringify({ status: "ERROR", code: known.includes(error.message) ? error.message : error.code || "INDEX_SETUP_FAILED",
      message: "No documents were changed. Check the database name and credentials, then run again with --confirm." }, null, 2));
    process.exitCode = 1;
  } finally { if (client) await client.close().catch(() => {}); }
}

if (require.main === module) main();
module.exports = { addTikTokIndexes, TARGETS };
