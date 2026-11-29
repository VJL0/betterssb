import type {
  ClassSection,
  MeetingTime,
  SectionOutput as Section,
} from "@workspace/api-client";
import { seatsForAnyone } from "./seats";

type DayFlags = Pick<
  MeetingTime,
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday"
  | "sunday"
>;

/**
 * The section fields these helpers read. Both a full Banner `SSBSection`
 * (from the extension) and the API's `ClassSection` fit.
 */
export type SectionSource = Pick<
  ClassSection,
  | "courseReferenceNumber"
  | "subjectCourse"
  | "termDesc"
  | "scheduleTypeDescription"
  | "seatsAvailable"
  | "maximumEnrollment"
  | "faculty"
> &
  Partial<Pick<ClassSection, "reservedSeatsAvailable" | "openSection">> & {
    meetingsFaculty: { meetingTime: MeetingTime }[];
  };

// A combined "Lecture and Lab" section is the main meeting, so only a type
// that starts with one of these counts as a support component.
const SUPPORT_SCHEDULE_TYPE = /^(lab|laboratory|recitation|discussion)\b/i;

/** Labs, recitations and discussions: the parts that go with a lecture. */
export function isSupportScheduleType(scheduleType: string): boolean {
  return SUPPORT_SCHEDULE_TYPE.test(scheduleType);
}

/**
 * The part of a course a section is, of which a schedule takes one each:
 * "main" for every format of the main meeting (MATH 1041 has both "Base
 * Lecture" and "Lecture and Recitation" sections, either of which will do),
 * or the support part a separate CRN covers ("lab", "recitation").
 */
export function scheduleComponent(scheduleType: string): string {
  const support = SUPPORT_SCHEDULE_TYPE.exec(scheduleType)?.[1]?.toLowerCase();
  if (!support) return "main";
  return support.startsWith("lab") ? "lab" : support;
}

/** Banner's meeting type for a meeting held online at a set time. */
export const VIRTUAL_MEETING = "Virtual Meeting";

/** Banner's "MM/DD/YYYY" as "YYYY-MM-DD", or null. */
export function bannerDateToIso(
  date: string | null | undefined,
): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date ?? "");
  return match ? `${match[3]}-${match[1]}-${match[2]}` : null;
}

/** A meeting time's days as Banner writes them, e.g. "TR". */
export function meetingTimeToDays(mt: DayFlags): string {
  let days = "";
  if (mt.monday) days += "M";
  if (mt.tuesday) days += "T";
  if (mt.wednesday) days += "W";
  if (mt.thursday) days += "R";
  if (mt.friday) days += "F";
  if (mt.saturday) days += "S";
  if (mt.sunday) days += "U";
  return days;
}

/** Banner sends times as "HHMM"; the schedule API expects "HH:MM". */
export function formatBannerTime(raw: string): string {
  if (raw.length === 4) return `${raw.slice(0, 2)}:${raw.slice(2)}`;
  return raw;
}

/** The instructor name of a section nobody has been assigned to yet. */
export const TBA_INSTRUCTOR = "TBA";

export function primaryInstructorName(
  ssb: Pick<SectionSource, "faculty">,
): string {
  return (
    ssb.faculty.find((f) => f.primaryIndicator)?.displayName ??
    ssb.faculty[0]?.displayName ??
    TBA_INSTRUCTOR
  );
}

/**
 * Converts a Banner section into schedule-builder entries, one per meeting
 * block. Blocks of one CRN are kept together by the generator, and
 * `scheduleType` keeps a lab separate from its lecture. Blocks with no days or
 * times (online, TBA) can't be placed on a week, so they're left out; a
 * section with nothing else becomes one block with no time, still a choice
 * but one that never conflicts.
 */
export function ssbSectionToInternal(ssb: SectionSource): Section[] {
  const block = {
    crn: ssb.courseReferenceNumber,
    courseId: ssb.subjectCourse,
    instructor: primaryInstructorName(ssb),
    seatsAvailable: seatsForAnyone(ssb),
    maxSeats: ssb.maximumEnrollment,
    term: ssb.termDesc,
    scheduleType: ssb.scheduleTypeDescription,
    component: scheduleComponent(ssb.scheduleTypeDescription),
  };
  const timed = ssb.meetingsFaculty.flatMap(({ meetingTime: mt }) => {
    const days = meetingTimeToDays(mt);
    if (!days || !mt.beginTime || !mt.endTime) return [];
    return [
      {
        ...block,
        days,
        startTime: formatBannerTime(mt.beginTime),
        endTime: formatBannerTime(mt.endTime),
        location: `${mt.buildingDescription ?? ""} ${mt.room ?? ""}`.trim(),
        meetingType: mt.meetingTypeDescription ?? "",
        startDate: bannerDateToIso(mt.startDate),
        endDate: bannerDateToIso(mt.endDate),
      },
    ];
  });
  if (timed.length > 0) return timed;
  return [
    {
      ...block,
      days: "",
      startTime: null,
      endTime: null,
      location: "",
      meetingType: "",
      startDate: null,
      endDate: null,
    },
  ];
}

/** Whether a schedule-builder entry has a place on the week. */
export function hasSetTime<
  T extends Pick<Section, "days" | "startTime" | "endTime">,
>(meeting: T): meeting is T & { startTime: string; endTime: string } {
  return !!(meeting.days && meeting.startTime && meeting.endTime);
}
