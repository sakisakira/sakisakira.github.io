// Pure domain logic for strict Markdown task list parsing and serialization.

import { isValidDateString, isValidRepeatRule } from "./recurrence.js";

const TRAILING_DUE_PATTERN = /\s+`due:(\d{4}-\d{2}-\d{2})`$/;
const TRAILING_REPEAT_PATTERN = /\s+`repeat:(daily|weekly|monthly|yearly|after-[1-9]\d*d)`$/;
const TRAILING_ANY_META_PATTERN = /\s+(`(?:due|repeat):[^`]*`)$/;
const NOTE_LINE_PATTERN = /^  >(?: (.*))?$/;
export const ASSET_PATH_PATTERN = /^\.\.\/assets\/([^/?#]+)$/;

/**
 * Normalize a task note string: unify line endings to LF, strip leading/trailing blank lines,
 * and return an empty string when no non-whitespace content remains.
 * @param {unknown} rawNote
 * @returns {string}
 */
export function normalizeTaskNote(rawNote) {
  if (typeof rawNote !== "string") {
    return "";
  }
  const normalized = rawNote.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) {
    return "";
  }
  const lines = normalized.split("\n");
  let start = 0;
  let end = lines.length - 1;
  while (start <= end && lines[start].trim() === "") {
    start += 1;
  }
  while (end >= start && lines[end].trim() === "") {
    end -= 1;
  }
  return lines.slice(start, end + 1).join("\n");
}

/**
 * Extract trailing backtick metadata tokens (due / repeat) from a task line.
 * Tokens appearing inside the middle of the title are ignored to prevent false matches.
 * Malformed trailing due/repeat tokens are kept inside title and reported in invalidTokens.
 * @param {string} rawText
 * @returns {{ title: string, due: string | null, repeat: string | null, invalidTokens: string[] }}
 */
export function extractTrailingMetadata(rawText) {
  let remaining = rawText.trimEnd();
  let due = null;
  let repeat = null;

  while (true) {
    if (repeat === null) {
      const repeatMatch = TRAILING_REPEAT_PATTERN.exec(remaining);
      if (repeatMatch && isValidRepeatRule(repeatMatch[1])) {
        repeat = repeatMatch[1];
        remaining = remaining.slice(0, repeatMatch.index);
        continue;
      }
    }

    if (due === null) {
      const dueMatch = TRAILING_DUE_PATTERN.exec(remaining);
      if (dueMatch && isValidDateString(dueMatch[1])) {
        due = dueMatch[1];
        remaining = remaining.slice(0, dueMatch.index);
        continue;
      }
    }

    break;
  }

  // Inspect trailing malformed due/repeat tokens without removing them from title.
  const invalidTokens = [];
  let probe = remaining;
  while (true) {
    const anyMatch = TRAILING_ANY_META_PATTERN.exec(probe);
    if (!anyMatch) {
      break;
    }
    const token = anyMatch[1];
    const isValidDue = TRAILING_DUE_PATTERN.test(anyMatch[0]) && isValidDateString(token.slice(5, -1));
    const isValidRepeat = TRAILING_REPEAT_PATTERN.test(anyMatch[0]) && isValidRepeatRule(token.slice(8, -1));
    if (!isValidDue && !isValidRepeat) {
      invalidTokens.unshift(token);
    }
    probe = probe.slice(0, anyMatch.index);
  }

  return {
    title: remaining,
    due,
    repeat,
    invalidTokens,
  };
}

/**
 * Parse a Markdown task document into an in-memory structured representation.
 * Supports:
 * - `# Group Title`
 * - `## Conflict Heading`
 * - `- [ ] / - [x] Task` with trailing `due:` and `repeat:` tokens
 * - `  > Note line` (optional multiline task note)
 * - `  - [ ] / - [x] Subtask`
 * - `  - ![alt](../assets/filename.jpg)`
 * Non-empty unrecognized lines and malformed trailing metadata tokens are recorded in `warnings`.
 * @param {string} markdownText
 * @returns {{ title: string, sections: Array<{ type: "main" | "conflict", heading: string | null, tasks: Array<{ title: string, completed: boolean, due: string | null, repeat: string | null, note: string, subtasks: Array<{ title: string, completed: boolean }>, images: Array<{ alt: string, path: string }> }> }>, warnings: Array<{ line: number, kind: "unrecognized_line" | "invalid_metadata", text: string }> }}
 */
export function parseTaskDocument(markdownText) {
  const normalized = String(markdownText ?? "").replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  const mainSection = {
    type: /** @type {"main"} */ ("main"),
    heading: null,
    tasks: [],
  };

  const doc = {
    title: "",
    sections: [mainSection],
    warnings: [],
  };

  let currentSection = mainSection;
  let currentTask = null;
  let foundTitle = false;
  /** @type {Map<object, string[]>} */
  const noteLinesByTask = new Map();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineNumber = i + 1;

    if (line.trim() === "") {
      continue;
    }

    if (!foundTitle && line.startsWith("# ")) {
      doc.title = line.slice(2).trim();
      foundTitle = true;
      continue;
    }

    if (line.startsWith("## ")) {
      const conflictSection = {
        type: /** @type {"conflict"} */ ("conflict"),
        heading: line.slice(3).trim(),
        tasks: [],
      };
      doc.sections.push(conflictSection);
      currentSection = conflictSection;
      currentTask = null;
      continue;
    }

    const taskMatch = /^- \[([ xX])\] (.*)$/.exec(line);
    if (taskMatch) {
      const completed = taskMatch[1].toLowerCase() === "x";
      const { title, due, repeat, invalidTokens } = extractTrailingMetadata(taskMatch[2]);
      const task = {
        title,
        completed,
        due,
        repeat,
        note: "",
        subtasks: [],
        images: [],
      };
      currentSection.tasks.push(task);
      currentTask = task;

      for (const token of invalidTokens) {
        doc.warnings.push({
          line: lineNumber,
          kind: "invalid_metadata",
          text: token,
        });
      }
      continue;
    }

    if (currentTask) {
      const noteMatch = NOTE_LINE_PATTERN.exec(line);
      if (noteMatch) {
        let noteLines = noteLinesByTask.get(currentTask);
        if (!noteLines) {
          noteLines = [];
          noteLinesByTask.set(currentTask, noteLines);
        }
        noteLines.push(noteMatch[1] ?? "");
        continue;
      }

      const subtaskMatch = /^  - \[([ xX])\] (.*)$/.exec(line);
      if (subtaskMatch) {
        currentTask.subtasks.push({
          title: subtaskMatch[2],
          completed: subtaskMatch[1].toLowerCase() === "x",
        });
        continue;
      }

      const imageMatch = /^  - !\[([^\]]*)\]\(([^)]+)\)$/.exec(line);
      if (imageMatch) {
        currentTask.images.push({
          alt: imageMatch[1],
          path: imageMatch[2],
        });
        continue;
      }
    }

    doc.warnings.push({
      line: lineNumber,
      kind: "unrecognized_line",
      text: line,
    });
  }

  for (const [task, noteLines] of noteLinesByTask.entries()) {
    task.note = normalizeTaskNote(noteLines.join("\n"));
  }

  return doc;
}

/**
 * Serialize a single task (including note, subtasks, and image links) into Markdown lines.
 * Metadata tokens are always emitted in `due:` -> `repeat:` order.
 * Child lines are emitted in note -> subtasks -> images order.
 * @param {{ title: string, completed: boolean, due?: string | null, repeat?: string | null, note?: string, subtasks?: Array<{ title: string, completed: boolean }>, images?: Array<{ alt: string, path: string }> }} task
 * @returns {string}
 */
export function serializeTask(task) {
  const checkbox = task.completed ? "x" : " ";
  const parts = [`- [${checkbox}] ${task.title}`];

  if (task.due && isValidDateString(task.due)) {
    parts.push(`\`due:${task.due}\``);
  }
  if (task.repeat && isValidRepeatRule(task.repeat)) {
    parts.push(`\`repeat:${task.repeat}\``);
  }

  const lines = [parts.join(" ")];

  const normalizedNote = normalizeTaskNote(task.note);
  if (normalizedNote) {
    for (const noteLine of normalizedNote.split("\n")) {
      lines.push(noteLine === "" ? "  >" : `  > ${noteLine}`);
    }
  }

  if (Array.isArray(task.subtasks)) {
    for (const sub of task.subtasks) {
      const subBox = sub.completed ? "x" : " ";
      lines.push(`  - [${subBox}] ${sub.title}`);
    }
  }

  if (Array.isArray(task.images)) {
    for (const img of task.images) {
      lines.push(`  - ![${img.alt}](${img.path})`);
    }
  }

  return lines.join("\n");
}

/**
 * Serialize a structured task document back into specification-compliant Markdown.
 * @param {{ title: string, sections: Array<{ type: "main" | "conflict", heading: string | null, tasks: Array<Parameters<typeof serializeTask>[0]> }> }} doc
 * @returns {string}
 */
export function serializeTaskDocument(doc) {
  const chunks = [];
  const header = `# ${doc.title ?? ""}`;

  const sections = Array.isArray(doc.sections) && doc.sections.length > 0
    ? doc.sections
    : [{ type: "main", heading: null, tasks: [] }];

  let hasBodyContent = false;

  for (const section of sections) {
    const taskLines = Array.isArray(section.tasks)
      ? section.tasks.map((task) => serializeTask(task))
      : [];

    if (section.type === "conflict") {
      const blockLines = [`## ${section.heading ?? ""}`, ...taskLines];
      chunks.push(blockLines.join("\n"));
      hasBodyContent = true;
    } else if (taskLines.length > 0) {
      chunks.push(taskLines.join("\n"));
      hasBodyContent = true;
    }
  }

  if (!hasBodyContent) {
    return `${header}\n\n`;
  }

  return `${header}\n\n${chunks.join("\n\n")}\n`;
}

/**
 * Extract all referenced asset filenames (`../assets/<filename>`) from a Markdown text.
 * Used by local image cache GC after synchronization.
 * @param {string} markdownText
 * @returns {Set<string>}
 */
export function extractReferencedAssets(markdownText) {
  const doc = parseTaskDocument(markdownText);
  const filenames = new Set();

  for (const section of doc.sections) {
    for (const task of section.tasks) {
      for (const img of task.images) {
        const match = ASSET_PATH_PATTERN.exec(img.path.trim());
        if (match) {
          filenames.add(match[1]);
        }
      }
    }
  }

  return filenames;
}
