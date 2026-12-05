// Application entry point connecting IndexedDB storage, settings, sync engine/scheduler, and UI.

import { formatLocalDate } from "./domain/recurrence.js";
import { createIndexedDbAdapter } from "./storage/db.js";
import { createBlobUrlManager } from "./storage/imagePipeline.js";
import { getPatExpiryNotice, loadGitHubSettings } from "./storage/settings.js";
import { createTodoStore } from "./storage/todoStore.js";
import { createSyncEngine } from "./sync/syncEngine.js";
import { createSyncScheduler } from "./sync/syncScheduler.js";
import { initFallbackModal } from "./ui/fallbackModal.js";
import { initGroupSidebar } from "./ui/groupSidebar.js";
import { initQrHandoverModal } from "./ui/qrHandoverModal.js";
import { initSettingsModal } from "./ui/settingsModal.js";
import { initTaskList } from "./ui/taskList.js";

export const APP_VERSION = "1.3.3";

/**
 * Control full-screen mobile view switching between the group list and active task list.
 * @param {Document} doc
 * @returns {{ showGroupsView: () => void, showTasksView: () => void }}
 */
export function initMobileNavigation(doc) {
  const appShell = doc.getElementById("app-shell");
  const backBtn = doc.getElementById("menu-toggle-btn");

  if (!appShell || !backBtn) {
    return {
      showGroupsView() {},
      showTasksView() {},
    };
  }

  const showGroupsView = () => {
    appShell.classList.add("mobile-view-groups");
    appShell.classList.remove("mobile-view-tasks");
  };

  const showTasksView = () => {
    appShell.classList.add("mobile-view-tasks");
    appShell.classList.remove("mobile-view-groups");
  };

  backBtn.addEventListener("click", showGroupsView);

  return {
    showGroupsView,
    showTasksView,
  };
}

/**
 * Display a temporary toast notification with an optional action button (e.g. Undo).
 * @param {Document} doc
 * @param {string} message
 * @param {{ isError?: boolean, durationMs?: number, actionLabel?: string, onAction?: () => void }} [options={}]
 */
export function showToast(doc, message, options = {}) {
  const regionEl = doc.getElementById("toast-region");
  if (!regionEl) {
    return;
  }
  const itemEl = doc.createElement("div");
  itemEl.className = options.isError ? "toast-item is-error" : "toast-item";

  const textEl = doc.createElement("span");
  textEl.textContent = message;
  itemEl.appendChild(textEl);

  const durationMs = options.durationMs ?? 4000;
  let dismissed = false;
  const dismiss = () => {
    if (dismissed) {
      return;
    }
    dismissed = true;
    itemEl.remove();
  };

  const timerId = setTimeout(dismiss, durationMs);

  if (options.actionLabel && options.onAction) {
    const actionBtn = doc.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "toast-action-btn";
    actionBtn.textContent = options.actionLabel;
    actionBtn.addEventListener("click", () => {
      clearTimeout(timerId);
      dismiss();
      options.onAction();
    });
    itemEl.appendChild(actionBtn);
  }

  regionEl.appendChild(itemEl);
}

/**
 * Manage multiple categorized alert banners without clobbering unrelated notices.
 * @param {Document} doc
 */
function createBannerManager(doc) {
  const regionEl = doc.getElementById("alert-banner-region");
  /** @type {Map<string, { level: "warning" | "error", text: string, actionLabel?: string, onAction?: () => void }>} */
  const banners = new Map();

  function render() {
    if (!regionEl) {
      return;
    }
    if (banners.size === 0) {
      regionEl.hidden = true;
      regionEl.replaceChildren();
      return;
    }

    const fragment = doc.createDocumentFragment();
    for (const banner of banners.values()) {
      const rowEl = doc.createElement("div");
      rowEl.className = banner.level === "error" ? "banner-item is-error" : "banner-item";

      const textEl = doc.createElement("span");
      textEl.className = "banner-text";
      textEl.textContent = banner.text;
      rowEl.appendChild(textEl);

      if (banner.actionLabel && banner.onAction) {
        const actionBtn = doc.createElement("button");
        actionBtn.type = "button";
        actionBtn.className = "banner-action-btn";
        actionBtn.textContent = banner.actionLabel;
        actionBtn.addEventListener("click", () => banner.onAction());
        rowEl.appendChild(actionBtn);
      }

      fragment.appendChild(rowEl);
    }
    regionEl.replaceChildren(fragment);
    regionEl.hidden = false;
  }

  return {
    /**
     * @param {string} key
     * @param {{ level: "warning" | "error", text: string, actionLabel?: string, onAction?: () => void } | null} banner
     */
    set(key, banner) {
      if (!banner) {
        banners.delete(key);
      } else {
        banners.set(key, banner);
      }
      render();
    },
  };
}

/**
 * Format an ISO timestamp in local readable form for status badge feedback.
 * @param {string | null} isoStr
 * @returns {string}
 */
function formatSyncTime(isoStr) {
  if (!isoStr) {
    return "未同期";
  }
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) {
    return isoStr;
  }
  return date.toLocaleString("ja-JP");
}

/**
 * Update the 5-state sync status badge and manual reload button visuals.
 * @param {Document} doc
 * @param {ReturnType<ReturnType<typeof createSyncEngine>["getStatus"]>} status
 */
function updateSyncHeaderControls(doc, status) {
  const badgeEl = doc.getElementById("sync-status-badge");
  const reloadBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("sync-reload-btn")
  );

  if (badgeEl) {
    badgeEl.textContent = status.label;
    badgeEl.className = `status-badge status-${status.state}`;
  }

  if (reloadBtnEl) {
    reloadBtnEl.disabled = !status.isConfigured || status.isSyncing;
    reloadBtnEl.classList.toggle("is-spinning", status.isSyncing);
  }
}

/**
 * Register the relative Service Worker and listen for waiting updates when running in a secure context.
 * @param {Navigator} nav
 * @param {{ onUpdateAvailable?: (applyUpdate: () => void) => void }} [options={}]
 */
export async function registerServiceWorker(nav, options = {}) {
  if (!nav || !("serviceWorker" in nav)) {
    return null;
  }
  try {
    let updateRequested = false;
    nav.serviceWorker.addEventListener("controllerchange", () => {
      if (updateRequested && typeof window !== "undefined") {
        window.location.reload();
      }
    });

    const registration = await nav.serviceWorker.register("./sw.js", { scope: "./" });

    const notifyWaiting = (waitingWorker) => {
      if (!waitingWorker || !nav.serviceWorker.controller) {
        return;
      }
      options.onUpdateAvailable?.(() => {
        updateRequested = true;
        waitingWorker.postMessage({ type: "SKIP_WAITING" });
      });
    };

    if (registration.waiting) {
      notifyWaiting(registration.waiting);
    }

    registration.addEventListener("updatefound", () => {
      const installing = registration.installing;
      if (!installing) {
        return;
      }
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && nav.serviceWorker.controller) {
          notifyWaiting(registration.waiting ?? installing);
        }
      });
    });

    return registration;
  } catch (error) {
    // Keep startup resilient when served from unsupported contexts (e.g. file://).
    console.warn("Service Worker registration skipped:", error);
    return null;
  }
}

/**
 * Initialize the application in a browser environment.
 */
export async function bootApp() {
  if (typeof document === "undefined") {
    return;
  }

  const mobileNav = initMobileNavigation(document);
  const bannerManager = createBannerManager(document);
  const handleError = (error) => {
    console.error("Application error:", error);
    const message = error instanceof Error ? error.message : String(error);
    showToast(document, message, { isError: true });
  };

  try {
    const storageAdapter = await createIndexedDbAdapter();
    const store = createTodoStore(storageAdapter);
    const blobUrlManager = createBlobUrlManager();

    let settingsModal = { open() {}, applyImportedSettings() {} };
    let fallbackModal = {
      open() {},
      close() {},
      updateView() {},
    };

    const jumpToFirstConflictGroup = async () => {
      const state = store.getState();
      const firstConflictId = state.conflictGroupIds?.[0];
      if (!firstConflictId) {
        return;
      }
      await store.selectGroup(firstConflictId);
      mobileNav.showTasksView();
      const targetGroup = store.getState().groups.find((g) => g.id === firstConflictId);
      showToast(
        document,
        `コンフリクト発生中のグループ「${targetGroup?.name ?? firstConflictId}」を表示しました`,
        { isError: true, durationMs: 4000 },
      );
    };

    const syncEngine = createSyncEngine({
      storage: storageAdapter,
      store,
      getSettings: () => loadGitHubSettings(),
      onGroupsRenumbered: (renumbered) => {
        const summary = renumbered.map((item) => `${item.oldId} → ${item.newId}`).join(", ");
        showToast(document, `新規グループの ID 衝突を自動再採番しました（${summary}）`, {
          durationMs: 5000,
        });
      },
      onStatusChange: (status) => {
        updateSyncHeaderControls(document, status);
        fallbackModal.updateView({ storeState: store.getState(), syncStatus: status });

        if (status.lastError?.kind === "unauthorized") {
          bannerManager.set("sync-error", {
            level: "error",
            text: `🔴 ${status.lastError.message}`,
            actionLabel: "設定を開く",
            onAction: () => settingsModal.open(),
          });
        } else if (status.lastError?.kind === "groups_json_invalid") {
          bannerManager.set("sync-error", {
            level: "error",
            text: `🔴 ${status.lastError.message}`,
            actionLabel: "詳細・修復を開く",
            onAction: () => fallbackModal.open(syncEngine.getStatus(), store.getState()),
          });
        } else {
          bannerManager.set("sync-error", null);
        }

        if (status.hasConflict) {
          bannerManager.set("conflict-notice", {
            level: "error",
            text: "⚠️ コンフリクトが発生したグループがあります。重複を整理して「解決済み」を押してください。",
            actionLabel: "競合グループを開く",
            onAction: () => {
              void jumpToFirstConflictGroup().catch(handleError);
            },
          });
        } else {
          bannerManager.set("conflict-notice", null);
        }
      },
    });

    fallbackModal = initFallbackModal({
      doc: document,
      getSettings: () => loadGitHubSettings(),
      onResync: () => syncEngine.syncNow("manual"),
      onOpenSettings: () => settingsModal.open(),
      showToast: (message, options) => showToast(document, message, options),
    });

    const syncScheduler = createSyncScheduler({ syncEngine });
    store.setLocalMutationHook(() => {
      syncScheduler.scheduleDebouncedPush();
    });

    const refreshPatExpiryBanner = (settings) => {
      const notice = getPatExpiryNotice(settings.patExpiresAt, formatLocalDate());
      if (notice) {
        bannerManager.set("pat-expiry", {
          level: notice.level,
          text: `⚠️ ${notice.message}`,
        });
      } else {
        bannerManager.set("pat-expiry", null);
      }
    };

    const groupSidebar = initGroupSidebar({
      doc: document,
      store,
      onGroupSelected: () => mobileNav.showTasksView(),
      onError: handleError,
    });
    const taskList = initTaskList({
      doc: document,
      store,
      blobUrlManager,
      fetchRemoteAsset: (filename) => syncEngine.fetchRemoteAsset(filename),
      onParseWarningsChange: (warningText) => {
        bannerManager.set(
          "markdown-warnings",
          warningText ? { level: "warning", text: warningText } : null,
        );
      },
      onUserTyping: () => {
        syncScheduler.delayPendingPush();
      },
      showToast: (message, options) => showToast(document, message, options),
      onError: handleError,
    });

    const qrHandoverModal = initQrHandoverModal({
      doc: document,
      onImportSettings: (importedSettings) => {
        settingsModal.applyImportedSettings(importedSettings);
      },
      showToast: (message, options) => showToast(document, message, options),
    });

    settingsModal = initSettingsModal({
      doc: document,
      store,
      onSettingsChange: (settings) => {
        refreshPatExpiryBanner(settings);
        syncEngine.notifyStatusChanged();
      },
      onConnectionReady: () => {
        void syncEngine.clearError().then(() => syncEngine.syncNow("manual"));
      },
      onAuthError: (message) => {
        bannerManager.set("sync-error", message ? { level: "error", text: `🔴 ${message}` } : null);
        syncEngine.notifyStatusChanged();
      },
      onOpenQrExport: (rawSettings) => qrHandoverModal.openExport(rawSettings),
      onOpenQrImport: () => qrHandoverModal.openImport(),
      showToast: (message, options) => showToast(document, message, options),
    });

    const reloadBtnEl = document.getElementById("sync-reload-btn");
    if (reloadBtnEl) {
      reloadBtnEl.addEventListener("click", () => {
        void syncEngine.syncNow("manual");
      });
    }

    const statusBadgeEl = document.getElementById("sync-status-badge");
    if (statusBadgeEl) {
      statusBadgeEl.addEventListener("click", () => {
        const status = syncEngine.getStatus();
        if (!status.isConfigured) {
          settingsModal.open();
          return;
        }
        if (status.state === "attention") {
          if (status.lastError?.kind === "groups_json_invalid") {
            fallbackModal.open(status, store.getState());
          } else if (
            status.lastError?.kind === "unauthorized" ||
            status.lastError?.kind === "uninitialized"
          ) {
            settingsModal.open();
          } else if (status.lastError) {
            showToast(document, status.lastError.message, { isError: true, durationMs: 5000 });
          } else if (status.hasConflict) {
            void jumpToFirstConflictGroup().catch(handleError);
          }
          return;
        }
        if (status.state === "dirty") {
          void syncEngine.syncNow("manual");
          return;
        }
        if (status.state === "synced") {
          showToast(document, `最終同期: ${formatSyncTime(status.lastSyncedAt)}`, {
            durationMs: 3000,
          });
          return;
        }
        if (status.state === "offline") {
          showToast(document, "現在オフラインです。オンライン復帰時に自動同期されます。", {
            durationMs: 3500,
          });
        }
      });
    }

    refreshPatExpiryBanner(loadGitHubSettings());

    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", () => {
        qrHandoverModal.stopCamera();
        syncScheduler.stop();
        blobUrlManager.revokeAll();
      });
    }

    store.subscribe((state) => {
      groupSidebar.render(state);
      taskList.render(state);
      syncEngine.notifyStatusChanged();
    });

    // Render immediately from IndexedDB, then start background synchronization (spec 6.4).
    await store.init();
    await syncEngine.init();
    syncScheduler.start();
    void syncEngine.syncNow("startup");
  } catch (error) {
    handleError(error);
  }

  if (typeof window !== "undefined" && typeof navigator !== "undefined") {
    window.addEventListener("load", () => {
      void registerServiceWorker(navigator, {
        onUpdateAvailable: (applyUpdate) => {
          bannerManager.set("sw-update", {
            level: "warning",
            text: "🔄 アプリの新しいバージョンが利用可能です。",
            actionLabel: "更新する",
            onAction: applyUpdate,
          });
        },
      });
    });
  }
}

void bootApp();
