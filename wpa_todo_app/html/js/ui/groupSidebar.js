// Group sidebar and group management modal controller.

import { buildTaskFilePath, formatGroupId } from "../domain/groups.js";
import { attachPointerReorder } from "./pointerReorder.js";

/**
 * Initialize the group sidebar UI and group create/rename dialog.
 * @param {{
 *   doc: Document,
 *   store: ReturnType<import("../storage/todoStore.js").createTodoStore>,
 *   onGroupSelected?: () => void,
 *   onError?: (err: unknown) => void
 * }} params
 */
export function initGroupSidebar({ doc, store, onGroupSelected, onError }) {
  const groupListEl = doc.getElementById("group-list");
  const addGroupBtn = doc.getElementById("add-group-btn");
  const currentGroupNameEl = doc.getElementById("current-group-name");
  const currentGroupIdEl = doc.getElementById("current-group-id");
  const currentGroupConflictBadgeEl = doc.getElementById("current-group-conflict-badge");

  const dialogEl = /** @type {HTMLDialogElement | null} */ (doc.getElementById("group-dialog"));
  const formEl = /** @type {HTMLFormElement | null} */ (doc.getElementById("group-dialog-form"));
  const dialogTitleEl = doc.getElementById("group-dialog-title");
  const nameInputEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("group-name-input"));
  const slugFieldEl = doc.getElementById("group-slug-field");
  const slugInputEl = /** @type {HTMLInputElement | null} */ (doc.getElementById("group-slug-input"));
  const idPreviewEl = doc.getElementById("group-id-preview");
  const cancelBtnEl = doc.getElementById("group-dialog-cancel");

  if (!groupListEl || !addGroupBtn || !currentGroupNameEl || !currentGroupIdEl) {
    return { render() {} };
  }

  /** @type {{ mode: "create" | "rename", groupId: string | null }} */
  let dialogMode = { mode: "create", groupId: null };
  /** @type {string | null} */
  let openGroupActionId = null;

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

  function updateIdPreview() {
    if (!idPreviewEl || !slugInputEl) {
      return;
    }
    const nextId = store.getState().manifestMeta.nextId;
    const previewId = formatGroupId(nextId, slugInputEl.value);
    idPreviewEl.textContent = `作成ファイル: ${buildTaskFilePath(previewId)} (ID: ${previewId})`;
  }

  function openCreateDialog() {
    if (!dialogEl || !nameInputEl || !slugInputEl || !slugFieldEl || !dialogTitleEl) {
      return;
    }
    dialogMode = { mode: "create", groupId: null };
    dialogTitleEl.textContent = "新しいグループを作成";
    nameInputEl.value = "";
    slugInputEl.value = "";
    slugFieldEl.hidden = false;
    updateIdPreview();
    dialogEl.showModal();
    nameInputEl.focus();
  }

  if (slugInputEl) {
    slugInputEl.addEventListener("input", updateIdPreview);
  }

  /**
   * @param {{ id: string, name: string }} group
   */
  function openRenameDialog(group) {
    if (!dialogEl || !nameInputEl || !slugInputEl || !slugFieldEl || !dialogTitleEl) {
      return;
    }
    dialogMode = { mode: "rename", groupId: group.id };
    dialogTitleEl.textContent = "グループ名を変更";
    nameInputEl.value = group.name;
    slugInputEl.value = "";
    slugFieldEl.hidden = true;
    dialogEl.showModal();
    nameInputEl.focus();
    nameInputEl.select();
  }

  addGroupBtn.disabled = false;
  addGroupBtn.addEventListener("click", openCreateDialog);

  if (cancelBtnEl && dialogEl) {
    cancelBtnEl.addEventListener("click", () => dialogEl.close());
  }

  if (formEl && dialogEl && nameInputEl && slugInputEl) {
    formEl.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = nameInputEl.value.trim();
      if (!name) {
        return;
      }

      if (dialogMode.mode === "create") {
        const slug = slugInputEl.value;
        dialogEl.close();
        void runSafe(async () => {
          await store.createGroup(name, slug);
          onGroupSelected?.();
        });
      } else if (dialogMode.groupId) {
        const targetId = dialogMode.groupId;
        dialogEl.close();
        void runSafe(() => store.renameGroup(targetId, name));
      }
    });
  }

  /**
   * Render the group list and active group header from store state.
   * @param {ReturnType<typeof store.getState>} state
   */
  function render(state) {
    if (state.selectedGroup) {
      currentGroupNameEl.textContent = state.selectedGroup.name;
      currentGroupIdEl.textContent = `ID: ${state.selectedGroup.id}`;
      if (currentGroupConflictBadgeEl) {
        currentGroupConflictBadgeEl.hidden = !state.selectedGroup.hasConflict;
      }
    } else {
      currentGroupNameEl.textContent = "グループなし";
      currentGroupIdEl.textContent = "ID: ---";
      if (currentGroupConflictBadgeEl) {
        currentGroupConflictBadgeEl.hidden = true;
      }
    }

    const fragment = doc.createDocumentFragment();
    const totalGroups = state.groups.length;

    state.groups.forEach((group, index) => {
      const isGroupActionsOpen = openGroupActionId === group.id;
      const rowEl = doc.createElement("div");
      rowEl.className = "group-item";
      if (group.id === state.selectedGroupId) {
        rowEl.classList.add("is-active");
      }
      if (group.hasConflict) {
        rowEl.classList.add("has-conflict");
      }
      if (isGroupActionsOpen) {
        rowEl.classList.add("is-actions-open");
      }

      const handleEl = doc.createElement("span");
      handleEl.className = "drag-handle";
      handleEl.textContent = "≡";
      handleEl.title = "ドラッグして並び替え";
      handleEl.setAttribute("aria-hidden", "true");

      attachPointerReorder({
        itemEl: rowEl,
        handleEl,
        scopeKey: "groups",
        fromIndex: index,
        onReorder: (from, to) => {
          void runSafe(() => store.reorderGroup(from, to));
        },
      });

      const selectBtn = doc.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "group-select-btn";
      selectBtn.setAttribute("aria-current", group.id === state.selectedGroupId ? "true" : "false");

      const nameSpan = doc.createElement("span");
      nameSpan.className = "group-item-name";
      nameSpan.textContent = group.name;
      selectBtn.appendChild(nameSpan);

      if (group.hasConflict) {
        const conflictBadge = doc.createElement("span");
        conflictBadge.className = "conflict-badge";
        conflictBadge.title = "コンフリクトが発生しています";
        conflictBadge.textContent = "⚠️ 競合";
        selectBtn.appendChild(conflictBadge);
      }

      if (group.dirty) {
        const dirtyDot = doc.createElement("span");
        dirtyDot.className = "dirty-dot";
        dirtyDot.title = "未同期の変更あり";
        dirtyDot.textContent = "●";
        selectBtn.appendChild(dirtyDot);
      }

      selectBtn.addEventListener("click", () => {
        void runSafe(async () => {
          await store.selectGroup(group.id);
          onGroupSelected?.();
        });
      });

      const groupMoreBtn = doc.createElement("button");
      groupMoreBtn.type = "button";
      groupMoreBtn.className = isGroupActionsOpen
        ? "mini-btn mobile-more-btn is-open"
        : "mini-btn mobile-more-btn";
      groupMoreBtn.textContent = "…";
      groupMoreBtn.title = "グループ操作を開く";
      groupMoreBtn.setAttribute("aria-label", `グループ「${group.name}」の操作`);
      groupMoreBtn.setAttribute("aria-expanded", isGroupActionsOpen ? "true" : "false");
      groupMoreBtn.addEventListener("click", () => {
        openGroupActionId = openGroupActionId === group.id ? null : group.id;
        render(store.getState());
      });

      const actionsEl = doc.createElement("div");
      actionsEl.className = "group-item-actions";

      const upBtn = doc.createElement("button");
      upBtn.type = "button";
      upBtn.className = "mini-btn";
      upBtn.textContent = "↑";
      upBtn.title = "上へ移動";
      upBtn.setAttribute("aria-label", `${group.name} を上へ移動`);
      upBtn.disabled = index === 0;
      upBtn.addEventListener("click", () => {
        void runSafe(() => store.reorderGroup(index, index - 1));
      });

      const downBtn = doc.createElement("button");
      downBtn.type = "button";
      downBtn.className = "mini-btn";
      downBtn.textContent = "↓";
      downBtn.title = "下へ移動";
      downBtn.setAttribute("aria-label", `${group.name} を下へ移動`);
      downBtn.disabled = index === totalGroups - 1;
      downBtn.addEventListener("click", () => {
        void runSafe(() => store.reorderGroup(index, index + 1));
      });

      const renameBtn = doc.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "mini-btn";
      renameBtn.textContent = "✎";
      renameBtn.title = "名前を変更";
      renameBtn.setAttribute("aria-label", `${group.name} の名前を変更`);
      renameBtn.addEventListener("click", () => {
        openGroupActionId = null;
        openRenameDialog(group);
      });

      const deleteBtn = doc.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "mini-btn danger";
      deleteBtn.textContent = "×";
      deleteBtn.title = "削除";
      deleteBtn.setAttribute("aria-label", `${group.name} を削除`);
      deleteBtn.disabled = totalGroups <= 1;
      deleteBtn.addEventListener("click", () => {
        openGroupActionId = null;
        if (typeof window !== "undefined" && !window.confirm(`グループ「${group.name}」を削除しますか？`)) {
          render(store.getState());
          return;
        }
        void runSafe(() => store.deleteGroup(group.id));
      });

      actionsEl.append(upBtn, downBtn, renameBtn, deleteBtn);
      rowEl.append(handleEl, selectBtn, groupMoreBtn, actionsEl);
      fragment.appendChild(rowEl);
    });

    groupListEl.replaceChildren(fragment);
  }

  return { render };
}
