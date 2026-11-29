// Browser-side Canvas JPEG compression pipeline (white background fill) and Blob URL manager.

import { calculateScaledDimensions } from "../domain/assets.js";

/**
 * Load a File or Blob into an ImageBitmap or HTMLImageElement with deterministic cleanup.
 * @param {Blob} fileOrBlob
 * @returns {Promise<{ source: CanvasImageSource, width: number, height: number, cleanup: () => void }>}
 */
async function loadDrawableImage(fileOrBlob) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(fileOrBlob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement if createImageBitmap fails on a specific format.
    }
  }

  if (typeof Image === "undefined" || typeof URL === "undefined") {
    throw new Error("Image decoding APIs are not available in this environment.");
  }

  const objectUrl = URL.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const imageEl = new Image();
      imageEl.onload = () => resolve(imageEl);
      imageEl.onerror = () => reject(new Error("画像の読み込みに失敗しました。"));
      imageEl.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

/**
 * Resize and compress any browser-decodable image into a lightweight white-backed JPEG Blob.
 * Filling #FFFFFF before drawImage prevents transparent PNGs from turning black in JPEG.
 * @param {Blob} fileOrBlob
 * @param {{ maxLongEdge?: number, quality?: number }} [options={}]
 * @returns {Promise<{ blob: Blob, width: number, height: number, size: number }>}
 */
export async function compressImageToJpeg(fileOrBlob, options = {}) {
  if (typeof document === "undefined") {
    throw new Error("Canvas compression requires a browser DOM environment.");
  }

  const maxLongEdge = options.maxLongEdge ?? 1200;
  const quality = options.quality ?? 0.75;

  const { source, width, height, cleanup } = await loadDrawableImage(fileOrBlob);
  try {
    const scaled = calculateScaledDimensions(width, height, maxLongEdge);
    const canvas = document.createElement("canvas");
    canvas.width = scaled.width;
    canvas.height = scaled.height;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context is unavailable.");
    }

    // Fill entire canvas with opaque white before drawing to handle transparent images cleanly.
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, scaled.width, scaled.height);
    ctx.drawImage(source, 0, 0, scaled.width, scaled.height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(new Error("JPEG 変換に失敗しました。"));
          }
        },
        "image/jpeg",
        quality,
      );
    });

    return {
      blob,
      width: scaled.width,
      height: scaled.height,
      size: blob.size,
    };
  } finally {
    cleanup();
  }
}

/**
 * Manage Blob URL lifecycles so unused object URLs are always revoked via URL.revokeObjectURL().
 * Accepts a custom urlApi for deterministic unit testing.
 * @param {{ createObjectURL: (blob: Blob) => string, revokeObjectURL: (url: string) => void }} [urlApi]
 */
export function createBlobUrlManager(urlApi = URL) {
  /** @type {Map<string, { blob: Blob, url: string }>} */
  const entries = new Map();

  return {
    /**
     * Return an existing Blob URL for the same Blob, or create a new one (revoking any stale URL).
     * @param {string} filename
     * @param {Blob} blob
     * @returns {string}
     */
    getUrl(filename, blob) {
      const existing = entries.get(filename);
      if (existing && existing.blob === blob) {
        return existing.url;
      }
      if (existing) {
        urlApi.revokeObjectURL(existing.url);
      }
      const url = urlApi.createObjectURL(blob);
      entries.set(filename, { blob, url });
      return url;
    },

    /**
     * Revoke and drop all Blob URLs not included in activeFilenames.
     * @param {Iterable<string>} activeFilenames
     * @returns {number} Number of revoked URLs
     */
    retainOnly(activeFilenames) {
      const activeSet = new Set(activeFilenames);
      let revokedCount = 0;
      for (const [filename, entry] of entries.entries()) {
        if (!activeSet.has(filename)) {
          urlApi.revokeObjectURL(entry.url);
          entries.delete(filename);
          revokedCount += 1;
        }
      }
      return revokedCount;
    },

    /**
     * Revoke a single cached Blob URL by filename if present.
     * @param {string} filename
     */
    revoke(filename) {
      const existing = entries.get(filename);
      if (!existing) {
        return;
      }
      urlApi.revokeObjectURL(existing.url);
      entries.delete(filename);
    },

    /**
     * Revoke every active Blob URL (used on pagehide or full teardown).
     * @returns {number}
     */
    revokeAll() {
      let revokedCount = 0;
      for (const entry of entries.values()) {
        urlApi.revokeObjectURL(entry.url);
        revokedCount += 1;
      }
      entries.clear();
      return revokedCount;
    },

    /**
     * Return the number of currently live Blob URLs.
     * @returns {number}
     */
    size() {
      return entries.size;
    },
  };
}
