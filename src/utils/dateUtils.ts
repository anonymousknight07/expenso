export interface PayCycleRange {
  startDate: Date; // local midnight of the first day
  endDate: Date; // local 23:59:59.999 of the last day
  startDateStr: string; // YYYY-MM-DD (inclusive)
  endDateStr: string; // YYYY-MM-DD (inclusive)
  label: string;
  shortLabel: string;
}

export type PayCycleType = 'calendar' | 'salary';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Formats a Date as YYYY-MM-DD using the *local* calendar day.
 * Never use toISOString() for this: it converts to UTC and shifts the day for
 * any timezone ahead of UTC (e.g. IST before 05:30) or behind it.
 */
export function toLocalDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Formats a Date as YYYY-MM using the local calendar month. */
export function toLocalMonthStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** Parses YYYY-MM-DD (or the date part of an ISO timestamp) as a local date. */
export function parseLocalDate(dateStr: string): Date {
  const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Today's date as YYYY-MM-DD in the user's local timezone. */
export function todayLocalStr(now: Date = new Date()): string {
  return toLocalDateStr(now);
}

const daysInMonth = (year: number, monthIndex: number) =>
  new Date(year, monthIndex + 1, 0).getDate();

/** Day of month the salary lands in a given month, clamped to the month length. */
function paydayInMonth(year: number, monthIndex: number, salaryDay: number): number {
  return Math.min(salaryDay, daysInMonth(year, monthIndex));
}

const usesCalendar = (payCycleType: PayCycleType, salaryDay: number) =>
  payCycleType === 'calendar' || salaryDay <= 1;

/**
 * Returns the period key (YYYY-MM) of the cycle that contains `date`.
 *
 * Calendar mode: the calendar month.
 * Salary mode: cycles are keyed by the month in which they END, so with payday
 * on the 28th, Oct 28 – Nov 27 has key "2026-11". A date on/after this month's
 * (clamped) payday therefore belongs to next month's key.
 */
export function getCycleKeyForDate(
  date: Date | string,
  payCycleType: PayCycleType = 'calendar',
  salaryDay: number = 28
): string {
  const d = typeof date === 'string' ? parseLocalDate(date) : date;
  if (usesCalendar(payCycleType, salaryDay)) return toLocalMonthStr(d);

  const payday = paydayInMonth(d.getFullYear(), d.getMonth(), salaryDay);
  if (d.getDate() >= payday) {
    return toLocalMonthStr(new Date(d.getFullYear(), d.getMonth() + 1, 1));
  }
  return toLocalMonthStr(d);
}

/** Period key of the cycle that is active right now. */
export function getCurrentCycleKey(
  payCycleType: PayCycleType = 'calendar',
  salaryDay: number = 28,
  now: Date = new Date()
): string {
  return getCycleKeyForDate(now, payCycleType, salaryDay);
}

/** Moves a YYYY-MM period key by `offset` months (local, no UTC conversion). */
export function shiftCycleKey(key: string, offset: number): string {
  if (key === 'all') return 'all';
  const [y, m] = key.split('-').map(Number);
  return toLocalMonthStr(new Date(y, m - 1 + offset, 1));
}

/**
 * Returns the PayCycleRange for a period key ('YYYY-MM'), a Date (the cycle
 * containing that date) or nothing (the current cycle), honouring the user's
 * payCycleType ('calendar' | 'salary') and salaryDay (1-31).
 *
 * Consecutive salary cycles are contiguous and never overlap: each cycle runs
 * from this month's clamped payday up to the day before next month's clamped
 * payday (e.g. payday 31 → Jan 31–Feb 27, Feb 28–Mar 30, Mar 31–Apr 29).
 */
export function getPayCycleRange(
  targetMonth?: string | Date | null,
  payCycleType: PayCycleType = 'calendar',
  salaryDay: number = 28
): PayCycleRange {
  if (targetMonth === 'all') {
    return {
      startDate: new Date(1970, 0, 1),
      endDate: new Date(2099, 11, 31, 23, 59, 59, 999),
      startDateStr: '1970-01-01',
      endDateStr: '2099-12-31',
      label: 'All Time',
      shortLabel: 'All Time',
    };
  }

  let key: string;
  if (typeof targetMonth === 'string' && /^\d{4}-\d{2}$/.test(targetMonth)) {
    key = targetMonth;
  } else if (targetMonth instanceof Date) {
    key = getCycleKeyForDate(targetMonth, payCycleType, salaryDay);
  } else {
    key = getCurrentCycleKey(payCycleType, salaryDay);
  }

  const [year, monthNum] = key.split('-').map(Number);
  const month = monthNum - 1; // 0-indexed

  if (usesCalendar(payCycleType, salaryDay)) {
    const startDate = new Date(year, month, 1);
    const endDate = new Date(year, month, daysInMonth(year, month), 23, 59, 59, 999);
    return {
      startDate,
      endDate,
      startDateStr: toLocalDateStr(startDate),
      endDateStr: toLocalDateStr(endDate),
      label: startDate.toLocaleString('default', { month: 'long', year: 'numeric' }),
      shortLabel: startDate.toLocaleString('default', { month: 'short', year: 'numeric' }),
    };
  }

  // Salary mode: starts on payday of the previous month, ends the day before this month's payday.
  const prev = new Date(year, month - 1, 1);
  const startDate = new Date(
    prev.getFullYear(),
    prev.getMonth(),
    paydayInMonth(prev.getFullYear(), prev.getMonth(), salaryDay)
  );
  const nextStart = new Date(year, month, paydayInMonth(year, month, salaryDay));
  const endDate = new Date(
    nextStart.getFullYear(),
    nextStart.getMonth(),
    nextStart.getDate() - 1,
    23,
    59,
    59,
    999
  );

  const formatDateLabel = (d: Date) =>
    d.toLocaleDateString('default', { month: 'short', day: 'numeric' });
  const label = `${formatDateLabel(startDate)} - ${formatDateLabel(endDate)}`;

  return {
    startDate,
    endDate,
    startDateStr: toLocalDateStr(startDate),
    endDateStr: toLocalDateStr(endDate),
    label,
    shortLabel: label,
  };
}

/**
 * Checks if a date falls inside a PayCycleRange. Transaction dates are calendar
 * days (YYYY-MM-DD), so this compares day strings — no timezone conversion.
 */
export function isDateInPayCycle(dateInput: string | Date, range: PayCycleRange): boolean {
  let dayStr: string;
  if (typeof dateInput === 'string') {
    if (!/^\d{4}-\d{2}-\d{2}/.test(dateInput)) return false;
    dayStr = dateInput.slice(0, 10);
  } else {
    if (isNaN(dateInput.getTime())) return false;
    dayStr = toLocalDateStr(dateInput);
  }
  return dayStr >= range.startDateStr && dayStr <= range.endDateStr;
}

/**
 * Given a month string like '2026-08', returns previous month string '2026-07'.
 */
export function getPrevMonthString(monthStr: string): string {
  return shiftCycleKey(monthStr, -1);
}

/**
 * Given a month string like '2026-08', returns next month string '2026-09'.
 */
export function getNextMonthString(monthStr: string): string {
  return shiftCycleKey(monthStr, 1);
}

/** Converts any numeric-ish DB value (number, numeric string, null) to a finite number. */
export function toAmount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Rounds to 2 decimals without binary float artefacts (0.1 + 0.2 → 0.3). */
export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export interface IncomeRow {
  amount: unknown;
  in_hand_amount?: unknown;
  date: string;
  is_holiday?: boolean | null;
  holiday_type?: string | null;
}

/**
 * Effective (take-home) income for a period: sum of non-holiday income rows
 * (in-hand amount when present), minus one day of pay for each weekday leave.
 * A daily rate is the period income divided by the number of days in the cycle.
 * Shared by the Dashboard, Expenses, Budget and Jars pages so they always agree.
 */
export function computeEffectiveIncome(
  rows: IncomeRow[],
  range: Pick<PayCycleRange, 'startDateStr' | 'endDateStr'> | null
): number {
  let total = 0;
  for (const row of rows) {
    if (row.is_holiday) continue;
    const inHand = toAmount(row.in_hand_amount);
    total += inHand > 0 ? inHand : toAmount(row.amount);
  }

  const leaves = rows.filter((row) => {
    if (!row.is_holiday || row.holiday_type !== 'leave') return false;
    const day = parseLocalDate(row.date).getDay();
    return day !== 0 && day !== 6;
  });

  if (range && leaves.length > 0 && total > 0) {
    const msPerDay = 24 * 60 * 60 * 1000;
    const cycleDays =
      Math.round((parseLocalDate(range.endDateStr).getTime() - parseLocalDate(range.startDateStr).getTime()) / msPerDay) + 1;
    const dailyPay = total / (cycleDays || 30);
    total = Math.max(0, total - leaves.length * dailyPay);
  }

  return roundMoney(total);
}
