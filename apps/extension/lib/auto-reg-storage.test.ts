import { describe, expect, it } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { failedResultRecord } from "@workspace/shared/lib/auto-reg-batch-result";
import {
  AUTO_REG_STATE_KEY,
  getAutoRegState,
  updateAutoRegState,
} from "./auto-reg-storage";

const queue = {
  term: "202703",
  crns: ["41207"],
  scheduledRunAt: "2030-11-14T07:00",
};

describe("auto-register storage", () => {
  it.each(["separate keys", "flat record"])(
    "preserves a saved queue, an in-progress run, and the previous result from %s",
    async (previousFormat) => {
      const lastResult = failedResultRecord("Banner signed out", "2026-12-01");
      await fakeBrowser.storage.local.set<Record<string, unknown>>(
        previousFormat === "separate keys"
          ? {
              "betterssb:autoRegQueue": queue,
              "betterssb:autoRegRunState": {
                armed: true,
                started: true,
                lastResult,
              },
            }
          : {
              [AUTO_REG_STATE_KEY]: { ...queue, status: "running", lastResult },
            },
      );

      expect(await getAutoRegState()).toEqual({
        queue,
        run: { status: "running", lastResult },
      });
      await updateAutoRegState((state) => ({
        ...state,
        run: { ...state.run, status: "idle" },
      }));
      const stored = await fakeBrowser.storage.local.get(AUTO_REG_STATE_KEY);
      expect(stored[AUTO_REG_STATE_KEY]).toEqual({
        queue,
        run: { status: "idle", lastResult },
      });
      expect(await getAutoRegState()).toEqual(stored[AUTO_REG_STATE_KEY]);
    },
  );

  it("allows only one concurrent transition from armed to running", async () => {
    await updateAutoRegState((state) => ({
      ...state,
      queue,
      run: { ...state.run, status: "armed" },
    }));
    const start = () =>
      updateAutoRegState((state) =>
        state.run.status === "armed"
          ? { ...state, run: { ...state.run, status: "running" } }
          : null,
      );

    expect(await Promise.all([start(), start()])).toEqual([
      { queue, run: { status: "running", lastResult: null } },
      null,
    ]);
  });
});
