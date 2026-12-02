import { useState } from "react";
import {
  keepPreviousData,
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  generateSchedules,
  type ScheduleBuild,
  type ScheduleRequest,
} from "@workspace/api-client";

/** The API's cap. */
export const MAX_SCHEDULES = 50;
const SCHEDULE_BUILD = "scheduleBuild";

export type BuildStatus = "idle" | "loading" | "ready" | "error" | "cancelled";

export interface ScheduleBuildState {
  status: BuildStatus;
  /**
   * The API's answer for these courses and rules. While a new one loads,
   * the last one stays, so the rules keep their notes and choices.
   */
  build: ScheduleBuild | null;
  /** The last answer with schedules, kept on screen when a later one fails. */
  last: { build: ScheduleBuild; at: string } | null;
  /** Changes with every new request, so the loading timer restarts. */
  runKey: string;
  cancel: () => void;
  retry: () => void;
}

/**
 * A POST, but it changes nothing, so it's a query: cached by request and
 * cancellable. It carries live seats, so it goes stale like a search.
 */
function buildOptions(request: ScheduleRequest) {
  return queryOptions({
    queryKey: [SCHEDULE_BUILD, request],
    queryFn: async ({ signal }) => {
      const { data } = await generateSchedules({
        body: { ...request, maxResults: MAX_SCHEDULES },
        signal,
        meta: { errorMessage: "Couldn't build schedules." },
      });
      return data;
    },
  });
}

/** The most recent earlier answer with schedules, from the query cache. */
function lastGood(queryClient: QueryClient): ScheduleBuildState["last"] {
  let latest: { build: ScheduleBuild; updatedAt: number } | null = null;
  for (const [queryKey, build] of queryClient.getQueriesData<ScheduleBuild>({
    queryKey: [SCHEDULE_BUILD],
  })) {
    if (!build?.schedules.length) continue;
    const updatedAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
    if (!latest || updatedAt > latest.updatedAt) latest = { build, updatedAt };
  }
  return latest
    ? { build: latest.build, at: new Date(latest.updatedAt).toISOString() }
    : null;
}

/** Every conflict-free week the API finds for the plan's courses under the rules. */
export function useScheduleBuild(request: ScheduleRequest): ScheduleBuildState {
  const queryClient = useQueryClient();
  const [cancelledKey, setCancelledKey] = useState<string | null>(null);
  const options = buildOptions(request);
  const { queryKey } = options;
  const runKey = JSON.stringify(queryKey);
  const cancelled = cancelledKey === runKey;
  const idle = request.courses.length === 0;

  const query = useQuery({
    ...options,
    enabled: !idle && !cancelled,
    placeholderData: keepPreviousData,
  });

  const state = {
    build: query.data ?? null,
    last: query.isError ? lastGood(queryClient) : null,
    runKey,
    cancel: () => {
      setCancelledKey(runKey);
      void queryClient.cancelQueries({ queryKey });
    },
    retry: () => {
      if (cancelled) setCancelledKey(null);
      else void query.refetch();
    },
  };

  if (idle) return { ...state, status: "idle" };
  if (cancelled) return { ...state, status: "cancelled" };
  if (query.isFetching) return { ...state, status: "loading" };
  if (query.isError) return { ...state, status: "error" };
  return { ...state, status: query.isSuccess ? "ready" : "loading" };
}
