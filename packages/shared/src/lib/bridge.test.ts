import { describe, expect, it } from "vitest";
import {
  BRIDGE_SOURCE,
  isBridgeEvent,
  isBridgeResponse,
  parseBridgeRequest,
} from "./bridge";

function request(type: string, payload?: unknown) {
  return { source: BRIDGE_SOURCE, dir: "request", id: "r1", type, payload };
}

describe("parseBridgeRequest", () => {
  it("accepts the allowed requests", () => {
    expect(parseBridgeRequest(request("DARS_RUN_AUDIT"))).toEqual({
      id: "r1",
      message: { type: "DARS_RUN_AUDIT", payload: {} },
    });
    expect(parseBridgeRequest(request("BANNER_TRANSCRIPT"))?.message).toEqual({
      type: "BANNER_TRANSCRIPT",
      payload: {},
    });
    expect(parseBridgeRequest(request("BANNER_OPEN_SIGN_IN"))?.message).toEqual(
      { type: "BANNER_OPEN_SIGN_IN", payload: {} },
    );
    expect(parseBridgeRequest(request("BANNER_RATINGS_GET"))).toEqual({
      id: "r1",
      message: { type: "BANNER_RATINGS_GET", payload: {} },
    });
    expect(
      parseBridgeRequest(
        request("BANNER_RATINGS_SET", { show: false, extra: true }),
      )?.message,
    ).toEqual({ type: "BANNER_RATINGS_SET", payload: { show: false } });
  });

  it("accepts a well-formed auto-register queue", () => {
    const queue = {
      term: "202703",
      crns: ["41207", "41311"],
      scheduledRunAt: "2026-11-14T07:00",
    };
    expect(
      parseBridgeRequest(request("AUTOREG_SAVE_QUEUE", { queue }))?.message,
    ).toEqual({ type: "AUTOREG_SAVE_QUEUE", payload: { queue } });
    expect(
      parseBridgeRequest(request("BANNER_REG_PLANS", { term: "202703" }))
        ?.message,
    ).toEqual({ type: "BANNER_REG_PLANS", payload: { term: "202703" } });
  });

  it.each([
    ["an unknown type", request("SSB_REG_SUBMIT_BATCH")],
    [
      "an extension-only request",
      request("FETCH_RATING", { name: "Example Instructor" }),
    ],
    [
      "a queue with a bad CRN",
      request("AUTOREG_SAVE_QUEUE", {
        queue: { term: "202703", crns: ["412"], scheduledRunAt: "" },
      }),
    ],
    [
      "a queue with a repeated CRN",
      request("AUTOREG_SAVE_QUEUE", {
        queue: {
          term: "202703",
          crns: ["41207", "41207"],
          scheduledRunAt: "",
        },
      }),
    ],
    [
      "a queue with a bad time",
      request("AUTOREG_SAVE_QUEUE", {
        queue: { term: "202703", crns: ["41207"], scheduledRunAt: "soon" },
      }),
    ],
    ["a plans lookup without a term", request("BANNER_REG_PLANS")],
    [
      "a store request, which stays on the website",
      request("STORE_GET", { key: "settings" }),
    ],
    ["a ratings setting without a value", request("BANNER_RATINGS_SET")],
    [
      "a ratings setting that isn't true or false",
      request("BANNER_RATINGS_SET", { show: "no" }),
    ],
  ])("rejects %s and preserves the request ID", (_name, data) => {
    expect(parseBridgeRequest(data)).toEqual({ id: "r1", message: null });
  });

  it.each([
    ["another source", { ...request("BANNER_STATUS"), source: "other" }],
    ["a response", { ...request("BANNER_STATUS"), dir: "response" }],
    ["a missing id", { ...request("BANNER_STATUS"), id: 5 }],
    ["null", null],
  ])("ignores %s", (_name, data) => {
    expect(parseBridgeRequest(data)).toBeNull();
  });
});

describe("isBridgeResponse", () => {
  it("matches only the awaited id", () => {
    const res = {
      source: BRIDGE_SOURCE,
      dir: "response",
      id: "a",
      success: true,
    };
    expect(isBridgeResponse(res, "a")).toBe(true);
    expect(isBridgeResponse(res, "b")).toBe(false);
    expect(isBridgeResponse({ ...res, success: "yes" }, "a")).toBe(false);
    expect(isBridgeResponse({ ...res, error: 123 }, "a")).toBe(false);
  });
});

describe("isBridgeEvent", () => {
  it("recognizes auto-register and Banner changes only", () => {
    const event = { source: BRIDGE_SOURCE, dir: "event" };
    expect(isBridgeEvent({ ...event, type: "AUTOREG_CHANGED" })).toBe(true);
    expect(isBridgeEvent({ ...event, type: "BANNER_CHANGED" })).toBe(true);
    expect(
      isBridgeEvent({
        ...event,
        type: "BANNER_CHANGED",
        connection: "signed-out",
      }),
    ).toBe(true);
    expect(
      isBridgeEvent({
        ...event,
        type: "BANNER_CHANGED",
        connection: "invalid",
      }),
    ).toBe(false);
    expect(isBridgeEvent({ ...event, type: "STORE_CHANGED" })).toBe(false);
  });
});
