import type { CalendarMeeting } from "@workspace/shared/lib/ics";
import {
  WEEK_DAYS,
  parseClockTime,
  parseDays,
  type WeekDay,
} from "@workspace/shared/lib/meeting-times";
import {
  courseKey,
  plannedSectionFrom,
  splitCourseCode,
} from "@workspace/shared/lib/plan";
import {
  LONG_GAP_MINUTES,
  isWeekly,
  scheduleStats,
  usesOnlyDays,
  type ScheduleStats,
} from "@workspace/shared/lib/schedule-stats";
import { ratedScore } from "@workspace/shared/lib/ratings";
import {
  FEW_SEATS_THRESHOLD,
  seatsForAnyone,
} from "@workspace/shared/lib/seats";
import {
  VIRTUAL_MEETING,
  bannerDateToIso,
  hasSetTime,
  isSupportScheduleType,
  meetingTimeToDays,
  primaryInstructorName,
  ssbSectionToInternal,
} from "@workspace/shared/lib/sections";
import type { TermPlan } from "@workspace/shared/types/store";
import type { RatingLookup } from "@/hooks/use-ratings";
import type {
  ClassSection,
  GeneratedSchedule,
  SectionOutput as Section,
} from "@workspace/api-client";

export type RankBy = "best" | "rating" | "fewerDays";
/** "planned" keeps a course to the sections already in the plan. */
export type CourseMode = "any" | "planned";
/** "waitlist" also tries full sections with waitlist room; "open" only those with a seat now. */
export type SeatRule = "waitlist" | "open";

export interface ScheduleRules {
  days: WeekDay[];
  /** Minutes after midnight, or null for any time. */
  startAfter: number | null;
  endBefore: number | null;
  rankBy: RankBy;
  modes: Record<string, CourseMode>;
  seats: SeatRule;
  /** Banner's campus name, e.g. "Main"; null for any campus. */
  campus: string | null;
  /**
   * Also try sections with no set time (online, TBA). A course that has
   * nothing else always uses them.
   */
  online: boolean;
  /** Also try Honors sections, which only Honors students can take. A course that has nothing else always uses them. */
  honors: boolean;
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
  honors: false,
};

/** Banner's meeting types for the parts a combined section adds to its lecture. */
const SUPPORT_MEETING_TYPES: ReadonlySet<string> = new Set([
  "Laboratory",
  "Recitation",
]);
/** Banner's section attribute for Honors sections. */
const HONORS_ATTRIBUTE = "HO";
/** Moving between campuses (Main to Health Sciences or Center City) takes about this long. */
const CAMPUS_CHANGE_MINUTES = 60;
/** A section meeting over fewer days than this runs for part of the term, like a 7-week course. */
const PART_OF_TERM_DAYS = 70;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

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

/** Which rules a set of candidates is held to, from looser to stricter. */
interface Checks {
  campus: boolean;
  seats: boolean;
  times: boolean;
  days: boolean;
}

const NO_CHECKS: Checks = {
  campus: false,
  seats: false,
  times: false,
  days: false,
};
const CAMPUS_CHECKS: Checks = { ...NO_CHECKS, campus: true };
const SEAT_CHECKS: Checks = { ...CAMPUS_CHECKS, seats: true };
const TIME_CHECKS: Checks = { ...SEAT_CHECKS, times: true };
const ALL_CHECKS: Checks = { ...TIME_CHECKS, days: true };

function isUntimed(section: ClassSection): boolean {
  return !ssbSectionToInternal(section).some(hasSetTime);
}

function isHonors(section: ClassSection): boolean {
  return section.sectionAttributes.some((a) => a.code === HONORS_ATTRIBUTE);
}

function meetingKey(meeting: Section): string {
  return [
    meeting.days,
    meeting.startTime,
    meeting.endTime,
    meeting.startDate,
    meeting.endDate,
  ].join("|");
}

/**
 * Sections holding only the lecture other sections share, without the lab
 * or recitation those add. BIOL 1112 000 in Spring 2027 was the Tuesday and
 * Thursday lecture of 001–008, each of which adds a lab; taking it alone
 * skips the lab the course requires (only students exempt from it do).
 */
function lectureOnlySections(sections: readonly ClassSection[]): Set<string> {
  const timed = sections.map((s) => ({
    crn: s.courseReferenceNumber,
    meetings: ssbSectionToInternal(s).filter(hasSetTime),
  }));
  const lectureOnly = new Set<string>();
  for (const own of timed) {
    if (own.meetings.length === 0) continue;
    const ownKeys = new Set(own.meetings.map(meetingKey));
    const addsSupport = timed.some(
      (other) =>
        other.meetings.length > own.meetings.length &&
        [...ownKeys].every((key) =>
          other.meetings.some((m) => meetingKey(m) === key),
        ) &&
        other.meetings.some(
          (m) =>
            SUPPORT_MEETING_TYPES.has(m.meetingType) &&
            !ownKeys.has(meetingKey(m)),
        ),
    );
    if (addsSupport) lectureOnly.add(own.crn);
  }
  return lectureOnly;
}

/** Whether the rules allow sections like `section` for a course: always when the course has nothing else. */
function formatAllowed(
  allowedByRule: boolean,
  matches: (section: ClassSection) => boolean,
  sections: readonly ClassSection[],
): (section: ClassSection) => boolean {
  const onlyKind = sections.every(matches);
  return (section) => allowedByRule || onlyKind || !matches(section);
}

function atCampus(section: ClassSection, campus: string | null): boolean {
  return campus === null || section.campusDescription === campus;
}

/**
 * A seat any student can take now, or with the waitlist rule a spot on the
 * waitlist. A section the department closed has neither.
 */
function hasRoom(section: ClassSection, rule: SeatRule): boolean {
  if (!section.openSection) return false;
  if (seatsForAnyone(section) > 0) return true;
  return rule === "waitlist" && section.waitAvailable > 0;
}

/** Format, campus and seats, the rules a planned section is exempt from. */
function isTakeable(
  section: ClassSection,
  rules: ScheduleRules,
  checks: Checks,
  formatOk: (section: ClassSection) => boolean,
): boolean {
  if (!formatOk(section)) return false;
  if (checks.campus && !atCampus(section, rules.campus)) return false;
  return !checks.seats || hasRoom(section, rules.seats);
}

function meetsWithinTimes(
  meeting: { startTime: string; endTime: string },
  rules: ScheduleRules,
): boolean {
  return (
    (rules.startAfter === null ||
      parseClockTime(meeting.startTime) >= rules.startAfter) &&
    (rules.endBefore === null ||
      parseClockTime(meeting.endTime) <= rules.endBefore)
  );
}

function meetsOnAllowedDays(meeting: Section, rules: ScheduleRules): boolean {
  return parseDays(meeting.days).every((d) => rules.days.includes(d));
}

/**
 * The meeting blocks the generator may choose from. The rules are hard
 * limits, so sections outside them are left out up front rather than ranked
 * low; only weekly meetings answer to the times and days (a field trip or
 * a one-evening seminar doesn't shape the week), and a section with no set
 * time meets no rule on them at all. Planned
 * sections stay in whatever their seats or format, since the student may
 * already hold them. Looser `checks` widen the search to tell why a course
 * is missing and to suggest a day.
 */
function candidateMeetings(
  courses: readonly PlanCourse[],
  sectionsByCourse: ReadonlyMap<string, readonly ClassSection[]>,
  rules: ScheduleRules,
  checks: Checks,
): Section[] {
  return courses.flatMap((course) => {
    const sections = sectionsByCourse.get(course.courseId) ?? [];
    const keepPlanned =
      rules.modes[course.courseId] === "planned" &&
      course.plannedCrns.length > 0;
    const onlineOk = formatAllowed(rules.online, isUntimed, sections);
    const honorsOk = formatAllowed(rules.honors, isHonors, sections);
    const lectureOnly = lectureOnlySections(sections);
    const formatOk = (s: ClassSection) =>
      onlineOk(s) && honorsOk(s) && !lectureOnly.has(s.courseReferenceNumber);
    return sections
      .filter((s) => {
        const planned = course.plannedCrns.includes(s.courseReferenceNumber);
        if (keepPlanned && !planned) return false;
        if (!planned && !isTakeable(s, rules, checks, formatOk)) {
          return false;
        }
        return ssbSectionToInternal(s)
          .filter(hasSetTime)
          .filter(isWeekly)
          .every(
            (m) =>
              (!checks.times || meetsWithinTimes(m, rules)) &&
              (!checks.days || meetsOnAllowedDays(m, rules)),
          );
      })
      .flatMap(ssbSectionToInternal);
  });
}

function componentKey(meeting: Section): string {
  return `${meeting.courseId}|${meeting.component}`;
}

/**
 * Courses missing a part in `meetings` that `available` has: no sections
 * left at all, or a lecture left without its lab. A schedule can't take
 * half a course.
 */
function incompleteCourses(
  courses: readonly PlanCourse[],
  available: readonly Section[],
  meetings: readonly Section[],
): Set<string> {
  const kept = new Set(meetings.map(componentKey));
  const missing = new Set(
    available.filter((m) => !kept.has(componentKey(m))).map((m) => m.courseId),
  );
  const placed = new Set(meetings.map((m) => m.courseId));
  return new Set(
    courses
      .filter((c) => missing.has(c.courseId) || !placed.has(c.courseId))
      .map((c) => c.courseId),
  );
}

function withoutCourses(
  meetings: readonly Section[],
  courseIds: ReadonlySet<string>,
): Section[] {
  return meetings.filter((m) => !courseIds.has(m.courseId));
}

const NO_ROOM_NOTE: Record<SeatRule, string> = {
  open: "No section has open seats",
  waitlist: "Every section and waitlist is full",
};

export interface Placement {
  /** What the generator gets. Empty when the day rule rules out a whole course. */
  meetings: Section[];
  /** The same without the day rule, for suggesting a day; null when every day is allowed. */
  widened: Section[] | null;
  /** True when no course has a section within the seat and time rules, even with every day allowed. */
  nothingToPlace: boolean;
  /** Why a course is missing from the schedules, by course id. */
  notes: Map<string, string>;
}

/**
 * Applies the rules to each course's sections. A course with no section this
 * term, none at the campus, none with room under the seat rule or none within the time rules is
 * left out of the schedules with a note. One the day rule rules out entirely
 * leaves no schedule at all, so the builder can suggest a day to turn back on.
 */
export function placeCourses(
  courses: readonly PlanCourse[],
  sectionsByCourse: ReadonlyMap<string, readonly ClassSection[]>,
  rules: ScheduleRules,
  loaded: boolean,
): Placement {
  if (!loaded) {
    return {
      meetings: [],
      widened: null,
      nothingToPlace: false,
      notes: new Map(),
    };
  }
  const candidates = (checks: Checks) =>
    candidateMeetings(courses, sectionsByCourse, rules, checks);
  const offered = candidates(NO_CHECKS);
  const withinTimes = candidates(TIME_CHECKS);
  const withinRules = candidates(ALL_CHECKS);

  const notOffered = incompleteCourses(courses, offered, offered);
  const elsewhere = incompleteCourses(
    courses,
    offered,
    candidates(CAMPUS_CHECKS),
  );
  const noRoom = incompleteCourses(courses, offered, candidates(SEAT_CHECKS));
  const outsideTimes = incompleteCourses(courses, offered, withinTimes);
  const outsideDays = incompleteCourses(courses, offered, withinRules);
  const notes = new Map<string, string>();
  for (const course of courses) {
    const id = course.courseId;
    if (notOffered.has(id)) notes.set(id, "No sections this term");
    else if (elsewhere.has(id)) notes.set(id, `No section at ${rules.campus}`);
    else if (noRoom.has(id)) notes.set(id, NO_ROOM_NOTE[rules.seats]);
    else if (outsideTimes.has(id)) notes.set(id, "No section fits your times");
    else if (outsideDays.has(id)) notes.set(id, "No section fits these days");
  }
  const blockedByDays = [...outsideDays].some((id) => !outsideTimes.has(id));
  const daysLimited = WEEK_DAYS.some((d) => !rules.days.includes(d));
  const placeable = withoutCourses(withinTimes, outsideTimes);

  return {
    meetings: blockedByDays ? [] : withoutCourses(withinRules, outsideTimes),
    widened: daysLimited ? placeable : null,
    nothingToPlace: placeable.length === 0,
    notes,
  };
}

/** What the courses' sections offer, so the rules show only choices that matter. */
export interface Offered {
  campuses: string[];
  /** Days a section meets every week, weekends included. */
  days: WeekDay[];
  honors: boolean;
}

export function offeredBy(sections: readonly ClassSection[]): Offered {
  const days = new Set(
    sections.flatMap((s) =>
      ssbSectionToInternal(s)
        .filter(hasSetTime)
        .filter(isWeekly)
        .flatMap((m) => parseDays(m.days)),
    ),
  );
  return {
    campuses: [...new Set(sections.map((s) => s.campusDescription))].sort(),
    days: WEEK_DAYS.filter((d) => days.has(d)),
    honors: sections.some(isHonors),
  };
}

/**
 * How many section combinations the generator will try: one section per
 * course component (a lab is chosen separately from its lecture).
 */
export function combinationCount(meetings: readonly Section[]): number {
  const crnsByComponent = new Map<string, Set<string>>();
  for (const m of meetings) {
    const key = componentKey(m);
    crnsByComponent.set(
      key,
      (crnsByComponent.get(key) ?? new Set()).add(m.crn),
    );
  }
  if (crnsByComponent.size === 0) return 0;
  return [...crnsByComponent.values()].reduce((n, crns) => n * crns.size, 1);
}

export type TagTone = "success" | "warning" | "destructive" | "neutral";

export interface ScheduleTag {
  label: string;
  tone: TagTone;
}

export interface ScheduleOption {
  /** The schedule's CRNs, sorted, so a choice survives re-ranking. */
  id: string;
  score: number;
  meetings: Section[];
  /** One CRN per slot of the week: of the sections meeting at those times, the one with the most open seats. */
  crns: string[];
  /** The other sections meeting at the same times as a CRN in `crns`, most open seats first. */
  sameTime: Record<string, string[]>;
  stats: ScheduleStats;
  /** Mean rating of the lecture instructors; null if none are rated. */
  averageRating: number | null;
  /** Sections with no open seat, which it takes a waitlist to get into. */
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

function isFull(section: ClassSection): boolean {
  return seatsForAnyone(section) <= 0;
}

interface CampusMeeting {
  campus: string;
  start: number;
  end: number;
}

/** In-person weekly meetings by day, with their campus. */
function campusMeetingsByDay(
  sections: readonly ClassSection[],
): Map<WeekDay, CampusMeeting[]> {
  const byDay = new Map<WeekDay, CampusMeeting[]>();
  for (const section of sections) {
    for (const { meetingTime: mt } of section.meetingsFaculty) {
      const weekly = isWeekly({
        startDate: bannerDateToIso(mt.startDate),
        endDate: bannerDateToIso(mt.endDate),
      });
      if (!mt.beginTime || !mt.endTime || !weekly) continue;
      if (mt.meetingTypeDescription === VIRTUAL_MEETING) continue;
      const meeting = {
        campus: mt.campusDescription ?? section.campusDescription,
        start: parseClockTime(mt.beginTime),
        end: parseClockTime(mt.endTime),
      };
      for (const day of parseDays(meetingTimeToDays(mt))) {
        byDay.set(day, [...(byDay.get(day) ?? []), meeting]);
      }
    }
  }
  return byDay;
}

/** Whether some day has back-to-back classes on two campuses with too little time to get between them. */
export function hasTightCampusChange(
  sections: readonly ClassSection[],
): boolean {
  for (const meetings of campusMeetingsByDay(sections).values()) {
    const sorted = meetings.toSorted((a, b) => a.start - b.start);
    for (const [index, next] of sorted.entries()) {
      const previous = sorted[index - 1];
      if (
        previous &&
        previous.campus !== next.campus &&
        next.start - previous.end < CAMPUS_CHANGE_MINUTES
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Whether the section meets for only part of the term, like a 7-week course. */
function isPartOfTerm(section: ClassSection): boolean {
  const dates = section.meetingsFaculty.flatMap(({ meetingTime: mt }) => {
    const start = bannerDateToIso(mt.startDate);
    const end = bannerDateToIso(mt.endDate);
    return start && end && isWeekly({ startDate: start, endDate: end })
      ? [Date.parse(start), Date.parse(end)]
      : [];
  });
  if (dates.length === 0) return false;
  const span = (Math.max(...dates) - Math.min(...dates)) / MS_PER_DAY;
  return span < PART_OF_TERM_DAYS;
}

function seatTag(sections: readonly ClassSection[]): ScheduleTag {
  const full = sections.filter(isFull).length;
  if (full > 0) {
    return {
      label: full === 1 ? "1 full section" : `${full} full sections`,
      tone: "destructive",
    };
  }
  if (sections.some((s) => seatsForAnyone(s) < FEW_SEATS_THRESHOLD)) {
    return { label: "Few seats", tone: "warning" };
  }
  return { label: "All open", tone: "success" };
}

function tagsFor(
  stats: ScheduleStats,
  rating: number | null,
  sections: readonly ClassSection[],
): ScheduleTag[] {
  const tags: ScheduleTag[] = [seatTag(sections)];
  if (!stats.daysWithClasses.includes("F")) {
    tags.push({ label: "Fridays off", tone: "success" });
  }
  if (hasTightCampusChange(sections)) {
    tags.push({ label: "Tight campus change", tone: "warning" });
  }
  if (rating !== null) {
    tags.push({ label: `Avg ${rating.toFixed(1)}`, tone: "neutral" });
  }
  if (sections.some(isUntimed)) {
    tags.push({ label: "Online", tone: "neutral" });
  }
  if (sections.some(isPartOfTerm)) {
    tags.push({ label: "Part of term", tone: "neutral" });
  }
  if (stats.longestGap >= LONG_GAP_MINUTES) {
    tags.push({ label: "Long gap", tone: "warning" });
  }
  return tags;
}

/**
 * Fewer full sections first under every ranking but the student's own pick:
 * a schedule that needs a waitlist may never happen.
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

/** Generated schedules, ranked and tagged. */
export function buildOptions(
  schedules: readonly GeneratedSchedule[],
  sectionsByCrn: ReadonlyMap<string, ClassSection>,
  ratings: ReadonlyMap<string, RatingLookup>,
  rankBy: RankBy,
): ScheduleOption[] {
  return schedules
    .map((schedule) => {
      const crns = [...new Set(schedule.sections.map((m) => m.crn))];
      const sections = crns.flatMap((crn) => sectionsByCrn.get(crn) ?? []);
      const stats = scheduleStats(schedule.sections);
      const rating = averageRating(sections, ratings);
      return {
        id: [...crns].sort().join("-"),
        score: schedule.score,
        meetings: schedule.sections,
        crns,
        sameTime: schedule.alternatives,
        stats,
        averageRating: rating,
        fullSections: sections.filter(isFull).length,
        tags: tagsFor(stats, rating, sections),
      };
    })
    .sort(compare(rankBy));
}

/** The sections a student picked among those meeting at the same times, by the slot's CRN in `option.crns`. */
export type SlotPicks = Readonly<Record<string, string>>;

export interface Slot {
  /** The generator's CRN for these times, which identifies the slot. */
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
        .filter((c) => hasRoom(c, "open") && seatsForAnyone(c) > seats)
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

/**
 * For when the day rule leaves no schedule: the one day that, turned back on,
 * allows the most of `widened` (schedules generated with every day allowed).
 */
export function dayToAllow(
  widened: readonly GeneratedSchedule[],
  allowedDays: readonly WeekDay[],
): { day: WeekDay; schedules: number } | null {
  let best: { day: WeekDay; schedules: number } | null = null;
  for (const day of WEEK_DAYS) {
    if (allowedDays.includes(day)) continue;
    const days = new Set([...allowedDays, day]);
    const count = widened.filter((s) => usesOnlyDays(s.sections, days)).length;
    if (count > 0 && (!best || count > best.schedules)) {
      best = { day, schedules: count };
    }
  }
  return best;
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
