// LocalStorage persistence and validation for GitHub repository settings and PAT expiry.

import { isValidDateString, parseDateParts } from "../domain/recurrence.js";

export const SETTINGS_STORAGE_KEY = "wpa-todo-app:github-settings";
const MS_PER_DAY = 86_400_000;
const PAT_WARNING_DAYS = 7;
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9._-]+$/;
const ASCII_VISIBLE_PATTERN = /^[\x21-\x7e]+$/;
const CONTROL_OR_SPACE_PATTERN = /[\s\x00-\x1f\x7f]/;

/**
 * Return the default empty GitHub settings structure.
 * @returns {{ owner: string, repo: string, branch: string, pat: string, patExpiresAt: string }}
 */
export function createEmptyGitHubSettings() {
  return {
    owner: "",
    repo: "",
    branch: "main",
    pat: "",
    patExpiresAt: "",
  };
}

/**
 * Resolve default browser localStorage when available.
 * @returns {Storage | null}
 */
function resolveStorage(storage) {
  if (storage !== undefined) {
    return storage;
  }
  return typeof localStorage !== "undefined" ? localStorage : null;
}

/**
 * Normalize a raw settings object into clean trimmed strings.
 * @param {unknown} raw
 * @returns {{ owner: string, repo: string, branch: string, pat: string, patExpiresAt: string }}
 */
export function normalizeGitHubSettings(raw) {
  if (!raw || typeof raw !== "object") {
    return createEmptyGitHubSettings();
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  return {
    owner: typeof obj.owner === "string" ? obj.owner.trim() : "",
    repo: typeof obj.repo === "string" ? obj.repo.trim() : "",
    branch: typeof obj.branch === "string" && obj.branch.trim() ? obj.branch.trim() : "main",
    pat: typeof obj.pat === "string" ? obj.pat.trim() : "",
    patExpiresAt: typeof obj.patExpiresAt === "string" ? obj.patExpiresAt.trim() : "",
  };
}

/**
 * Load saved GitHub settings from localStorage (returns empty defaults on missing or invalid JSON).
 * @param {Storage | null} [storage]
 */
export function loadGitHubSettings(storage) {
  const target = resolveStorage(storage);
  if (!target) {
    return createEmptyGitHubSettings();
  }
  try {
    const raw = target.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return createEmptyGitHubSettings();
    }
    return normalizeGitHubSettings(JSON.parse(raw));
  } catch {
    return createEmptyGitHubSettings();
  }
}

/**
 * Save normalized GitHub settings to localStorage.
 * @param {{ owner: string, repo: string, branch: string, pat: string, patExpiresAt?: string }} settings
 * @param {Storage | null} [storage]
 */
export function saveGitHubSettings(settings, storage) {
  const target = resolveStorage(storage);
  const normalized = normalizeGitHubSettings(settings);
  if (target) {
    target.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  }
  return normalized;
}

/**
 * Remove saved GitHub settings from localStorage.
 * @param {Storage | null} [storage]
 */
export function clearGitHubSettings(storage) {
  const target = resolveStorage(storage);
  if (target) {
    target.removeItem(SETTINGS_STORAGE_KEY);
  }
}

/**
 * Check whether the minimal fields required to call GitHub API are present.
 * @param {{ owner: string, repo: string, branch: string, pat: string }} settings
 * @returns {boolean}
 */
export function isGitHubConfigured(settings) {
  return Boolean(
    settings &&
      settings.owner &&
      settings.repo &&
      settings.branch &&
      settings.pat,
  );
}

/**
 * Validate user-entered GitHub settings before saving or connecting.
 * @param {{ owner: string, repo: string, branch: string, pat: string, patExpiresAt?: string }} rawSettings
 * @returns {{ ok: true, settings: ReturnType<typeof normalizeGitHubSettings> } | { ok: false, message: string }}
 */
export function validateGitHubSettings(rawSettings) {
  const settings = normalizeGitHubSettings(rawSettings);

  if (!settings.owner) {
    return { ok: false, message: "Owner（GitHub ユーザー名または組織名）を入力してください。" };
  }
  if (settings.owner.length > 39 || !GITHUB_OWNER_PATTERN.test(settings.owner)) {
    return {
      ok: false,
      message: "Owner は半角英数字とハイフン（先頭・末尾不可、39文字以内）で入力してください。",
    };
  }

  if (!settings.repo) {
    return { ok: false, message: "リポジトリ名を入力してください。" };
  }
  if (
    settings.repo.length > 100 ||
    settings.repo === "." ||
    settings.repo === ".." ||
    !GITHUB_REPO_PATTERN.test(settings.repo)
  ) {
    return {
      ok: false,
      message: "リポジトリ名は半角英数字と . _ - のみで入力してください（URL全体ではなくリポジトリ名のみ）。",
    };
  }

  if (
    !settings.branch ||
    CONTROL_OR_SPACE_PATTERN.test(settings.branch) ||
    settings.branch.includes("..")
  ) {
    return { ok: false, message: "ブランチ名を正しく入力してください（例: main）。" };
  }

  if (!settings.pat) {
    return { ok: false, message: "Fine-grained PAT を入力してください。" };
  }
  if (!ASCII_VISIBLE_PATTERN.test(settings.pat)) {
    return {
      ok: false,
      message: "PAT に空白・改行・全角文字は含められません。コピー内容を確認してください。",
    };
  }

  if (settings.patExpiresAt && !isValidDateString(settings.patExpiresAt)) {
    return { ok: false, message: "PAT 有効期限日は YYYY-MM-DD 形式で入力してください。" };
  }

  return { ok: true, settings };
}

/**
 * Compute the PAT expiration notice banner (7-day advance warning or expired error per spec 6.2).
 * @param {string | null | undefined} patExpiresAt - YYYY-MM-DD
 * @param {string} todayDate - YYYY-MM-DD
 * @returns {{ level: "warning" | "error", daysRemaining: number, message: string } | null}
 */
export function getPatExpiryNotice(patExpiresAt, todayDate) {
  if (!patExpiresAt || !isValidDateString(patExpiresAt) || !isValidDateString(todayDate)) {
    return null;
  }

  const expiryParts = parseDateParts(patExpiresAt);
  const todayParts = parseDateParts(todayDate);
  if (!expiryParts || !todayParts) {
    return null;
  }

  const expiryUtc = Date.UTC(expiryParts.year, expiryParts.month - 1, expiryParts.day);
  const todayUtc = Date.UTC(todayParts.year, todayParts.month - 1, todayParts.day);
  const daysRemaining = Math.round((expiryUtc - todayUtc) / MS_PER_DAY);

  if (daysRemaining <= 0) {
    return {
      level: "error",
      daysRemaining,
      message:
        "PAT の有効期限が切れています（または本日までです）。PC で再発行し、設定画面から更新してください。",
    };
  }

  if (daysRemaining <= PAT_WARNING_DAYS) {
    return {
      level: "warning",
      daysRemaining,
      message: `PAT の有効期限が近づいています（残り ${daysRemaining} 日）。期限前に更新してください。`,
    };
  }

  return null;
}
