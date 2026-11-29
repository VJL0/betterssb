import {
  MINUTES_PER_HOUR,
  parseClockTime,
  parseDays,
  WEEK_DAYS,
  type WeekDay,
} from "./meeting-times";
import { VIRTUAL_MEETING } from "./sections";
import type { SectionOutput as Section } from "@workspace/api-client";

/** A gap this long between classes is flagged. */
export const LONG_GAP_MINUTES = 2 * MINUTES_PER_HOUR;
/**
 * A meeting shorter than this (a field trip, a one-evening seminar) isn't
 * part of the weekly routine. The schedule API uses the same cut.
 */
const WEEKLY_MIN_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Whether a meeting repeats through enough of the term to shape the week. */
export function isWeekly(
  meeting: Pick<Section, "startDate" | "endDate">,
): boolean {
  if (!meeting.startDate || !meeting.endDate) return true;
  const days =
    (Date.parse(meeting.endDate) - Date.parse(meeting.startDate)) / MS_PER_DAY;
  return days >= WEEKLY_MIN_DAYS;
}

export interface ScheduleStats {
  /** Days with a class in person; a virtual meeting doesn't bring anyone to campus. */
  daysOnCampus: WeekDay[];
  /** Days with any class, virtual included. */
  daysWithClasses: WeekDay[];
  /** Minutes after midnight, or null with no classes. */
  earliestStart: number | null;
  latestEnd: number | null;
  /** Total free time between classes on the same day. */
  minutesBetweenClasses: number;
  longestGap: number;
}

interface Block {
  start: number;
  end: number;
}

function blocksByDay(sections: readonly Section[]): Map<WeekDay, Block[]> {
  const byDay = new Map<WeekDay, Block[]>();
  for (const s of sections) {
    if (!s.startTime || !s.endTime || !isWeekly(s)) continue;
    const start = parseClockTime(s.startTime);
    const end = parseClockTime(s.endTime);
    if (Number.isNaN(start) || Number.isNaN(end)) continue;
    for (const day of parseDays(s.days)) {
      byDay.set(day, [...(byDay.get(day) ?? []), { start, end }]);
    }
  }
  return byDay;
}

export function scheduleStats(sections: readonly Section[]): ScheduleStats {
  const byDay = blocksByDay(sections);
  const inPerson = new Set(
    blocksByDay(
      sections.filter((s) => s.meetingType !== VIRTUAL_MEETING),
    ).keys(),
  );
  let earliestStart: number | null = null;
  let latestEnd: number | null = null;
  let minutesBetweenClasses = 0;
  let longestGap = 0;
  for (const blocks of byDay.values()) {
    const sorted = [...blocks].sort((a, b) => a.start - b.start);
    let reach = sorted[0]!.end;
    for (const b of sorted) {
      earliestStart =
        earliestStart === null ? b.start : Math.min(earliestStart, b.start);
      latestEnd = latestEnd === null ? b.end : Math.max(latestEnd, b.end);
    }
    for (const b of sorted.slice(1)) {
      const gap = b.start - reach;
      if (gap > 0) {
        minutesBetweenClasses += gap;
        longestGap = Math.max(longestGap, gap);
      }
      reach = Math.max(reach, b.end);
    }
  }
  return {
    daysOnCampus: WEEK_DAYS.filter((d) => inPerson.has(d)),
    daysWithClasses: WEEK_DAYS.filter((d) => byDay.has(d)),
    earliestStart,
    latestEnd,
    minutesBetweenClasses,
    longestGap,
  };
}

export function usesOnlyDays(
  sections: readonly Section[],
  allowed: ReadonlySet<WeekDay>,
): boolean {
  return sections.every((s) => parseDays(s.days).every((d) => allowed.has(d)));
}
