import type { ClassSection, MeetingTime } from "@workspace/api-client";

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

// A combined "Lecture and Lab" section is the main meeting, so only a type
// that starts with one of these counts as a support component.
const SUPPORT_SCHEDULE_TYPE = /^(lab|laboratory|recitation|discussion)\b/i;

/** Labs, recitations and discussions: the parts that go with a lecture. */
export function isSupportScheduleType(scheduleType: string): boolean {
  return SUPPORT_SCHEDULE_TYPE.test(scheduleType);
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

/** The instructor name of a section nobody has been assigned to yet. */
export const TBA_INSTRUCTOR = "TBA";

/** Both a full Banner `SSBSection` (from the extension) and the API's `ClassSection` fit. */
export function primaryInstructorName(
  ssb: Pick<ClassSection, "faculty">,
): string {
  return (
    ssb.faculty.find((f) => f.primaryIndicator)?.displayName ??
    ssb.faculty[0]?.displayName ??
    TBA_INSTRUCTOR
  );
}
