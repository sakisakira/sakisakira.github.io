// Pure domain logic for Markdown and groups.json conflict resolution.

import { buildTaskFilePath, formatGroupId, parseGroupId } from "./groups.js";
import { parseTaskDocument, serializeTask, serializeTaskDocument } from "./markdown.js";

/**
 * Merge conflicting remote and local Markdown documents without losing local changes.
 * Tasks already identically present in remoteMd are deduplicated.
 * Remaining local tasks are appended under a formal `## ` conflict section.
 * @param {string} remoteMd
 * @param {string} localMd
 * @param {string} timestampLabel - Formatted local timestamp (e.g. "2026-11-28 11:45")
 * @returns {{ markdown: string, hasConflict: boolean, addedCount: number }}
 */
export function mergeConflictedMarkdown(remoteMd, localMd, timestampLabel) {
  const remoteDoc = parseTaskDocument(remoteMd);
  const localDoc = parseTaskDocument(localMd);

  const remoteTaskFingerprints = new Set();
  for (const section of remoteDoc.sections) {
    for (const task of section.tasks) {
      remoteTaskFingerprints.add(serializeTask(task));
    }
  }

  const diffTasks = [];
  const addedFingerprints = new Set();

  for (const section of localDoc.sections) {
    for (const task of section.tasks) {
      const fingerprint = serializeTask(task);
      if (remoteTaskFingerprints.has(fingerprint) || addedFingerprints.has(fingerprint)) {
        continue;
      }
      addedFingerprints.add(fingerprint);
      diffTasks.push(task);
    }
  }

  if (diffTasks.length === 0) {
    return {
      markdown: serializeTaskDocument(remoteDoc),
      hasConflict: false,
      addedCount: 0,
    };
  }

  remoteDoc.sections.push({
    type: "conflict",
    heading: `⚠️ 競合した変更 (${timestampLabel})`,
    tasks: diffTasks,
  });

  return {
    markdown: serializeTaskDocument(remoteDoc),
    hasConflict: true,
    addedCount: diffTasks.length,
  };
}

/**
 * Resolve a conflict section by merging its tasks into the primary section and removing its `## ` heading.
 * Returns a new document object without mutating the input.
 * @param {{ title: string, sections: Array<{ type: "main" | "conflict", heading: string | null, tasks: Array<unknown> }> }} doc
 * @param {number} sectionIndex
 */
export function resolveConflictSection(doc, sectionIndex) {
  const clonedSections = doc.sections.map((section) => ({
    ...section,
    tasks: [...section.tasks],
  }));

  const target = clonedSections[sectionIndex];
  if (!target || target.type !== "conflict") {
    return {
      title: doc.title,
      sections: clonedSections,
    };
  }

  let mainSection = clonedSections.find((section) => section.type === "main");
  if (!mainSection) {
    mainSection = { type: "main", heading: null, tasks: [] };
    clonedSections.unshift(mainSection);
    sectionIndex += 1;
  }

  mainSection.tasks.push(...target.tasks);
  clonedSections.splice(sectionIndex, 1);

  return {
    title: doc.title,
    sections: clonedSections,
  };
}

/**
 * Merge remote and local groups.json manifests.
 * - Remote group order and entries form the base.
 * - Locally renamed groups overwrite matching remote group names.
 * - Locally created groups (newGroupIds) are appended; colliding IDs/numbers/files
 *   are automatically renumbered using nextId while preserving their slug.
 * @param {{ nextId: number, groups: Array<{ id: string, name: string, file: string }> }} remoteData
 * @param {{ nextId: number, groups: Array<{ id: string, name: string, file: string }> }} localData
 * @param {{ newGroupIds?: Iterable<string>, renamedGroupIds?: Iterable<string> }} [options={}]
 * @returns {{ data: { nextId: number, groups: Array<{ id: string, name: string, file: string }> }, renumbered: Array<{ oldId: string, newId: string, oldFile: string, newFile: string }> }}
 */
export function mergeGroupsManifest(remoteData, localData, options = {}) {
  const newGroupIdSet = new Set(options.newGroupIds ?? []);
  const renamedGroupIdSet = new Set(options.renamedGroupIds ?? []);

  const localById = new Map();
  for (const entry of localData.groups) {
    localById.set(entry.id, entry);
  }

  const mergedGroups = [];
  const usedIds = new Set();
  const usedFiles = new Set();
  const usedNumbers = new Set();

  for (const remoteEntry of remoteData.groups) {
    const localEntry = localById.get(remoteEntry.id);
    const name =
      localEntry && renamedGroupIdSet.has(remoteEntry.id)
        ? localEntry.name
        : remoteEntry.name;

    const entry = {
      id: remoteEntry.id,
      name,
      file: remoteEntry.file,
    };
    mergedGroups.push(entry);
    usedIds.add(entry.id);
    usedFiles.add(entry.file);

    const parsed = parseGroupId(entry.id);
    if (parsed) {
      usedNumbers.add(parsed.number);
    }
  }

  let nextId = Math.max(remoteData.nextId, localData.nextId);
  const renumbered = [];

  for (const localEntry of localData.groups) {
    if (!newGroupIdSet.has(localEntry.id)) {
      continue;
    }

    const parsed = parseGroupId(localEntry.id);
    const hasCollision =
      usedIds.has(localEntry.id) ||
      usedFiles.has(localEntry.file) ||
      (parsed !== null && usedNumbers.has(parsed.number));

    if (!hasCollision) {
      const entry = {
        id: localEntry.id,
        name: localEntry.name,
        file: localEntry.file,
      };
      mergedGroups.push(entry);
      usedIds.add(entry.id);
      usedFiles.add(entry.file);
      if (parsed) {
        usedNumbers.add(parsed.number);
        if (parsed.number >= nextId) {
          nextId = parsed.number + 1;
        }
      }
      continue;
    }

    while (usedNumbers.has(nextId)) {
      nextId += 1;
    }

    const slug = parsed ? parsed.slug : "";
    const newId = formatGroupId(nextId, slug);
    const newFile = buildTaskFilePath(newId);

    mergedGroups.push({
      id: newId,
      name: localEntry.name,
      file: newFile,
    });

    usedIds.add(newId);
    usedFiles.add(newFile);
    usedNumbers.add(nextId);
    renumbered.push({
      oldId: localEntry.id,
      newId,
      oldFile: localEntry.file,
      newFile,
    });
    nextId += 1;
  }

  return {
    data: {
      nextId,
      groups: mergedGroups,
    },
    renumbered,
  };
}
