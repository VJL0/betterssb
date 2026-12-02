/**
 * The schedule builder's website side. Which weeks exist and how they rank
 * is the API's work (`app/modules/schedule`); here a plan becomes its
 * request, and the answer becomes what the page shows: weeks re-ranked by
 * the student's choice, tags, picks among same-time sections, fallbacks and
 * calendar events.
 */
import type { CalendarMeeting } from "@workspace/shared/lib/ics";
import {
  MINUTES_PER_HOUR,
  WEEK_DAYS,
  type WeekDay,
} from "@workspace/shared/lib/meeting-times";
import {
  courseKey,
  plannedSectionFrom,
  splitCourseCode,
} from "@workspace/shared/lib/plan";
import { ratedScore } from "@workspace/shared/lib/ratings";
import {
  FEW_SEATS_THRESHOLD,
  seatsForAnyone,
} from "@workspace/shared/lib/seats";
import {
  isSupportScheduleType,
  primaryInstructorName,
} from "@workspace/shared/lib/sections";
import type { TermPlan } from "@workspace/shared/types/store";
import type { RatingLookup } from "@/hooks/use-ratings";
import type {
  BuiltSchedule,
  ClassSection,
  ScheduleRequest,
  ScheduleRules as ServiceRules,
  WeekStats,
} from "@workspace/api-client";

export type RankBy = "best" | "rating" | "fewerDays";
/** "planned" keeps a course to the sections already in the plan. */
export type CourseMode = "any" | "planned";
export type SeatRule = NonNullable<ServiceRules["seats"]>;

/** The rules the API applies, and the student's ranking and course choices. */
export interface ScheduleRules extends Required<
  Omit<ServiceRules, "days" | "startAfter" | "endBefore" | "campus">
> {
  days: WeekDay[];
  /** Minutes after midnight, or null for any time. */
  startAfter: number | null;
  endBefore: number | null;
  /** Banner's campus name, e.g. "Main"; null for any campus. */
  campus: string | null;
  rankBy: RankBy;
  modes: Record<string, CourseMode>;
}

/** Where nearly every student takes classes; Japan, Rome and the others are picked by hand. */
export const MAIN_CAMPUS = "Main";

export const DEFAULT_RULES: ScheduleRules = {
  days: [...WEEK_DAYS],
  startAfter: null,
  endBefore: null,
  rankBy: "best",
  modes: {},
  seats: "waitlist",
  campus: MAIN_CAMPUS,
  online: false,
};

/** A gap this long between classes is flagged. */
const LONG_GAP_MINUTES = 2 * MINUTES_PER_HOUR;

export interface PlanCourse {
  /** Banner's subjectCourse, e.g. "CIS2168". */
  courseId: string;
  code: string;
  subject: string;
  courseNumber: string;
  title: string;
  credits: number | null;
  /** CRNs of this course already in the plan. */
  plannedCrns: string[];
  /** Their section numbers ("001", "L02"), for display. */
  plannedSections: string[];
}

/**
 * The plan's courses that can be scheduled: those with planned sections, and
 * planned courses with a real code. Placeholders like "CIS elective" can't be.
 */
export function planCourses(plan: TermPlan): PlanCourse[] {
  const courses = new Map<string, PlanCourse>();
  for (const section of plan.sections) {
    const parts = splitCourseCode(section.courseCode);
    if (!parts) continue;
    const existing = courses.get(section.courseId);
    if (existing) {
      existing.plannedCrns.push(section.crn);
      existing.plannedSections.push(section.section);
      continue;
    }
    courses.set(section.courseId, {
      courseId: section.courseId,
      code: section.courseCode,
      ...parts,
      title: section.title,
      credits: section.credits,
      plannedCrns: [section.crn],
      plannedSections: [section.section],
    });
  }
  for (const course of plan.courses) {
    const parts = course.code ? splitCourseCode(course.code) : null;
    if (!course.code || !parts) continue;
    const id = courseKey(course.code);
    if (courses.has(id)) continue;
    courses.set(id, {
      courseId: id,
      code: course.code,
      ...parts,
      title: course.title,
      credits: course.credits,
      plannedCrns: [],
      plannedSections: [],
    });
  }
  // A stable order, so saving a schedule doesn't change what's generated.
  return [...courses.values()].sort((a, b) => a.code.localeCompare(b.code));
}

/** What the API builds weeks from: the courses, their planned sections and the rules. */
export function scheduleRequest(
  term: string,
  courses: readonly PlanCourse[],
  rules: ScheduleRules,
): ScheduleRequest {
  const { days, startAfter, endBefore, seats, campus, online } = rules;
  return {
    term,
    courses: courses.map((course) => ({
      subject: course.subject,
      courseNumber: course.courseNumber,
      plannedCrns: course.plannedCrns,
      onlyPlanned: rules.modes[course.courseId] === "planned",
    })),
    rules: { days, startAfter, endBefore, seats, campus, online },
  };
}

export type TagTone = "success" | "warning" | "destructive" | "neutral";

export interface ScheduleTag {
  label: string;
  tone: TagTone;
}

/** A timed weekly meeting, for drawing a week. */
export interface WeekBlock {
  courseId: string;
  days: string;
  /** Minutes after midnight. */
  start: number;
  end: number;
}

export interface ScheduleOption {
  /** The schedule's CRNs, sorted, so a choice survives re-ranking. */
  id: string;
  score: number;
  /** One CRN per slot of the week: of the sections meeting at those times, the one with the most open seats. */
  crns: string[];
  /** The other sections meeting at the same times as a CRN in `crns`, most open seats first. */
  sameTime: Record<string, string[]>;
  blocks: WeekBlock[];
  stats: WeekStats;
  /** Mean rating of the lecture instructors; null if none are rated. */
  averageRating: number | null;
  /** Sections with no seat anyone can take, which it takes a waitlist to get into. */
  fullSections: number;
  tags: ScheduleTag[];
}

function averageRating(
  sections: readonly ClassSection[],
  ratings: ReadonlyMap<string, RatingLookup>,
): number | null {
  const values = sections
    .filter((s) => !isSupportScheduleType(s.scheduleTypeDescription))
    .map((s) => ratedScore(ratings.get(primaryInstructorName(s))))
    .filter((r): r is number => r !== null);
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function weekBlocks(sections: readonly ClassSection[]): WeekBlock[] {
  return sections.flatMap((section) =>
    plannedSectionFrom(section, "").meetings.flatMap((m) =>
      m.start === null || m.end === null || !m.days
        ? []
        : [
            {
              courseId: section.subjectCourse,
              days: m.days,
              start: m.start,
              end: m.end,
            },
          ],
    ),
  );
}

function seatTag(
  fullSections: number,
  sections: readonly ClassSection[],
): ScheduleTag {
  if (fullSections > 0) {
    return {
      label:
        fullSections === 1 ? "1 full section" : `${fullSections} full sections`,
      tone: "destructive",
    };
  }
  if (sections.some((s) => seatsForAnyone(s) < FEW_SEATS_THRESHOLD)) {
    return { label: "Few seats", tone: "warning" };
  }
  return { label: "All open", tone: "success" };
}

function tagsFor(
  schedule: BuiltSchedule,
  rating: number | null,
  sections: readonly ClassSection[],
): ScheduleTag[] {
  const { stats } = schedule;
  const tags: ScheduleTag[] = [seatTag(schedule.fullSections, sections)];
  if (!stats.daysWithClasses.includes("F")) {
    tags.push({ label: "Fridays off", tone: "success" });
  }
  if (stats.tightCampusChange) {
    tags.push({ label: "Tight campus change", tone: "warning" });
  }
  if (rating !== null) {
    tags.push({ label: `Avg ${rating.toFixed(1)}`, tone: "neutral" });
  }
  if (stats.online) tags.push({ label: "Online", tone: "neutral" });
  if (stats.partOfTerm) tags.push({ label: "Part of term", tone: "neutral" });
  if (stats.longestGap >= LONG_GAP_MINUTES) {
    tags.push({ label: "Long gap", tone: "warning" });
  }
  return tags;
}

/**
 * The API's order is "best". Rating and fewer days re-rank, keeping fewer
 * full sections ahead of score: a schedule that needs a waitlist may never
 * happen.
 */
function compare(rankBy: RankBy) {
  return (a: ScheduleOption, b: ScheduleOption): number => {
    if (rankBy === "rating") {
      const diff = (b.averageRating ?? -1) - (a.averageRating ?? -1);
      if (diff !== 0) return diff;
    }
    if (rankBy === "fewerDays") {
      const diff = a.stats.daysOnCampus.length - b.stats.daysOnCampus.length;
      if (diff !== 0) return diff;
    }
    return a.fullSections - b.fullSections || b.score - a.score;
  };
}

/** Every CRN the schedules take or offer at the same times. */
export function scheduleCrns(schedules: readonly BuiltSchedule[]): string[] {
  return [
    ...new Set(
      schedules.flatMap((s) => [
        ...s.crns,
        ...Object.values(s.alternatives).flat(),
      ]),
    ),
  ];
}

/** The API's schedules, ranked by the student's choice and tagged. */
export function buildOptions(
  schedules: readonly BuiltSchedule[],
  sectionsByCrn: ReadonlyMap<string, ClassSection>,
  ratings: ReadonlyMap<string, RatingLookup>,
  rankBy: RankBy,
): ScheduleOption[] {
  return schedules
    .map((schedule) => {
      const sections = schedule.crns.flatMap(
        (crn) => sectionsByCrn.get(crn) ?? [],
      );
      const rating = averageRating(sections, ratings);
      return {
        id: schedule.crns.toSorted().join("-"),
        score: schedule.score,
        crns: schedule.crns,
        sameTime: schedule.alternatives,
        blocks: weekBlocks(sections),
        stats: schedule.stats,
        averageRating: rating,
        fullSections: schedule.fullSections,
        tags: tagsFor(schedule, rating, sections),
      };
    })
    .sort(compare(rankBy));
}

/** The sections a student picked among those meeting at the same times, by the slot's CRN in `option.crns`. */
export type SlotPicks = Readonly<Record<string, string>>;

export interface Slot {
  /** The API's CRN for these times, which identifies the slot. */
  crn: string;
  /** The section in the schedule: the student's pick, or the slot's CRN. */
  section: ClassSection;
  /** Every section meeting at these times, the chosen one included. */
  choices: ClassSection[];
}

/** The option's sections, with the student's picks among same-time sections. */
export function scheduleSlots(
  option: ScheduleOption,
  sectionsByCrn: ReadonlyMap<string, ClassSection>,
  picks: SlotPicks,
): Slot[] {
  return option.crns.flatMap((crn) => {
    const choices = [crn, ...(option.sameTime[crn] ?? [])].flatMap(
      (c) => sectionsByCrn.get(c) ?? [],
    );
    const picked = choices.find((c) => c.courseReferenceNumber === picks[crn]);
    const section = picked ?? choices[0];
    return section ? [{ crn, section, choices }] : [];
  });
}

export interface SeatRisk {
  slot: Slot;
  /** A section at the same times with more seats anyone can take, which changes nothing else. */
  sameTime: ClassSection | null;
  /** The closest ranked schedule without these times; null when none of them works without them. */
  backup: { option: ScheduleOption; index: number; changes: number } | null;
}

/**
 * The schedule's sections that are full or nearly, each with what to fall
 * back on if it fills first: another section at the same times, or the
 * schedule changing the fewest other slots, the best ranked of those.
 */
export function seatRisks(
  option: ScheduleOption,
  slots: readonly Slot[],
  options: readonly ScheduleOption[],
): SeatRisk[] {
  return slots.flatMap((slot) => {
    const seats = seatsForAnyone(slot.section);
    if (seats >= FEW_SEATS_THRESHOLD) return [];
    const sameTime =
      slot.choices
        .filter((c) => seatsForAnyone(c) > Math.max(seats, 0))
        .toSorted((a, b) => seatsForAnyone(b) - seatsForAnyone(a))[0] ?? null;
    let backup: SeatRisk["backup"] = null;
    for (const [index, candidate] of options.entries()) {
      if (candidate.crns.includes(slot.crn)) continue;
      const changes = option.crns.filter(
        (c) => !candidate.crns.includes(c),
      ).length;
      if (!backup || changes < backup.changes) {
        backup = { option: candidate, index, changes };
      }
    }
    return [{ slot, sameTime, backup }];
  });
}

/** Calendar events for a schedule's sections, for the .ics export. */
export function calendarMeetings(
  sections: readonly ClassSection[],
): CalendarMeeting[] {
  return sections.flatMap((section) => {
    const planned = plannedSectionFrom(section, "");
    return planned.meetings.flatMap((m, index) =>
      m.start === null || m.end === null || !m.startDate || !m.endDate
        ? []
        : [
            {
              uid: `${section.term}-${section.courseReferenceNumber}-${index}@betterssb`,
              summary: `${planned.courseCode} ${planned.scheduleType}`,
              location: m.location,
              description: `${planned.title} · Section ${planned.section} · CRN ${planned.crn} · ${planned.instructor}`,
              days: m.days,
              start: m.start,
              end: m.end,
              startDate: m.startDate,
              endDate: m.endDate,
            },
          ],
    );
  });
}
