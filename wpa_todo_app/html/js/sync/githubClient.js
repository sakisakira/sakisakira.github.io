// Loosely coupled remote storage client backed by GitHub REST API (Contents & Git Trees).

const GITHUB_API_BASE = "https://api.github.com";
const GITHUB_API_VERSION = "2022-11-28";
const BASE64_CHUNK_SIZE = 0x8000;

/**
 * Structured error thrown by remote storage operations.
 */
export class RemoteStorageError extends Error {
  /**
   * @param {string} message
   * @param {{ code: "unauthorized" | "not_found" | "conflict" | "empty_repo" | "network" | "api_error", status?: number, detail?: string }} info
   */
  constructor(message, info) {
    super(message);
    this.name = "RemoteStorageError";
    this.code = info.code;
    this.status = info.status ?? 0;
    this.detail = info.detail ?? "";
  }
}

/**
 * Encode a Uint8Array into a Base64 string without overflowing call stacks on large payloads.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBase64(bytes) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

/**
 * Decode a Base64 string (tolerating embedded newlines from GitHub API) into a Uint8Array.
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function base64ToBytes(base64) {
  const cleaned = String(base64 ?? "").replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Encode a UTF-8 string into Base64 safely (supporting multibyte characters and emoji).
 * @param {string} text
 * @returns {string}
 */
export function utf8ToBase64(text) {
  const encoder = new TextEncoder();
  return bytesToBase64(encoder.encode(text));
}

/**
 * Decode a Base64 string into a UTF-8 string.
 * @param {string} base64
 * @returns {string}
 */
export function base64ToUtf8(base64) {
  const decoder = new TextDecoder("utf-8");
  return decoder.decode(base64ToBytes(base64));
}

/**
 * Encode each slash-separated path segment while preserving directory slashes.
 * @param {string} repoPath
 * @returns {string}
 */
function encodeRepoPath(repoPath) {
  return String(repoPath)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/**
 * Extract an error message from a GitHub JSON response if available.
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readErrorMessage(response) {
  try {
    const body = await response.json();
    if (body && typeof body.message === "string") {
      return body.message;
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return response.statusText || `HTTP ${response.status}`;
}

/**
 * Map a non-2xx HTTP status into a structured RemoteStorageError.
 * @param {number} status
 * @param {string} detail
 */
function createHttpError(status, detail) {
  if (status === 401) {
    return new RemoteStorageError(
      "PAT の認証に失敗しました（期限切れまたは無効なトークン）。PC で更新して設定し直してください。",
      { code: "unauthorized", status, detail },
    );
  }
  if (status === 404) {
    return new RemoteStorageError(
      `対象のリポジトリまたはファイルが見つかりません（${detail}）。`,
      { code: "not_found", status, detail },
    );
  }
  if (status === 409) {
    const isEmpty = /empty/i.test(detail);
    return new RemoteStorageError(
      isEmpty ? "リポジトリが空です（コミット 0 件）。" : `競合が発生しました（${detail}）。`,
      { code: isEmpty ? "empty_repo" : "conflict", status, detail },
    );
  }
  return new RemoteStorageError(`GitHub API エラー (HTTP ${status}): ${detail}`, {
    code: "api_error",
    status,
    detail,
  });
}

/**
 * Create a GitHub REST API remote storage client for a single repository and branch.
 * @param {{ owner: string, repo: string, branch: string, pat: string }} config
 * @param {{ fetchFn?: typeof fetch, apiBase?: string }} [options={}]
 */
export function createGitHubStorageClient(config, options = {}) {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const apiBase = (options.apiBase ?? GITHUB_API_BASE).replace(/\/+$/, "");

  const owner = encodeURIComponent(config.owner);
  const repo = encodeURIComponent(config.repo);
  const branch = config.branch;
  const encodedBranch = encodeURIComponent(branch);

  /**
   * Perform an authenticated GitHub REST API request.
   * @param {string} endpoint
   * @param {{ method?: string, headers?: Record<string, string>, body?: unknown, allowStatuses?: number[] }} [reqOptions={}]
   */
  async function request(endpoint, reqOptions = {}) {
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${config.pat}`,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      ...(reqOptions.headers ?? {}),
    };

    /** @type {RequestInit} */
    const init = {
      method: reqOptions.method ?? "GET",
      headers,
      cache: "no-store",
    };

    if (reqOptions.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(reqOptions.body);
    }

    let response;
    try {
      response = await fetchFn(`${apiBase}${endpoint}`, init);
    } catch (error) {
      throw new RemoteStorageError("ネットワークエラーにより GitHub へ接続できませんでした。", {
        code: "network",
        detail: error instanceof Error ? error.message : String(error),
      });
    }

    const allowed = reqOptions.allowStatuses ?? [];
    if (!response.ok && !allowed.includes(response.status)) {
      const detail = await readErrorMessage(response);
      throw createHttpError(response.status, detail);
    }

    return response;
  }

  return {
    config: {
      owner: config.owner,
      repo: config.repo,
      branch: config.branch,
    },

    /**
     * Verify repository existence and PAT access permissions.
     */
    async checkRepository() {
      const response = await request(`/repos/${owner}/${repo}`);
      const data = await response.json();
      return {
        fullName: data.full_name,
        isPrivate: Boolean(data.private),
        defaultBranch: data.default_branch ?? "main",
      };
    },

    /**
     * Fetch the recursive Git tree with optional ETag (If-None-Match) optimization.
     * Returns status "empty_or_missing_branch" for empty repositories (409) or missing branch (404).
     * @param {string | null} [etag=null]
     */
    async getTree(etag = null) {
      /** @type {Record<string, string>} */
      const headers = {};
      if (etag) {
        headers["If-None-Match"] = etag;
      }

      const response = await request(`/repos/${owner}/${repo}/git/trees/${encodedBranch}?recursive=1`, {
        headers,
        allowStatuses: [304, 404, 409],
      });

      if (response.status === 304) {
        return {
          status: /** @type {"not_modified"} */ ("not_modified"),
          etag: response.headers.get("etag") ?? etag,
          entries: [],
        };
      }

      if (response.status === 404 || response.status === 409) {
        const detail = await readErrorMessage(response);
        if (response.status === 409 && !/empty/i.test(detail)) {
          throw createHttpError(response.status, detail);
        }
        return {
          status: /** @type {"empty_or_missing_branch"} */ ("empty_or_missing_branch"),
          etag: null,
          entries: [],
        };
      }

      const data = await response.json();
      return {
        status: /** @type {"ok"} */ ("ok"),
        etag: response.headers.get("etag"),
        sha: data.sha ?? null,
        truncated: Boolean(data.truncated),
        entries: Array.isArray(data.tree)
          ? data.tree.map((item) => ({
              path: item.path,
              sha: item.sha,
              type: item.type,
              size: item.size ?? 0,
            }))
          : [],
      };
    },

    /**
     * Fetch a repository file's raw bytes (returns null when 404).
     * Falls back to the Git Blobs API when Contents API omits content for large files.
     * @param {string} path
     * @returns {Promise<{ path: string, sha: string, bytes: Uint8Array } | null>}
     */
    async getFileBytes(path) {
      const encodedPath = encodeRepoPath(path);
      const response = await request(
        `/repos/${owner}/${repo}/contents/${encodedPath}?ref=${encodedBranch}`,
        { allowStatuses: [404] },
      );

      if (response.status === 404) {
        return null;
      }

      const data = await response.json();
      let base64Content = typeof data.content === "string" ? data.content : "";

      if (!base64Content && data.sha) {
        const blobRes = await request(`/repos/${owner}/${repo}/git/blobs/${encodeURIComponent(data.sha)}`);
        const blobData = await blobRes.json();
        base64Content = typeof blobData.content === "string" ? blobData.content : "";
      }

      return {
        path: data.path ?? path,
        sha: data.sha,
        bytes: base64ToBytes(base64Content),
      };
    },

    /**
     * Fetch a UTF-8 text file from the repository (returns null when 404).
     * @param {string} path
     * @returns {Promise<{ path: string, sha: string, content: string } | null>}
     */
    async getFileText(path) {
      const result = await this.getFileBytes(path);
      if (!result) {
        return null;
      }
      const decoder = new TextDecoder("utf-8");
      return {
        path: result.path,
        sha: result.sha,
        content: decoder.decode(result.bytes),
      };
    },

    /**
     * Create or update a binary file via GitHub Contents API (must be called sequentially).
     * @param {string} path
     * @param {Uint8Array} bytes
     * @param {{ message: string, sha?: string | null }} options
     * @returns {Promise<{ path: string, sha: string }>}
     */
    async putFileBytes(path, bytes, putOptions) {
      const encodedPath = encodeRepoPath(path);
      /** @type {Record<string, unknown>} */
      const body = {
        message: putOptions.message,
        content: bytesToBase64(bytes),
        branch,
      };
      if (putOptions.sha) {
        body.sha = putOptions.sha;
      }

      const response = await request(`/repos/${owner}/${repo}/contents/${encodedPath}`, {
        method: "PUT",
        body,
      });
      const data = await response.json();
      return {
        path: data.content?.path ?? path,
        sha: data.content?.sha ?? "",
      };
    },

    /**
     * Create or update a UTF-8 text file via GitHub Contents API (must be called sequentially).
     * @param {string} path
     * @param {string} text
     * @param {{ message: string, sha?: string | null }} putOptions
     * @returns {Promise<{ path: string, sha: string }>}
     */
    async putFileText(path, text, putOptions) {
      const encoder = new TextEncoder();
      return this.putFileBytes(path, encoder.encode(text), putOptions);
    },

    /**
     * Delete a file from the repository via GitHub Contents API.
     * @param {string} path
     * @param {{ message: string, sha: string }} deleteOptions
     */
    async deleteFile(path, deleteOptions) {
      const encodedPath = encodeRepoPath(path);
      await request(`/repos/${owner}/${repo}/contents/${encodedPath}`, {
        method: "DELETE",
        body: {
          message: deleteOptions.message,
          sha: deleteOptions.sha,
          branch,
        },
      });
    },
  };
}
