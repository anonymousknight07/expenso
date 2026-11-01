import {
  startOfWeek,
  endOfWeek,
  subWeeks,
  subDays,
  format,
} from "date-fns";
import {
  getPayCycleRange,
  getCurrentCycleKey,
  getCycleKeyForDate,
  shiftCycleKey,
  toLocalDateStr,
  PayCycleType,
} from "../../utils/dateUtils";
import { DateRangeResult } from "../dateService";

export interface CycleSettings {
  payCycleType: PayCycleType;
  salaryDay: number;
}

export const DEFAULT_CYCLE_SETTINGS: CycleSettings = { payCycleType: "calendar", salaryDay: 28 };

export interface ResolvedPeriod extends DateRangeResult {
  /** Canonical phrase that was recognised, e.g. "last pay cycle", "september 2026". */
  phrase: string;
  /** Which rule produced it, so replies can explain how the range was chosen. */
  kind: "day" | "week" | "month" | "pay_cycle" | "rolling" | "year" | "all";
}

const MONTH_NAMES = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const MONTH_PATTERN =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";

const pad = (n: number) => String(n).padStart(2, "0");
const fmtDay = (s: string) => format(new Date(`${s}T00:00:00`), "d MMM yyyy");

function monthRange(year: number, monthIndex: number, phrase: string, label: string): ResolvedPeriod {
  const key = `${year}-${pad(monthIndex + 1)}`;
  const r = getPayCycleRange(key, "calendar", 1);
  return { startDateStr: r.startDateStr, endDateStr: r.endDateStr, label, phrase, kind: "month" };
}

function cycleRange(key: string, settings: CycleSettings, phrase: string, prefix: string): ResolvedPeriod {
  const r = getPayCycleRange(key, settings.payCycleType, settings.salaryDay);
  return {
    startDateStr: r.startDateStr,
    endDateStr: r.endDateStr,
    label: `${prefix} (${fmtDay(r.startDateStr)} – ${fmtDay(r.endDateStr)})`,
    phrase,
    kind: "pay_cycle",
  };
}

/**
 * Finds every period mentioned in a message, in order of appearance.
 * Used for comparisons ("this month vs last month", "September and October").
 */
export function resolveAllPeriods(
  text: string,
  referenceDate: Date = new Date(),
  settings: CycleSettings = DEFAULT_CYCLE_SETTINGS
): ResolvedPeriod[] {
  const lower = ` ${text.toLowerCase()} `;
  const found: { index: number; period: ResolvedPeriod }[] = [];
  const add = (re: RegExp, build: (m: RegExpExecArray) => ResolvedPeriod | null) => {
    const g = new RegExp(re.source, "g");
    let m: RegExpExecArray | null;
    while ((m = g.exec(lower))) {
      const p = build(m);
      if (p && !found.some((f) => f.index === m!.index)) found.push({ index: m.index, period: p });
    }
  };

  const todayStr = toLocalDateStr(referenceDate);
  const currentKey = getCurrentCycleKey(settings.payCycleType, settings.salaryDay, referenceDate);
  const cycleWord = "(?:pay\\s*cycle|salary\\s*cycle|pay\\s*period|cycle)";

  // Pay cycles (checked before months so "last pay cycle" isn't read as anything else)
  add(new RegExp(`\\b(?:last|previous|prior)\\s+${cycleWord}`), () =>
    cycleRange(shiftCycleKey(currentKey, -1), settings, "last pay cycle", "your last pay cycle"));
  add(new RegExp(`\\b(?:this|current|present|ongoing)\\s+${cycleWord}`), () =>
    cycleRange(currentKey, settings, "this pay cycle", "this pay cycle"));
  add(/\bsince (?:my )?(?:last )?(?:salary|payday|pay day)\b/, () =>
    cycleRange(currentKey, settings, "this pay cycle", "since your last payday"));

  add(/\btoday\b/, () => ({ startDateStr: todayStr, endDateStr: todayStr, label: "today", phrase: "today", kind: "day" }));
  add(/\byesterday\b/, () => {
    const y = toLocalDateStr(subDays(referenceDate, 1));
    return { startDateStr: y, endDateStr: y, label: "yesterday", phrase: "yesterday", kind: "day" };
  });
  add(/\b(?:last|previous|past)\s+week\b/, () => {
    const prev = subWeeks(referenceDate, 1);
    return {
      startDateStr: toLocalDateStr(startOfWeek(prev, { weekStartsOn: 1 })),
      endDateStr: toLocalDateStr(endOfWeek(prev, { weekStartsOn: 1 })),
      label: "last week",
      phrase: "last week",
      kind: "week",
    };
  });
  add(/\bthis\s+week\b/, () => ({
    startDateStr: toLocalDateStr(startOfWeek(referenceDate, { weekStartsOn: 1 })),
    endDateStr: toLocalDateStr(endOfWeek(referenceDate, { weekStartsOn: 1 })),
    label: "this week",
    phrase: "this week",
    kind: "week",
  }));
  add(/\b(?:last|past)\s+(\d{1,3})\s+days\b/, (m) => {
    const n = Math.min(366, Math.max(1, parseInt(m[1], 10)));
    return {
      startDateStr: toLocalDateStr(subDays(referenceDate, n - 1)),
      endDateStr: todayStr,
      label: `the last ${n} days`,
      phrase: `last ${n} days`,
      kind: "rolling",
    };
  });
  add(/\b(?:last|previous|past)\s+month\b/, () => {
    const d = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);
    return monthRange(d.getFullYear(), d.getMonth(), "last month", `last month (${format(d, "MMMM yyyy")})`);
  });
  add(/\b(?:this|current)\s+month\b/, () =>
    monthRange(referenceDate.getFullYear(), referenceDate.getMonth(), "this month",
      `this month (${format(referenceDate, "MMMM yyyy")})`));
  add(/\b(?:this|current)\s+year\b/, () => ({
    startDateStr: `${referenceDate.getFullYear()}-01-01`,
    endDateStr: `${referenceDate.getFullYear()}-12-31`,
    label: `this year (${referenceDate.getFullYear()})`,
    phrase: "this year",
    kind: "year",
  }));
  add(/\blast\s+year\b/, () => {
    const y = referenceDate.getFullYear() - 1;
    return { startDateStr: `${y}-01-01`, endDateStr: `${y}-12-31`, label: `last year (${y})`, phrase: "last year", kind: "year" };
  });
  add(/\b(?:all\s+time|ever|overall|in total)\b/, () => ({
    startDateStr: "1970-01-01",
    endDateStr: "2099-12-31",
    label: "all time",
    phrase: "all time",
    kind: "all",
  }));

  // Named months: "in September", "sep 2025", "for october"
  add(new RegExp(`\\b${MONTH_PATTERN}\\b(?:\\s*,?\\s*(\\d{4}))?`), (m) => {
    const word = m[1];
    // "may" is also a verb ("may I ..."); only accept it with a year or a preposition
    if (word === "may" && !m[2] && !/\b(?:in|for|of|during)\s+may\b/.test(lower)) return null;
    const monthIndex = MONTH_NAMES.findIndex((n) => n.startsWith(word.slice(0, 3)));
    if (monthIndex < 0) return null;
    let year = m[2] ? parseInt(m[2], 10) : referenceDate.getFullYear();
    // Without a year, a month later than the current one means last year's
    if (!m[2] && monthIndex > referenceDate.getMonth()) year -= 1;
    const label = format(new Date(year, monthIndex, 1), "MMMM yyyy");
    return monthRange(year, monthIndex, label.toLowerCase(), label);
  });

  // Explicit range "from 2026-10-01 to 2026-10-15"
  add(/\bfrom\s+(\d{4}-\d{2}-\d{2})\s+(?:to|until|till|-)\s+(\d{4}-\d{2}-\d{2})\b/, (m) => ({
    startDateStr: m[1],
    endDateStr: m[2],
    label: `${fmtDay(m[1])} – ${fmtDay(m[2])}`,
    phrase: `${m[1]} to ${m[2]}`,
    kind: "rolling",
  }));

  found.sort((a, b) => a.index - b.index);
  return found.map((f) => f.period);
}

/** First period mentioned in a message, or null when none is mentioned. */
export function resolvePeriod(
  text: string,
  referenceDate: Date = new Date(),
  settings: CycleSettings = DEFAULT_CYCLE_SETTINGS
): ResolvedPeriod | null {
  return resolveAllPeriods(text, referenceDate, settings)[0] ?? null;
}

/** The period Penny uses when the user doesn't name one: their current cycle. */
export function defaultPeriod(
  referenceDate: Date = new Date(),
  settings: CycleSettings = DEFAULT_CYCLE_SETTINGS
): ResolvedPeriod {
  if (settings.payCycleType === "salary" && settings.salaryDay > 1) {
    return cycleRange(
      getCurrentCycleKey(settings.payCycleType, settings.salaryDay, referenceDate),
      settings,
      "this pay cycle",
      "this pay cycle"
    );
  }
  return resolvePeriod("this month", referenceDate, settings)!;
}

/** The period immediately before `period`, of the same kind (used for "compare with previous"). */
export function previousPeriod(
  period: ResolvedPeriod,
  settings: CycleSettings = DEFAULT_CYCLE_SETTINGS
): ResolvedPeriod {
  if (period.kind === "pay_cycle") {
    const key = getCycleKeyForDate(period.startDateStr, settings.payCycleType, settings.salaryDay);
    return cycleRange(shiftCycleKey(key, -1), settings, "previous pay cycle", "the previous pay cycle");
  }
  if (period.kind === "month") {
    const [y, m] = period.startDateStr.split("-").map(Number);
    const d = new Date(y, m - 2, 1);
    const label = format(d, "MMMM yyyy");
    return monthRange(d.getFullYear(), d.getMonth(), label.toLowerCase(), label);
  }
  // Same-length window immediately before
  const start = new Date(`${period.startDateStr}T00:00:00`);
  const end = new Date(`${period.endDateStr}T00:00:00`);
  const days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
  const prevEnd = subDays(start, 1);
  const prevStart = subDays(prevEnd, days - 1);
  const s = toLocalDateStr(prevStart);
  const e = toLocalDateStr(prevEnd);
  return { startDateStr: s, endDateStr: e, label: `${fmtDay(s)} – ${fmtDay(e)}`, phrase: "previous period", kind: "rolling" };
}
