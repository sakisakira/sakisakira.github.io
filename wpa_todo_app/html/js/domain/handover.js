// Pure domain logic for serializing and validating QR / JSON settings handover payloads (spec 6.2).

import { validateGitHubSettings } from "../storage/settings.js";

export const HANDOVER_SCHEMA_VERSION = 1;

/**
 * Validate GitHub settings and serialize them into a compact JSON string for QR encoding.
 * Omits empty optional fields (patExpiresAt) to keep the QR code low-density and easy to scan.
 * @param {{ owner: string, repo: string, branch: string, pat: string, patExpiresAt?: string }} rawSettings
 * @returns {{ ok: true, json: string, settings: ReturnType<import("../storage/settings.js").normalizeGitHubSettings> } | { ok: false, message: string }}
 */
export function serializeHandoverPayload(rawSettings) {
  const validation = validateGitHubSettings(rawSettings);
  if (!validation.ok) {
    return { ok: false, message: validation.message };
  }

  const { settings } = validation;
  /** @type {{ v: number, owner: string, repo: string, branch: string, pat: string, patExpiresAt?: string }} */
  const payload = {
    v: HANDOVER_SCHEMA_VERSION,
    owner: settings.owner,
    repo: settings.repo,
    branch: settings.branch,
    pat: settings.pat,
  };
  if (settings.patExpiresAt) {
    payload.patExpiresAt = settings.patExpiresAt;
  }

  return {
    ok: true,
    json: JSON.stringify(payload),
    settings,
  };
}

/**
 * Parse and validate a QR-scanned or manually pasted settings handover JSON string.
 * Accepts version 1 payloads as well as raw settings objects without a `v` field for manual paste convenience.
 * @param {string} rawText
 * @returns {{ ok: true, settings: ReturnType<import("../storage/settings.js").normalizeGitHubSettings> } | { ok: false, message: string }}
 */
export function parseHandoverPayload(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, message: "引き継ぎデータが空です。" };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText.trim());
  } catch {
    return {
      ok: false,
      message: "ToDo アプリ用の引き継ぎ JSON 形式ではありません。",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      message: "引き継ぎデータは JSON オブジェクト形式である必要があります。",
    };
  }

  if (parsed.v !== undefined && parsed.v !== HANDOVER_SCHEMA_VERSION) {
    return {
      ok: false,
      message: `未対応の引き継ぎフォーマットバージョンです (v=${String(parsed.v)})。`,
    };
  }

  const validation = validateGitHubSettings(parsed);
  if (!validation.ok) {
    return { ok: false, message: validation.message };
  }

  return {
    ok: true,
    settings: validation.settings,
  };
}
