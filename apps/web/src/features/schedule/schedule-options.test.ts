import { describe, expect, it } from "vitest";
import {
  addCourse,
  addSection,
  emptyPlan,
  plannedSectionFrom,
} from "@workspace/shared/lib/plan";
import { ssbSectionToInternal } from "@workspace/shared/lib/sections";
import {
  classSection,
  meetingTime,
} from "@workspace/shared/testing/class-section";
import {
  DEFAULT_RULES,
  buildOptions,
  calendarMeetings,
  combinationCount,
  dayToAllow,
  hasTightCampusChange,
  placeCourses,
  planCourses,
  scheduleSlots,
  seatRisks,
  type PlanCourse,
} from "./schedule-options";
import type {
  ClassSection,
  GeneratedSchedule,
  MeetingTime,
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

function byCourse(...sections: ClassSection[]) {
  const map = new Map<string, ClassSection[]>();
  for (const s of sections) {
    map.set(s.subjectCourse, [...(map.get(s.subjectCourse) ?? []), s]);
  }
  return map;
}

function schedule(
  sections: ClassSection[],
  score: number,
  alternatives: Record<string, string[]> = {},
): GeneratedSchedule {
  return {
    sections: sections.flatMap(ssbSectionToInternal),
    score,
    warnings: [],
    alternatives,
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

describe("placeCourses", () => {
  const plan = [ds001, sys001, online].reduce(
    (p, s) => addSection(p, plannedSectionFrom(s, NOW), NOW),
    emptyPlan("202703", "Spring 2027"),
  );
  const courses = planCourses(plan);
  const sections = byCourse(ds001, ds002, sys001, sysLab, online);

  it("takes an online-only course as a choice that never conflicts", () => {
    const placement = placeCourses(courses, sections, DEFAULT_RULES, true);
    expect(placement.notes.size).toBe(0);
    expect(new Set(placement.meetings.map((m) => m.crn))).toEqual(
      new Set(["41207", "41208", "41311", "41315", "52001"]),
    );
    expect(placement.widened).toBeNull();
    expect(combinationCount(placement.meetings)).toBe(2);
  });

  it("tries online sections of a course with timed ones only when asked", () => {
    const dsOnline = classSection({
      courseReferenceNumber: "41299",
      sequenceNumber: "701",
      meetings: [meetingTime("", null, null)],
    });
    const withOnline = byCourse(ds001, ds002, dsOnline, sys001, sysLab);
    const crns = (rules: typeof DEFAULT_RULES) =>
      placeCourses(courses, withOnline, rules, true).meetings.map((m) => m.crn);
    expect(crns(DEFAULT_RULES)).not.toContain("41299");
    expect(crns({ ...DEFAULT_RULES, online: true })).toContain("41299");
  });

  it("keeps to the Main campus unless another or any is picked", () => {
    const japan = classSection({
      courseReferenceNumber: "41280",
      sequenceNumber: "801",
      campusDescription: "Japan",
      meetings: [meetingTime("MWF", "1300", "1350")],
    });
    const withJapan = byCourse(ds001, japan, sys001, sysLab);
    const crns = (campus: string | null) =>
      placeCourses(
        courses,
        withJapan,
        { ...DEFAULT_RULES, campus },
        true,
      ).meetings.map((m) => m.crn);
    expect(crns(DEFAULT_RULES.campus)).not.toContain("41280");
    expect(crns(null)).toContain("41280");
    const japanOnly = placeCourses(
      courses,
      withJapan,
      { ...DEFAULT_RULES, campus: "Japan" },
      true,
    );
    expect(japanOnly.notes.get("CIS2107")).toBe("No section at Japan");
  });

  it("takes either format of the main meeting, never both", () => {
    const recitationFormat = classSection({
      courseReferenceNumber: "41290",
      sequenceNumber: "002",
      scheduleTypeDescription: "Lecture and Recitation",
      meetings: [meetingTime("MWF", "1320", "1430")],
    });
    const placement = placeCourses(
      courses,
      byCourse(ds001, recitationFormat, sys001, sysLab, online),
      DEFAULT_RULES,
      true,
    );
    const ds = placement.meetings.filter((m) => m.courseId === "CIS2168");
    expect(new Set(ds.map((m) => m.component))).toEqual(new Set(["main"]));
    // Two ways to take CIS 2168, one for CIS 2107's lecture and lab, one online MATH.
    expect(combinationCount(placement.meetings)).toBe(2);
  });

  it("leaves out Honors sections unless asked, or the course has nothing else", () => {
    const honors = classSection({
      courseReferenceNumber: "41295",
      sequenceNumber: "H01",
      meetings: [meetingTime("MWF", "1500", "1550")],
      sectionAttributes: [{ code: "HO", description: "Honors" }],
    });
    const crns = (rules: typeof DEFAULT_RULES, ...ds: ClassSection[]) =>
      placeCourses(
        courses,
        byCourse(...ds, sys001, sysLab, online),
        rules,
        true,
      ).meetings.map((m) => m.crn);
    expect(crns(DEFAULT_RULES, ds002, honors)).not.toContain("41295");
    expect(crns({ ...DEFAULT_RULES, honors: true }, ds002, honors)).toContain(
      "41295",
    );
    expect(crns(DEFAULT_RULES, honors)).toContain("41295");
  });

  it("holds only weekly meetings to the time rules", () => {
    const withTrip = classSection({
      courseReferenceNumber: "41296",
      meetings: [
        meetingTime("TR", "0930", "1045"),
        meetingTime("S", "0800", "2000", {
          startDate: "03/13/2027",
          endDate: "03/13/2027",
        }),
      ],
    });
    const placement = placeCourses(
      courses,
      byCourse(withTrip, sys001, sysLab, online),
      { ...DEFAULT_RULES, endBefore: 17 * 60, days: ["M", "T", "W", "R", "F"] },
      true,
    );
    expect(placement.meetings.some((m) => m.crn === "41296")).toBe(true);
  });

  it("leaves out a lecture-only section that skips the lab the others add", () => {
    // BIOL 1112 in Spring 2027: 000 is only the TR lecture 001 and 002 share.
    const biol = (crn: string, seq: string, lab: MeetingTime | null) =>
      classSection({
        subject: "BIOL",
        courseNumber: "1112",
        courseReferenceNumber: crn,
        sequenceNumber: seq,
        scheduleTypeDescription: "Lecture and Lab",
        meetings: [
          meetingTime("TR", "0800", "0920", {
            meetingTypeDescription: "Lecture",
          }),
          ...(lab ? [lab] : []),
        ],
      });
    const shell = biol("51183", "000", null);
    const withLab = biol(
      "51184",
      "001",
      meetingTime("M", "1730", "2020", {
        meetingTypeDescription: "Laboratory",
      }),
    );
    const biology: PlanCourse = {
      courseId: "BIOL1112",
      code: "BIOL 1112",
      subject: "BIOL",
      courseNumber: "1112",
      title: "",
      credits: 4,
      plannedCrns: [],
      plannedSections: [],
    };
    const crns = (planned: string[]) =>
      placeCourses(
        [{ ...biology, plannedCrns: planned }],
        byCourse(shell, withLab),
        DEFAULT_RULES,
        true,
      ).meetings.map((m) => m.crn);
    expect(new Set(crns([]))).toEqual(new Set(["51184"]));
    // A student exempt from the lab who planned it keeps it.
    expect(crns(["51183"])).toContain("51183");
  });

  it("notes a course Banner has no section of", () => {
    const placement = placeCourses(
      courses,
      byCourse(ds001),
      DEFAULT_RULES,
      true,
    );
    expect(placement.notes.get("CIS2107")).toBe("No sections this term");
  });

  describe("seats", () => {
    const fullWaitlist = classSection({
      courseReferenceNumber: "41208",
      sequenceNumber: "002",
      meetings: [meetingTime("MWF", "1100", "1150")],
      seatsAvailable: 0,
      waitAvailable: 4,
    });
    const closed = classSection({
      courseReferenceNumber: "41209",
      sequenceNumber: "003",
      meetings: [meetingTime("MWF", "1300", "1350")],
      seatsAvailable: 0,
      waitAvailable: 0,
    });
    const crns = (rules: typeof DEFAULT_RULES, ...ds: ClassSection[]) =>
      placeCourses(
        courses,
        byCourse(...ds, sys001, sysLab, online),
        rules,
        true,
      ).meetings.map((m) => m.crn);

    it("counts only seats anyone can take, not reserved ones or a closed section's", () => {
      const reserved = classSection({
        courseReferenceNumber: "41210",
        meetings: [meetingTime("MWF", "1400", "1450")],
        seatsAvailable: 6,
        reservedSeatsAvailable: 6,
        waitAvailable: 0,
      });
      const deptClosed = classSection({
        courseReferenceNumber: "41211",
        meetings: [meetingTime("MWF", "1500", "1550")],
        seatsAvailable: 1,
        openSection: false,
      });
      const taken = crns(DEFAULT_RULES, ds001, reserved, deptClosed);
      expect(taken).not.toContain("41210");
      expect(taken).not.toContain("41211");
    });

    it("takes waitlisted sections but never closed ones", () => {
      const taken = crns(DEFAULT_RULES, ds001, fullWaitlist, closed);
      expect(taken).toContain("41208");
      expect(taken).not.toContain("41209");
    });

    it("takes only open sections with the open-now rule", () => {
      const taken = crns(
        { ...DEFAULT_RULES, seats: "open" },
        ds001,
        fullWaitlist,
      );
      expect(taken).toContain("41207");
      expect(taken).not.toContain("41208");
    });

    it("keeps a planned section whatever its seats", () => {
      const plannedFull = classSection({ seatsAvailable: 0, waitAvailable: 0 });
      expect(crns({ ...DEFAULT_RULES, seats: "open" }, plannedFull)).toContain(
        "41207",
      );
    });

    it("notes a course left without a section with room", () => {
      const placement = placeCourses(
        courses,
        byCourse(fullWaitlist, sys001, sysLab, online),
        { ...DEFAULT_RULES, seats: "open" },
        true,
      );
      expect(placement.notes.get("CIS2168")).toBe("No section has open seats");
      expect(placement.meetings.some((m) => m.courseId === "CIS2168")).toBe(
        false,
      );
    });
  });

  it("leaves out a course whose lab no longer fits the times", () => {
    const placement = placeCourses(
      courses,
      sections,
      { ...DEFAULT_RULES, endBefore: 13 * 60 },
      true,
    );
    expect(placement.notes.get("CIS2107")).toBe("No section fits your times");
    expect(placement.meetings.some((m) => m.courseId === "CIS2107")).toBe(
      false,
    );
  });

  it("drops sections outside the time rules", () => {
    const placement = placeCourses(
      courses,
      sections,
      { ...DEFAULT_RULES, startAfter: 10 * 60 },
      true,
    );
    expect(placement.meetings.some((m) => m.crn === "41207")).toBe(false);
    expect(placement.meetings.some((m) => m.crn === "41208")).toBe(true);
  });

  it("gives the generator nothing when the day rule rules out a whole course, but widens", () => {
    const placement = placeCourses(
      courses,
      sections,
      { ...DEFAULT_RULES, days: ["M", "T", "W", "R"] },
      true,
    );
    expect(placement.notes.get("CIS2107")).toBe("No section fits these days");
    expect(placement.meetings).toEqual([]);
    expect(placement.widened?.length).toBeGreaterThan(0);
    expect(placement.nothingToPlace).toBe(false);
  });

  it("keeps a course to its planned sections when asked", () => {
    const placement = placeCourses(
      courses,
      sections,
      { ...DEFAULT_RULES, modes: { CIS2168: "planned" } },
      true,
    );
    expect(placement.meetings.some((m) => m.crn === "41208")).toBe(false);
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

describe("hasTightCampusChange", () => {
  it("flags back-to-back classes on two campuses", () => {
    const main = classSection({ meetings: [meetingTime("M", "0900", "0950")] });
    const hsc = classSection({
      courseReferenceNumber: "2",
      meetings: [
        meetingTime("M", "1000", "1050", {
          campusDescription: "Health Sciences",
        }),
      ],
    });
    const later = classSection({
      courseReferenceNumber: "3",
      meetings: [
        meetingTime("M", "1300", "1350", {
          campusDescription: "Health Sciences",
        }),
      ],
    });
    expect(hasTightCampusChange([main, hsc])).toBe(true);
    expect(hasTightCampusChange([main, later])).toBe(false);
  });
});

describe("dayToAllow", () => {
  it("suggests the day that lets the most schedules through", () => {
    const widened = [
      schedule([ds002, sys001, sysLab], 95),
      schedule([ds001, sys001, sysLab], 90),
    ];
    expect(dayToAllow(widened, ["M", "T", "W", "R"])).toEqual({
      day: "F",
      schedules: 2,
    });
    expect(dayToAllow([], ["M"])).toBeNull();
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
