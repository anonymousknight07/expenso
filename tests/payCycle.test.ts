import { describe, it, expect, afterEach } from "vitest";
import {
  getPayCycleRange,
  getCycleKeyForDate,
  getCurrentCycleKey,
  shiftCycleKey,
  isDateInPayCycle,
  toLocalDateStr,
  computeEffectiveIncome,
  parseLocalDate,
  roundMoney,
} from "../src/utils/dateUtils";

const ORIGINAL_TZ = process.env.TZ;
afterEach(() => {
  process.env.TZ = ORIGINAL_TZ;
});

/** Enumerates every YYYY-MM-DD between two dates inclusive. */
function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  const d = parseLocalDate(start);
  const last = parseLocalDate(end);
  while (d <= last) {
    out.push(toLocalDateStr(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

describe("calendar month ranges", () => {
  it("covers the full month with plain YYYY-MM-DD bounds", () => {
    const r = getPayCycleRange("2026-02", "calendar", 28);
    expect(r.startDateStr).toBe("2026-02-01");
    expect(r.endDateStr).toBe("2026-02-28");
    const leap = getPayCycleRange("2028-02", "calendar", 28);
    expect(leap.endDateStr).toBe("2028-02-29");
  });

  it("treats salaryDay 1 as calendar mode", () => {
    const r = getPayCycleRange("2026-10", "salary", 1);
    expect(r.startDateStr).toBe("2026-10-01");
    expect(r.endDateStr).toBe("2026-10-31");
  });

  it("returns the 'all' range without time suffixes", () => {
    const r = getPayCycleRange("all", "calendar", 28);
    expect(r.startDateStr).toBe("1970-01-01");
    expect(r.endDateStr).toBe("2099-12-31");
  });
});

describe("salary cycle ranges", () => {
  it("crosses calendar months: payday 28 → Oct 28 – Nov 27 for key 2026-11", () => {
    const r = getPayCycleRange("2026-11", "salary", 28);
    expect(r.startDateStr).toBe("2026-10-28");
    expect(r.endDateStr).toBe("2026-11-27");
  });

  it("crosses a year boundary", () => {
    const r = getPayCycleRange("2027-01", "salary", 25);
    expect(r.startDateStr).toBe("2026-12-25");
    expect(r.endDateStr).toBe("2027-01-24");
  });

  it.each([28, 29, 30, 31, 15, 2])(
    "consecutive cycles with payday %i are contiguous, never overlap and never skip a day",
    (salaryDay) => {
      let key = "2025-11";
      let prevEnd: string | null = null;
      const seen = new Set<string>();
      for (let i = 0; i < 26; i++) {
        const r = getPayCycleRange(key, "salary", salaryDay);
        expect(r.startDateStr <= r.endDateStr).toBe(true);
        if (prevEnd) {
          const expectedStart = parseLocalDate(prevEnd);
          expectedStart.setDate(expectedStart.getDate() + 1);
          expect(r.startDateStr).toBe(toLocalDateStr(expectedStart));
        }
        for (const day of daysBetween(r.startDateStr, r.endDateStr)) {
          expect(seen.has(day)).toBe(false); // no duplication across cycles
          seen.add(day);
          // each day maps back to exactly the cycle that contains it
          expect(getCycleKeyForDate(day, "salary", salaryDay)).toBe(key);
        }
        prevEnd = r.endDateStr;
        key = shiftCycleKey(key, 1);
      }
    }
  );

  it("clamps payday 31 in short months (regression: Feb 28 used to be in two cycles)", () => {
    expect(getPayCycleRange("2026-02", "salary", 31)).toMatchObject({
      startDateStr: "2026-01-31",
      endDateStr: "2026-02-27",
    });
    expect(getPayCycleRange("2026-03", "salary", 31)).toMatchObject({
      startDateStr: "2026-02-28",
      endDateStr: "2026-03-30",
    });
  });
});

describe("cycle keys for dates", () => {
  it("puts payday itself in the new cycle", () => {
    expect(getCycleKeyForDate("2026-10-27", "salary", 28)).toBe("2026-10");
    expect(getCycleKeyForDate("2026-10-28", "salary", 28)).toBe("2026-11");
    expect(getCycleKeyForDate("2026-12-30", "salary", 28)).toBe("2027-01");
  });

  it("current cycle after payday is the one that contains today (regression: dashboard showed the previous cycle)", () => {
    const now = new Date(2026, 9, 29, 10, 0); // Oct 29
    const key = getCurrentCycleKey("salary", 28, now);
    expect(key).toBe("2026-11");
    expect(isDateInPayCycle("2026-10-28", getPayCycleRange(key, "salary", 28))).toBe(true);
  });

  it("calendar key uses the calendar month", () => {
    expect(getCycleKeyForDate("2026-10-31", "calendar", 28)).toBe("2026-10");
  });
});

describe("month navigation", () => {
  it("steps one month at a time in both directions, across years", () => {
    expect(shiftCycleKey("2026-10", 1)).toBe("2026-11");
    expect(shiftCycleKey("2026-10", -1)).toBe("2026-09");
    expect(shiftCycleKey("2026-12", 1)).toBe("2027-01");
    expect(shiftCycleKey("2026-01", -1)).toBe("2025-12");
    expect(shiftCycleKey("all", 1)).toBe("all");
  });

  it.each(["Asia/Kolkata", "Pacific/Kiritimati", "America/Los_Angeles", "UTC"])(
    "is timezone-safe in %s (regression: toISOString skipped/stuck months east of UTC)",
    (tz) => {
      process.env.TZ = tz;
      let key = "2026-01";
      const visited: string[] = [];
      for (let i = 0; i < 12; i++) {
        visited.push(key);
        key = shiftCycleKey(key, 1);
      }
      expect(visited).toEqual([
        "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06",
        "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12",
      ]);
      // Just after local midnight on the 1st must already be the new month
      expect(getCurrentCycleKey("calendar", 28, new Date(2026, 10, 1, 0, 30))).toBe("2026-11");
      expect(toLocalDateStr(new Date(2026, 10, 1, 0, 30))).toBe("2026-11-01");
      const r = getPayCycleRange("2026-11", "calendar", 28);
      expect(isDateInPayCycle("2026-11-01", r)).toBe(true);
      expect(isDateInPayCycle("2026-10-31", r)).toBe(false);
      expect(isDateInPayCycle("2026-11-30", r)).toBe(true);
      expect(isDateInPayCycle("2026-12-01", r)).toBe(false);
    }
  );
});

describe("effective income", () => {
  const oct = getPayCycleRange("2026-10", "calendar", 28);

  it("sums in-hand amounts, falls back to gross, ignores holiday markers", () => {
    const total = computeEffectiveIncome(
      [
        { amount: 70000, in_hand_amount: 65000, date: "2026-10-01" },
        { amount: "5000.50", in_hand_amount: null, date: "2026-10-10" }, // numeric string from DB
        { amount: 0, date: "2026-10-12", is_holiday: true, holiday_type: "festival" },
      ],
      oct
    );
    expect(total).toBe(70000.5);
  });

  it("deducts one day of pay per weekday leave, not weekend leave", () => {
    const total = computeEffectiveIncome(
      [
        { amount: 31000, in_hand_amount: 31000, date: "2026-10-01" },
        { amount: 0, date: "2026-10-05", is_holiday: true, holiday_type: "leave" }, // Monday
        { amount: 0, date: "2026-10-10", is_holiday: true, holiday_type: "leave" }, // Saturday
      ],
      oct
    );
    expect(total).toBe(30000);
  });

  it("returns 0 for an empty period", () => {
    expect(computeEffectiveIncome([], oct)).toBe(0);
  });

  it("rounds money without float artefacts", () => {
    expect(roundMoney(0.1 + 0.2)).toBe(0.3);
    expect(roundMoney(1.005)).toBe(1.01);
  });
});
