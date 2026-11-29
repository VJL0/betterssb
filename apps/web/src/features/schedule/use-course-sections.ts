import { useCallback } from "react";
import {
  queryOptions,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { searchSections, type ClassSection } from "@workspace/api-client";
import type { PlanCourse } from "./schedule-options";

/** The API's page cap. ENG 0802 had 107 sections in Spring 2027, so a course can take two pages. */
const PAGE_SIZE = 100;
const COURSE_SECTIONS = "courseSections";

type CourseNumber = Pick<PlanCourse, "subject" | "courseNumber">;

interface AllSections {
  sections: ClassSection[];
  /** When Banner answered the first page. */
  fetchedAt: string;
}

async function allSections(
  term: string,
  { subject, courseNumber }: CourseNumber,
  signal: AbortSignal,
): Promise<AllSections> {
  const sections: ClassSection[] = [];
  let fetchedAt: string | null = null;
  let cursor: string | undefined;
  do {
    const { data } = await searchSections({
      path: { term },
      query: { subject, courseNumber, limit: PAGE_SIZE, cursor },
      signal,
      meta: {
        errorMessage: `Couldn't load ${subject} ${courseNumber} sections.`,
      },
    });
    sections.push(...data.sections);
    fetchedAt ??= data.fetchedAt;
    cursor = data.nextCursor ?? undefined;
  } while (cursor);
  return { sections, fetchedAt: fetchedAt ?? new Date().toISOString() };
}

function courseSectionsOptions(term: string, course: CourseNumber) {
  return queryOptions({
    queryKey: [COURSE_SECTIONS, term, course],
    queryFn: ({ signal }) => allSections(term, course, signal),
  });
}

export interface CourseSections {
  status: "idle" | "loading" | "ready" | "error";
  sectionsByCourse: ReadonlyMap<string, ClassSection[]>;
  /** Courses whose sections couldn't be loaded. */
  failed: PlanCourse[];
  /** ISO time of the oldest answer, since seats change. */
  fetchedAt: string | null;
  retry: () => void;
}

interface Loaded {
  pending: boolean;
  sectionsByCourse: Map<string, ClassSection[]>;
  fetchedAt: string | null;
  retry: () => void;
}

/** Live sections from Banner for every course in the plan. */
export function useCourseSections(
  term: string,
  courses: readonly PlanCourse[],
): CourseSections {
  const ids = courses.map((c) => c.courseId).join(",");

  // Keyed by the course ids alone, so the result only changes when the data does.
  const combine = useCallback(
    (results: UseQueryResult<AllSections, unknown>[]): Loaded => {
      const courseIds = ids.split(",");
      const sectionsByCourse = new Map<string, ClassSection[]>();
      const times: string[] = [];
      for (const [index, result] of results.entries()) {
        if (!result.data) continue;
        const courseId = courseIds[index]!;
        // Only this exact course, whatever else the search matched.
        sectionsByCourse.set(
          courseId,
          result.data.sections.filter((s) => s.subjectCourse === courseId),
        );
        times.push(result.data.fetchedAt);
      }
      return {
        pending: results.some((r) => r.isLoading),
        sectionsByCourse,
        fetchedAt: times.toSorted()[0] ?? null,
        retry: () => {
          for (const r of results) if (r.isError) void r.refetch();
        },
      };
    },
    [ids],
  );

  const loaded = useQueries({
    queries: courses.map(({ subject, courseNumber }) =>
      courseSectionsOptions(term, { subject, courseNumber }),
    ),
    combine,
  });

  const failed = loaded.pending
    ? []
    : courses.filter((c) => !loaded.sectionsByCourse.has(c.courseId));
  let status: CourseSections["status"];
  if (courses.length === 0) status = "idle";
  else if (loaded.pending) status = "loading";
  else if (failed.length === courses.length) status = "error";
  else status = "ready";

  return {
    status,
    sectionsByCourse: loaded.sectionsByCourse,
    failed,
    fetchedAt: loaded.fetchedAt,
    retry: loaded.retry,
  };
}
