// Pure domain logic for groups.json parsing, validation, formatting, and ID allocation.

const GROUP_ID_DIGITS = 4;

/**
 * Sanitize an optional user-provided slug into ASCII filename-safe characters.
 * Returns an empty string when no valid ASCII characters remain.
 * @param {string} rawSlug
 * @returns {string}
 */
export function sanitizeSlug(rawSlug) {
  if (typeof rawSlug !== "string") {
    return "";
  }
  return rawSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "");
}

/**
 * Format a numeric group ID with 4-digit zero padding and an optional slug.
 * Numbers >= 10000 are preserved without truncation.
 * @param {number} num
 * @param {string} [slug=""]
 * @returns {string}
 */
export function formatGroupId(num, slug = "") {
  if (!Number.isInteger(num) || num < 1) {
    throw new RangeError(`Group ID number must be a positive integer: ${num}`);
  }
  const prefix = String(num).padStart(GROUP_ID_DIGITS, "0");
  const safeSlug = sanitizeSlug(slug);
  return safeSlug ? `${prefix}_${safeSlug}` : prefix;
}

/**
 * Parse a group ID into its leading numeric sequence and optional slug.
 * Accepts any digit length to remain backward/forward compatible.
 * @param {string} groupId
 * @returns {{ number: number, slug: string } | null}
 */
export function parseGroupId(groupId) {
  if (typeof groupId !== "string") {
    return null;
  }
  const match = /^(\d+)(?:_(.+))?$/.exec(groupId);
  if (!match) {
    return null;
  }
  const num = Number.parseInt(match[1], 10);
  if (!Number.isInteger(num) || num < 1) {
    return null;
  }
  return {
    number: num,
    slug: match[2] ?? "",
  };
}

/**
 * Build the repository-relative Markdown path for a task group.
 * @param {string} groupId
 * @returns {string}
 */
export function buildTaskFilePath(groupId) {
  return `tasks/${groupId}.md`;
}

/**
 * Build the repository-relative yearly archive Markdown path for a task group.
 * @param {string} groupId
 * @param {number|string} year
 * @returns {string}
 */
export function buildArchiveFilePath(groupId, year) {
  return `archive/${groupId}_${year}.md`;
}

/**
 * Allocate a new group manifest entry and the incremented nextId.
 * @param {number} nextId
 * @param {string} name
 * @param {string} [slug=""]
 * @returns {{ entry: { id: string, name: string, file: string }, nextId: number }}
 */
export function allocateGroupEntry(nextId, name, slug = "") {
  if (typeof name !== "string" || name.trim().length === 0) {
    throw new TypeError("Group name must be a non-empty string.");
  }
  const id = formatGroupId(nextId, slug);
  return {
    entry: {
      id,
      name: name.trim(),
      file: buildTaskFilePath(id),
    },
    nextId: nextId + 1,
  };
}

/**
 * Create the initial groups.json structure for repository bootstrap.
 * @returns {{ nextId: number, groups: Array<{ id: string, name: string, file: string }> }}
 */
export function createInitialGroupsData() {
  const { entry, nextId } = allocateGroupEntry(1, "インボックス", "inbox");
  return {
    nextId,
    groups: [entry],
  };
}

/**
 * Validate the parsed groups.json structure according to specification section 7.3.
 * @param {unknown} data
 * @returns {{ ok: true, data: { nextId: number, groups: Array<{ id: string, name: string, file: string }> } } | { ok: false, kind: "schema", message: string }}
 */
export function validateGroupsData(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return {
      ok: false,
      kind: "schema",
      message: "Root value must be a JSON object.",
    };
  }

  const record = /** @type {Record<string, unknown>} */ (data);
  if (!Number.isInteger(record.nextId) || /** @type {number} */ (record.nextId) < 1) {
    return {
      ok: false,
      kind: "schema",
      message: '"nextId" must be a positive integer.',
    };
  }

  if (!Array.isArray(record.groups)) {
    return {
      ok: false,
      kind: "schema",
      message: '"groups" must be an array.',
    };
  }

  const seenIds = new Set();
  const normalizedGroups = [];

  for (let i = 0; i < record.groups.length; i += 1) {
    const item = record.groups[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return {
        ok: false,
        kind: "schema",
        message: `groups[${i}] must be an object.`,
      };
    }

    const entry = /** @type {Record<string, unknown>} */ (item);
    for (const field of ["id", "name", "file"]) {
      if (typeof entry[field] !== "string" || entry[field].trim().length === 0) {
        return {
          ok: false,
          kind: "schema",
          message: `groups[${i}].${field} must be a non-empty string.`,
        };
      }
    }

    const id = /** @type {string} */ (entry.id);
    if (seenIds.has(id)) {
      return {
        ok: false,
        kind: "schema",
        message: `Duplicate group id "${id}" found in groups[${i}].`,
      };
    }
    seenIds.add(id);

    normalizedGroups.push({
      id,
      name: /** @type {string} */ (entry.name),
      file: /** @type {string} */ (entry.file),
    });
  }

  return {
    ok: true,
    data: {
      nextId: /** @type {number} */ (record.nextId),
      groups: normalizedGroups,
    },
  };
}

/**
 * Safely parse and validate a raw groups.json string without throwing.
 * @param {string} rawText
 * @returns {{ ok: true, data: { nextId: number, groups: Array<{ id: string, name: string, file: string }> } } | { ok: false, kind: "syntax" | "schema", message: string }}
 */
export function parseGroupsJson(rawText) {
  if (typeof rawText !== "string") {
    return {
      ok: false,
      kind: "syntax",
      message: "Input must be a JSON string.",
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    return {
      ok: false,
      kind: "syntax",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  return validateGroupsData(parsed);
}

/**
 * Serialize validated groups data with 2-space indentation and a trailing newline.
 * @param {{ nextId: number, groups: Array<{ id: string, name: string, file: string }> }} data
 * @returns {string}
 */
export function serializeGroupsJson(data) {
  const result = validateGroupsData(data);
  if (!result.ok) {
    throw new Error(`Invalid groups data: ${result.message}`);
  }
  return `${JSON.stringify(result.data, null, 2)}\n`;
}
