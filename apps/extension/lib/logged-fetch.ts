import {
  addRequest,
  isRequestLog,
  loggableUrl,
  type LoggedRequest,
} from "@workspace/shared/lib/request-log";
import type { RequestLog } from "@workspace/shared/types/request-log";
import * as extensionLocalStorage from "./extension-local-storage";

export const REQUEST_LOG_KEY = "betterssb:requestLog";

let pendingWrite: Promise<void> = Promise.resolve();

/** The requests the popup lists, or null before the first one. */
export async function getRequestLog(): Promise<RequestLog | null> {
  const saved = await extensionLocalStorage.get(REQUEST_LOG_KEY);
  return isRequestLog(saved) ? saved : null;
}

export async function saveRequestLog(log: RequestLog): Promise<void> {
  await extensionLocalStorage.set(REQUEST_LOG_KEY, log);
}

/**
 * Adds one request to the log the popup shows. Writes run one after another,
 * so two requests finishing together can't drop each other's entry.
 */
function logRequest(request: LoggedRequest): void {
  pendingWrite = pendingWrite
    .then(async () => {
      const log = await getRequestLog();
      await saveRequestLog(addRequest(log, request, new Date().toISOString()));
    })
    // A failed write loses one entry; it never fails the request or the next entry.
    .catch(() => undefined);
}

function requestUrl(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url;
  return new URL(input, globalThis.location?.href).href;
}

function requestMethod(input: RequestInfo | URL, init: RequestInit): string {
  const method =
    init.method ?? (input instanceof Request ? input.method : "GET");
  return method.toUpperCase();
}

/**
 * `fetch` for every request the extension sends (Banner, DARS and the
 * BetterSSB API), logged by method, URL and status so the popup can list
 * them all. Bodies and headers are never logged. The log is written in the
 * background so a timed registration submit isn't held up by it.
 */
export async function loggedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const method = requestMethod(input, init);
  const url = loggableUrl(requestUrl(input));
  try {
    const res = await fetch(input, init);
    logRequest({ method, url, status: res.status });
    return res;
  } catch (err) {
    logRequest({ method, url, status: null });
    throw err;
  }
}
