// Task list, subtask list, future folding, recurrence edit/split undo, archive, images, and warning banner.

import {
  extractFilenameFromAssetPath,
  generateAssetFilename,
  sanitizeImageAlt,
} from "../domain/assets.js";
import { formatLocalDate, isFutureTask, isOverdueTask } from "../domain/recurrence.js";
import { compressImageToJpeg } from "../storage/imagePipeline.js";
import { attachPointerReorder } from "./pointerReorder.js";

const LOOKAHEAD_OPTIONS = [
  { value: 0, label: "当日" },
  { value: 1, label: "1日前" },
  { value: 3, label: "3日前" },
  { value: 7, label: "7日前" },
];

/**
 * Format YYYY-MM-DD as MM/DD for compact toast display.
 * @param {string} dateStr
 * @returns {string}
 */
function formatShortMonthDay(dateStr) {
  const parts = String(dateStr).split("-");
  if (parts.length !== 3) {
    return dateStr;
  }
  return `${parts[1]}/${parts[2]}`;
}

/**
 * Initialize the main task list UI, quick-add form, archive button, image attachment, and edit/move modals.
 * @param {{
 *   doc: Document,
 *   store: ReturnType<import("../storage/todoStore.js").createTodoStore>,
 *   blobUrlManager?: ReturnType<import("../storage/imagePipeline.js").createBlobUrlManager>,
 *   fetchRemoteAsset?: (filename: string) => Promise<Blob | null>,
 *   onParseWarningsChange?: (warningText: string | null) => void,
 *   onUserTyping?: () => void,
 *   showToast?: (message: string, options?: { isError?: boolean, durationMs?: number, actionLabel?: string, onAction?: () => void }) => void,
 *   onError?: (err: unknown) => void
 * }} params
 */
export function initTaskList({
  doc,
  store,
  blobUrlManager,
  fetchRemoteAsset,
  onParseWarningsChange,
  onUserTyping,
  showToast,
  onError,
}) {
  const addTaskFormEl = /** @type {HTMLFormElement | null} */ (doc.getElementById("add-task-form"));
  const addTaskTitleEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("new-task-title"));
  const addTaskDueToggleBtn = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("new-task-due-toggle")
  );
  const addTaskDueEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("new-task-due"));
  const taskListRegionEl = doc.getElementById("task-list-region");
  const alertBannerEl = doc.getElementById("alert-banner-region");
  const archiveBtnEl = /** @type {HTMLButtonElement | null} */ (
    doc.getElementById("archive-completed-btn")
  );
  const imageInputEl = /** @type {HTMLInputElement | null} */ (
    doc.getElementById("task-image-input")
  );

  const previewDialogEl = /** @type {HTMLDialogElement | null} */ (
    doc.getElementById("image-preview-dialog")
  );
  const previewTitleEl = doc.getElementById("image-preview-title");
  const previewFilenameEl = doc.getElementById("image-preview-filename");
  const previewImgEl = /** @type {HTMLImageElement | null} */ (
    doc.getElementById("image-preview-img")
  );
  const previewDeleteBtn = doc.getElementById("image-preview-delete");
  const previewCloseBtn = doc.getElementById("image-preview-close");

  const editDialogEl = /** @type {HTMLDialogElement | null} */ (doc.getElementById("task-edit-dialog"));
  const editFormEl = /** @type {HTMLFormElement | null} */ (doc.getElementById("task-edit-form"));
  const editTitleEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("task-edit-title"));
  const editDueEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("task-edit-due"));
  const editClearDueBtn = doc.getElementById("task-edit-clear-due");
  const editRepeatTypeEl = /** @type {HTMLSelectElement | null} */ (
    doc.getElementById("task-edit-repeat-type")
  );
  const editRepeatDaysRowEl = doc.getElementById("task-edit-repeat-days-row");
  const editRepeatDaysEl = /** @type {HTMLInputElement | null} */ (
    doc.getElementById("task-edit-repeat-days")
  );
  const editNoteEl = /** @type {HTMLTextAreaElement | null} */ (
    doc.getElementById("task-edit-note")
  );
  const editCancelBtn = doc.getElementById("task-edit-cancel");

  const moveDialogEl = /** @type {HTMLDialogElement | null} */ (doc.getElementById("task-move-dialog"));
  const moveFormEl = /** @type {HTMLFormElement | null} */ (doc.getElementById("task-move-form"));
  const moveTaskLabelEl = doc.getElementById("task-move-label");
  const moveTargetSelectEl = /** @type {HTMLSelectElement | null} */ (
    doc.getElementById("task-move-target")
  );
  const moveCancelBtn = doc.getElementById("task-move-cancel");

  if (!taskListRegionEl) {
    return { render() {} };
  }

  /** @type {{ groupId: string, sectionIndex: number, taskIndex: number } | null} */
  let editTarget = null;
  /** @type {{ groupId: string, sectionIndex: number, taskIndex: number } | null} */
  let moveTarget = null;
  /** @type {{ groupId: string, sectionIndex: number, taskIndex: number } | null} */
  let attachTarget = null;
  /** @type {{ groupId: string, sectionIndex: number, taskIndex: number, imageIndex: number } | null} */
  let previewTarget = null;
  /** @type {Set<string>} */
  const openSubtaskForms = new Set();
  /** @type {Map<string, string>} */
  const subtaskDrafts = new Map();
  /** @type {Set<string>} */
  const openNotes = new Set();
  /** @type {Set<string>} */
  const openImages = new Set();
  /** @type {Set<string>} */
  const openFutureGroups = new Set();
  /** @type {string | null} */
  let openActionKey = null;
  /** @type {string | null} */
  let pendingFocusSubtaskKey = null;
  /** @type {{ groupId: string, title: string } | null} */
  let pendingAddedReveal = null;
  /** @type {string | null} */
  let lastRenderSignature = null;
  let renderGeneration = 0;

  const runSafe = async (fn) => {
    try {
      await fn();
    } catch (error) {
      if (onError) {
        onError(error);
      } else {
        console.error(error);
      }
    }
  };

  function syncRepeatDaysVisibility() {
    if (!editRepeatTypeEl || !editRepeatDaysRowEl) {
      return;
    }
    editRepeatDaysRowEl.hidden = editRepeatTypeEl.value !== "after";
  }

  if (editRepeatTypeEl) {
    editRepeatTypeEl.addEventListener("change", syncRepeatDaysVisibility);
  }

  if (archiveBtnEl) {
    archiveBtnEl.addEventListener("click", () => {
      const state = store.getState();
      if (!state.selectedGroupId) {
        return;
      }
      const completedCount = (state.selectedDocument?.sections ?? []).reduce(
        (sum, section) => sum + section.tasks.filter((task) => task.completed).length,
        0,
      );
      if (completedCount === 0) {
        return;
      }
      const groupId = state.selectedGroupId;
      const groupName = state.selectedGroup?.name ?? groupId;
      if (
        typeof window !== "undefined" &&
        !window.confirm(
          `グループ「${groupName}」の完了済みタスク ${completedCount} 件をアーカイブへ移動しますか？\n（この一覧から外れ、archive/ へ追記されます）`,
        )
      ) {
        return;
      }
      void runSafe(async () => {
        const result = await store.archiveCompletedTasks(groupId, new Date().getFullYear());
        if (result.archivedCount > 0) {
          showToast?.(
            `${result.archivedCount} 件の完了タスクをアーカイブ待ちへ移動しました`,
            { durationMs: 3500 },
          );
        }
      });
    });
  }

  if (addTaskFormEl && addTaskTitleEl && addTaskDueEl) {
    const syncAddDueToggleState = (isOpen) => {
      if (!addTaskDueToggleBtn) {
        return;
      }
      const open = Boolean(isOpen);
      addTaskFormEl.classList.toggle("is-due-open", open);
      addTaskDueToggleBtn.classList.toggle("is-open", open);
      addTaskDueToggleBtn.classList.toggle("has-due", Boolean(addTaskDueEl.value));
      addTaskDueToggleBtn.setAttribute("aria-expanded", String(open));
    };

    if (addTaskDueToggleBtn) {
      addTaskDueToggleBtn.addEventListener("click", () => {
        const nextOpen = !addTaskFormEl.classList.contains("is-due-open");
        syncAddDueToggleState(nextOpen);
        if (nextOpen) {
          addTaskDueEl.focus();
        }
      });
    }

    addTaskDueEl.addEventListener("change", () => {
      syncAddDueToggleState(addTaskFormEl.classList.contains("is-due-open"));
      onUserTyping?.();
    });

    let isAddTaskComposing = false;
    addTaskTitleEl.addEventListener("compositionstart", () => {
      isAddTaskComposing = true;
    });
    addTaskTitleEl.addEventListener("compositionend", () => {
      isAddTaskComposing = false;
    });
    addTaskTitleEl.addEventListener("input", () => {
      onUserTyping?.();
    });
    addTaskTitleEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (isAddTaskComposing || event.isComposing)) {
        event.preventDefault();
      }
    });

    addTaskFormEl.addEventListener("submit", (event) => {
      event.preventDefault();
      if (isAddTaskComposing) {
        return;
      }
      const state = store.getState();
      if (!state.selectedGroupId) {
        return;
      }
      const title = addTaskTitleEl.value.trim();
      if (!title) {
        return;
      }
      const due = addTaskDueEl.value || null;
      const targetGroupId = state.selectedGroupId;
      addTaskTitleEl.value = "";
      addTaskDueEl.value = "";
      syncAddDueToggleState(false);

      pendingAddedReveal = { groupId: targetGroupId, title };
      void runSafe(async () => {
        try {
          await store.addTask(targetGroupId, { title, due });
        } catch (error) {
          pendingAddedReveal = null;
          throw error;
        }
      });
    });
  }

  if (editClearDueBtn && editDueEl) {
    editClearDueBtn.addEventListener("click", () => {
      editDueEl.value = "";
    });
  }

  if (editCancelBtn && editDialogEl) {
    editCancelBtn.addEventListener("click", () => editDialogEl.close());
  }

  if (editFormEl && editDialogEl && editTitleEl && editDueEl) {
    editFormEl.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!editTarget) {
        return;
      }
      const title = editTitleEl.value.trim();
      if (!title) {
        return;
      }
      const due = editDueEl.value || null;
      let repeat = null;
      if (editRepeatTypeEl) {
        const repeatType = editRepeatTypeEl.value;
        if (repeatType === "after") {
          const parsedDays = Number.parseInt(editRepeatDaysEl?.value ?? "", 10);
          if (!Number.isInteger(parsedDays) || parsedDays < 1) {
            showToast?.("完了後の日数は 1 以上の整数を入力してください", { isError: true });
            return;
          }
          repeat = `after-${parsedDays}d`;
        } else if (repeatType) {
          repeat = repeatType;
        }
      }

      const target = editTarget;
      const note = editNoteEl ? editNoteEl.value : undefined;
      editDialogEl.close();

      void runSafe(() =>
        store.updateTask(target.groupId, target.sectionIndex, target.taskIndex, {
          title,
          due,
          repeat,
          note,
        }),
      );
    });
  }

  if (moveCancelBtn && moveDialogEl) {
    moveCancelBtn.addEventListener("click", () => moveDialogEl.close());
  }

  if (moveFormEl && moveDialogEl && moveTargetSelectEl) {
    moveFormEl.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!moveTarget) {
        return;
      }
      const toGroupId = moveTargetSelectEl.value;
      const target = moveTarget;
      moveDialogEl.close();
      if (!toGroupId || toGroupId === target.groupId) {
        return;
      }

      void runSafe(() =>
        store.moveTaskToGroup(target.groupId, target.sectionIndex, target.taskIndex, toGroupId),
      );
    });
  }

  if (imageInputEl) {
    imageInputEl.addEventListener("change", () => {
      const files = imageInputEl.files ? [...imageInputEl.files] : [];
      imageInputEl.value = "";
      if (files.length === 0 || !attachTarget) {
        return;
      }
      const target = attachTarget;
      attachTarget = null;

      void runSafe(async () => {
        const today = formatLocalDate();
        const targetTaskKey = `${target.groupId}:${target.sectionIndex}:${target.taskIndex}`;
        let attachedCount = 0;
        let totalBytes = 0;

        for (const file of files) {
          const compressed = await compressImageToJpeg(file);
          const filename = generateAssetFilename(today);
          const alt = sanitizeImageAlt(file.name);
          // Expand thumbnails immediately so the user can verify newly attached images right away.
          openImages.add(targetTaskKey);
          await store.attachTaskImage(target.groupId, target.sectionIndex, target.taskIndex, {
            filename,
            blob: compressed.blob,
            alt,
          });
          attachedCount += 1;
          totalBytes += compressed.size;
        }

        if (attachedCount > 0) {
          const totalKb = Math.max(1, Math.round(totalBytes / 1024));
          showToast?.(`${attachedCount} 枚の画像を添付しました（計 ${totalKb} KB / JPEG）`, {
            durationMs: 3500,
          });
        }
      });
    });
  }

  if (previewCloseBtn && previewDialogEl) {
    previewCloseBtn.addEventListener("click", () => {
      previewDialogEl.close();
    });
  }

  if (previewDeleteBtn && previewDialogEl) {
    previewDeleteBtn.addEventListener("click", () => {
      if (!previewTarget) {
        return;
      }
      const target = previewTarget;
      previewTarget = null;
      previewDialogEl.close();
      void runSafe(() =>
        store.removeTaskImage(
          target.groupId,
          target.sectionIndex,
          target.taskIndex,
          target.imageIndex,
        ),
      );
    });
  }

  if (previewDialogEl) {
    previewDialogEl.addEventListener("close", () => {
      previewTarget = null;
      if (previewImgEl) {
        previewImgEl.removeAttribute("src");
      }
    });
  }

  /**
   * Render Markdown parse warnings in the top banner region (via shared banner manager when supplied).
   * @param {Array<{ line: number, kind: string, text: string }>} warnings
   */
  function renderWarningsBanner(warnings) {
    if (!warnings || warnings.length === 0) {
      if (onParseWarningsChange) {
        onParseWarningsChange(null);
      } else if (alertBannerEl) {
        alertBannerEl.hidden = true;
        alertBannerEl.replaceChildren();
      }
      return;
    }

    const lineSummary = warnings
      .slice(0, 5)
      .map((w) => `L${w.line}`)
      .join(", ");
    const suffix = warnings.length > 5 ? " ほか" : "";
    const text = `⚠️ Markdown に書式外の記述が ${warnings.length} 件あります（${lineSummary}${suffix}）。このグループを編集・保存すると認識外の行は除外されます。`;

    if (onParseWarningsChange) {
      onParseWarningsChange(text);
      return;
    }

    if (alertBannerEl) {
      const msgEl = doc.createElement("div");
      msgEl.className = "banner-item";
      msgEl.textContent = text;
      alertBannerEl.replaceChildren(msgEl);
      alertBannerEl.hidden = false;
    }
  }

  /**
   * Open the task edit modal populated with the selected task.
   */
  function openEditDialog(groupId, sectionIndex, taskIndex, task) {
    if (!editDialogEl || !editTitleEl || !editDueEl) {
      return;
    }
    editTarget = { groupId, sectionIndex, taskIndex };
    editTitleEl.value = task.title;
    editDueEl.value = task.due ?? "";

    if (editRepeatTypeEl && editRepeatDaysEl) {
      const afterMatch = typeof task.repeat === "string" ? /^after-(\d+)d$/.exec(task.repeat) : null;
      if (afterMatch) {
        editRepeatTypeEl.value = "after";
        editRepeatDaysEl.value = afterMatch[1];
      } else {
        editRepeatTypeEl.value = task.repeat ?? "";
        editRepeatDaysEl.value = "30";
      }
      syncRepeatDaysVisibility();
    }
    if (editNoteEl) {
      editNoteEl.value = task.note ?? "";
    }

    editDialogEl.showModal();
    editTitleEl.focus();
    editTitleEl.select();
  }

  /**
   * Open the move-to-group modal populated with all other groups.
   */
  function openMoveDialog(groupId, sectionIndex, taskIndex, task, allGroups) {
    if (!moveDialogEl || !moveTargetSelectEl || !moveTaskLabelEl) {
      return;
    }
    const candidates = allGroups.filter((group) => group.id !== groupId);
    if (candidates.length === 0) {
      return;
    }

    moveTarget = { groupId, sectionIndex, taskIndex };
    moveTaskLabelEl.textContent = `移動するタスク: ${task.title}`;

    const optionsFragment = doc.createDocumentFragment();
    for (const group of candidates) {
      const optionEl = doc.createElement("option");
      optionEl.value = group.id;
      optionEl.textContent = `${group.name} (${group.id})`;
      optionsFragment.appendChild(optionEl);
    }
    moveTargetSelectEl.replaceChildren(optionsFragment);
    moveDialogEl.showModal();
    moveTargetSelectEl.focus();
  }

  /**
   * Build the subtask list and inline subtask-add row for a task card.
   */
  function buildSubtaskArea(groupId, sectionIndex, taskIndex, task) {
    const taskKey = `${groupId}:${sectionIndex}:${taskIndex}`;
    const containerEl = doc.createElement("div");
    containerEl.className = "subtask-area";

    if (task.subtasks.length > 0) {
      const listEl = doc.createElement("ul");
      listEl.className = "subtask-list";

      task.subtasks.forEach((subtask, subtaskIndex) => {
        const subActionKey = `sub:${taskKey}:${subtaskIndex}`;
        const isSubActionsOpen = openActionKey === subActionKey;

        const itemEl = doc.createElement("li");
        itemEl.className = "subtask-item";
        if (subtask.completed) {
          itemEl.classList.add("is-completed");
        }
        if (isSubActionsOpen) {
          itemEl.classList.add("is-actions-open");
        }

        const handleEl = doc.createElement("span");
        handleEl.className = "drag-handle drag-handle-sm";
        handleEl.textContent = "≡";
        handleEl.title = "ドラッグして並び替え";
        handleEl.setAttribute("aria-hidden", "true");
        attachPointerReorder({
          itemEl,
          handleEl,
          scopeKey: `sub:${taskKey}`,
          fromIndex: subtaskIndex,
          onReorder: (from, to) => {
            void runSafe(() => store.reorderSubtask(groupId, sectionIndex, taskIndex, from, to));
          },
        });

        const checkboxEl = doc.createElement("input");
        checkboxEl.type = "checkbox";
        checkboxEl.className = "task-checkbox";
        checkboxEl.checked = subtask.completed;
        checkboxEl.setAttribute("aria-label", `サブタスク「${subtask.title}」を完了切替`);
        checkboxEl.addEventListener("change", () => {
          void runSafe(() => store.toggleSubtask(groupId, sectionIndex, taskIndex, subtaskIndex));
        });

        const titleSpan = doc.createElement("span");
        titleSpan.className = "subtask-title";
        titleSpan.textContent = subtask.title;

        const subMoreBtn = doc.createElement("button");
        subMoreBtn.type = "button";
        subMoreBtn.className = isSubActionsOpen
          ? "mini-btn mobile-more-btn is-open"
          : "mini-btn mobile-more-btn";
        subMoreBtn.textContent = "…";
        subMoreBtn.title = "サブタスク操作を開く";
        subMoreBtn.setAttribute("aria-label", `サブタスク「${subtask.title}」の操作`);
        subMoreBtn.setAttribute("aria-expanded", isSubActionsOpen ? "true" : "false");
        subMoreBtn.addEventListener("click", () => {
          openActionKey = openActionKey === subActionKey ? null : subActionKey;
          render(store.getState());
        });

        const actionsEl = doc.createElement("div");
        actionsEl.className = "item-actions";

        const upBtn = doc.createElement("button");
        upBtn.type = "button";
        upBtn.className = "mini-btn";
        upBtn.textContent = "↑";
        upBtn.title = "上へ移動";
        upBtn.disabled = subtaskIndex === 0;
        upBtn.addEventListener("click", () => {
          if (openActionKey === subActionKey) {
            openActionKey = `sub:${taskKey}:${subtaskIndex - 1}`;
          }
          void runSafe(() =>
            store.reorderSubtask(groupId, sectionIndex, taskIndex, subtaskIndex, subtaskIndex - 1),
          );
        });

        const downBtn = doc.createElement("button");
        downBtn.type = "button";
        downBtn.className = "mini-btn";
        downBtn.textContent = "↓";
        downBtn.title = "下へ移動";
        downBtn.disabled = subtaskIndex === task.subtasks.length - 1;
        downBtn.addEventListener("click", () => {
          if (openActionKey === subActionKey) {
            openActionKey = `sub:${taskKey}:${subtaskIndex + 1}`;
          }
          void runSafe(() =>
            store.reorderSubtask(groupId, sectionIndex, taskIndex, subtaskIndex, subtaskIndex + 1),
          );
        });

        const editBtn = doc.createElement("button");
        editBtn.type = "button";
        editBtn.className = "mini-btn";
        editBtn.textContent = "✎";
        editBtn.title = "サブタスクを編集";
        editBtn.addEventListener("click", () => {
          openActionKey = null;
          if (typeof window === "undefined") {
            return;
          }
          const updated = window.prompt("サブタスクを編集", subtask.title);
          if (updated === null || updated.trim() === "" || updated.trim() === subtask.title) {
            render(store.getState());
            return;
          }
          void runSafe(() =>
            store.updateSubtask(groupId, sectionIndex, taskIndex, subtaskIndex, updated),
          );
        });

        const delBtn = doc.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini-btn danger";
        delBtn.textContent = "×";
        delBtn.title = "サブタスクを削除";
        delBtn.addEventListener("click", () => {
          openActionKey = null;
          void runSafe(() => store.deleteSubtask(groupId, sectionIndex, taskIndex, subtaskIndex));
        });

        actionsEl.append(upBtn, downBtn, editBtn, delBtn);
        itemEl.append(handleEl, checkboxEl, titleSpan, subMoreBtn, actionsEl);
        listEl.appendChild(itemEl);
      });

      containerEl.appendChild(listEl);
    }

    if (openSubtaskForms.has(taskKey)) {
      const formEl = doc.createElement("form");
      formEl.className = "subtask-add-form";

      const inputEl = doc.createElement("input");
      inputEl.type = "text";
      inputEl.className = "text-input subtask-input";
      inputEl.placeholder = "サブタスクを入力...";
      inputEl.value = subtaskDrafts.get(taskKey) ?? "";

      let isComposing = false;
      let isSubmitting = false;

      inputEl.addEventListener("compositionstart", () => {
        isComposing = true;
      });
      inputEl.addEventListener("compositionend", () => {
        isComposing = false;
      });
      inputEl.addEventListener("input", () => {
        subtaskDrafts.set(taskKey, inputEl.value);
        onUserTyping?.();
      });
      inputEl.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && (isComposing || event.isComposing)) {
          event.preventDefault();
        }
      });

      const submitBtn = doc.createElement("button");
      submitBtn.type = "submit";
      submitBtn.className = "text-btn primary-btn";
      submitBtn.textContent = "追加";

      const closeBtn = doc.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "text-btn";
      closeBtn.textContent = "閉じる";
      closeBtn.addEventListener("click", () => {
        openSubtaskForms.delete(taskKey);
        subtaskDrafts.delete(taskKey);
        if (pendingFocusSubtaskKey === taskKey) {
          pendingFocusSubtaskKey = null;
        }
        render(store.getState());
      });

      formEl.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isSubmitting || isComposing) {
          return;
        }
        const title = inputEl.value.trim();
        if (!title) {
          return;
        }
        isSubmitting = true;
        subtaskDrafts.delete(taskKey);
        inputEl.value = "";
        pendingFocusSubtaskKey = taskKey;
        void runSafe(() => store.addSubtask(groupId, sectionIndex, taskIndex, title)).finally(
          () => {
            isSubmitting = false;
          },
        );
      });

      formEl.append(inputEl, submitBtn, closeBtn);
      containerEl.appendChild(formEl);
      if (pendingFocusSubtaskKey === taskKey) {
        pendingFocusSubtaskKey = null;
        queueMicrotask(() => inputEl.focus());
      }
    }

    return containerEl;
  }

  /**
   * Open the enlarged image preview dialog using an already-resolved Blob URL.
   */
  function openImagePreview({ groupId, sectionIndex, taskIndex, imageIndex, alt, filename, url }) {
    if (!previewDialogEl || !previewImgEl || !previewTitleEl || !previewFilenameEl) {
      return;
    }
    previewTarget = { groupId, sectionIndex, taskIndex, imageIndex };
    previewTitleEl.textContent = alt || "画像プレビュー";
    previewFilenameEl.textContent = filename;
    previewImgEl.src = url;
    previewImgEl.alt = alt || filename;
    previewDialogEl.showModal();
  }

  /**
   * Build the thumbnail strip for attached task images and load cached Blobs asynchronously.
   */
  function buildTaskImagesArea(groupId, sectionIndex, taskIndex, task, generation) {
    const rowEl = doc.createElement("div");
    rowEl.className = "task-images-row";

    task.images.forEach((img, imageIndex) => {
      const filename = extractFilenameFromAssetPath(img.path);
      const wrapEl = doc.createElement("div");
      wrapEl.className = "task-image-thumb-wrap";

      const thumbBtn = doc.createElement("button");
      thumbBtn.type = "button";
      thumbBtn.className = "task-image-thumb-btn";
      thumbBtn.title = img.alt || filename || "添付画像";

      const placeholderEl = doc.createElement("span");
      placeholderEl.className = "task-image-placeholder";
      placeholderEl.textContent = filename ? "読込中..." : "未対応";
      thumbBtn.appendChild(placeholderEl);

      const removeBtn = doc.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "task-image-remove-btn";
      removeBtn.textContent = "×";
      removeBtn.title = "画像を削除";
      removeBtn.setAttribute("aria-label", `画像「${img.alt || filename}」を削除`);
      removeBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        void runSafe(() => store.removeTaskImage(groupId, sectionIndex, taskIndex, imageIndex));
      });

      wrapEl.append(thumbBtn, removeBtn);
      rowEl.appendChild(wrapEl);

      if (filename && blobUrlManager) {
        void (async () => {
          try {
            let blob = await store.getAssetBlob(filename);
            if (!blob && fetchRemoteAsset) {
              blob = await fetchRemoteAsset(filename);
            }
            if (generation !== renderGeneration) {
              return;
            }
            if (!blob) {
              placeholderEl.textContent = "未取得";
              return;
            }
            const url = blobUrlManager.getUrl(filename, blob);
            const imgEl = doc.createElement("img");
            imgEl.className = "task-image-thumb";
            imgEl.src = url;
            imgEl.alt = img.alt || filename;
            thumbBtn.replaceChildren(imgEl);
            thumbBtn.addEventListener("click", () => {
              openImagePreview({
                groupId,
                sectionIndex,
                taskIndex,
                imageIndex,
                alt: img.alt,
                filename,
                url,
              });
            });
          } catch (error) {
            console.warn("Failed to load cached asset:", filename, error);
            if (generation === renderGeneration) {
              placeholderEl.textContent = "エラー";
            }
          }
        })();
      }
    });

    return rowEl;
  }

  /**
   * Build a task card element bound to its underlying sectionIndex and taskIndex.
   */
  function buildTaskCard({
    selectedGroup,
    sectionIndex,
    entry,
    displayIndex,
    entries,
    today,
    allGroups,
    dragScopeKey,
    generation,
  }) {
    const { task, taskIndex } = entry;
    const taskKey = `${selectedGroup.id}:${sectionIndex}:${taskIndex}`;
    const taskActionKey = `task:${taskKey}`;
    const isTaskActionsOpen = openActionKey === taskActionKey;
    const canMoveToOtherGroup = allGroups.length > 1;

    const cardEl = doc.createElement("article");
    cardEl.className = "task-card";
    if (task.completed) {
      cardEl.classList.add("is-completed");
    }
    const overdue = isOverdueTask(task, today);
    if (overdue) {
      cardEl.classList.add("is-overdue");
    }
    if (isTaskActionsOpen) {
      cardEl.classList.add("is-actions-open");
    }

    const mainRowEl = doc.createElement("div");
    mainRowEl.className = "task-main-row";

    const handleEl = doc.createElement("span");
    handleEl.className = "drag-handle";
    handleEl.textContent = "≡";
    handleEl.title = "ドラッグして並び替え";
    handleEl.setAttribute("aria-hidden", "true");
    attachPointerReorder({
      itemEl: cardEl,
      handleEl,
      scopeKey: dragScopeKey,
      fromIndex: displayIndex,
      onReorder: (fromDisplay, toDisplay) => {
        const fromEntry = entries[fromDisplay];
        const toEntry = entries[toDisplay];
        if (!fromEntry || !toEntry || fromEntry.taskIndex === toEntry.taskIndex) {
          return;
        }
        void runSafe(() =>
          store.reorderTask(selectedGroup.id, sectionIndex, fromEntry.taskIndex, toEntry.taskIndex),
        );
      },
    });

    const checkboxEl = doc.createElement("input");
    checkboxEl.type = "checkbox";
    checkboxEl.className = "task-checkbox";
    checkboxEl.checked = task.completed;
    checkboxEl.setAttribute("aria-label", `タスク「${task.title}」を完了切替`);
    checkboxEl.addEventListener("change", () => {
      void runSafe(async () => {
        const result = await store.toggleTask(selectedGroup.id, sectionIndex, taskIndex, today);
        if (result.split) {
          showToast?.(`完了しました（次回: ${formatShortMonthDay(result.nextDue)}）`, {
            durationMs: 5000,
            actionLabel: "元に戻す",
            onAction: () => {
              void runSafe(async () => {
                const undone = await store.undoTaskChange(
                  selectedGroup.id,
                  result.previousMarkdown,
                  result.afterMarkdown,
                );
                if (!undone) {
                  showToast?.("他の変更があったため元に戻せませんでした", { isError: true });
                }
              });
            },
          });
        }
      });
    });

    const bodyEl = doc.createElement("div");
    bodyEl.className = "task-body";

    const titleEl = doc.createElement("span");
    titleEl.className = "task-title";
    titleEl.textContent = task.title;
    bodyEl.appendChild(titleEl);

    if (task.due || task.repeat || task.note || task.images.length > 0) {
      const metaRowEl = doc.createElement("div");
      metaRowEl.className = "task-meta-row";

      if (task.due) {
        const dueBadge = doc.createElement("span");
        dueBadge.className = overdue ? "meta-badge meta-due is-overdue" : "meta-badge meta-due";
        dueBadge.textContent = overdue ? `期限切れ: ${task.due}` : `期限: ${task.due}`;
        metaRowEl.appendChild(dueBadge);
      }

      if (task.repeat) {
        const repeatBadge = doc.createElement("span");
        repeatBadge.className = "meta-badge meta-repeat";
        repeatBadge.textContent = `🔁 ${task.repeat}`;
        metaRowEl.appendChild(repeatBadge);
      }

      if (task.note) {
        const isExpanded = openNotes.has(taskKey);
        const noteBtn = doc.createElement("button");
        noteBtn.type = "button";
        noteBtn.className = isExpanded
          ? "meta-badge meta-note-btn is-expanded"
          : "meta-badge meta-note-btn";
        noteBtn.textContent = isExpanded ? "📝 メモを隠す" : "📝 メモ";
        noteBtn.setAttribute("aria-expanded", isExpanded ? "true" : "false");
        noteBtn.addEventListener("click", () => {
          if (openNotes.has(taskKey)) {
            openNotes.delete(taskKey);
          } else {
            openNotes.add(taskKey);
          }
          render(store.getState());
        });
        metaRowEl.appendChild(noteBtn);
      }

      if (task.images.length > 0) {
        const isImagesExpanded = openImages.has(taskKey);
        const imgBtn = doc.createElement("button");
        imgBtn.type = "button";
        imgBtn.className = isImagesExpanded
          ? "meta-badge meta-image-btn is-expanded"
          : "meta-badge meta-image-btn";
        imgBtn.textContent = isImagesExpanded
          ? `🖼 画像を隠す (${task.images.length})`
          : `🖼 画像 (${task.images.length})`;
        imgBtn.setAttribute("aria-expanded", isImagesExpanded ? "true" : "false");
        imgBtn.addEventListener("click", () => {
          if (openImages.has(taskKey)) {
            openImages.delete(taskKey);
          } else {
            openImages.add(taskKey);
          }
          render(store.getState());
        });
        metaRowEl.appendChild(imgBtn);
      }

      bodyEl.appendChild(metaRowEl);
    }

    const actionsEl = doc.createElement("div");
    actionsEl.className = "item-actions";

    const prevEntry = entries[displayIndex - 1];
    const nextEntry = entries[displayIndex + 1];

    const upBtn = doc.createElement("button");
    upBtn.type = "button";
    upBtn.className = "mini-btn";
    upBtn.textContent = "↑";
    upBtn.title = "上へ移動";
    upBtn.disabled = !prevEntry;
    upBtn.addEventListener("click", () => {
      if (!prevEntry) {
        return;
      }
      if (openActionKey === taskActionKey) {
        openActionKey = `task:${selectedGroup.id}:${sectionIndex}:${prevEntry.taskIndex}`;
      }
      void runSafe(() =>
        store.reorderTask(selectedGroup.id, sectionIndex, taskIndex, prevEntry.taskIndex),
      );
    });

    const downBtn = doc.createElement("button");
    downBtn.type = "button";
    downBtn.className = "mini-btn";
    downBtn.textContent = "↓";
    downBtn.title = "下へ移動";
    downBtn.disabled = !nextEntry;
    downBtn.addEventListener("click", () => {
      if (!nextEntry) {
        return;
      }
      if (openActionKey === taskActionKey) {
        openActionKey = `task:${selectedGroup.id}:${sectionIndex}:${nextEntry.taskIndex}`;
      }
      void runSafe(() =>
        store.reorderTask(selectedGroup.id, sectionIndex, taskIndex, nextEntry.taskIndex),
      );
    });

    const addSubBtn = doc.createElement("button");
    addSubBtn.type = "button";
    addSubBtn.className = "mini-btn";
    addSubBtn.textContent = "+子";
    addSubBtn.title = "サブタスクを追加";
    addSubBtn.addEventListener("click", () => {
      openActionKey = null;
      if (openSubtaskForms.has(taskKey)) {
        openSubtaskForms.delete(taskKey);
        subtaskDrafts.delete(taskKey);
      } else {
        openSubtaskForms.add(taskKey);
        pendingFocusSubtaskKey = taskKey;
      }
      render(store.getState());
    });

    const addImgBtn = doc.createElement("button");
    addImgBtn.type = "button";
    addImgBtn.className = "mini-btn";
    addImgBtn.textContent = "🖼";
    addImgBtn.title = "画像を添付";
    addImgBtn.setAttribute("aria-label", `タスク「${task.title}」に画像を添付`);
    addImgBtn.disabled = !imageInputEl;
    addImgBtn.addEventListener("click", () => {
      if (!imageInputEl) {
        return;
      }
      openActionKey = null;
      attachTarget = {
        groupId: selectedGroup.id,
        sectionIndex,
        taskIndex,
      };
      imageInputEl.click();
    });

    const editBtn = doc.createElement("button");
    editBtn.type = "button";
    editBtn.className = "mini-btn";
    editBtn.textContent = "✎";
    editBtn.title = "タスクを編集";
    editBtn.addEventListener("click", () => {
      openActionKey = null;
      openEditDialog(selectedGroup.id, sectionIndex, taskIndex, task);
    });

    const moveBtn = doc.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "mini-btn";
    moveBtn.textContent = "⇄";
    moveBtn.title = "別グループへ移動";
    moveBtn.disabled = !canMoveToOtherGroup;
    moveBtn.addEventListener("click", () => {
      openActionKey = null;
      openMoveDialog(selectedGroup.id, sectionIndex, taskIndex, task, allGroups);
    });

    const deleteBtn = doc.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "mini-btn danger";
    deleteBtn.textContent = "×";
    deleteBtn.title = "タスクを削除";
    deleteBtn.addEventListener("click", () => {
      openActionKey = null;
      void runSafe(() => store.deleteTask(selectedGroup.id, sectionIndex, taskIndex));
    });

    const moreBtn = doc.createElement("button");
    moreBtn.type = "button";
    moreBtn.className = isTaskActionsOpen
      ? "mini-btn mobile-more-btn is-open"
      : "mini-btn mobile-more-btn";
    moreBtn.textContent = "…";
    moreBtn.title = "タスク操作を開く";
    moreBtn.setAttribute("aria-label", `タスク「${task.title}」の操作`);
    moreBtn.setAttribute("aria-expanded", isTaskActionsOpen ? "true" : "false");
    moreBtn.addEventListener("click", () => {
      openActionKey = openActionKey === taskActionKey ? null : taskActionKey;
      render(store.getState());
    });

    actionsEl.append(upBtn, downBtn, addSubBtn, addImgBtn, editBtn, moveBtn, deleteBtn);
    mainRowEl.append(handleEl, checkboxEl, bodyEl, moreBtn, actionsEl);
    cardEl.appendChild(mainRowEl);

    if (task.note && openNotes.has(taskKey)) {
      const noteBoxEl = doc.createElement("div");
      noteBoxEl.className = "task-note-box";
      noteBoxEl.textContent = task.note;
      cardEl.appendChild(noteBoxEl);
    }

    if (task.images.length > 0) {
      if (openImages.has(taskKey)) {
        cardEl.appendChild(
          buildTaskImagesArea(selectedGroup.id, sectionIndex, taskIndex, task, generation),
        );
      }
    } else {
      openImages.delete(taskKey);
    }

    if (task.subtasks.length > 0 || openSubtaskForms.has(taskKey)) {
      cardEl.appendChild(buildSubtaskArea(selectedGroup.id, sectionIndex, taskIndex, task));
    }

    return cardEl;
  }

  /**
   * Render all task sections, collapsed future tasks, and archive button state.
   * @param {ReturnType<typeof store.getState>} state
   */
  function render(state) {
    const selectedGroup = state.selectedGroup;
    const documentModel = state.selectedDocument;

    if (
      openActionKey &&
      (!selectedGroup ||
        (!openActionKey.startsWith(`task:${selectedGroup.id}:`) &&
          !openActionKey.startsWith(`sub:${selectedGroup.id}:`)))
    ) {
      openActionKey = null;
    }

    const today = formatLocalDate();
    const renderSignature = JSON.stringify({
      selectedGroupId: selectedGroup?.id ?? null,
      markdown: selectedGroup?.markdown ?? null,
      lookaheadDays: state.lookaheadDays,
      groups: state.groups.map((g) => `${g.id}:${g.name}`),
      today,
      openSubtaskForms: [...openSubtaskForms].sort(),
      openNotes: [...openNotes].sort(),
      openImages: [...openImages].sort(),
      openActionKey,
    });

    // Skip rebuilding DOM when nothing visible changed (e.g. own auto-push clearing dirty/sha),
    // preserving active input focus, typed text, and IME composition state untouched.
    if (renderSignature === lastRenderSignature) {
      return;
    }
    lastRenderSignature = renderSignature;

    renderGeneration += 1;
    const generation = renderGeneration;

    if (!selectedGroup || !documentModel) {
      blobUrlManager?.retainOnly([]);
      renderWarningsBanner([]);
      if (archiveBtnEl) {
        archiveBtnEl.hidden = true;
      }
      const hintEl = doc.createElement("p");
      hintEl.className = "empty-hint";
      hintEl.textContent = "グループを選択してください。";
      taskListRegionEl.replaceChildren(hintEl);
      return;
    }

    renderWarningsBanner(documentModel.warnings);

    // Revoke Blob URLs for assets not present in the currently rendered group.
    const renderedFilenames = new Set();
    let completedCount = 0;
    for (const section of documentModel.sections) {
      for (const task of section.tasks) {
        if (task.completed) {
          completedCount += 1;
        }
        for (const img of task.images) {
          const filename = extractFilenameFromAssetPath(img.path);
          if (filename) {
            renderedFilenames.add(filename);
          }
        }
      }
    }
    blobUrlManager?.retainOnly(renderedFilenames);
    if (archiveBtnEl) {
      archiveBtnEl.hidden = completedCount === 0;
      archiveBtnEl.textContent = `完了済みを整理 (${completedCount})`;
    }

    const fragment = doc.createDocumentFragment();
    let totalMainAndConflictVisible = 0;
    /** @type {Array<{ sectionIndex: number, taskIndex: number, task: ReturnType<typeof store.getState>["selectedDocument"]["sections"][0]["tasks"][0] }>} */
    const futureEntries = [];
    const firstMainSectionIndex = documentModel.sections.findIndex((s) => s.type === "main");
    const newestMainTaskIndex =
      firstMainSectionIndex >= 0
        ? documentModel.sections[firstMainSectionIndex].tasks.length - 1
        : -1;
    /** @type {HTMLElement | null} */
    let newestMainTaskCardEl = null;
    let newestMainTaskIsFuture = false;
    /** @type {HTMLElement | null} */
    let futureDetailsEl = null;

    documentModel.sections.forEach((section, sectionIndex) => {
      const visibleEntries = [];
      section.tasks.forEach((task, taskIndex) => {
        if (section.type === "main" && isFutureTask(task, today, state.lookaheadDays)) {
          if (sectionIndex === firstMainSectionIndex && taskIndex === newestMainTaskIndex) {
            newestMainTaskIsFuture = true;
          }
          futureEntries.push({ sectionIndex, taskIndex, task });
        } else {
          visibleEntries.push({ taskIndex, task });
        }
      });

      if (section.type === "conflict") {
        const conflictBlockEl = doc.createElement("section");
        conflictBlockEl.className = "conflict-block";
        conflictBlockEl.setAttribute("aria-label", section.heading ?? "競合した変更");

        const conflictHeaderEl = doc.createElement("div");
        conflictHeaderEl.className = "conflict-block-header";

        const titleWrapEl = doc.createElement("div");
        titleWrapEl.className = "conflict-block-title-wrap";

        const headingEl = doc.createElement("div");
        headingEl.className = "conflict-section-title";
        headingEl.textContent = section.heading ?? "⚠️ 競合した変更";

        const hintEl = doc.createElement("p");
        hintEl.className = "conflict-section-hint";
        hintEl.textContent =
          "別端末の変更と競合しました。重複タスクを削除・整理してから「解決済み」を押してください。";

        titleWrapEl.append(headingEl, hintEl);

        const resolveBtn = doc.createElement("button");
        resolveBtn.type = "button";
        resolveBtn.className = "text-btn conflict-resolve-btn";
        resolveBtn.textContent = "解決済み";
        resolveBtn.title = "競合見出しを除去して残タスクを通常リストへ統合";
        resolveBtn.addEventListener("click", () => {
          void runSafe(async () => {
            const result = await store.resolveConflictSection(selectedGroup.id, sectionIndex);
            if (result.resolved) {
              const msg =
                result.mergedTaskCount > 0
                  ? `競合を解決済みにしました（${result.mergedTaskCount} 件を通常リストへ統合）`
                  : "競合ブロックを解決済みにしました";
              showToast?.(msg, { durationMs: 3500 });
            }
          });
        });

        conflictHeaderEl.append(titleWrapEl, resolveBtn);
        conflictBlockEl.appendChild(conflictHeaderEl);

        const sectionListEl = doc.createElement("div");
        sectionListEl.className = "task-section task-section-conflict";

        if (visibleEntries.length === 0) {
          const emptyConflictEl = doc.createElement("p");
          emptyConflictEl.className = "conflict-empty-hint";
          emptyConflictEl.textContent =
            "重複タスクは整理済みです。「解決済み」を押すとこの競合枠を閉じられます。";
          sectionListEl.appendChild(emptyConflictEl);
        } else {
          visibleEntries.forEach((entry, displayIndex) => {
            totalMainAndConflictVisible += 1;
            sectionListEl.appendChild(
              buildTaskCard({
                selectedGroup,
                sectionIndex,
                entry,
                displayIndex,
                entries: visibleEntries,
                today,
                allGroups: state.groups,
                dragScopeKey: `task:${selectedGroup.id}:${sectionIndex}:active`,
                generation,
              }),
            );
          });
        }

        conflictBlockEl.appendChild(sectionListEl);
        fragment.appendChild(conflictBlockEl);
      } else if (visibleEntries.length > 0) {
        const sectionListEl = doc.createElement("div");
        sectionListEl.className = "task-section";

        visibleEntries.forEach((entry, displayIndex) => {
          totalMainAndConflictVisible += 1;
          const cardEl = buildTaskCard({
            selectedGroup,
            sectionIndex,
            entry,
            displayIndex,
            entries: visibleEntries,
            today,
            allGroups: state.groups,
            dragScopeKey: `task:${selectedGroup.id}:${sectionIndex}:active`,
            generation,
          });
          if (sectionIndex === firstMainSectionIndex && entry.taskIndex === newestMainTaskIndex) {
            newestMainTaskCardEl = cardEl;
          }
          sectionListEl.appendChild(cardEl);
        });

        fragment.appendChild(sectionListEl);
      }
    });

    if (totalMainAndConflictVisible === 0 && futureEntries.length === 0) {
      const emptyEl = doc.createElement("p");
      emptyEl.className = "empty-hint";
      emptyEl.textContent = "タスクはまだありません。下の入力欄から追加してください。";
      fragment.appendChild(emptyEl);
    } else if (totalMainAndConflictVisible === 0 && futureEntries.length > 0) {
      const emptyEl = doc.createElement("p");
      emptyEl.className = "empty-hint";
      emptyEl.textContent = "現在表示対象のタスクはありません（今後の予定は下に折りたたまれています）。";
      fragment.appendChild(emptyEl);
    }

    if (futureEntries.length > 0) {
      const detailsEl = doc.createElement("details");
      detailsEl.className = "future-details";
      detailsEl.open = openFutureGroups.has(selectedGroup.id);
      detailsEl.addEventListener("toggle", () => {
        if (detailsEl.open) {
          openFutureGroups.add(selectedGroup.id);
        } else {
          openFutureGroups.delete(selectedGroup.id);
        }
      });

      const summaryEl = doc.createElement("summary");
      summaryEl.className = "future-summary";
      summaryEl.textContent = `今後の予定（${futureEntries.length}件）`;
      detailsEl.appendChild(summaryEl);

      const futureBodyEl = doc.createElement("div");
      futureBodyEl.className = "future-details-body";

      const mainSectionIndex = futureEntries[0].sectionIndex;

      futureEntries.forEach((entry, displayIndex) => {
        futureBodyEl.appendChild(
          buildTaskCard({
            selectedGroup,
            sectionIndex: entry.sectionIndex,
            entry,
            displayIndex,
            entries: futureEntries,
            today,
            allGroups: state.groups,
            dragScopeKey: `task:${selectedGroup.id}:${mainSectionIndex}:future`,
            generation,
          }),
        );
      });

      detailsEl.appendChild(futureBodyEl);
      futureDetailsEl = detailsEl;
      fragment.appendChild(detailsEl);
    }

    // Show lookahead days control whenever tasks exist so users can adjust surfacing lead time.
    if (totalMainAndConflictVisible > 0 || futureEntries.length > 0) {
      const controlsEl = doc.createElement("div");
      controlsEl.className = "future-controls";

      const labelEl = doc.createElement("label");
      labelEl.setAttribute("for", "lookahead-days-select");
      labelEl.textContent = "未来タスクの事前表示:";

      const selectEl = doc.createElement("select");
      selectEl.id = "lookahead-days-select";
      selectEl.className = "text-input lookahead-select";
      for (const opt of LOOKAHEAD_OPTIONS) {
        const optionEl = doc.createElement("option");
        optionEl.value = String(opt.value);
        optionEl.textContent = opt.label;
        optionEl.selected = state.lookaheadDays === opt.value;
        selectEl.appendChild(optionEl);
      }
      selectEl.addEventListener("change", () => {
        const days = Number.parseInt(selectEl.value, 10);
        if (Number.isInteger(days) && days >= 0) {
          void runSafe(() => store.setLookaheadDays(days));
        }
      });

      controlsEl.append(labelEl, selectEl);
      fragment.appendChild(controlsEl);
    }

    taskListRegionEl.replaceChildren(fragment);

    if (pendingAddedReveal) {
      const reveal = pendingAddedReveal;
      pendingAddedReveal = null;
      if (reveal.groupId === selectedGroup.id) {
        if (newestMainTaskCardEl) {
          newestMainTaskCardEl.classList.add("is-just-added");
          newestMainTaskCardEl.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
        } else if (newestMainTaskIsFuture) {
          futureDetailsEl?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
          showToast?.(`「${reveal.title}」を「今後の予定」へ追加しました`, {
            durationMs: 3500,
          });
        }
      }
    }
  }

  return { render };
}
