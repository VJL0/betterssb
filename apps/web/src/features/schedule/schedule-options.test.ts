import { describe, expect, it } from "vitest";
import {
  addCourse,
  addSection,
  emptyPlan,
  plannedSectionFrom,
} from "@workspace/shared/lib/plan";
import { meetingTimeToDays } from "@workspace/shared/lib/sections";
import { seatsForAnyone } from "@workspace/shared/lib/seats";
import { parseDays, WEEK_DAYS } from "@workspace/shared/lib/meeting-times";
import {
  classSection,
  meetingTime,
} from "@workspace/shared/testing/class-section";
import {
  DEFAULT_RULES,
  buildOptions,
  calendarMeetings,
  planCourses,
  scheduleCrns,
  scheduleRequest,
  scheduleSlots,
  seatRisks,
} from "./schedule-options";
import type {
  BuiltSchedule,
  ClassSection,
  RmpRating,
} from "@workspace/api-client";

const NOW = "2026-10-17T12:00:00.000Z";

const ds001 = classSection();
const ds002 = classSection({
  courseReferenceNumber: "41208",
  sequenceNumber: "002",
  meetings: [meetingTime("MWF", "1100", "1150")],
});
const sys001 = classSection({
  subject: "CIS",
  courseNumber: "2107",
  courseTitle: "Computer Systems",
  courseReferenceNumber: "41311",
  meetings: [meetingTime("MW", "1000", "1050")],
  seatsAvailable: 3,
});
const sysLab = classSection({
  subject: "CIS",
  courseNumber: "2107",
  courseTitle: "Computer Systems",
  courseReferenceNumber: "41315",
  sequenceNumber: "L01",
  scheduleTypeDescription: "Laboratory",
  meetings: [meetingTime("F", "1300", "1450")],
});
const online = classSection({
  subject: "MATH",
  courseNumber: "1041",
  courseTitle: "Calculus I",
  courseReferenceNumber: "52001",
  meetings: [meetingTime("", null, null)],
});

/** A schedule as the API answers it, its days worked out from the sections. */
function schedule(
  sections: ClassSection[],
  score: number,
  alternatives: Record<string, string[]> = {},
): BuiltSchedule {
  const days = new Set(
    sections.flatMap((s) =>
      s.meetingsFaculty.flatMap((m) =>
        parseDays(meetingTimeToDays(m.meetingTime)),
      ),
    ),
  );
  const week = WEEK_DAYS.filter((d) => days.has(d));
  return {
    crns: sections.map((s) => s.courseReferenceNumber),
    alternatives,
    score,
    fullSections: sections.filter((s) => seatsForAnyone(s) <= 0).length,
    stats: {
      daysOnCampus: week,
      daysWithClasses: week,
      earliestStart: null,
      latestEnd: null,
      minutesBetweenClasses: 0,
      longestGap: 0,
      online: false,
      partOfTerm: false,
      tightCampusChange: false,
    },
  };
}

describe("planCourses", () => {
  it("takes courses from planned sections and coded course entries, in code order", () => {
    let plan = emptyPlan("202703", "Spring 2027");
    plan = addSection(plan, plannedSectionFrom(ds001, NOW), NOW);
    plan = addCourse(
      plan,
      {
        id: "a",
        code: "CIS 2107",
        title: "Computer Systems",
        credits: 4,
        requirement: null,
        addedAt: NOW,
      },
      NOW,
    );
    plan = addCourse(
      plan,
      {
        id: "b",
        code: null,
        title: "CIS elective",
        credits: 3,
        requirement: null,
        addedAt: NOW,
      },
      NOW,
    );
    expect(planCourses(plan)).toEqual([
      expect.objectContaining({ courseId: "CIS2107", plannedCrns: [] }),
      expect.objectContaining({
        courseId: "CIS2168",
        plannedCrns: ["41207"],
        plannedSections: ["001"],
      }),
    ]);
  });
});

describe("scheduleRequest", () => {
  it("sends the courses, their planned sections and the rules the API applies", () => {
    let plan = emptyPlan("202703", "Spring 2027");
    plan = addSection(plan, plannedSectionFrom(ds001, NOW), NOW);
    const request = scheduleRequest("202703", planCourses(plan), {
      ...DEFAULT_RULES,
      rankBy: "rating",
      modes: { CIS2168: "planned" },
    });
    expect(request).toEqual({
      term: "202703",
      courses: [
        {
          subject: "CIS",
          courseNumber: "2168",
          plannedCrns: ["41207"],
          onlyPlanned: true,
        },
      ],
      rules: {
        days: ["M", "T", "W", "R", "F", "S", "U"],
        startAfter: null,
        endBefore: null,
        seats: "waitlist",
        campus: "Main",
        online: false,
      },
    });
  });
});

describe("buildOptions", () => {
  const sectionsByCrn = new Map(
    [ds001, ds002, sys001, sysLab].map((s) => [s.courseReferenceNumber, s]),
  );
  const rating = (overallRating: number): RmpRating => ({
    professorName: "",
    department: "",
    overallRating,
    difficulty: 3,
    numRatings: 10,
    wouldTakeAgainPct: null,
    topTags: [],
    rmpUrl: "",
  });
  const twoDays = schedule([ds001, sys001], 95);
  const fewerDays = schedule([ds002, sys001, sysLab], 90);

  it("ranks by score, tags each and identifies them by CRNs", () => {
    const options = buildOptions(
      [fewerDays, twoDays],
      sectionsByCrn,
      new Map(),
      "best",
    );
    expect(options.map((o) => o.id)).toEqual([
      "41207-41311",
      "41208-41311-41315",
    ]);
    expect(options[0]!.tags.map((t) => t.label)).toEqual([
      "Few seats",
      "Fridays off",
    ]);
  });

  it("ranks schedules with fewer full sections first, then by score", () => {
    const full = classSection({ seatsAvailable: 0, waitAvailable: 5 });
    const options = buildOptions(
      [schedule([full, sys001], 99), fewerDays],
      new Map([...sectionsByCrn, [full.courseReferenceNumber, full]]),
      new Map(),
      "best",
    );
    expect(options.map((o) => o.fullSections)).toEqual([0, 1]);
    expect(options[1]!.tags[0]).toEqual({
      label: "1 full section",
      tone: "destructive",
    });
  });

  it("ranks by fewer days on campus", () => {
    const options = buildOptions(
      [twoDays, fewerDays],
      sectionsByCrn,
      new Map(),
      "fewerDays",
    );
    expect(options[0]!.id).toBe("41208-41311-41315");
  });

  it("averages lecture instructors' ratings, skipping labs", () => {
    const ratings = new Map([["Whitlock, Dana", rating(4)]]);
    const [option] = buildOptions([twoDays], sectionsByCrn, ratings, "rating");
    expect(option!.averageRating).toBe(4);
  });
});

describe("scheduleSlots and seatRisks", () => {
  const full = classSection({
    courseReferenceNumber: "41208",
    sequenceNumber: "002",
    meetings: [meetingTime("MWF", "1100", "1150")],
    seatsAvailable: 0,
  });
  const sameTimeOpen = classSection({
    courseReferenceNumber: "41209",
    sequenceNumber: "003",
    meetings: [meetingTime("MWF", "1100", "1150")],
    seatsAvailable: 9,
  });
  const sectionsByCrn = new Map(
    [ds001, full, sameTimeOpen, sys001, sysLab].map((s) => [
      s.courseReferenceNumber,
      s,
    ]),
  );
  const options = buildOptions(
    [schedule([full, sys001, sysLab], 99), schedule([ds001, sys001], 90)],
    sectionsByCrn,
    new Map(),
    "best",
  );
  const withFull = options.find((o) => o.crns.includes("41208"))!;

  it("names the closest schedule without each full or nearly full section", () => {
    const risks = seatRisks(
      withFull,
      scheduleSlots(withFull, sectionsByCrn, {}),
      options,
    );
    expect(risks.map((r) => r.slot.section.courseReferenceNumber)).toEqual([
      "41208",
      "41311",
    ]);
    expect(risks[0]!.backup).toEqual(
      expect.objectContaining({ index: 0, changes: 2 }),
    );
    // Every schedule here takes 41311, so none is left without it.
    expect(risks[1]!.backup).toBeNull();
  });

  it("offers a section at the same time first, and takes the student's pick", () => {
    const [withSameTime] = buildOptions(
      [schedule([full, sys001, sysLab], 99, { "41208": ["41209"] })],
      sectionsByCrn,
      new Map(),
      "best",
    );
    const slots = scheduleSlots(withSameTime!, sectionsByCrn, {});
    const [risk] = seatRisks(withSameTime!, slots, options);
    expect(risk!.sameTime?.courseReferenceNumber).toBe("41209");

    const picked = scheduleSlots(withSameTime!, sectionsByCrn, {
      "41208": "41209",
    });
    expect(picked[0]!.section.courseReferenceNumber).toBe("41209");
    expect(picked[0]!.choices).toHaveLength(2);
  });
});

describe("scheduleCrns", () => {
  it("lists each CRN the schedules use or offer at the same time once", () => {
    expect(
      scheduleCrns([
        schedule([ds001, sys001], 90, { "41207": ["41299"] }),
        schedule([ds002, sys001], 80),
      ]).sort(),
    ).toEqual(["41207", "41208", "41299", "41311"]);
  });
});

describe("calendarMeetings", () => {
  it("makes an event per timed meeting with class dates", () => {
    const events = calendarMeetings([ds001, online]);
    expect(events).toEqual([
      expect.objectContaining({
        summary: "CIS 2168 Lecture",
        days: "TR",
        start: 9 * 60 + 30,
        startDate: "01/11/2027",
      }),
    ]);
  });
});
