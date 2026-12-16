/**
 * The postMessage protocol between the BetterSSB website and the extension's
 * web-bridge content script. Only the requests listed here cross the bridge.
 * The website's own documents stay in its IndexedDB and never cross.
 */
import type { AutoRegState } from "../types/auto-reg";
import { isBannerConnection, type BannerConnection } from "./banner-connection";
import { isCrn } from "./crn";
import { isRecord } from "./guards";

export const BRIDGE_SOURCE = "betterssb-bridge";
export const EXTENSION_VERSION_ATTRIBUTE = "data-betterssb-extension";

type NoPayload = Record<string, never>;

export interface BridgeRequestPayloads {
  DARS_RUN_AUDIT: NoPayload;
  BANNER_STATUS: NoPayload;
  BANNER_OPEN_SIGN_IN: NoPayload;
  BANNER_RATINGS_GET: NoPayload;
  BANNER_RATINGS_SET: { show: boolean };
  AUTOREG_GET: NoPayload;
  AUTOREG_SAVE_QUEUE: { queue: AutoRegState["queue"] };
  AUTOREG_ARM: NoPayload;
  AUTOREG_DISARM: NoPayload;
  BANNER_REG_TERMS: NoPayload;
  BANNER_REG_PLANS: { term: string };
  BANNER_TRANSCRIPT: NoPayload;
}

export type BridgeRequest = {
  [Type in keyof BridgeRequestPayloads]: {
    type: Type;
    payload: BridgeRequestPayloads[Type];
  };
}[keyof BridgeRequestPayloads];

export interface BridgeResponse {
  source: typeof BRIDGE_SOURCE;
  dir: "response";
  id: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export type BridgeEventData =
  | { type: "AUTOREG_CHANGED" }
  | { type: "BANNER_CHANGED"; connection?: BannerConnection };

export type BridgeEvent = BridgeEventData & {
  source: typeof BRIDGE_SOURCE;
  dir: "event";
};

/** A queue can hold at most this many CRNs (Banner's add limit is far lower). */
export const MAX_QUEUED_CRNS = 30;
const TERM_CODE = /^\d{6}$/;
// `datetime-local`: 2026-11-14T07:00 or with seconds.
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

function isCrnList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_QUEUED_CRNS &&
    value.every((crn) => typeof crn === "string" && isCrn(crn)) &&
    new Set(value).size === value.length
  );
}

function isTermCode(value: unknown): value is string {
  return typeof value === "string" && TERM_CODE.test(value);
}

/** A queue the extension may save: a term, unique CRNs, and a time. */
export function parseAutoRegQueue(
  value: unknown,
): AutoRegState["queue"] | null {
  if (!isRecord(value)) return null;
  const v = value;
  if (!isTermCode(v.term) || !isCrnList(v.crns)) return null;
  if (
    typeof v.scheduledRunAt !== "string" ||
    (v.scheduledRunAt !== "" && !LOCAL_DATE_TIME.test(v.scheduledRunAt))
  ) {
    return null;
  }
  return { term: v.term, crns: v.crns, scheduledRunAt: v.scheduledRunAt };
}

type Envelope = Record<string, unknown>;

function isEnvelope(data: unknown, dir: string): data is Envelope {
  return isRecord(data) && data.source === BRIDGE_SOURCE && data.dir === dir;
}

/** Unrelated messages return null. Rejected requests keep their ID for the error reply. */
export function parseBridgeRequest(
  data: unknown,
): { id: string; message: BridgeRequest | null } | null {
  if (!isEnvelope(data, "request") || typeof data.id !== "string") return null;
  const { id, type } = data;
  const payload: Envelope = isRecord(data.payload) ? data.payload : {};
  switch (type) {
    case "DARS_RUN_AUDIT":
    case "BANNER_STATUS":
    case "BANNER_OPEN_SIGN_IN":
    case "BANNER_RATINGS_GET":
    case "AUTOREG_GET":
    case "AUTOREG_ARM":
    case "AUTOREG_DISARM":
    case "BANNER_REG_TERMS":
    case "BANNER_TRANSCRIPT":
      return { id, message: { type, payload: {} } };
    case "BANNER_REG_PLANS":
      return {
        id,
        message: isTermCode(payload.term)
          ? { type, payload: { term: payload.term } }
          : null,
      };
    case "AUTOREG_SAVE_QUEUE": {
      const queue = parseAutoRegQueue(payload.queue);
      return { id, message: queue ? { type, payload: { queue } } : null };
    }
    case "BANNER_RATINGS_SET":
      return {
        id,
        message:
          typeof payload.show === "boolean"
            ? { type, payload: { show: payload.show } }
            : null,
      };
    default:
      return { id, message: null };
  }
}

export function isBridgeResponse(
  data: unknown,
  id: string,
): data is BridgeResponse {
  return (
    isEnvelope(data, "response") &&
    data.id === id &&
    typeof data.success === "boolean" &&
    (data.error === undefined || typeof data.error === "string")
  );
}

export function isBridgeEvent(data: unknown): data is BridgeEvent {
  return (
    isEnvelope(data, "event") &&
    (data.type === "AUTOREG_CHANGED" ||
      (data.type === "BANNER_CHANGED" &&
        (data.connection === undefined || isBannerConnection(data.connection))))
  );
}
