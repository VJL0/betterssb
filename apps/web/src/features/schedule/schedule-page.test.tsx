import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addSection,
  emptyPlan,
  plannedSectionFrom,
} from "@workspace/shared/lib/plan";
import { axeViolations } from "@workspace/ui/test/axe";
import type {
  BuiltSchedule,
  ScheduleBuild,
  ScheduleRequest,
} from "@workspace/api-client";
import {
  API,
  http,
  HttpResponse,
  problemResponse,
  server,
} from "@workspace/api-client/testing";
import {
  classSection,
  meetingTime,
} from "@workspace/shared/testing/class-section";
import { renderPage } from "@/test/render";
import { SchedulePage } from "./schedule-page";

const NOW = "2026-10-17T12:00:00.000Z";

const ds001 = classSection();
const ds002 = classSection({
  courseReferenceNumber: "41208",
  sequenceNumber: "002",
  meetings: [meetingTime("MWF", "1100", "1150")],
});
const sys001 = classSection({
  courseNumber: "2107",
  courseTitle: "Computer Systems",
  courseReferenceNumber: "41311",
  meetings: [meetingTime("MW", "1000", "1050")],
});
const ALL = [ds001, ds002, sys001];

const STATS: BuiltSchedule["stats"] = {
  daysOnCampus: ["M", "T", "W", "R"],
  daysWithClasses: ["M", "T", "W", "R"],
  earliestStart: 570,
  latestEnd: 1050,
  minutesBetweenClasses: 0,
  longestGap: 0,
  online: false,
  partOfTerm: false,
  tightCampusChange: false,
};

function week(crns: string[], score: number): BuiltSchedule {
  return { crns, alternatives: {}, score, fullSections: 0, stats: STATS };
}

function answer(overrides: Partial<ScheduleBuild> = {}): ScheduleBuild {
  const schedules = overrides.schedules ?? [
    week(["41207", "41311"], 92),
    week(["41208", "41311"], 88),
  ];
  return {
    schedules,
    total: schedules.length,
    totalComplete: true,
    sections: ALL,
    notes: {},
    offered: {
      campuses: ["Main"],
      days: ["M", "T", "W", "R", "F"],
    },
    nothingToPlace: false,
    suggestion: null,
    unavailable: [],
    ...overrides,
  };
}

let generationFails = false;

/** The planned courses and their planned sections, as the page must send them. */
function asksForThePlan(body: ScheduleRequest): boolean {
  return (
    body.term === "202703" &&
    JSON.stringify(body.courses) ===
      JSON.stringify([
        {
          subject: "CIS",
          courseNumber: "2107",
          plannedCrns: ["41311"],
          onlyPlanned: false,
        },
        {
          subject: "CIS",
          courseNumber: "2168",
          plannedCrns: ["41207"],
          onlyPlanned: false,
        },
      ])
  );
}

// Schedules come back only when the page asks for the plan's courses, so
// "Schedule 1 of 2" on screen shows the request was right. With Monday off,
// the API answers as it would: no week, and Monday to allow.
beforeEach(() => {
  vi.spyOn(toast, "success");
  generationFails = false;
  server.use(
    http.post<never, ScheduleRequest>(
      `${API}/schedules\\:generate`,
      async ({ request }) => {
        if (generationFails) {
          return problemResponse(503, "The schedule service timed out.");
        }
        const body = await request.json();
        if (!asksForThePlan(body))
          return HttpResponse.json(answer({ schedules: [] }));
        if (!body.rules?.days?.includes("M")) {
          return HttpResponse.json(
            answer({
              schedules: [],
              notes: { CIS2107: "No section fits these days" },
              suggestion: { day: "M", schedules: 2, complete: true },
            }),
          );
        }
        return HttpResponse.json(answer());
      },
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function renderWithPlan() {
  const view = renderPage(<SchedulePage />);
  const plan = [ds001, sys001].reduce(
    (p, s) => addSection(p, plannedSectionFrom(s, NOW), NOW),
    emptyPlan("202703", "Spring 2027"),
  );
  await view.store.set("plan:202703", plan);
  return view;
}

describe("SchedulePage", () => {
  it("sends students to Search when the plan has no courses", async () => {
    renderPage(<SchedulePage />);
    expect(
      await screen.findByText("Add courses to build a schedule"),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Search courses" }).getAttribute("href"),
    ).toBe("/search");
  });

  it("builds schedules from the planned courses", async () => {
    await renderWithPlan();
    expect(await screen.findByText("Schedule 1 of 2")).toBeTruthy();
    expect(
      screen.getByText(
        "2 courses from your Spring 2027 plan · 2 schedules fit your rules",
      ),
    ).toBeTruthy();
  });

  it("switches with ] and saves the chosen schedule with an undo", async () => {
    const user = userEvent.setup();
    const { store } = await renderWithPlan();
    await screen.findByText("Schedule 1 of 2");
    expect(screen.getByRole("button", { name: "Saved to plan" })).toBeTruthy();

    await user.keyboard("]");
    expect(screen.getByText("Schedule 2 of 2")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save to plan" }));
    await waitFor(async () => {
      const plan = await store.get("plan:202703");
      expect(plan?.sections.map((s) => s.crn).sort()).toEqual([
        "41208",
        "41311",
      ]);
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Saved schedule 2 to your Spring 2027 plan",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      }),
    );
  });

  it("suggests a day to allow when the day rule leaves nothing", async () => {
    const user = userEvent.setup();
    await renderWithPlan();
    await screen.findByText("Schedule 1 of 2");
    await user.click(screen.getByRole("button", { name: "Monday" }));
    expect(await screen.findByText("No conflict-free schedule")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow Mondays" })).toBeTruthy();
    expect(screen.getByText(/Allowing Mondays gives 2 schedules/)).toBeTruthy();
    expect(screen.getByText("No section fits these days")).toBeTruthy();
  });

  it("keeps the last schedules when the service fails", async () => {
    const user = userEvent.setup();
    await renderWithPlan();
    await screen.findByText("Schedule 1 of 2");
    generationFails = true;
    await user.click(screen.getByRole("button", { name: "Friday" }));
    expect(await screen.findByText("Couldn't build schedules")).toBeTruthy();
    expect(screen.getByText(/Your last 2 schedules from/)).toBeTruthy();
    expect(screen.getByText("Schedule 1 of 2")).toBeTruthy();
  });

  it("has no accessibility violations", async () => {
    const { container } = await renderWithPlan();
    await screen.findByText("Schedule 1 of 2");
    expect(await axeViolations(container)).toEqual([]);
  });
});
