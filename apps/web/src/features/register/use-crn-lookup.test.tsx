import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { API, http, HttpResponse, server } from "@workspace/api-client/testing";
import { createQueryClient } from "@/lib/query-client";
import { useCrnLookup } from "./use-auto-register";

const TERM = "202703";
const BANNER_DOWN = 502;

let lookups = 0;

function lookUp(term = TERM) {
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useCrnLookup(term), { wrapper }).result.current;
}

beforeEach(() => {
  lookups = 0;
  server.use(
    http.get(`${API}/classes/terms/:term/sections/:crn`, () => {
      lookups += 1;
      return HttpResponse.json(
        { detail: "Banner isn't answering." },
        { status: BANNER_DOWN },
      );
    }),
  );
});

describe("useCrnLookup", () => {
  it("asks again after Banner couldn't answer", async () => {
    const check = lookUp();
    await expect(check("41207")).resolves.toBe("unchecked");
    const afterFirst = lookups;
    await expect(check("41207")).resolves.toBe("unchecked");
    expect(lookups).toBeGreaterThan(afterFirst);
  });

  it("doesn't ask without a term", async () => {
    await expect(lookUp("")("41207")).resolves.toBe("unchecked");
    expect(lookups).toBe(0);
  });
});
