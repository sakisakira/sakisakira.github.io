// Pointer Events based handle-only drag reordering compatible with PC mouse, iOS PWA, and Android touch.

const AUTO_SCROLL_EDGE_PX = 56;
const AUTO_SCROLL_MAX_STEP_PX = 10;

/**
 * Compute the drop target index and visual indicator placement for a vertical list drag.
 * Pure helper exported for deterministic unit testing.
 * @param {Array<{ top: number, bottom: number }>} rects - Bounding vertical intervals of items in display order
 * @param {number} pointerY - Current pointer clientY
 * @param {number} fromIndex - Display index of the item being dragged
 * @returns {{ toIndex: number, indicatorIndex: number, indicatorPosition: "before" | "after" | null }}
 */
export function computeDropTargetIndex(rects, pointerY, fromIndex) {
  const count = Array.isArray(rects) ? rects.length : 0;
  if (count < 2 || fromIndex < 0 || fromIndex >= count || !Number.isFinite(pointerY)) {
    return { toIndex: fromIndex, indicatorIndex: -1, indicatorPosition: null };
  }

  let insertPos = count;
  for (let i = 0; i < count; i += 1) {
    const midY = (rects[i].top + rects[i].bottom) / 2;
    if (pointerY < midY) {
      insertPos = i;
      break;
    }
  }

  if (insertPos === fromIndex || insertPos === fromIndex + 1) {
    return { toIndex: fromIndex, indicatorIndex: -1, indicatorPosition: null };
  }

  if (insertPos < fromIndex) {
    return {
      toIndex: insertPos,
      indicatorIndex: insertPos,
      indicatorPosition: "before",
    };
  }

  return {
    toIndex: insertPos - 1,
    indicatorIndex: insertPos - 1,
    indicatorPosition: "after",
  };
}

/**
 * Bind Pointer Events reordering restricted exclusively to a dedicated drag handle element.
 * Prevents iOS Safari / PWA scroll and text-selection interference while allowing normal vertical
 * scrolling anywhere outside the handle.
 * @param {{
 *   itemEl: HTMLElement,
 *   handleEl: HTMLElement,
 *   scopeKey: string,
 *   fromIndex: number,
 *   onReorder: (fromIndex: number, toIndex: number) => void
 * }} params
 */
export function attachPointerReorder({ itemEl, handleEl, scopeKey, fromIndex, onReorder }) {
  itemEl.dataset.reorderScope = scopeKey;

  /** @type {number | null} */
  let activePointerId = null;
  /** @type {HTMLElement[]} */
  let siblingItems = [];
  let currentToIndex = fromIndex;
  let lastClientY = 0;
  /** @type {HTMLElement | null} */
  let indicatorEl = null;
  /** @type {number | null} */
  let scrollRafId = null;

  function clearIndicator() {
    if (indicatorEl) {
      indicatorEl.classList.remove("is-drop-before", "is-drop-after");
      indicatorEl = null;
    }
  }

  function stopAutoScroll() {
    if (scrollRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollRafId);
    }
    scrollRafId = null;
  }

  function updateTargetFromY(clientY) {
    lastClientY = clientY;
    const rects = siblingItems.map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });

    const result = computeDropTargetIndex(rects, clientY, fromIndex);
    currentToIndex = result.toIndex;

    clearIndicator();
    if (result.indicatorIndex >= 0 && result.indicatorPosition) {
      const targetEl = siblingItems[result.indicatorIndex];
      if (targetEl) {
        targetEl.classList.add(
          result.indicatorPosition === "before" ? "is-drop-before" : "is-drop-after",
        );
        indicatorEl = targetEl;
      }
    }
  }

  function stepAutoScroll() {
    scrollRafId = null;
    if (activePointerId === null || typeof window === "undefined") {
      return;
    }

    const viewportH = window.innerHeight || 0;
    let deltaY = 0;
    if (lastClientY < AUTO_SCROLL_EDGE_PX) {
      const ratio = (AUTO_SCROLL_EDGE_PX - lastClientY) / AUTO_SCROLL_EDGE_PX;
      deltaY = -Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_STEP_PX));
    } else if (viewportH > 0 && lastClientY > viewportH - AUTO_SCROLL_EDGE_PX) {
      const ratio = (lastClientY - (viewportH - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX;
      deltaY = Math.max(2, Math.round(ratio * AUTO_SCROLL_MAX_STEP_PX));
    }

    if (deltaY !== 0) {
      window.scrollBy(0, deltaY);
      updateTargetFromY(lastClientY);
      if (typeof requestAnimationFrame === "function") {
        scrollRafId = requestAnimationFrame(stepAutoScroll);
      }
    }
  }

  function ensureAutoScroll() {
    if (scrollRafId !== null || typeof window === "undefined") {
      return;
    }
    const viewportH = window.innerHeight || 0;
    if (
      lastClientY < AUTO_SCROLL_EDGE_PX ||
      (viewportH > 0 && lastClientY > viewportH - AUTO_SCROLL_EDGE_PX)
    ) {
      if (typeof requestAnimationFrame === "function") {
        scrollRafId = requestAnimationFrame(stepAutoScroll);
      }
    }
  }

  function cleanup(commit) {
    if (activePointerId === null) {
      return;
    }
    const pointerId = activePointerId;
    const finalToIndex = currentToIndex;
    activePointerId = null;

    stopAutoScroll();
    clearIndicator();
    itemEl.classList.remove("is-dragging");
    handleEl.classList.remove("is-grabbing");

    try {
      if (handleEl.hasPointerCapture?.(pointerId)) {
        handleEl.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors if element was detached during re-render.
    }

    handleEl.removeEventListener("pointermove", handlePointerMove);
    handleEl.removeEventListener("pointerup", handlePointerUp);
    handleEl.removeEventListener("pointercancel", handlePointerCancel);
    handleEl.removeEventListener("lostpointercapture", handlePointerCancel);
    siblingItems = [];

    if (commit && finalToIndex !== fromIndex) {
      onReorder(fromIndex, finalToIndex);
    }
  }

  /** @param {PointerEvent} event */
  function handlePointerMove(event) {
    if (event.pointerId !== activePointerId) {
      return;
    }
    event.preventDefault();
    updateTargetFromY(event.clientY);
    ensureAutoScroll();
  }

  /** @param {PointerEvent} event */
  function handlePointerUp(event) {
    if (event.pointerId !== activePointerId) {
      return;
    }
    event.preventDefault();
    updateTargetFromY(event.clientY);
    cleanup(true);
  }

  /** @param {PointerEvent} event */
  function handlePointerCancel(event) {
    if (event.pointerId !== activePointerId) {
      return;
    }
    cleanup(false);
  }

  handleEl.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) {
      return;
    }
    const parent = itemEl.parentElement;
    if (!parent) {
      return;
    }

    const siblings = [...parent.children].filter(
      (child) => child instanceof HTMLElement && child.dataset.reorderScope === scopeKey,
    );
    if (siblings.length < 2) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    activePointerId = event.pointerId;
    siblingItems = siblings;
    currentToIndex = fromIndex;
    lastClientY = event.clientY;

    itemEl.classList.add("is-dragging");
    handleEl.classList.add("is-grabbing");

    try {
      handleEl.setPointerCapture?.(event.pointerId);
    } catch {
      // Fallback gracefully if pointer capture is unsupported in a test environment.
    }

    handleEl.addEventListener("pointermove", handlePointerMove);
    handleEl.addEventListener("pointerup", handlePointerUp);
    handleEl.addEventListener("pointercancel", handlePointerCancel);
    handleEl.addEventListener("lostpointercapture", handlePointerCancel);
  });
}
