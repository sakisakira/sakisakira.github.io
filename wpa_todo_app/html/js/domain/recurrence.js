// Pure domain logic for timezone-safe date math, recurrence rules, and task visibility.

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const REPEAT_RULE_PATTERN = /^(?:daily|weekly|monthly|yearly|after-([1-9]\d*)d)$/;

/**
 * Return whether the given Gregorian year is a leap year.
 * @param {number} year
 * @returns {boolean}
 */
export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Return the number of calendar days in a given year and 1-based month.
 * @param {number} year
 * @param {number} month
 * @returns {number}
 */
export function getDaysInMonth(year, month) {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

/**
 * Parse a YYYY-MM-DD string into integer date components, or null if invalid.
 * @param {string} dateStr
 * @returns {{ year: number, month: number, day: number } | null}
 */
export function parseDateParts(dateStr) {
  if (typeof dateStr !== "string") {
    return null;
  }
  const match = DATE_PATTERN.exec(dateStr);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (month < 1 || month > 12) {
    return null;
  }
  const maxDay = getDaysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    return null;
  }

  return { year, month, day };
}

/**
 * Format integer date parts into a YYYY-MM-DD string.
 * @param {{ year: number, month: number, day: number }} parts
 * @returns {string}
 */
export function formatDateParts(parts) {
  const y = String(parts.year).padStart(4, "0");
  const m = String(parts.month).padStart(2, "0");
  const d = String(parts.day).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Format a Date instance into local "YYYY-MM-DD".
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function formatLocalDate(date = new Date()) {
  return formatDateParts({
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  });
}

/**
 * Format a Date instance into local "YYYY-MM-DD HH:mm".
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function formatLocalDateTime(date = new Date()) {
  const datePart = formatLocalDate(date);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${datePart} ${hh}:${mm}`;
}

/**
 * Validate whether a string represents a real YYYY-MM-DD calendar date.
 * @param {unknown} dateStr
 * @returns {boolean}
 */
export function isValidDateString(dateStr) {
  return typeof dateStr === "string" && parseDateParts(dateStr) !== null;
}

/**
 * Compare two validated YYYY-MM-DD date strings (-1, 0, or 1).
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1}
 */
export function compareDateStrings(a, b) {
  if (!isValidDateString(a) || !isValidDateString(b)) {
    throw new TypeError(`Invalid date string comparison: "${a}" vs "${b}"`);
  }
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/**
 * Add an integer number of days to a YYYY-MM-DD date without local timezone drift.
 * @param {string} dateStr
 * @param {number} days
 * @returns {string}
 */
export function addDays(dateStr, days) {
  const parts = parseDateParts(dateStr);
  if (!parts) {
    throw new TypeError(`Invalid date string: "${dateStr}"`);
  }
  if (!Number.isInteger(days)) {
    throw new TypeError(`Days offset must be an integer: ${days}`);
  }
  const utcDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return formatDateParts({
    year: utcDate.getUTCFullYear(),
    month: utcDate.getUTCMonth() + 1,
    day: utcDate.getUTCDate(),
  });
}

/**
 * Add months to a YYYY-MM-DD date, clamping to the last day of the target month.
 * @param {string} dateStr
 * @param {number} months
 * @returns {string}
 */
export function addMonthsClamped(dateStr, months) {
  const parts = parseDateParts(dateStr);
  if (!parts) {
    throw new TypeError(`Invalid date string: "${dateStr}"`);
  }
  if (!Number.isInteger(months)) {
    throw new TypeError(`Months offset must be an integer: ${months}`);
  }

  const totalMonths = parts.year * 12 + (parts.month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (((totalMonths % 12) + 12) % 12) + 1;
  const targetDay = Math.min(parts.day, getDaysInMonth(targetYear, targetMonth));

  return formatDateParts({
    year: targetYear,
    month: targetMonth,
    day: targetDay,
  });
}

/**
 * Add years to a YYYY-MM-DD date, clamping Feb 29 to Feb 28 on non-leap years.
 * @param {string} dateStr
 * @param {number} years
 * @returns {string}
 */
export function addYearsClamped(dateStr, years) {
  const parts = parseDateParts(dateStr);
  if (!parts) {
    throw new TypeError(`Invalid date string: "${dateStr}"`);
  }
  if (!Number.isInteger(years)) {
    throw new TypeError(`Years offset must be an integer: ${years}`);
  }

  const targetYear = parts.year + years;
  const targetDay = Math.min(parts.day, getDaysInMonth(targetYear, parts.month));

  return formatDateParts({
    year: targetYear,
    month: parts.month,
    day: targetDay,
  });
}

/**
 * Validate whether a string matches a supported repeat rule.
 * @param {unknown} rule
 * @returns {boolean}
 */
export function isValidRepeatRule(rule) {
  return typeof rule === "string" && REPEAT_RULE_PATTERN.test(rule);
}

/**
 * Calculate the next due date for a recurring task.
 * Schedule-based rules use currentDue (falling back to completedDate);
 * after-Nd rules always calculate from completedDate.
 * @param {string | null} currentDue
 * @param {string} repeatRule
 * @param {string} completedDate
 * @returns {string}
 */
export function calculateNextDueDate(currentDue, repeatRule, completedDate) {
  if (!isValidDateString(completedDate)) {
    throw new TypeError(`Invalid completedDate: "${completedDate}"`);
  }
  const match = typeof repeatRule === "string" ? REPEAT_RULE_PATTERN.exec(repeatRule) : null;
  if (!match) {
    throw new TypeError(`Invalid repeat rule: "${repeatRule}"`);
  }

  if (match[1]) {
    const afterDays = Number.parseInt(match[1], 10);
    return addDays(completedDate, afterDays);
  }

  const baseDate = currentDue && isValidDateString(currentDue) ? currentDue : completedDate;

  switch (repeatRule) {
    case "daily":
      return addDays(baseDate, 1);
    case "weekly":
      return addDays(baseDate, 7);
    case "monthly":
      return addMonthsClamped(baseDate, 1);
    case "yearly":
      return addYearsClamped(baseDate, 1);
    default:
      throw new TypeError(`Unsupported repeat rule: "${repeatRule}"`);
  }
}

/**
 * Deep-clone a task object so domain operations remain immutable.
 * @param {{ title: string, completed: boolean, due: string | null, repeat: string | null, subtasks?: Array<{ title: string, completed: boolean }>, images?: Array<{ alt: string, path: string }> }} task
 */
function cloneTask(task) {
  return {
    title: task.title,
    completed: Boolean(task.completed),
    due: task.due ?? null,
    repeat: task.repeat ?? null,
    note: typeof task.note === "string" ? task.note : "",
    subtasks: Array.isArray(task.subtasks)
      ? task.subtasks.map((sub) => ({ title: sub.title, completed: Boolean(sub.completed) }))
      : [],
    images: Array.isArray(task.images)
      ? task.images.map((img) => ({ alt: img.alt, path: img.path }))
      : [],
  };
}

/**
 * Split a recurring task when checked off into:
 * 1) completedTask: checked off with repeat removed
 * 2) nextTask: unchecked with next due date, repeat preserved, subtasks reset, images copied
 * Non-recurring tasks return nextTask = null.
 * @param {{ title: string, completed: boolean, due: string | null, repeat: string | null, subtasks?: Array<{ title: string, completed: boolean }>, images?: Array<{ alt: string, path: string }> }} task
 * @param {string} completedDate
 * @returns {{ completedTask: ReturnType<typeof cloneTask>, nextTask: ReturnType<typeof cloneTask> | null }}
 */
export function splitRecurringTaskOnComplete(task, completedDate) {
  const baseClone = cloneTask(task);
  if (!isValidRepeatRule(baseClone.repeat)) {
    return {
      completedTask: {
        ...baseClone,
        completed: true,
      },
      nextTask: null,
    };
  }

  const nextDue = calculateNextDueDate(baseClone.due, baseClone.repeat, completedDate);
  const completedTask = {
    ...baseClone,
    completed: true,
    repeat: null,
  };

  const nextTask = {
    title: baseClone.title,
    completed: false,
    due: nextDue,
    repeat: baseClone.repeat,
    note: baseClone.note,
    subtasks: baseClone.subtasks.map((sub) => ({
      title: sub.title,
      completed: false,
    })),
    images: baseClone.images.map((img) => ({
      alt: img.alt,
      path: img.path,
    })),
  };

  return { completedTask, nextTask };
}

/**
 * Determine whether an incomplete task belongs in the collapsed future section.
 * @param {{ completed: boolean, due: string | null }} task
 * @param {string} todayDate
 * @param {number} [lookaheadDays=0]
 * @returns {boolean}
 */
export function isFutureTask(task, todayDate, lookaheadDays = 0) {
  if (!isValidDateString(todayDate)) {
    throw new TypeError(`Invalid todayDate: "${todayDate}"`);
  }
  if (!Number.isInteger(lookaheadDays) || lookaheadDays < 0) {
    throw new RangeError(`lookaheadDays must be a non-negative integer: ${lookaheadDays}`);
  }
  if (task.completed || !task.due || !isValidDateString(task.due)) {
    return false;
  }
  const threshold = lookaheadDays > 0 ? addDays(todayDate, lookaheadDays) : todayDate;
  return compareDateStrings(task.due, threshold) > 0;
}

/**
 * Determine whether an incomplete task is overdue relative to todayDate.
 * @param {{ completed: boolean, due: string | null }} task
 * @param {string} todayDate
 * @returns {boolean}
 */
export function isOverdueTask(task, todayDate) {
  if (!isValidDateString(todayDate)) {
    throw new TypeError(`Invalid todayDate: "${todayDate}"`);
  }
  if (task.completed || !task.due || !isValidDateString(task.due)) {
    return false;
  }
  return compareDateStrings(task.due, todayDate) < 0;
}
