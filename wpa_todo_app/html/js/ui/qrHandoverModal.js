// Browser-only QR code export modal and in-app camera QR scanner / manual JSON import modal (spec 6.2).

import { parseHandoverPayload, serializeHandoverPayload } from "../domain/handover.js";
import decodeQR from "../vendor/qr/decode.js";
import encodeQR from "../vendor/qr/index.js";

const QR_EXPORT_TARGET_PX = 280;
const QR_EXPORT_BORDER_MODULES = 4;
const SCAN_INTERVAL_MS = 180;
const SCAN_MAX_EDGE_PX = 720;

/**
 * Render a boolean QR matrix (including quiet zone) onto a Canvas with crisp integer module sizing.
 * @param {HTMLCanvasElement} canvas
 * @param {boolean[][]} matrix
 * @param {number} [targetSizePx=QR_EXPORT_TARGET_PX]
 */
export function renderQrMatrixToCanvas(canvas, matrix, targetSizePx = QR_EXPORT_TARGET_PX) {
  const modules = matrix.length;
  if (modules === 0) {
    return;
  }
  const scale = Math.max(2, Math.floor(targetSizePx / modules));
  const pixelSize = modules * scale;

  canvas.width = pixelSize;
  canvas.height = pixelSize;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return;
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, pixelSize, pixelSize);

  ctx.fillStyle = "#000000";
  for (let y = 0; y < modules; y += 1) {
    const row = matrix[y];
    for (let x = 0; x < row.length; x += 1) {
      if (row[x]) {
        ctx.fillRect(x * scale, y * scale, scale, scale);
      }
    }
  }
}

/**
 * Rasterize a boolean QR matrix into an RGBA pixel buffer (usable in both browser and Node.js tests).
 * @param {boolean[][]} matrix
 * @param {number} [scale=6]
 * @returns {{ width: number, height: number, data: Uint8ClampedArray }}
 */
export function rasterizeQrMatrixToRgba(matrix, scale = 6) {
  const modules = matrix.length;
  const width = modules * scale;
  const height = modules * scale;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let my = 0; my < modules; my += 1) {
    const row = matrix[my];
    for (let mx = 0; mx < modules; mx += 1) {
      const value = row[mx] ? 0 : 255;
      for (let sy = 0; sy < scale; sy += 1) {
        const py = my * scale + sy;
        for (let sx = 0; sx < scale; sx += 1) {
          const px = mx * scale + sx;
          const idx = (py * width + px) * 4;
          data[idx] = value;
          data[idx + 1] = value;
          data[idx + 2] = value;
          data[idx + 3] = 255;
        }
      }
    }
  }

  return { width, height, data };
}

/**
 * Encode a handover payload string into a boolean QR matrix using medium ECC and standard quiet zone.
 * @param {string} text
 * @returns {boolean[][]}
 */
export function encodeHandoverQrMatrix(text) {
  return encodeQR(text, "raw", {
    ecc: "medium",
    border: QR_EXPORT_BORDER_MODULES,
  });
}

/**
 * Decode a QR code from raw RGBA image pixels using the vendored pure-JS decoder.
 * Returns null if no valid QR code is found in the frame.
 * @param {{ width: number, height: number, data: Uint8Array | Uint8ClampedArray }} image
 * @returns {string | null}
 */
export function decodeQrFromRgba(image) {
  try {
    const result = decodeQR(image);
    return typeof result === "string" && result.length > 0 ? result : null;
  } catch {
    return null;
  }
}

/**
 * Create a native BarcodeDetector instance for QR codes when supported by the browser.
 * Returns null on environments without BarcodeDetector (e.g. iOS Safari / iOS PWA).
 */
async function createNativeQrDetector() {
  if (typeof globalThis === "undefined" || typeof globalThis.BarcodeDetector !== "function") {
    return null;
  }
  try {
    if (typeof globalThis.BarcodeDetector.getSupportedFormats === "function") {
      const formats = await globalThis.BarcodeDetector.getSupportedFormats();
      if (!Array.isArray(formats) || !formats.includes("qr_code")) {
        return null;
      }
    }
    return new globalThis.BarcodeDetector({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

/**
 * Translate getUserMedia / camera errors into actionable Japanese guidance.
 * @param {unknown} error
 * @returns {string}
 */
function formatCameraErrorMessage(error) {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "カメラへのアクセスが拒否されました。ブラウザ／OS のカメラ権限を許可するか、下の手動入力欄をご利用ください。";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "利用可能なカメラが見つかりませんでした。下の手動 JSON 貼り付けをご利用ください。";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "カメラが他のアプリで使用中です。他アプリを閉じて再試行するか、下の手動入力をご利用ください。";
  }
  if (name === "SecurityError") {
    return "カメラ起動には HTTPS（または localhost）接続が必要です。下の手動入力をご利用ください。";
  }
  return "カメラを起動できませんでした。下の手動 JSON 貼り付けをご利用ください。";
}

/**
 * Initialize the QR export dialog (PC sender) and QR scan / manual JSON import dialog (mobile receiver).
 * @param {{
 *   doc: Document,
 *   onImportSettings: (settings: ReturnType<import("../storage/settings.js").normalizeGitHubSettings>) => void,
 *   showToast?: (message: string, options?: { isError?: boolean, durationMs?: number }) => void
 * }} params
 */
export function initQrHandoverModal({ doc, onImportSettings, showToast }) {
  // Export dialog elements
  const exportDialogEl = /** @type {HTMLDialogElement | null} */ (
    doc.getElementById("qr-export-dialog")
  );
  const exportCanvasEl = /** @type {HTMLCanvasElement | null} */ (
    doc.getElementById("qr-export-canvas")
  );
  const exportTargetEl = doc.getElementById("qr-export-target");
  const exportCopyBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("qr-export-copy-btn")
  );
  const exportCloseBtnEl = doc.getElementById("qr-export-close-btn");

  // Import dialog elements
  const importDialogEl = /** @type {HTMLDialogElement | null} */ (
    doc.getElementById("qr-import-dialog")
  );
  const scanStartBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("qr-scan-start-btn")
  );
  const scanStopBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("qr-scan-stop-btn")
  );
  const scanStageEl = doc.getElementById("qr-scanner-stage");
  const scanVideoEl = /** @type {HTMLVideoElement | null} */ (
    doc.getElementById("qr-scanner-video")
  );
  const scanStatusEl = doc.getElementById("qr-import-status");
  const manualFormEl = /** @type {HTMLFormElement | null} */ (
    doc.getElementById("qr-manual-import-form")
  );
  const manualTextareaEl = /** @type {HTMLTextAreaElement | null} */ (
    doc.getElementById("qr-manual-json-input")
  );
  const importCloseBtnEl = doc.getElementById("qr-import-close-btn");

  /** @type {string} */
  let currentExportJson = "";
  /** @type {MediaStream | null} */
  let activeStream = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let scanTimerId = null;
  let scanning = false;
  /** @type {HTMLCanvasElement | null} */
  let captureCanvas = null;
  /** @type {CanvasRenderingContext2D | null} */
  let captureCtx = null;

  function setImportStatus(message, kind = "info") {
    if (!scanStatusEl) {
      return;
    }
    if (!message) {
      scanStatusEl.hidden = true;
      scanStatusEl.textContent = "";
      scanStatusEl.className = "settings-status";
      return;
    }
    scanStatusEl.hidden = false;
    scanStatusEl.textContent = message;
    scanStatusEl.className = `settings-status is-${kind}`;
  }

  function clearExportCanvas() {
    currentExportJson = "";
    if (!exportCanvasEl) {
      return;
    }
    const ctx = exportCanvasEl.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, exportCanvasEl.width, exportCanvasEl.height);
    }
    exportCanvasEl.width = 1;
    exportCanvasEl.height = 1;
  }

  /**
   * Release camera tracks, video element attachment, and polling timer cleanly.
   */
  function stopCamera() {
    scanning = false;
    if (scanTimerId !== null) {
      clearTimeout(scanTimerId);
      scanTimerId = null;
    }
    if (activeStream) {
      for (const track of activeStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during teardown.
        }
      }
      activeStream = null;
    }
    if (scanVideoEl) {
      try {
        scanVideoEl.pause();
      } catch {
        // Ignore pause errors when stream is already detached.
      }
      scanVideoEl.srcObject = null;
    }
    if (scanStageEl) {
      scanStageEl.hidden = true;
    }
    if (scanStartBtnEl) {
      scanStartBtnEl.hidden = false;
      scanStartBtnEl.disabled = false;
    }
    if (scanStopBtnEl) {
      scanStopBtnEl.hidden = true;
    }
  }

  /**
   * Handle a decoded or manually pasted handover JSON payload.
   * @param {string} rawText
   * @param {"camera" | "manual"} source
   * @returns {boolean}
   */
  function applyHandoverText(rawText, source) {
    const parsed = parseHandoverPayload(rawText);
    if (!parsed.ok) {
      const prefix = source === "camera" ? "読み取った QR は無効です: " : "";
      setImportStatus(`${prefix}${parsed.message}`, "error");
      return false;
    }

    stopCamera();
    if (manualTextareaEl) {
      manualTextareaEl.value = "";
    }
    if (importDialogEl?.open) {
      importDialogEl.close();
    }
    onImportSettings(parsed.settings);
    return true;
  }

  async function startCameraScan() {
    if (scanning) {
      return;
    }
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setImportStatus(
        "この環境ではアプリ内カメラを利用できません（HTTPS 接続または対応ブラウザが必要です）。下の手動入力欄をご利用ください。",
        "error",
      );
      return;
    }
    if (!scanVideoEl) {
      return;
    }

    if (scanStartBtnEl) {
      scanStartBtnEl.disabled = true;
    }
    setImportStatus("カメラを起動しています...", "info");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
        },
        audio: false,
      });

      activeStream = stream;
      scanVideoEl.playsInline = true;
      scanVideoEl.muted = true;
      scanVideoEl.srcObject = stream;
      await scanVideoEl.play();

      const nativeDetector = await createNativeQrDetector();

      scanning = true;
      if (scanStageEl) {
        scanStageEl.hidden = false;
      }
      if (scanStartBtnEl) {
        scanStartBtnEl.hidden = true;
      }
      if (scanStopBtnEl) {
        scanStopBtnEl.hidden = false;
      }
      setImportStatus(
        nativeDetector
          ? "QR コードをカメラの枠内に映してください（ネイティブ＋JS スキャン稼働中）"
          : "QR コードをカメラの枠内に映してください（スキャン中）",
        "info",
      );

      if (!captureCanvas) {
        captureCanvas = doc.createElement("canvas");
        captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });
      }

      const tick = async () => {
        if (!scanning || !scanVideoEl) {
          return;
        }

        try {
          if (scanVideoEl.readyState >= 2 && scanVideoEl.videoWidth > 0 && scanVideoEl.videoHeight > 0) {
            const vw = scanVideoEl.videoWidth;
            const vh = scanVideoEl.videoHeight;
            const longest = Math.max(vw, vh);
            const ratio = longest > SCAN_MAX_EDGE_PX ? SCAN_MAX_EDGE_PX / longest : 1;
            const cw = Math.max(1, Math.round(vw * ratio));
            const ch = Math.max(1, Math.round(vh * ratio));

            if (captureCanvas && captureCtx) {
              if (captureCanvas.width !== cw || captureCanvas.height !== ch) {
                captureCanvas.width = cw;
                captureCanvas.height = ch;
              }
              captureCtx.drawImage(scanVideoEl, 0, 0, cw, ch);

              /** @type {string | null} */
              let decodedText = null;

              if (nativeDetector) {
                try {
                  const codes = await nativeDetector.detect(captureCanvas);
                  if (Array.isArray(codes) && codes.length > 0 && codes[0]?.rawValue) {
                    decodedText = String(codes[0].rawValue);
                  }
                } catch {
                  // Fall through to pure-JS decoder.
                }
              }

              if (!decodedText) {
                const imageData = captureCtx.getImageData(0, 0, cw, ch);
                decodedText = decodeQrFromRgba({
                  width: imageData.width,
                  height: imageData.height,
                  data: imageData.data,
                });
              }

              if (decodedText && scanning) {
                const accepted = applyHandoverText(decodedText, "camera");
                if (accepted) {
                  return;
                }
              }
            }
          }
        } catch (frameError) {
          console.warn("QR scan frame error:", frameError);
        }

        if (scanning) {
          scanTimerId = setTimeout(() => {
            void tick();
          }, SCAN_INTERVAL_MS);
        }
      };

      scanTimerId = setTimeout(() => {
        void tick();
      }, SCAN_INTERVAL_MS);
    } catch (error) {
      stopCamera();
      setImportStatus(formatCameraErrorMessage(error), "error");
    }
  }

  if (exportCloseBtnEl && exportDialogEl) {
    exportCloseBtnEl.addEventListener("click", () => exportDialogEl.close());
  }
  if (exportDialogEl) {
    exportDialogEl.addEventListener("close", clearExportCanvas);
  }
  if (exportCopyBtnEl) {
    exportCopyBtnEl.addEventListener("click", () => {
      if (!currentExportJson) {
        return;
      }
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(currentExportJson)
          .then(() => {
            showToast?.("引き継ぎ用 JSON をコピーしました（PAT を含むため取扱いにご注意ください）", {
              durationMs: 4000,
            });
          })
          .catch(() => {
            showToast?.("クリップボードへのコピーに失敗しました", { isError: true });
          });
      } else {
        showToast?.("この環境ではクリップボードコピーに対応していません", { isError: true });
      }
    });
  }

  if (scanStartBtnEl) {
    scanStartBtnEl.addEventListener("click", () => {
      void startCameraScan();
    });
  }
  if (scanStopBtnEl) {
    scanStopBtnEl.addEventListener("click", () => {
      stopCamera();
      setImportStatus("カメラを停止しました。", "info");
    });
  }
  if (importCloseBtnEl && importDialogEl) {
    importCloseBtnEl.addEventListener("click", () => importDialogEl.close());
  }
  if (importDialogEl) {
    importDialogEl.addEventListener("close", () => {
      stopCamera();
      if (manualTextareaEl) {
        manualTextareaEl.value = "";
      }
      setImportStatus("");
    });
  }

  if (manualFormEl && manualTextareaEl) {
    manualFormEl.addEventListener("submit", (event) => {
      event.preventDefault();
      applyHandoverText(manualTextareaEl.value, "manual");
    });
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" && scanning) {
        stopCamera();
      }
    });
  }

  return {
    /**
     * Validate settings, render the browser-only QR code, and open the export modal.
     * @param {{ owner: string, repo: string, branch: string, pat: string, patExpiresAt?: string }} rawSettings
     * @returns {{ ok: true } | { ok: false, message: string }}
     */
    openExport(rawSettings) {
      const serialized = serializeHandoverPayload(rawSettings);
      if (!serialized.ok) {
        return { ok: false, message: serialized.message };
      }
      if (!exportDialogEl || !exportCanvasEl) {
        return { ok: false, message: "QR 表示ダイアログを初期化できませんでした。" };
      }

      const matrix = encodeHandoverQrMatrix(serialized.json);
      renderQrMatrixToCanvas(exportCanvasEl, matrix);
      currentExportJson = serialized.json;

      if (exportTargetEl) {
        const expSuffix = serialized.settings.patExpiresAt
          ? ` / PAT期限: ${serialized.settings.patExpiresAt}`
          : "";
        exportTargetEl.textContent = `${serialized.settings.owner}/${serialized.settings.repo} (${serialized.settings.branch})${expSuffix}`;
      }

      if (!exportDialogEl.open) {
        exportDialogEl.showModal();
      }
      return { ok: true };
    },

    /**
     * Open the QR scan and manual JSON import modal.
     */
    openImport() {
      stopCamera();
      setImportStatus("");
      if (manualTextareaEl) {
        manualTextareaEl.value = "";
      }
      if (importDialogEl && !importDialogEl.open) {
        importDialogEl.showModal();
      }
    },

    stopCamera,
  };
}
