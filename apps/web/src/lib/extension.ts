/**
 * Talks to the BetterSSB browser extension, when it's installed.
 *
 * The extension's web-bridge content script answers `window.postMessage`
 * requests on this origin (see @workspace/shared/lib/bridge). Through it the
 * site runs DARS audits and gets the transcript in the student's own sessions,
 * reads the Banner connection, sets whether Banner shows ratings, and sets up
 * and arms auto-register (the extension runs it, with the student's Banner
 * sign-in). No credential ever reaches this site or the server. The site's
 * own documents stay in its IndexedDB.
 */
import {
  BRIDGE_SOURCE,
  EXTENSION_VERSION_ATTRIBUTE,
  isBridgeEvent,
  type BridgeEvent,
  isBridgeResponse,
  type BridgeRequest,
} from "@workspace/shared/lib/bridge";
import { isAutoRegState } from "@workspace/shared/lib/auto-reg-queue";
import { isRecord } from "@workspace/shared/lib/guards";
import type { AutoRegState } from "@workspace/shared/types/auto-reg";
import type { SSBGetPlansResponse, SSBTerm } from "@workspace/shared/types/ssb";
import type { BannerConnection } from "@workspace/shared/lib/banner-connection";
import type { DarsAuditLookup } from "@workspace/shared/lib/dars";
import type { TranscriptLookup } from "@workspace/shared/lib/transcript";

const DEFAULT_TIMEOUT_MS = 5_000;
// A new DARS audit can take the extension up to 90 seconds of checking.
const AUDIT_TIMEOUT_MS = 100_000;
const DETECT_TIMEOUT_MS = 1_500;

class ExtensionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtensionError";
  }
}

/** The installed extension's version, or null if it isn't present on this page. */
function extensionVersion(): string | null {
  return document.documentElement.getAttribute(EXTENSION_VERSION_ATTRIBUTE);
}

/**
 * Resolves once the extension announces itself (it sets a marker on load), or
 * with null after a short wait or when `signal` aborts.
 */
export function waitForExtension(signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    const found = extensionVersion();
    if (found || signal?.aborted) return resolve(found);

    const observer = new MutationObserver(() => {
      const version = extensionVersion();
      if (version) finish(version);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [EXTENSION_VERSION_ATTRIBUTE],
    });
    const timer = setTimeout(() => finish(null), DETECT_TIMEOUT_MS);
    const abort = () => finish(null);
    signal?.addEventListener("abort", abort, { once: true });

    function finish(version: string | null) {
      observer.disconnect();
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      resolve(version);
    }
  });
}

/** Sends one request across the bridge and resolves with its data. */
export function bridgeRequest<T>(
  request: BridgeRequest,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      cleanup();
      reject(new ExtensionError("The BetterSSB extension didn't respond."));
    }, timeoutMs);

    function onMessage(event: MessageEvent) {
      if (event.source !== window || !isBridgeResponse(event.data, id)) return;
      cleanup();
      const { success, data, error } = event.data;
      if (success) resolve(data as T);
      else reject(new ExtensionError(error || "The extension request failed."));
    }
    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
    }

    window.addEventListener("message", onMessage);
    window.postMessage(
      { source: BRIDGE_SOURCE, dir: "request", id, ...request },
      window.location.origin,
    );
  });
}

/** Calls `listener` with each event of `type` the extension posts to this page. */
function onBridgeEvent(listener: (event: BridgeEvent) => void): () => void {
  function onMessage(event: MessageEvent) {
    const data: unknown = event.data;
    if (event.source === window && isBridgeEvent(data)) {
      listener(data);
    }
  }
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}

/** Banner as the extension sees it, checked now. Without the extension, Banner can't be connected. */
export async function getBannerConnection(): Promise<BannerConnection> {
  if (!extensionVersion()) return "not-connected";
  return bridgeRequest<BannerConnection>({
    type: "BANNER_STATUS",
    payload: {},
  });
}

/**
 * Opens Banner's sign-in in a new tab, which the extension closes once the
 * student is signed in, coming back to this tab.
 */
export async function openBannerSignIn(): Promise<void> {
  await bridgeRequest({ type: "BANNER_OPEN_SIGN_IN", payload: {} });
}

/** Calls `listener` when the extension sees the student sign in to or out of Banner. */
export function onBannerChange(
  listener: (connection: BannerConnection | undefined) => void,
): () => void {
  return onBridgeEvent((event) => {
    if (event.type === "BANNER_CHANGED") listener(event.connection);
  });
}

/** Whether the extension shows Rate My Professors ratings on Banner's pages. */
export function getShowBannerRatings(): Promise<boolean> {
  return bridgeRequest<boolean>({ type: "BANNER_RATINGS_GET", payload: {} });
}

export async function setShowBannerRatings(show: boolean): Promise<void> {
  await bridgeRequest({ type: "BANNER_RATINGS_SET", payload: { show } });
}

/** Asks the extension to run a new DARS audit, with the student's DARS session. */
export function runDarsAudit(): Promise<DarsAuditLookup> {
  return bridgeRequest<DarsAuditLookup>(
    { type: "DARS_RUN_AUDIT", payload: {} },
    AUDIT_TIMEOUT_MS,
  );
}

/** Auto-register's queue, status and last result, as the extension has them. */
export async function getAutoRegister(): Promise<AutoRegState> {
  const saved = await bridgeRequest<unknown>({
    type: "AUTOREG_GET",
    payload: {},
  });
  if (isAutoRegState(saved)) return saved;
  if (isRecord(saved)) {
    const { term, crns, scheduledRunAt, lastResult } = saved;
    const state = {
      queue: { term, crns, scheduledRunAt },
      run: {
        status:
          saved.status ??
          (typeof saved.armed === "boolean"
            ? saved.armed
              ? "armed"
              : "idle"
            : undefined),
        lastResult,
      },
    };
    if (isAutoRegState(state)) return state;
  }
  throw new Error("The extension sent an unexpected auto-register state.");
}

/** Replaces the queue. The extension refuses while armed. */
export async function saveAutoRegisterQueue(
  queue: AutoRegState["queue"],
): Promise<void> {
  await bridgeRequest({ type: "AUTOREG_SAVE_QUEUE", payload: { queue } });
}

/** Arms the one-shot run; the extension checks the queue and time first. */
export async function armAutoRegister(): Promise<void> {
  await bridgeRequest({ type: "AUTOREG_ARM", payload: {} });
}

export async function disarmAutoRegister(): Promise<void> {
  await bridgeRequest({ type: "AUTOREG_DISARM", payload: {} });
}

/** Terms open for registration, from Banner with the student's sign-in. */
export function getBannerRegistrationTerms(): Promise<SSBTerm[]> {
  return bridgeRequest<SSBTerm[]>({ type: "BANNER_REG_TERMS", payload: {} });
}

/**
 * The student's saved Banner plans for `term`. Banner lists them only once
 * registration for the term is open, so this fails before then.
 */
export function getBannerPlans(term: string): Promise<SSBGetPlansResponse> {
  return bridgeRequest<SSBGetPlansResponse>({
    type: "BANNER_REG_PLANS",
    payload: { term },
  });
}

// The extension reads Banner Self-Service over the network, which can take a few seconds.
const TRANSCRIPT_TIMEOUT_MS = 30_000;

/** The student's transcript, from Banner Self-Service with their sign-in. */
export function getBannerTranscript(): Promise<TranscriptLookup> {
  return bridgeRequest<TranscriptLookup>(
    { type: "BANNER_TRANSCRIPT", payload: {} },
    TRANSCRIPT_TIMEOUT_MS,
  );
}

/** Calls `listener` when auto-register changes in the extension (armed, ran, edited). */
export function onAutoRegisterChange(listener: () => void): () => void {
  return onBridgeEvent((event) => {
    if (event.type === "AUTOREG_CHANGED") listener();
  });
}
