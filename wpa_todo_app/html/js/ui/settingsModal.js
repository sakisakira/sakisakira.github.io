// Settings modal and uninitialized-repository confirmation dialog controller.

import {
  clearGitHubSettings,
  createEmptyGitHubSettings,
  loadGitHubSettings,
  saveGitHubSettings,
  validateGitHubSettings,
} from "../storage/settings.js";
import { initializeRemoteRepository, inspectRepositoryState } from "../sync/bootstrap.js";
import { createGitHubStorageClient, RemoteStorageError } from "../sync/githubClient.js";

/**
 * Initialize the GitHub settings dialog and repository bootstrap confirmation dialog.
 * @param {{
 *   doc: Document,
 *   store: ReturnType<import("../storage/todoStore.js").createTodoStore>,
 *   onSettingsChange?: (settings: ReturnType<typeof loadGitHubSettings>) => void,
 *   onConnectionReady?: () => void,
 *   onAuthError?: (message: string | null) => void,
 *   onOpenQrExport?: (rawSettings: ReturnType<typeof loadGitHubSettings>) => { ok: boolean, message?: string },
 *   onOpenQrImport?: () => void,
 *   showToast?: (message: string, options?: { isError?: boolean, durationMs?: number }) => void
 * }} params
 */
export function initSettingsModal({
  doc,
  store,
  onSettingsChange,
  onConnectionReady,
  onAuthError,
  onOpenQrExport,
  onOpenQrImport,
  showToast,
}) {
  const openBtnEl = /** @type {HTMLButtonElement | null} */ (doc.getElementById("settings-btn"));
  const dialogEl = /** @type {HTMLDialogElement | null} */ (doc.getElementById("settings-dialog"));
  const formEl = /** @type {HTMLFormElement | null} */ (doc.getElementById("settings-form"));
  const ownerInputEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("settings-owner"));
  const repoInputEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("settings-repo"));
  const branchInputEl = /** @type {HTMLInputElement | null} */ (
    doc.getElementById("settings-branch")
  );
  const patInputEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("settings-pat"));
  const patToggleBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("settings-pat-toggle")
  );
  const patExpiresInputEl = /** @type {HTMLInputElement | null} */ (
    doc.getElementById("settings-pat-expires")
  );
  const statusEl = doc.getElementById("settings-connection-status");
  const saveConnectBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("settings-save-connect")
  );
  const clearBtn = /** @type {HTMLButtonElement | null} */ (doc.getElementById("settings-clear"));
  const closeBtn = /** @type {HTMLButtonElement | null} */ (doc.getElementById("settings-close"));
  const qrExportBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("settings-qr-export-btn")
  );
  const qrImportBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("settings-qr-import-btn")
  );

  const bootstrapDialogEl = /** @type {HTMLDialogElement | null} */ (
    doc.getElementById("bootstrap-dialog")
  );
  const bootstrapMessageEl = doc.getElementById("bootstrap-dialog-message");
  const bootstrapCancelBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("bootstrap-cancel-btn")
  );
  const bootstrapConfirmBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("bootstrap-confirm-btn")
  );

  if (
    !openBtnEl ||
    !dialogEl ||
    !formEl ||
    !ownerInputEl ||
    !repoInputEl ||
    !branchInputEl ||
    !patInputEl ||
    !patExpiresInputEl
  ) {
    return { open() {}, applyImportedSettings() {} };
  }

  /** @type {ReturnType<typeof createGitHubStorageClient> | null} */
  let pendingBootstrapClient = null;
  let isBusy = false;

  function setStatus(message, kind = "info") {
    if (!statusEl) {
      return;
    }
    if (!message) {
      statusEl.hidden = true;
      statusEl.textContent = "";
      statusEl.className = "settings-status";
      return;
    }
    statusEl.hidden = false;
    statusEl.textContent = message;
    statusEl.className = `settings-status is-${kind}`;
  }

  function populateForm(settings) {
    ownerInputEl.value = settings.owner;
    repoInputEl.value = settings.repo;
    branchInputEl.value = settings.branch || "main";
    patInputEl.value = settings.pat;
    patInputEl.type = "password";
    if (patToggleBtn) {
      patToggleBtn.textContent = "表示";
    }
    patExpiresInputEl.value = settings.patExpiresAt;
  }

  function open() {
    populateForm(loadGitHubSettings());
    setStatus("");
    dialogEl.showModal();
    ownerInputEl.focus();
  }

  openBtnEl.disabled = false;
  openBtnEl.addEventListener("click", open);

  if (closeBtn) {
    closeBtn.addEventListener("click", () => dialogEl.close());
  }

  if (patToggleBtn) {
    patToggleBtn.addEventListener("click", () => {
      const reveal = patInputEl.type === "password";
      patInputEl.type = reveal ? "text" : "password";
      patToggleBtn.textContent = reveal ? "隠す" : "表示";
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      if (
        typeof window !== "undefined" &&
        !window.confirm("端末に保存されている GitHub 接続設定と PAT を削除しますか？")
      ) {
        return;
      }
      clearGitHubSettings();
      const empty = createEmptyGitHubSettings();
      populateForm(empty);
      setStatus("接続設定をクリアしました。", "info");
      onAuthError?.(null);
      onSettingsChange?.(empty);
    });
  }

  if (bootstrapCancelBtn && bootstrapDialogEl) {
    bootstrapCancelBtn.addEventListener("click", () => {
      pendingBootstrapClient = null;
      bootstrapDialogEl.close();
      setStatus("初期化をキャンセルしました。リポジトリ名をご確認のうえ再度お試しください。", "info");
    });
  }

  if (bootstrapConfirmBtn && bootstrapDialogEl) {
    bootstrapConfirmBtn.addEventListener("click", () => {
      if (!pendingBootstrapClient || isBusy) {
        return;
      }
      const client = pendingBootstrapClient;
      isBusy = true;
      bootstrapConfirmBtn.disabled = true;
      bootstrapConfirmBtn.textContent = "初期化中...";

      void (async () => {
        try {
          const result = await initializeRemoteRepository(client);
          await store.applyBootstrappedRepository(result);
          pendingBootstrapClient = null;
          bootstrapDialogEl.close();
          dialogEl.close();
          onAuthError?.(null);
          onConnectionReady?.();
          showToast?.(
            `リポジトリ ${client.config.owner}/${client.config.repo} を初期化しました`,
            { durationMs: 4000 },
          );
        } catch (error) {
          bootstrapDialogEl.close();
          if (error instanceof RemoteStorageError && error.code === "unauthorized") {
            onAuthError?.(error.message);
          }
          const msg = error instanceof Error ? error.message : String(error);
          setStatus(`初期化に失敗しました: ${msg}`, "error");
        } finally {
          isBusy = false;
          bootstrapConfirmBtn.disabled = false;
          bootstrapConfirmBtn.textContent = "初期化する";
        }
      })();
    });
  }

  if (qrExportBtn && onOpenQrExport) {
    qrExportBtn.addEventListener("click", () => {
      const result = onOpenQrExport({
        owner: ownerInputEl.value,
        repo: repoInputEl.value,
        branch: branchInputEl.value,
        pat: patInputEl.value,
        patExpiresAt: patExpiresInputEl.value,
      });
      if (result && !result.ok && result.message) {
        setStatus(result.message, "error");
      }
    });
  }

  if (qrImportBtn && onOpenQrImport) {
    qrImportBtn.addEventListener("click", () => {
      onOpenQrImport();
    });
  }

  /**
   * Persist validated settings and run repository inspection / sync startup.
   * @param {ReturnType<typeof loadGitHubSettings>} validatedSettings
   * @param {{ fromHandover?: boolean }} [options={}]
   */
  function saveAndConnect(validatedSettings, options = {}) {
    if (isBusy) {
      return;
    }

    const saved = saveGitHubSettings(validatedSettings);
    populateForm(saved);
    onSettingsChange?.(saved);

    const client = createGitHubStorageClient(saved);
    isBusy = true;
    if (saveConnectBtn) {
      saveConnectBtn.disabled = true;
      saveConnectBtn.textContent = "接続確認中...";
    }
    setStatus(
      options.fromHandover
        ? "引き継ぎ設定を保存しました。GitHub リポジトリへ接続確認しています..."
        : "GitHub リポジトリへ接続確認しています...",
      "info",
    );

    void (async () => {
      try {
        const inspection = await inspectRepositoryState(client);
        onAuthError?.(null);

        if (inspection.state === "initialized") {
          setStatus(
            `接続成功: ${saved.owner}/${saved.repo}（${saved.branch}）の ToDo データを確認しました。`,
            "success",
          );
          onConnectionReady?.();
          showToast?.(
            options.fromHandover
              ? "引き継ぎ設定を取り込み、同期を開始しました"
              : "GitHub 設定を保存し、同期を開始しました",
            { durationMs: 3500 },
          );
          return;
        }

        // Uninitialized repository detected -> prompt explicit confirmation before writing.
        pendingBootstrapClient = client;
        if (bootstrapMessageEl) {
          const reasonHint =
            inspection.reason === "empty_repository"
              ? "（空のリポジトリまたは対象ブランチ未作成）"
              : "（groups.json が存在しません）";
          bootstrapMessageEl.textContent = `指定されたリポジトリ ${saved.owner}/${saved.repo} に ToDo データ（groups.json）が見つかりません${reasonHint}。初期ファイル（tasks/0001_inbox.md と groups.json）を作成してセットアップしますか？`;
        }
        setStatus("未初期化リポジトリを検知しました。確認ダイアログで選択してください。", "info");
        bootstrapDialogEl?.showModal();
      } catch (error) {
        if (error instanceof RemoteStorageError && error.code === "unauthorized") {
          onAuthError?.(error.message);
        }
        const msg = error instanceof Error ? error.message : String(error);
        setStatus(`接続エラー（設定自体は保存済み）: ${msg}`, "error");
      } finally {
        isBusy = false;
        if (saveConnectBtn) {
          saveConnectBtn.disabled = false;
          saveConnectBtn.textContent = "保存して接続確認";
        }
      }
    })();
  }

  formEl.addEventListener("submit", (event) => {
    event.preventDefault();
    if (isBusy) {
      return;
    }

    const validation = validateGitHubSettings({
      owner: ownerInputEl.value,
      repo: repoInputEl.value,
      branch: branchInputEl.value,
      pat: patInputEl.value,
      patExpiresAt: patExpiresInputEl.value,
    });

    if (!validation.ok) {
      setStatus(validation.message, "error");
      return;
    }

    saveAndConnect(validation.settings);
  });

  return {
    open,
    /**
     * Save settings imported via QR scan or manual JSON paste and verify connection immediately.
     * @param {ReturnType<typeof loadGitHubSettings>} importedSettings
     */
    applyImportedSettings(importedSettings) {
      saveAndConnect(importedSettings, { fromHandover: true });
    },
  };
}
