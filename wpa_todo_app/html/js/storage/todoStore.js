// Local-first application store coordinating domain logic and persistent storage.

import {
  buildAssetMarkdownPath,
  extractFilenameFromAssetPath,
  findGarbageCollectibleAssets,
  generateAssetFilename,
} from "../domain/assets.js";
import { allocateGroupEntry, buildArchiveFilePath, createInitialGroupsData } from "../domain/groups.js";
import {
  extractReferencedAssets,
  normalizeTaskNote,
  parseTaskDocument,
  serializeTask,
  serializeTaskDocument,
} from "../domain/markdown.js";
import { resolveConflictSection as resolveConflictSectionInDocument } from "../domain/merge.js";
import {
  formatLocalDate,
  isValidDateString,
  isValidRepeatRule,
  splitRecurringTaskOnComplete,
} from "../domain/recurrence.js";
import { META_KEYS } from "./db.js";

/**
 * Reorder an item within an array and return a new array.
 * @template T
 * @param {T[]} list
 * @param {number} fromIndex
 * @param {number} toIndex
 * @returns {T[]}
 */
function moveArrayItem(list, fromIndex, toIndex) {
  if (
    fromIndex < 0 ||
    fromIndex >= list.length ||
    toIndex < 0 ||
    toIndex >= list.length ||
    fromIndex === toIndex
  ) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Ensure a parsed document has a primary "main" section and return it.
 * @param {ReturnType<typeof parseTaskDocument>} doc
 */
function ensureMainSection(doc) {
  let mainSection = doc.sections.find((section) => section.type === "main");
  if (!mainSection) {
    mainSection = { type: "main", heading: null, tasks: [] };
    doc.sections.unshift(mainSection);
  }
  return mainSection;
}

/**
 * Create the local ToDo application store backed by an injected storage adapter.
 * @param {ReturnType<import("./db.js").createMemoryStorageAdapter>} storage
 * @param {{ now?: () => string, onLocalMutation?: () => void }} [options={}]
 */
export function createTodoStore(storage, options = {}) {
  const now = options.now ?? (() => new Date().toISOString());
  let localMutationHook = options.onLocalMutation ?? null;

  /** @type {Array<{ id: string, name: string, file: string, order: number, markdown: string, sha: string | null, dirty: boolean, isNew: boolean, renamed: boolean, updatedAt: string }>} */
  let groups = [];

  /** @type {{ nextId: number, sha: string | null, dirty: boolean, deletedGroupIds: string[] }} */
  let manifestMeta = {
    nextId: 2,
    sha: null,
    dirty: false,
    deletedGroupIds: [],
  };

  /** @type {string | null} */
  let selectedGroupId = null;

  /** @type {number} */
  let lookaheadDays = 0;

  /** @type {number} */
  let pendingArchiveCount = 0;

  /** @type {number} */
  let pendingAssetCount = 0;

  /** @type {Set<(state: ReturnType<typeof getState>) => void>} */
  const listeners = new Set();

  function getSelectedGroup() {
    if (!selectedGroupId) {
      return groups[0] ?? null;
    }
    return groups.find((group) => group.id === selectedGroupId) ?? groups[0] ?? null;
  }

  function getDirtyCount() {
    const dirtyGroups = groups.filter((group) => group.dirty).length;
    return dirtyGroups + (manifestMeta.dirty ? 1 : 0) + pendingArchiveCount + pendingAssetCount;
  }

  async function refreshPendingAssetCount() {
    const allAssets = await storage.getAllAssets();
    pendingAssetCount = allAssets.filter((asset) => asset.uploaded !== true).length;
  }

  function persistUiState() {
    return storage.putMeta(META_KEYS.UI_STATE, {
      selectedGroupId,
      lookaheadDays,
    });
  }

  function getState() {
    const selectedGroup = getSelectedGroup();
    const selectedDocument = selectedGroup ? parseTaskDocument(selectedGroup.markdown) : null;
    /** @type {string[]} */
    const conflictGroupIds = [];
    const groupSnapshots = groups.map((group) => {
      const doc =
        group === selectedGroup && selectedDocument
          ? selectedDocument
          : parseTaskDocument(group.markdown);
      const groupHasConflict = doc.sections.some((section) => section.type === "conflict");
      if (groupHasConflict) {
        conflictGroupIds.push(group.id);
      }
      return {
        ...group,
        hasConflict: groupHasConflict,
      };
    });
    const selectedGroupSnapshot = selectedGroup
      ? groupSnapshots.find((group) => group.id === selectedGroup.id) ?? null
      : null;

    return {
      groups: groupSnapshots,
      selectedGroupId: selectedGroup ? selectedGroup.id : null,
      selectedGroup: selectedGroupSnapshot,
      selectedDocument,
      manifestMeta: {
        ...manifestMeta,
        deletedGroupIds: [...manifestMeta.deletedGroupIds],
      },
      lookaheadDays,
      pendingArchiveCount,
      pendingAssetCount,
      conflictGroupIds,
      hasConflict: conflictGroupIds.length > 0,
      dirtyCount: getDirtyCount(),
    };
  }

  /**
   * Notify UI listeners and optionally trigger debounced auto-sync for user edits.
   * @param {{ localMutation?: boolean }} [meta={}]
   */
  function emit(meta = {}) {
    const snapshot = getState();
    for (const listener of listeners) {
      listener(snapshot);
    }
    if (meta.localMutation) {
      localMutationHook?.();
    }
  }

  /**
   * Find a group record by ID or throw if missing.
   * @param {string} groupId
   */
  function requireGroup(groupId) {
    const found = groups.find((group) => group.id === groupId);
    if (!found) {
      throw new Error(`Group not found: "${groupId}"`);
    }
    return found;
  }

  /**
   * Parse, mutate, re-serialize, and persist a group's Markdown document.
   * @param {string} groupId
   * @param {(doc: ReturnType<typeof parseTaskDocument>) => boolean | void} mutator
   */
  async function mutateGroupDocument(groupId, mutator) {
    const group = requireGroup(groupId);
    const doc = parseTaskDocument(group.markdown);
    if (!doc.title) {
      doc.title = group.name;
    }

    const changed = mutator(doc);
    if (changed === false) {
      return;
    }

    group.markdown = serializeTaskDocument(doc);
    group.dirty = true;
    group.updatedAt = now();

    await storage.putGroup(group);
    emit({ localMutation: true });
  }

  return {
    getState,

    /**
     * Register or replace the callback invoked only on user-initiated local data mutations.
     * @param {(() => void) | null} callback
     */
    setLocalMutationHook(callback) {
      localMutationHook = callback;
    },

    /**
     * Reload in-memory state from IndexedDB after sync without triggering a localMutation event.
     */
    async reloadFromStorage() {
      const storedGroups = await storage.getAllGroups();
      const storedManifest = await storage.getMeta(META_KEYS.MANIFEST);
      const storedUiState = await storage.getMeta(META_KEYS.UI_STATE);
      const storedArchiveQueue = await storage.getAllArchiveQueue();

      if (storedGroups.length > 0) {
        groups = storedGroups;
      }
      if (storedManifest) {
        manifestMeta = {
          nextId: storedManifest.nextId,
          sha: storedManifest.sha ?? null,
          dirty: Boolean(storedManifest.dirty),
          deletedGroupIds: Array.isArray(storedManifest.deletedGroupIds)
            ? [...storedManifest.deletedGroupIds]
            : [],
        };
      }
      pendingArchiveCount = storedArchiveQueue.length;
      await refreshPendingAssetCount();

      if (!selectedGroupId || !groups.some((group) => group.id === selectedGroupId)) {
        const persistedSelectedId = storedUiState?.selectedGroupId;
        selectedGroupId =
          persistedSelectedId && groups.some((group) => group.id === persistedSelectedId)
            ? persistedSelectedId
            : groups[0]?.id ?? null;
        await persistUiState();
      }

      emit({ localMutation: false });
      return getState();
    },

    /**
     * Cache a remotely fetched image Blob in IndexedDB as already uploaded.
     * @param {string} filename
     * @param {Blob} blob
     */
    async cacheRemoteAsset(filename, blob) {
      await storage.putAsset({
        filename,
        blob,
        uploaded: true,
        size: blob?.size ?? 0,
        createdAt: now(),
      });
    },

    /**
     * Subscribe to store state changes. Returns an unsubscribe callback.
     * @param {(state: ReturnType<typeof getState>) => void} listener
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Load persisted state from storage, bootstrapping the initial Inbox if empty.
     */
    async init() {
      const storedGroups = await storage.getAllGroups();
      const storedManifest = await storage.getMeta(META_KEYS.MANIFEST);
      const storedUiState = await storage.getMeta(META_KEYS.UI_STATE);
      const storedArchiveQueue = await storage.getAllArchiveQueue();

      pendingArchiveCount = storedArchiveQueue.length;
      await refreshPendingAssetCount();
      lookaheadDays =
        Number.isInteger(storedUiState?.lookaheadDays) && storedUiState.lookaheadDays >= 0
          ? storedUiState.lookaheadDays
          : 0;

      if (storedGroups.length === 0) {
        const initial = createInitialGroupsData();
        const timestamp = now();
        groups = initial.groups.map((entry, index) => ({
          id: entry.id,
          name: entry.name,
          file: entry.file,
          order: index,
          markdown: serializeTaskDocument({
            title: entry.name,
            sections: [{ type: "main", heading: null, tasks: [] }],
          }),
          sha: null,
          dirty: false,
          isNew: false,
          renamed: false,
          updatedAt: timestamp,
        }));
        manifestMeta = {
          nextId: initial.nextId,
          sha: null,
          dirty: false,
          deletedGroupIds: [],
        };
        selectedGroupId = groups[0].id;

        await storage.putGroups(groups);
        await storage.putMeta(META_KEYS.MANIFEST, manifestMeta);
        await persistUiState();
      } else {
        groups = storedGroups;
        manifestMeta = storedManifest
          ? {
              nextId: storedManifest.nextId,
              sha: storedManifest.sha ?? null,
              dirty: Boolean(storedManifest.dirty),
              deletedGroupIds: Array.isArray(storedManifest.deletedGroupIds)
                ? [...storedManifest.deletedGroupIds]
                : [],
            }
          : {
              nextId: groups.length + 1,
              sha: null,
              dirty: false,
              deletedGroupIds: [],
            };

        const preferredId = storedUiState?.selectedGroupId;
        selectedGroupId =
          preferredId && groups.some((group) => group.id === preferredId)
            ? preferredId
            : groups[0].id;
      }

      emit();
      return getState();
    },

    /**
     * Switch the active group and remember the selection locally.
     * @param {string} groupId
     */
    async selectGroup(groupId) {
      requireGroup(groupId);
      if (selectedGroupId === groupId) {
        return;
      }
      selectedGroupId = groupId;
      await persistUiState();
      emit();
    },

    /**
     * Set how many days ahead future tasks surface into the main list.
     * @param {number} days
     */
    async setLookaheadDays(days) {
      if (!Number.isInteger(days) || days < 0) {
        throw new RangeError(`lookaheadDays must be a non-negative integer: ${days}`);
      }
      if (lookaheadDays === days) {
        return;
      }
      lookaheadDays = days;
      await persistUiState();
      emit();
    },

    /**
     * Create a new group with 4-digit ID allocation and select it.
     * @param {string} name
     * @param {string} [slug=""]
     */
    async createGroup(name, slug = "") {
      const trimmedName = String(name ?? "").trim();
      if (!trimmedName) {
        throw new Error("Group name must not be empty.");
      }

      const { entry, nextId } = allocateGroupEntry(manifestMeta.nextId, trimmedName, slug);
      const record = {
        id: entry.id,
        name: entry.name,
        file: entry.file,
        order: groups.length,
        markdown: serializeTaskDocument({
          title: entry.name,
          sections: [{ type: "main", heading: null, tasks: [] }],
        }),
        sha: null,
        dirty: true,
        isNew: true,
        renamed: false,
        updatedAt: now(),
      };

      groups.push(record);
      manifestMeta.nextId = nextId;
      manifestMeta.dirty = true;
      selectedGroupId = record.id;

      await storage.putGroup(record);
      await storage.putMeta(META_KEYS.MANIFEST, manifestMeta);
      await persistUiState();
      emit({ localMutation: true });
      return { ...record };
    },

    /**
     * Rename a group and keep its Markdown H1 title synchronized.
     * @param {string} groupId
     * @param {string} newName
     */
    async renameGroup(groupId, newName) {
      const trimmedName = String(newName ?? "").trim();
      if (!trimmedName) {
        throw new Error("Group name must not be empty.");
      }

      const group = requireGroup(groupId);
      if (group.name === trimmedName) {
        return;
      }

      const doc = parseTaskDocument(group.markdown);
      doc.title = trimmedName;

      group.name = trimmedName;
      group.markdown = serializeTaskDocument(doc);
      group.dirty = true;
      group.renamed = true;
      group.updatedAt = now();
      manifestMeta.dirty = true;

      await storage.putGroup(group);
      await storage.putMeta(META_KEYS.MANIFEST, manifestMeta);
      emit({ localMutation: true });
    },

    /**
     * Reorder groups and persist the updated sequence.
     * @param {number} fromIndex
     * @param {number} toIndex
     */
    async reorderGroup(fromIndex, toIndex) {
      const reordered = moveArrayItem(groups, fromIndex, toIndex);
      if (reordered === groups) {
        return;
      }
      groups = reordered.map((group, index) => ({
        ...group,
        order: index,
      }));
      manifestMeta.dirty = true;

      await storage.putGroups(groups);
      await storage.putMeta(META_KEYS.MANIFEST, manifestMeta);
      emit({ localMutation: true });
    },

    /**
     * Delete a group unless it is the last remaining group.
     * @param {string} groupId
     */
    async deleteGroup(groupId) {
      if (groups.length <= 1) {
        throw new Error("Cannot delete the last remaining group.");
      }
      const target = requireGroup(groupId);
      groups = groups
        .filter((group) => group.id !== groupId)
        .map((group, index) => ({ ...group, order: index }));

      if (!target.isNew && !manifestMeta.deletedGroupIds.includes(target.id)) {
        manifestMeta.deletedGroupIds.push(target.id);
      }
      manifestMeta.dirty = true;

      if (selectedGroupId === groupId) {
        selectedGroupId = groups[0].id;
      }

      await storage.deleteGroup(groupId);
      await storage.putGroups(groups);
      await storage.putMeta(META_KEYS.MANIFEST, manifestMeta);
      await persistUiState();
      emit({ localMutation: true });
    },

    /**
     * Add a new task to the primary section of a group.
     * @param {string} groupId
     * @param {{ title: string, due?: string | null, repeat?: string | null, note?: string }} input
     */
    async addTask(groupId, input) {
      const trimmedTitle = String(input?.title ?? "").trim();
      if (!trimmedTitle) {
        throw new Error("Task title must not be empty.");
      }
      const due = input?.due && isValidDateString(input.due) ? input.due : null;
      const repeat = input?.repeat && isValidRepeatRule(input.repeat) ? input.repeat : null;
      const note = normalizeTaskNote(input?.note);

      await mutateGroupDocument(groupId, (doc) => {
        const mainSection = ensureMainSection(doc);
        mainSection.tasks.push({
          title: trimmedTitle,
          completed: false,
          due,
          repeat,
          note,
          subtasks: [],
          images: [],
        });
      });
    },

    /**
     * Update an existing task's title, due date, repeat rule, and/or note.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {{ title?: string, due?: string | null, repeat?: string | null, note?: string }} patch
     */
    async updateTask(groupId, sectionIndex, taskIndex, patch) {
      await mutateGroupDocument(groupId, (doc) => {
        const task = doc.sections[sectionIndex]?.tasks[taskIndex];
        if (!task) {
          return false;
        }
        if (patch.title !== undefined) {
          const trimmed = String(patch.title).trim();
          if (!trimmed) {
            throw new Error("Task title must not be empty.");
          }
          task.title = trimmed;
        }
        if (patch.due !== undefined) {
          task.due = patch.due && isValidDateString(patch.due) ? patch.due : null;
        }
        if (patch.repeat !== undefined) {
          task.repeat = patch.repeat && isValidRepeatRule(patch.repeat) ? patch.repeat : null;
        }
        if (patch.note !== undefined) {
          task.note = normalizeTaskNote(patch.note);
        }
        return true;
      });
    },

    /**
     * Toggle a task checkbox.
     * Checking off an incomplete recurring task immediately splits it into a completed
     * instance and a freshly scheduled next instance, returning undo metadata.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {string} [completedDate]
     * @returns {Promise<{ split: false } | { split: true, nextDue: string, previousMarkdown: string, afterMarkdown: string }>}
     */
    async toggleTask(groupId, sectionIndex, taskIndex, completedDate) {
      const group = requireGroup(groupId);
      const previousMarkdown = group.markdown;
      const doc = parseTaskDocument(previousMarkdown);
      if (!doc.title) {
        doc.title = group.name;
      }

      const section = doc.sections[sectionIndex];
      const task = section?.tasks[taskIndex];
      if (!section || !task) {
        return { split: false };
      }

      if (!task.completed && isValidRepeatRule(task.repeat)) {
        const effectiveDate =
          completedDate && isValidDateString(completedDate) ? completedDate : formatLocalDate();
        const { completedTask, nextTask } = splitRecurringTaskOnComplete(task, effectiveDate);
        if (nextTask) {
          section.tasks.splice(taskIndex, 1, completedTask, nextTask);
          const afterMarkdown = serializeTaskDocument(doc);
          group.markdown = afterMarkdown;
          group.dirty = true;
          group.updatedAt = now();
          await storage.putGroup(group);
          emit({ localMutation: true });

          return {
            split: true,
            nextDue: /** @type {string} */ (nextTask.due),
            previousMarkdown,
            afterMarkdown,
          };
        }
      }

      task.completed = !task.completed;
      group.markdown = serializeTaskDocument(doc);
      group.dirty = true;
      group.updatedAt = now();
      await storage.putGroup(group);
      emit({ localMutation: true });
      return { split: false };
    },

    /**
     * Safely undo a recent group Markdown mutation (e.g. recurring task split)
     * only if no subsequent edit has changed the group's Markdown.
     * @param {string} groupId
     * @param {string} previousMarkdown
     * @param {string} expectedCurrentMarkdown
     * @returns {Promise<boolean>}
     */
    async undoTaskChange(groupId, previousMarkdown, expectedCurrentMarkdown) {
      const group = requireGroup(groupId);
      if (group.markdown !== expectedCurrentMarkdown) {
        return false;
      }
      group.markdown = previousMarkdown;
      group.dirty = true;
      group.updatedAt = now();
      await storage.putGroup(group);
      emit({ localMutation: true });
      return true;
    },

    /**
     * Resolve a conflict section by removing its `## ` heading and merging remaining tasks
     * into the group's primary section (spec 4 and 7.1).
     * @param {string} groupId
     * @param {number} sectionIndex
     * @returns {Promise<{ resolved: boolean, mergedTaskCount: number }>}
     */
    async resolveConflictSection(groupId, sectionIndex) {
      const group = requireGroup(groupId);
      const doc = parseTaskDocument(group.markdown);
      if (!doc.title) {
        doc.title = group.name;
      }

      const target = doc.sections[sectionIndex];
      if (!target || target.type !== "conflict") {
        return { resolved: false, mergedTaskCount: 0 };
      }

      const mergedTaskCount = target.tasks.length;
      const resolvedDoc = resolveConflictSectionInDocument(doc, sectionIndex);
      group.markdown = serializeTaskDocument(resolvedDoc);
      group.dirty = true;
      group.updatedAt = now();

      await storage.putGroup(group);
      emit({ localMutation: true });

      return { resolved: true, mergedTaskCount };
    },

    /**
     * Remove a task from a group.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     */
    async deleteTask(groupId, sectionIndex, taskIndex) {
      await mutateGroupDocument(groupId, (doc) => {
        const section = doc.sections[sectionIndex];
        if (!section || !section.tasks[taskIndex]) {
          return false;
        }
        section.tasks.splice(taskIndex, 1);
        return true;
      });
    },

    /**
     * Reorder a task within the same section.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} fromIndex
     * @param {number} toIndex
     */
    async reorderTask(groupId, sectionIndex, fromIndex, toIndex) {
      await mutateGroupDocument(groupId, (doc) => {
        const section = doc.sections[sectionIndex];
        if (!section) {
          return false;
        }
        const reordered = moveArrayItem(section.tasks, fromIndex, toIndex);
        if (reordered === section.tasks) {
          return false;
        }
        section.tasks = reordered;
        return true;
      });
    },

    /**
     * Move a task (with subtasks and image links) to another group.
     * Both source and destination groups are updated atomically and marked dirty.
     * @param {string} fromGroupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {string} toGroupId
     */
    async moveTaskToGroup(fromGroupId, sectionIndex, taskIndex, toGroupId) {
      if (fromGroupId === toGroupId) {
        return;
      }

      const sourceGroup = requireGroup(fromGroupId);
      const targetGroup = requireGroup(toGroupId);

      const sourceDoc = parseTaskDocument(sourceGroup.markdown);
      if (!sourceDoc.title) {
        sourceDoc.title = sourceGroup.name;
      }
      const sourceSection = sourceDoc.sections[sectionIndex];
      if (!sourceSection || !sourceSection.tasks[taskIndex]) {
        return;
      }

      const [movedTask] = sourceSection.tasks.splice(taskIndex, 1);

      const targetDoc = parseTaskDocument(targetGroup.markdown);
      if (!targetDoc.title) {
        targetDoc.title = targetGroup.name;
      }
      const targetMainSection = ensureMainSection(targetDoc);
      targetMainSection.tasks.push(movedTask);

      const timestamp = now();
      sourceGroup.markdown = serializeTaskDocument(sourceDoc);
      sourceGroup.dirty = true;
      sourceGroup.updatedAt = timestamp;

      targetGroup.markdown = serializeTaskDocument(targetDoc);
      targetGroup.dirty = true;
      targetGroup.updatedAt = timestamp;

      await storage.putGroups([sourceGroup, targetGroup]);
      emit({ localMutation: true });
    },

    /**
     * Move all completed tasks in a group into the yearly archiveQueue and remove them
     * from the active group Markdown (two-stage archive per spec 5.3).
     * @param {string} groupId
     * @param {number} [year=new Date().getFullYear()]
     * @returns {Promise<{ archivedCount: number, archiveFile: string | null }>}
     */
    async archiveCompletedTasks(groupId, year = new Date().getFullYear()) {
      const group = requireGroup(groupId);
      const doc = parseTaskDocument(group.markdown);
      if (!doc.title) {
        doc.title = group.name;
      }

      const completedTasks = [];
      for (const section of doc.sections) {
        const remaining = [];
        for (const task of section.tasks) {
          if (task.completed) {
            completedTasks.push(task);
          } else {
            remaining.push(task);
          }
        }
        section.tasks = remaining;
      }

      if (completedTasks.length === 0) {
        return { archivedCount: 0, archiveFile: null };
      }

      const archiveFile = buildArchiveFilePath(group.id, year);
      const markdownBlock = completedTasks.map((task) => serializeTask(task)).join("\n");
      const timestamp = now();

      await storage.enqueueArchive({
        groupId: group.id,
        groupName: group.name,
        archiveFile,
        year,
        markdownBlock,
        taskCount: completedTasks.length,
        createdAt: timestamp,
      });

      group.markdown = serializeTaskDocument(doc);
      group.dirty = true;
      group.updatedAt = timestamp;
      pendingArchiveCount += 1;

      await storage.putGroup(group);
      emit({ localMutation: true });

      return {
        archivedCount: completedTasks.length,
        archiveFile,
      };
    },

    /**
     * Save a compressed JPEG Blob in IndexedDB assets store and link it to a task.
     * Retries filename generation if the candidate already exists locally.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {{ filename: string, blob: Blob, alt: string, randomFn?: () => number }} assetInput
     * @returns {Promise<{ filename: string }>}
     */
    async attachTaskImage(groupId, sectionIndex, taskIndex, assetInput) {
      const group = requireGroup(groupId);
      const doc = parseTaskDocument(group.markdown);
      if (!doc.title) {
        doc.title = group.name;
      }
      const task = doc.sections[sectionIndex]?.tasks[taskIndex];
      if (!task) {
        throw new Error("Target task not found for image attachment.");
      }

      let filename = assetInput.filename;
      const datePrefixMatch = /^(\d{4})(\d{2})(\d{2})_/.exec(filename);
      const retryDate = datePrefixMatch
        ? `${datePrefixMatch[1]}-${datePrefixMatch[2]}-${datePrefixMatch[3]}`
        : formatLocalDate();

      const maxRetries = 10;
      for (let attempt = 0; attempt < maxRetries; attempt += 1) {
        const existsInStore = (await storage.getAsset(filename)) !== undefined;
        const existsInGroups = groups.some((g) => extractReferencedAssets(g.markdown).has(filename));
        if (!existsInStore && !existsInGroups) {
          break;
        }
        if (attempt === maxRetries - 1) {
          throw new Error("Failed to allocate a unique asset filename.");
        }
        filename = generateAssetFilename(retryDate, assetInput.randomFn);
      }

      const timestamp = now();
      await storage.putAsset({
        filename,
        blob: assetInput.blob,
        uploaded: false,
        size: assetInput.blob?.size ?? 0,
        createdAt: timestamp,
      });

      task.images.push({
        alt: assetInput.alt || "添付画像",
        path: buildAssetMarkdownPath(filename),
      });

      group.markdown = serializeTaskDocument(doc);
      group.dirty = true;
      group.updatedAt = timestamp;

      await storage.putGroup(group);
      await refreshPendingAssetCount();
      emit({ localMutation: true });

      return { filename };
    },

    /**
     * Remove an image link from a task.
     * If the image was never uploaded and is no longer referenced anywhere locally,
     * delete the orphaned local Blob from IndexedDB.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {number} imageIndex
     */
    async removeTaskImage(groupId, sectionIndex, taskIndex, imageIndex) {
      const group = requireGroup(groupId);
      const doc = parseTaskDocument(group.markdown);
      if (!doc.title) {
        doc.title = group.name;
      }
      const task = doc.sections[sectionIndex]?.tasks[taskIndex];
      if (!task || !task.images[imageIndex]) {
        return;
      }

      const [removed] = task.images.splice(imageIndex, 1);
      group.markdown = serializeTaskDocument(doc);
      group.dirty = true;
      group.updatedAt = now();

      await storage.putGroup(group);

      const removedFilename = extractFilenameFromAssetPath(removed.path);
      if (removedFilename) {
        const assetRecord = await storage.getAsset(removedFilename);
        if (assetRecord && assetRecord.uploaded !== true) {
          const stillReferencedInGroups = groups.some((g) =>
            extractReferencedAssets(g.markdown).has(removedFilename),
          );
          const archiveItems = await storage.getAllArchiveQueue();
          const stillReferencedInArchive = archiveItems.some((item) =>
            extractReferencedAssets(`# archive\n\n${item.markdownBlock}\n`).has(removedFilename),
          );
          if (!stillReferencedInGroups && !stillReferencedInArchive) {
            await storage.deleteAsset(removedFilename);
          }
        }
      }

      await refreshPendingAssetCount();
      emit({ localMutation: true });
    },

    /**
     * Retrieve a cached image Blob from IndexedDB by filename.
     * @param {string} filename
     * @returns {Promise<Blob | null>}
     */
    async getAssetBlob(filename) {
      const record = await storage.getAsset(filename);
      return record?.blob ?? null;
    },

    /**
     * Delete uploaded local asset caches that are no longer referenced by any active group (spec 6.1).
     * @returns {Promise<{ removedFiles: string[] }>}
     */
    async runLocalAssetGc() {
      const allAssets = await storage.getAllAssets();
      const activeMarkdowns = groups.map((group) => group.markdown);
      const removable = findGarbageCollectibleAssets(allAssets, activeMarkdowns);

      for (const filename of removable) {
        await storage.deleteAsset(filename);
      }
      await refreshPendingAssetCount();
      return { removedFiles: removable };
    },

    /**
     * Apply the result of a remote repository bootstrap (spec 6.5) to local IndexedDB.
     * Preserves any existing local edits if the user already created tasks before connecting.
     * @param {{ groupsData: { nextId: number, groups: Array<{ id: string, name: string, file: string }> }, inboxMarkdown: string, inboxSha: string, groupsSha: string }} bootstrapResult
     */
    async applyBootstrappedRepository(bootstrapResult) {
      const { groupsData, inboxMarkdown, inboxSha, groupsSha } = bootstrapResult;
      const inboxEntry = groupsData.groups[0];
      const timestamp = now();

      const hasExistingLocalEdits =
        groups.length > 1 ||
        groups.some((group) => {
          if (group.dirty || group.isNew) {
            return true;
          }
          const doc = parseTaskDocument(group.markdown);
          return doc.sections.some((section) => section.tasks.length > 0);
        });

      if (!hasExistingLocalEdits) {
        groups = [
          {
            id: inboxEntry.id,
            name: inboxEntry.name,
            file: inboxEntry.file,
            order: 0,
            markdown: inboxMarkdown,
            sha: inboxSha,
            dirty: false,
            isNew: false,
            renamed: false,
            updatedAt: timestamp,
          },
        ];
        manifestMeta = {
          nextId: groupsData.nextId,
          sha: groupsSha,
          dirty: false,
          deletedGroupIds: [],
        };
        selectedGroupId = inboxEntry.id;
      } else {
        // Attach the newly created remote SHAs while preserving local tasks/groups for Phase 7 push.
        const existingInbox = groups.find((group) => group.id === inboxEntry.id);
        if (existingInbox) {
          existingInbox.sha = inboxSha;
          existingInbox.isNew = false;
          existingInbox.dirty = true;
        }
        manifestMeta.sha = groupsSha;
        manifestMeta.nextId = Math.max(manifestMeta.nextId, groupsData.nextId);
        manifestMeta.dirty = true;
      }

      await storage.putGroups(groups);
      await storage.putMeta(META_KEYS.MANIFEST, manifestMeta);
      await persistUiState();
      emit();
    },

    /**
     * Add a subtask under an existing task.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {string} title
     */
    async addSubtask(groupId, sectionIndex, taskIndex, title) {
      const trimmedTitle = String(title ?? "").trim();
      if (!trimmedTitle) {
        throw new Error("Subtask title must not be empty.");
      }

      await mutateGroupDocument(groupId, (doc) => {
        const task = doc.sections[sectionIndex]?.tasks[taskIndex];
        if (!task) {
          return false;
        }
        task.subtasks.push({
          title: trimmedTitle,
          completed: false,
        });
        return true;
      });
    },

    /**
     * Update the title of an existing subtask.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {number} subtaskIndex
     * @param {string} title
     */
    async updateSubtask(groupId, sectionIndex, taskIndex, subtaskIndex, title) {
      const trimmedTitle = String(title ?? "").trim();
      if (!trimmedTitle) {
        throw new Error("Subtask title must not be empty.");
      }

      await mutateGroupDocument(groupId, (doc) => {
        const subtask = doc.sections[sectionIndex]?.tasks[taskIndex]?.subtasks[subtaskIndex];
        if (!subtask) {
          return false;
        }
        subtask.title = trimmedTitle;
        return true;
      });
    },

    /**
     * Toggle a subtask checkbox.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {number} subtaskIndex
     */
    async toggleSubtask(groupId, sectionIndex, taskIndex, subtaskIndex) {
      await mutateGroupDocument(groupId, (doc) => {
        const subtask = doc.sections[sectionIndex]?.tasks[taskIndex]?.subtasks[subtaskIndex];
        if (!subtask) {
          return false;
        }
        subtask.completed = !subtask.completed;
        return true;
      });
    },

    /**
     * Delete a subtask from a task.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {number} subtaskIndex
     */
    async deleteSubtask(groupId, sectionIndex, taskIndex, subtaskIndex) {
      await mutateGroupDocument(groupId, (doc) => {
        const task = doc.sections[sectionIndex]?.tasks[taskIndex];
        if (!task || !task.subtasks[subtaskIndex]) {
          return false;
        }
        task.subtasks.splice(subtaskIndex, 1);
        return true;
      });
    },

    /**
     * Reorder a subtask within its parent task.
     * @param {string} groupId
     * @param {number} sectionIndex
     * @param {number} taskIndex
     * @param {number} fromIndex
     * @param {number} toIndex
     */
    async reorderSubtask(groupId, sectionIndex, taskIndex, fromIndex, toIndex) {
      await mutateGroupDocument(groupId, (doc) => {
        const task = doc.sections[sectionIndex]?.tasks[taskIndex];
        if (!task) {
          return false;
        }
        const reordered = moveArrayItem(task.subtasks, fromIndex, toIndex);
        if (reordered === task.subtasks) {
          return false;
        }
        task.subtasks = reordered;
        return true;
      });
    },
  };
}
