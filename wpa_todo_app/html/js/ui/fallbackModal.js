// Fallback error details modal and cacheless initial-launch error guidance (spec 7.3).

import { parseTaskDocument } from "../domain/markdown.js";

/**
 * Build a direct GitHub web editor URL for groups.json on the configured repository/branch.
 * Encodes each path segment safely so branch names containing "/" remain valid.
 * @param {{ owner?: string, repo?: string, branch?: string } | null | undefined} settings
 * @returns {string | null}
 */
export function buildGitHubGroupsEditUrl(settings) {
  const owner = String(settings?.owner ?? "").trim();
  const repo = String(settings?.repo ?? "").trim();
  const branch = String(settings?.branch ?? "").trim();
  if (!owner || !repo || !branch) {
    return null;
  }

  const encodedBranch = branch
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");

  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/edit/${encodedBranch}/groups.json`;
}

/**
 * Determine whether the app is in an initial cacheless state (never synced yet and
 * containing no user-created local groups or tasks) per spec 7.3.
 * @param {{
 *   groups?: Array<{ sha: string | null, dirty?: boolean, isNew?: boolean, markdown: string }>,
 *   manifestMeta?: { sha: string | null },
 *   dirtyCount?: number
 * } | null | undefined} storeState
 * @param {{ lastSyncedAt?: string | null } | null | undefined} syncStatus
 * @returns {boolean}
 */
export function isCachelessInitialState(storeState, syncStatus) {
  if (!storeState || !syncStatus) {
    return false;
  }
  if (syncStatus.lastSyncedAt !== null && syncStatus.lastSyncedAt !== undefined) {
    return false;
  }
  if (storeState.manifestMeta && storeState.manifestMeta.sha !== null) {
    return false;
  }
  if ((storeState.dirtyCount ?? 0) > 0) {
    return false;
  }

  const groups = Array.isArray(storeState.groups) ? storeState.groups : [];
  for (const group of groups) {
    if (group.sha !== null || group.dirty || group.isNew) {
      return false;
    }
    const doc = parseTaskDocument(group.markdown);
    if (doc.sections.some((section) => section.tasks.length > 0)) {
      return false;
    }
  }

  return true;
}

/**
 * Format a human-readable summary label for a groups.json parse/schema error.
 * @param {{ kind?: string, message?: string, parseKind?: string, detail?: string } | null | undefined} errorInfo
 */
function formatErrorTexts(errorInfo) {
  const parseKind = errorInfo?.parseKind;
  const kindLabel =
    parseKind === "syntax"
      ? "JSON 構文エラー"
      : parseKind === "schema"
        ? "スキーマ構造エラー"
        : "形式エラー";

  const summary = `groups.json の形式が正しくありません（${kindLabel}）`;
  const detail = errorInfo?.detail || errorInfo?.message || "詳細メッセージはありません。";
  return { summary, detail };
}

/**
 * Initialize the groups.json fallback details modal and cacheless initial error panel.
 * @param {{
 *   doc: Document,
 *   getSettings: () => { owner: string, repo: string, branch: string, pat: string, patExpiresAt?: string },
 *   onResync: () => Promise<{ outcome?: string } | null | undefined>,
 *   onOpenSettings?: () => void,
 *   showToast?: (message: string, options?: { isError?: boolean, durationMs?: number }) => void
 * }} params
 */
export function initFallbackModal({ doc, getSettings, onResync, onOpenSettings, showToast }) {
  const dialogEl = /** @type {HTMLDialogElement | null} */ (
    doc.getElementById("groups-error-dialog")
  );
  const summaryEl = doc.getElementById("groups-error-summary");
  const detailEl = doc.getElementById("groups-error-detail");
  const cacheNoteEl = doc.getElementById("groups-error-cache-note");
  const editLinkEl = /** @type {HTMLAnchorElement | null} */ (
    doc.getElementById("groups-error-edit-link")
  );
  const resyncBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("groups-error-resync-btn")
  );
  const closeBtnEl = doc.getElementById("groups-error-close-btn");

  const initialPanelEl = doc.getElementById("initial-error-panel");
  const initialSummaryEl = doc.getElementById("initial-error-summary");
  const initialDetailEl = doc.getElementById("initial-error-detail");
  const initialEditLinkEl = /** @type {HTMLAnchorElement | null} */ (
    doc.getElementById("initial-error-edit-link")
  );
  const initialResyncBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("initial-error-resync-btn")
  );
  const initialSettingsBtnEl = doc.getElementById("initial-error-settings-btn");

  const addTaskFormEl = doc.getElementById("add-task-form");
  const taskListRegionEl = doc.getElementById("task-list-region");

  let resyncing = false;

  /**
   * Apply the direct GitHub edit URL to an anchor element safely.
   * @param {HTMLAnchorElement | null} linkEl
   * @param {string | null} url
   */
  function applyEditLink(linkEl, url) {
    if (!linkEl) {
      return;
    }
    if (url) {
      linkEl.href = url;
      linkEl.hidden = false;
    } else {
      linkEl.removeAttribute("href");
      linkEl.hidden = true;
    }
  }

  function setResyncButtonsBusy(busy) {
    resyncing = busy;
    for (const btn of [resyncBtnEl, initialResyncBtnEl]) {
      if (!btn) {
        continue;
      }
      btn.disabled = busy;
      btn.textContent = busy ? "再同期中..." : "修正したので再同期する";
    }
  }

  async function handleResyncClick() {
    if (resyncing) {
      return;
    }
    setResyncButtonsBusy(true);
    try {
      const result = await onResync();
      if (result?.outcome === "synced" || result?.outcome === "not_modified") {
        if (dialogEl?.open) {
          dialogEl.close();
        }
        showToast?.("groups.json の修復を確認し、同期を完了しました", { durationMs: 4000 });
      } else if (result?.outcome === "groups_json_invalid") {
        showToast?.("groups.json にまだエラーがあります。内容を確認して再度お試しください。", {
          isError: true,
          durationMs: 4500,
        });
      }
    } finally {
      setResyncButtonsBusy(false);
    }
  }

  if (closeBtnEl && dialogEl) {
    closeBtnEl.addEventListener("click", () => dialogEl.close());
  }

  if (resyncBtnEl) {
    resyncBtnEl.addEventListener("click", () => {
      void handleResyncClick();
    });
  }

  if (initialResyncBtnEl) {
    initialResyncBtnEl.addEventListener("click", () => {
      void handleResyncClick();
    });
  }

  if (initialSettingsBtnEl && onOpenSettings) {
    initialSettingsBtnEl.addEventListener("click", () => {
      onOpenSettings();
    });
  }

  /**
   * Populate modal and initial guidance panel contents from current sync & store snapshots.
   */
  function populateContents(syncStatus, storeState) {
    const errorInfo = syncStatus?.lastError;
    const { summary, detail } = formatErrorTexts(errorInfo);
    const editUrl = buildGitHubGroupsEditUrl(getSettings());
    const cacheless = isCachelessInitialState(storeState, syncStatus);

    if (summaryEl) {
      summaryEl.textContent = summary;
    }
    if (detailEl) {
      detailEl.textContent = detail;
    }
    if (cacheNoteEl) {
      cacheNoteEl.textContent = cacheless
        ? "初回データ取得前のため、GitHub 上で groups.json を修正してから「修正したので再同期する」を押してください。"
        : "端末内（IndexedDB）の直前の正常なキャッシュは保護されています。モーダルを閉じて通常どおり閲覧・ローカル編集を続けることもできます。";
    }
    applyEditLink(editLinkEl, editUrl);

    if (initialSummaryEl) {
      initialSummaryEl.textContent = summary;
    }
    if (initialDetailEl) {
      initialDetailEl.textContent = detail;
    }
    applyEditLink(initialEditLinkEl, editUrl);
  }

  return {
    /**
     * Open the groups.json error details and recovery modal.
     */
    open(syncStatus, storeState) {
      populateContents(syncStatus, storeState);
      if (dialogEl && !dialogEl.open) {
        dialogEl.showModal();
      }
    },

    close() {
      if (dialogEl?.open) {
        dialogEl.close();
      }
    },

    /**
     * Sync visibility of the initial cacheless guidance panel and live modal state.
     * @param {{ storeState: ReturnType<import("../storage/todoStore.js").createTodoStore>["getState"] extends () => infer R ? R : unknown, syncStatus: { lastSyncedAt: string | null, lastError: { kind: string, message: string, parseKind?: string, detail?: string } | null } }} params
     */
    updateView({ storeState, syncStatus }) {
      const isGroupsInvalid = syncStatus?.lastError?.kind === "groups_json_invalid";

      if (isGroupsInvalid) {
        populateContents(syncStatus, storeState);
      } else if (dialogEl?.open) {
        dialogEl.close();
      }

      const showInitialFallback =
        isGroupsInvalid && isCachelessInitialState(storeState, syncStatus);

      if (initialPanelEl) {
        initialPanelEl.hidden = !showInitialFallback;
      }
      if (addTaskFormEl) {
        addTaskFormEl.hidden = showInitialFallback;
      }
      if (taskListRegionEl) {
        taskListRegionEl.hidden = showInitialFallback;
      }
    },
  };
}
