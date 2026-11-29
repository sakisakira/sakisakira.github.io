// Pure domain logic for image asset naming, resize calculations, and local cache GC.

import { ASSET_PATH_PATTERN, extractReferencedAssets } from "./markdown.js";

const RANDOM_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Format a YYYY-MM-DD string or Date instance into compact YYYYMMDD prefix.
 * @param {string | Date} dateInput
 * @returns {string}
 */
function toCompactDatePrefix(dateInput) {
  if (typeof dateInput === "string") {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateInput);
    if (!match) {
      throw new TypeError(`Invalid date string for asset filename: "${dateInput}"`);
    }
    return `${match[1]}${match[2]}${match[3]}`;
  }
  if (dateInput instanceof Date && !Number.isNaN(dateInput.getTime())) {
    const y = String(dateInput.getFullYear()).padStart(4, "0");
    const m = String(dateInput.getMonth() + 1).padStart(2, "0");
    const d = String(dateInput.getDate()).padStart(2, "0");
    return `${y}${m}${d}`;
  }
  throw new TypeError("dateInput must be a YYYY-MM-DD string or a valid Date.");
}

/**
 * Generate a collision-resistant JPEG filename: YYYYMMDD_<6 lowercase alphanumeric chars>.jpg.
 * @param {string | Date} dateInput
 * @param {() => number} [randomFn] - Optional deterministic PRNG returning [0, 1) for tests.
 * @returns {string}
 */
export function generateAssetFilename(dateInput, randomFn) {
  const prefix = toCompactDatePrefix(dateInput);
  let suffix = "";

  if (typeof randomFn === "function") {
    for (let i = 0; i < 6; i += 1) {
      const idx = Math.floor(randomFn() * RANDOM_ALPHABET.length) % RANDOM_ALPHABET.length;
      suffix += RANDOM_ALPHABET[Math.max(0, idx)];
    }
  } else if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i += 1) {
      suffix += RANDOM_ALPHABET[bytes[i] % RANDOM_ALPHABET.length];
    }
  } else {
    for (let i = 0; i < 6; i += 1) {
      const idx = Math.floor(Math.random() * RANDOM_ALPHABET.length);
      suffix += RANDOM_ALPHABET[idx];
    }
  }

  return `${prefix}_${suffix}.jpg`;
}

/**
 * Build the Markdown-relative path for a stored asset filename.
 * @param {string} filename
 * @returns {string}
 */
export function buildAssetMarkdownPath(filename) {
  return `../assets/${filename}`;
}

/**
 * Extract the bare asset filename from a `../assets/<filename>` Markdown path, or null.
 * @param {string} assetPath
 * @returns {string | null}
 */
export function extractFilenameFromAssetPath(assetPath) {
  if (typeof assetPath !== "string") {
    return null;
  }
  const match = ASSET_PATH_PATTERN.exec(assetPath.trim());
  return match ? match[1] : null;
}

/**
 * Produce a safe Markdown image alt text from an uploaded filename.
 * @param {string} originalName
 * @returns {string}
 */
export function sanitizeImageAlt(originalName) {
  if (typeof originalName !== "string") {
    return "添付画像";
  }
  const withoutExt = originalName.replace(/\.[^.]+$/, "");
  const cleaned = withoutExt
    .replace(/[\[\]\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return cleaned || "添付画像";
}

/**
 * Calculate aspect-ratio-preserving dimensions capped at maxLongEdge without upscaling.
 * @param {number} width
 * @param {number} height
 * @param {number} [maxLongEdge=1200]
 * @returns {{ width: number, height: number }}
 */
export function calculateScaledDimensions(width, height, maxLongEdge = 1200) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RangeError(`Invalid image dimensions: ${width}x${height}`);
  }
  if (!Number.isFinite(maxLongEdge) || maxLongEdge < 1) {
    throw new RangeError(`maxLongEdge must be >= 1: ${maxLongEdge}`);
  }

  const longEdge = Math.max(width, height);
  if (longEdge <= maxLongEdge) {
    return {
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    };
  }

  const scale = maxLongEdge / longEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Determine which cached IndexedDB assets can be safely garbage-collected (spec 6.1):
 * assets that are already uploaded AND not referenced by any active tasks/*.md.
 * @param {Array<{ filename: string, uploaded: boolean }>} assetRecords
 * @param {string[]} activeMarkdownList
 * @returns {string[]}
 */
export function findGarbageCollectibleAssets(assetRecords, activeMarkdownList) {
  const referenced = new Set();
  for (const markdown of activeMarkdownList) {
    for (const filename of extractReferencedAssets(markdown)) {
      referenced.add(filename);
    }
  }

  const removable = [];
  for (const record of assetRecords) {
    if (record.uploaded === true && !referenced.has(record.filename)) {
      removable.push(record.filename);
    }
  }
  return removable;
}
