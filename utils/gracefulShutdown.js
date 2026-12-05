// Orderly shutdown for platform restarts (Render sends SIGTERM on deploy and
// waits up to 30 seconds by default before killing the process).
//
// 1. Stop accepting connections and let in-flight requests finish.
// 2. Wait for queued background work, such as password-reset emails.
// 3. Close the database connection.
//
// If steps 1 and 2 take longer than timeoutMs, carry on and log it, so the
// process still exits before the platform kills it.
function createShutdown({ server, waitForJobs, closeDatabase, timeoutMs = 25000, log = console }) {
  let started = null;
  return function shutdown(signal) {
    if (started) return started;
    started = (async () => {
      log.log(`${signal} received: finishing in-flight requests and emails before exit`);
      const drain = (async () => {
        await new Promise(resolve => server.close(() => resolve()));
        await waitForJobs();
        return "drained";
      })();
      let timer;
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
        timer.unref?.();
      });
      const outcome = await Promise.race([drain, timeout]);
      clearTimeout(timer);
      if (outcome === "timeout") log.warn("SHUTDOWN_TIMEOUT_PENDING_WORK_DROPPED");
      try {
        await closeDatabase();
      } catch {
        log.warn("SHUTDOWN_DATABASE_CLOSE_FAILED");
      }
      return outcome;
    })();
    return started;
  };
}

module.exports = { createShutdown };
