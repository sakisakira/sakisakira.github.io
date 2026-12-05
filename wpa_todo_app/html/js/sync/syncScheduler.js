// Event-driven sync triggers (debounce, online, visibility cooldown) and battery-friendly polling (spec 6.4).

export const DEFAULT_DEBOUNCE_MS = 2500;
export const DEFAULT_VISIBILITY_COOLDOWN_MS = 30_000;
export const DEFAULT_POLL_INTERVAL_MS = 4 * 60 * 1000;

/**
 * Create the synchronization trigger & visibility-aware polling scheduler.
 * Timer and environment APIs are injectable for deterministic unit tests.
 * @param {{
 *   syncEngine: {
 *     syncNow: (reason: "manual" | "startup" | "visibility" | "online" | "local_edit" | "poll") => Promise<unknown>,
 *     getStatus: () => { lastSyncFinishedMs: number, isSyncing: boolean },
 *     notifyStatusChanged?: () => void
 *   },
 *   debounceMs?: number,
 *   visibilityCooldownMs?: number,
 *   pollIntervalMs?: number,
 *   nowMs?: () => number,
 *   setTimeoutFn?: typeof setTimeout,
 *   clearTimeoutFn?: typeof clearTimeout,
 *   setIntervalFn?: typeof setInterval,
 *   clearIntervalFn?: typeof clearInterval
 * }} options
 */
export function createSyncScheduler(options) {
  const {
    syncEngine,
    debounceMs = DEFAULT_DEBOUNCE_MS,
    visibilityCooldownMs = DEFAULT_VISIBILITY_COOLDOWN_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    nowMs = () => Date.now(),
    setTimeoutFn = globalThis.setTimeout.bind(globalThis),
    clearTimeoutFn = globalThis.clearTimeout.bind(globalThis),
    setIntervalFn = globalThis.setInterval.bind(globalThis),
    clearIntervalFn = globalThis.clearInterval.bind(globalThis),
  } = options;

  /** @type {ReturnType<typeof setTimeout> | null} */
  let debounceTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pollTimer = null;
  /** @type {Array<() => void>} */
  const cleanups = [];

  function stopPolling() {
    if (pollTimer !== null) {
      clearIntervalFn(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    if (pollTimer !== null) {
      return;
    }
    pollTimer = setIntervalFn(() => {
      void syncEngine.syncNow("poll");
    }, pollIntervalMs);
  }

  function scheduleDebouncedPush() {
    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
    }
    debounceTimer = setTimeoutFn(() => {
      debounceTimer = null;
      void syncEngine.syncNow("local_edit");
    }, debounceMs);
  }

  /**
   * Push back an already-pending debounced sync while the user is actively typing.
   * Does nothing if no debounced push is currently scheduled.
   */
  function delayPendingPush() {
    if (debounceTimer !== null) {
      scheduleDebouncedPush();
    }
  }

  /**
   * Handle visibility transitions: start/stop polling and trigger foreground sync with cooldown.
   * @param {"visible" | "hidden"} visibilityState
   */
  function handleVisibilityChange(visibilityState) {
    if (visibilityState !== "visible") {
      stopPolling();
      return;
    }

    startPolling();

    const status = syncEngine.getStatus();
    const elapsed = nowMs() - (status.lastSyncFinishedMs || 0);
    if (elapsed >= visibilityCooldownMs) {
      void syncEngine.syncNow("visibility");
    }
  }

  function handleOnline() {
    syncEngine.notifyStatusChanged?.();
    void syncEngine.syncNow("online");
  }

  function handleOffline() {
    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
      debounceTimer = null;
    }
    syncEngine.notifyStatusChanged?.();
  }

  /**
   * Attach browser lifecycle listeners (visibilitychange, online, offline) and start polling if visible.
   * @param {{ doc?: Document, win?: Window }} [env={}]
   */
  function start(env = {}) {
    const doc = env.doc ?? (typeof document !== "undefined" ? document : null);
    const win = env.win ?? (typeof window !== "undefined" ? window : null);

    if (doc) {
      const onVisibility = () => {
        handleVisibilityChange(doc.visibilityState === "visible" ? "visible" : "hidden");
      };
      doc.addEventListener("visibilitychange", onVisibility);
      cleanups.push(() => doc.removeEventListener("visibilitychange", onVisibility));

      if (doc.visibilityState === "visible") {
        startPolling();
      }
    }

    if (win) {
      win.addEventListener("online", handleOnline);
      win.addEventListener("offline", handleOffline);
      cleanups.push(() => {
        win.removeEventListener("online", handleOnline);
        win.removeEventListener("offline", handleOffline);
      });
    }
  }

  function stop() {
    stopPolling();
    if (debounceTimer !== null) {
      clearTimeoutFn(debounceTimer);
      debounceTimer = null;
    }
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn?.();
    }
  }

  return {
    start,
    stop,
    scheduleDebouncedPush,
    delayPendingPush,
    handleVisibilityChange,
    handleOnline,
    handleOffline,
    isPollingActive: () => pollTimer !== null,
  };
}
