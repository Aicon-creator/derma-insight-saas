const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createShutdown } = require("../utils/gracefulShutdown");

const quietLog = () => { const lines = []; return { lines, log: m => lines.push(m), warn: m => lines.push(m) }; };

test("shutdown stops the server, then waits for queued emails, then closes the database", async () => {
  const order = [];
  let finishEmail;
  const emailSent = new Promise(resolve => { finishEmail = resolve; });
  const shutdown = createShutdown({
    server: { close(callback) { order.push("server closed"); setImmediate(callback); } },
    waitForJobs: async () => { order.push("waiting for emails"); await emailSent; order.push("emails sent"); },
    closeDatabase: async () => { order.push("database closed"); },
    log: quietLog(),
  });
  const done = shutdown("SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(order, ["server closed", "waiting for emails"], "the database stays open while an email is pending");
  finishEmail();
  assert.equal(await done, "drained");
  assert.deepEqual(order, ["server closed", "waiting for emails", "emails sent", "database closed"]);
});

test("shutdown gives up waiting after the timeout and still closes the database", async () => {
  const log = quietLog();
  let databaseClosed = false;
  const shutdown = createShutdown({
    server: { close(callback) { callback(); } },
    // A slow email: a real timer that outlasts the shutdown timeout. (A promise
    // that never settles would leave Node 22's test runner with an empty event
    // loop, and it cancels the test.)
    waitForJobs: () => new Promise(resolve => setTimeout(resolve, 300)),
    closeDatabase: async () => { databaseClosed = true; },
    timeoutMs: 20,
    log,
  });
  assert.equal(await shutdown("SIGTERM"), "timeout");
  assert.ok(databaseClosed);
  assert.ok(log.lines.includes("SHUTDOWN_TIMEOUT_PENDING_WORK_DROPPED"));
});

test("a second signal does not start a second shutdown", async () => {
  let closes = 0;
  const shutdown = createShutdown({
    server: { close(callback) { closes += 1; callback(); } },
    waitForJobs: async () => {},
    closeDatabase: async () => {},
    log: quietLog(),
  });
  const first = shutdown("SIGTERM");
  assert.equal(shutdown("SIGINT"), first);
  await first;
  assert.equal(closes, 1);
});
