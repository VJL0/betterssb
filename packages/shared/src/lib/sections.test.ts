import { describe, expect, it } from "vitest";
import type { SSBMeetingTime, SSBSection } from "../types/ssb";
import {
  isSupportScheduleType,
  meetingTimeToDays,
  primaryInstructorName,
} from "./sections";

const NO_DAYS = {
  monday: false,
  tuesday: false,
  wednesday: false,
  thursday: false,
  friday: false,
  saturday: false,
  sunday: false,
};

function meeting(overrides: Partial<SSBMeetingTime>): SSBMeetingTime {
  return {
    beginTime: "0900",
    endTime: "1050",
    building: "SERC",
    buildingDescription: "Science Education and Research Center",
    campus: "MN",
    campusDescription: "Main",
    room: "116",
    creditHourSession: 4,
    hoursWeek: 2,
    meetingType: "CLAS",
    meetingTypeDescription: "Class",
    startDate: "01/11/2027",
    endDate: "05/03/2027",
    ...NO_DAYS,
    ...overrides,
  };
}

function section(
  meetings: SSBMeetingTime[],
  overrides: Partial<SSBSection> = {},
): SSBSection {
  return {
    courseReferenceNumber: "7273",
    subjectCourse: "CIS2168",
    termDesc: "2027 Spring",
    scheduleTypeDescription: "Lecture",
    seatsAvailable: 12,
    maximumEnrollment: 30,
    faculty: [
      {
        bannerId: "1",
        courseReferenceNumber: "7273",
        displayName: "Pascucci, Christopher",
        emailAddress: "",
        primaryIndicator: true,
        term: "202703",
      },
    ],
    meetingsFaculty: meetings.map((meetingTime) => ({
      category: "01",
      courseReferenceNumber: "7273",
      meetingTime,
      term: "202703",
    })),
    ...overrides,
  } as SSBSection;
}

describe("meetingTimeToDays", () => {
  it("lists days in week order with Banner letters", () => {
    expect(
      meetingTimeToDays(
        meeting({ monday: true, thursday: true, sunday: true, tuesday: true }),
      ),
    ).toBe("MTRU");
  });

  it("is empty when no day is set", () => {
    expect(meetingTimeToDays(meeting({}))).toBe("");
  });
});

describe("primaryInstructorName", () => {
  it("falls back to TBA when no faculty is listed", () => {
    expect(primaryInstructorName(section([], { faculty: [] }))).toBe("TBA");
  });
});

describe("isSupportScheduleType", () => {
  it.each([
    ["Laboratory", true],
    ["Lab", true],
    ["Recitation", true],
    ["Lecture", false],
    ["Lecture and Lab", false],
  ])("%j → %j", (type, support) => {
    expect(isSupportScheduleType(type)).toBe(support);
  });
});
