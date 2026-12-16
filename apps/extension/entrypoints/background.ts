import { searchProfessors } from "@workspace/api-client";
import {
  buildResultRecord,
  failedResultRecord,
  type AutoRegBatchResultRecord,
} from "@workspace/shared/lib/auto-reg-batch-result";
import { armProblem } from "@workspace/shared/lib/auto-reg-queue";
import { matchingProfile } from "@workspace/shared/lib/instructors";
import type { BannerConnection } from "@workspace/shared/lib/banner-connection";
import { setUpApiClient } from "@/lib/api-client";
import { submitWithRetry } from "@/lib/auto-reg-retry";
import {
  getShowBannerRatings,
  setShowBannerRatings,
} from "@/lib/banner-ratings";
import {
  BANNER_CONNECTION_KEY,
  isSignedInToBanner,
} from "@/lib/banner-session";
import {
  closeSignedInTab,
  forgetSignInTab,
  isBannerPage,
  openBannerSignInTab,
} from "@/lib/banner-sign-in-tab";
import {
  AUTO_REG_STATE_KEY,
  getAutoRegState,
  updateAutoRegState,
} from "@/lib/auto-reg-storage";
import {
  DATA_CONSENT_KEY,
  DATA_CONSENT_REQUIRED,
  hasDataConsent,
  migrateDataConsent,
} from "@/lib/data-consent";
import {
  sendTabMessage,
  type ExtensionMessage,
  type ExtensionResponse,
} from "@/lib/messaging";
import * as ssb from "@/lib/ssb-api";
import * as extensionLocalStorage from "@/lib/extension-local-storage";
import { BANNER_PAGES } from "@/lib/temple-urls";
import { runAudit } from "@/lib/dars-api";
import { lookUpTranscript } from "@/lib/transcript-api";

/** Fires every minute to check and refresh Banner's session while armed. */
const BANNER_SESSION_CHECK_ALARM = "betterssb:bannerSessionCheck";
const AUTO_REG_RUN_ALARM = "betterssb:autoRegRun";
const AUTO_REG_DONE_NOTIFICATION = "betterssb:autoRegDone";
const AUTO_REG_FAILED_NOTIFICATION = "betterssb:autoRegFailed";
const BANNER_SIGNED_OUT_NOTIFICATION = "betterssb:bannerSignedOut";

let submissionInProgress = false;

function unknownMessage(msg: ExtensionMessage): ExtensionResponse {
  return { success: false, error: `Unknown message type: ${msg.type}` };
}

function notify(id: string, title: string, message: string): void {
  void browser.notifications.create(id, {
    type: "basic",
    iconUrl: "icon/128.png",
    title,
    message: message.slice(0, 220),
    priority: 2,
  });
}

async function answerFromTemple(
  call: () => Promise<unknown>,
): Promise<ExtensionResponse> {
  try {
    return { success: true, data: await call() };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Temple request failed",
    };
  }
}

/** An armed run submits through Banner, so a sign-out is worth interrupting for. */
async function warnArmedSignOut(): Promise<void> {
  if ((await getAutoRegState()).run.status === "idle") return;
  notify(
    BANNER_SIGNED_OUT_NOTIFICATION,
    "Banner signed you out",
    "Auto-register is on but can't register you until you sign back in to Banner.",
  );
}

/**
 * Banner, checked now with the student's cookies; no Banner tab is needed.
 * A change is saved, which tells the popup and the website, and a sign-out
 * warns an armed run. "not-connected" means Banner couldn't be reached.
 */
async function checkBanner(): Promise<BannerConnection> {
  const connection = await isSignedInToBanner().then(
    (signedIn): BannerConnection => (signedIn ? "connected" : "signed-out"),
    (): BannerConnection => "not-connected",
  );
  const before = await extensionLocalStorage.get(BANNER_CONNECTION_KEY);
  if (before === connection) return connection;
  await extensionLocalStorage.set(BANNER_CONNECTION_KEY, connection);
  if (before === "connected" && connection === "signed-out") {
    await warnArmedSignOut();
  }
  return connection;
}

async function bannerTabIds(): Promise<number[]> {
  const tabs = await browser.tabs.query({ url: BANNER_PAGES });
  return tabs.flatMap((tab) => (tab.id == null ? [] : [tab.id]));
}

/**
 * Open Banner pages sign the student out after their own idle timeout, which
 * ends the session the run needs, so each one restarts its timer.
 */
async function restartBannerPageTimers(): Promise<void> {
  await Promise.all(
    (await bannerTabIds()).map((tabId) =>
      sendTabMessage(tabId, { type: "BANNER_RESTART_TIMER", payload: {} })
        // A tab still loading starts its timer fresh anyway.
        .catch(() => undefined),
    ),
  );
}

/**
 * While a run is armed: checks Banner every minute, so a sign-out is noticed
 * at once. The check is also what keeps the session: each request restarts
 * Banner's idle window, so the session outlives it with no other calls
 * (docs/ssb-login-system.md, "How the extension uses this").
 */
async function watchBannerWhileArmed(): Promise<void> {
  if ((await getAutoRegState()).run.status === "idle") return;
  if ((await checkBanner()) !== "connected") return;
  await restartBannerPageTimers();
}

async function handleAutoRegMessage(
  msg: ExtensionMessage,
): Promise<ExtensionResponse> {
  switch (msg.type) {
    case "AUTOREG_GET":
      return { success: true, data: await getAutoRegState() };
    case "AUTOREG_SAVE_QUEUE": {
      const { term, crns, scheduledRunAt } = msg.payload.queue;
      await updateAutoRegState((state) => {
        if (state.run.status !== "idle") {
          throw new Error("Turn off auto-register to change your classes.");
        }
        return { ...state, queue: { term, crns, scheduledRunAt } };
      });
      return { success: true };
    }
    case "AUTOREG_ARM":
      await updateAutoRegState((state) => {
        if (submissionInProgress || state.run.status === "running") {
          throw new Error("Auto-register is still submitting your classes.");
        }
        const problem = armProblem(state.queue, Date.now());
        if (problem) throw new Error(problem);
        return { ...state, run: { ...state.run, status: "armed" } };
      });
      await watchBannerWhileArmed();
      return { success: true };
    case "AUTOREG_DISARM":
      await updateAutoRegState((state) => ({
        ...state,
        run: { ...state.run, status: "idle" },
      }));
      return { success: true };
    default:
      return unknownMessage(msg);
  }
}

/**
 * An armed run needs the computer awake at its time: an alarm doesn't wake a
 * sleeping computer, and a sleep past Banner's idle window ends the session.
 * Chrome holds the request until it's released or the extension unloads, so
 * it outlives the service worker; a closed laptop lid still sleeps.
 */
async function syncKeepAwake(): Promise<void> {
  if ((await getAutoRegState()).run.status !== "idle") {
    browser.power.requestKeepAwake("system");
  } else {
    browser.power.releaseKeepAwake();
  }
}

/** Sets the one-shot run alarm; the queue is submitted only from it. */
async function syncAutoRegRunAlarm(): Promise<void> {
  const { run, queue } = await getAutoRegState();
  const when = new Date(queue.scheduledRunAt).getTime();

  if (run.status !== "armed" || !Number.isFinite(when)) {
    await browser.alarms.clear(AUTO_REG_RUN_ALARM);
    return;
  }

  // A due alarm may be the event that just woke this worker.
  if (when <= Date.now()) return;

  const alarm = await browser.alarms.get(AUTO_REG_RUN_ALARM);
  if (alarm?.scheduledTime !== when) {
    await browser.alarms.create(AUTO_REG_RUN_ALARM, { when });
  }
}

function isDue(scheduledRunAt: string): boolean {
  const at = new Date(scheduledRunAt).getTime();
  return Number.isFinite(at) && at <= Date.now();
}

async function finishAutoRegRun(
  record: AutoRegBatchResultRecord,
): Promise<void> {
  await updateAutoRegState((state) => ({
    ...state,
    run: { status: "idle", lastResult: record },
  }));
}

/**
 * Submits the armed queue to Banner and records the outcome.
 */
async function submitAutoRegQueue(): Promise<void> {
  const started = await updateAutoRegState((state) => {
    if (
      state.run.status !== "armed" ||
      !isDue(state.queue.scheduledRunAt) ||
      !state.queue.term ||
      state.queue.crns.length === 0
    ) {
      return null;
    }
    return { ...state, run: { ...state.run, status: "running" } };
  });
  if (!started) return;
  const { term, crns } = started.queue;

  const outcome = await submitWithRetry(
    () => ssb.executeRegistrationSubmit(term, crns),
    async () => (await getAutoRegState()).run.status === "running",
  );
  if (outcome.status === "stopped") return;
  const at = new Date().toISOString();

  if (outcome.status === "failed") {
    await finishAutoRegRun(failedResultRecord(outcome.error.message, at));
    notify(
      AUTO_REG_FAILED_NOTIFICATION,
      "Auto-register failed",
      outcome.error.message,
    );
    return;
  }

  const { batchResponse, stagingFailures } = outcome.result;
  const record = buildResultRecord(batchResponse, crns, stagingFailures, at);
  await finishAutoRegRun(record);
  notify(
    AUTO_REG_DONE_NOTIFICATION,
    record.ok ? "Auto-register complete" : "Auto-register — errors",
    record.summary || "See the results on the Register page.",
  );
}

async function fetchRating(name: string): Promise<ExtensionResponse> {
  const { data } = await searchProfessors({ query: { name } });
  return { success: true, data: matchingProfile(name, data.professors) };
}

/** Points the student to the popup's data disclosure until they agree to it. */
async function showConsentBadge(): Promise<void> {
  const text = (await hasDataConsent()) ? "" : "!";
  await browser.action.setBadgeText({ text });
}

async function handleMessage(
  msg: ExtensionMessage,
  sender: Browser.runtime.MessageSender,
): Promise<ExtensionResponse> {
  // The display preference is local. Only looking up ratings requires consent.
  if (msg.type === "BANNER_RATINGS_GET") {
    return { success: true, data: await getShowBannerRatings() };
  }
  if (msg.type === "BANNER_RATINGS_SET") {
    await setShowBannerRatings(msg.payload.show);
    return { success: true };
  }
  if (!(await hasDataConsent())) {
    return { success: false, error: DATA_CONSENT_REQUIRED };
  }
  if (msg.type.startsWith("AUTOREG_")) return handleAutoRegMessage(msg);
  switch (msg.type) {
    case "BANNER_STATUS":
      return { success: true, data: await checkBanner() };
    case "BANNER_OPEN_SIGN_IN":
      // From the website, its own tab; from the popup, none.
      await openBannerSignInTab(sender.tab?.id);
      return { success: true };
    case "BANNER_REG_TERMS":
      return answerFromTemple(() => ssb.getRegistrationTerms());
    case "BANNER_REG_PLANS": {
      const { term } = msg.payload;
      return answerFromTemple(async () => {
        await ssb.openRegistration(term);
        return ssb.getPlans();
      });
    }
    case "BANNER_TRANSCRIPT":
      return answerFromTemple(lookUpTranscript);
    case "DARS_RUN_AUDIT":
      return answerFromTemple(runAudit);
    case "FETCH_RATING":
      return fetchRating(msg.payload.name);
    default:
      return unknownMessage(msg);
  }
}

export default defineBackground(() => {
  setUpApiClient();

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === "update") void migrateDataConsent();
  });

  browser.runtime.onMessage.addListener(
    (msg: ExtensionMessage, sender, sendResponse) => {
      void handleMessage(msg, sender).then(sendResponse, (err: unknown) => {
        sendResponse({
          success: false,
          error: err instanceof Error ? err.message : "Background script error",
        });
      });
      return true;
    },
  );

  // A prior worker can disappear after sending the request but before saving its result.
  void updateAutoRegState((state) =>
    state.run.status === "running"
      ? {
          ...state,
          run: {
            status: "idle",
            lastResult: failedResultRecord(
              "Auto-register was interrupted. Check Banner to see which classes registered.",
              new Date().toISOString(),
            ),
          },
        }
      : null,
  ).then(() => {
    void syncAutoRegRunAlarm();
    void syncKeepAwake();
  });
  void showConsentBadge();

  browser.storage.local.onChanged.addListener((changes) => {
    if (AUTO_REG_STATE_KEY in changes) {
      void syncAutoRegRunAlarm();
      void syncKeepAwake();
    }
    if (DATA_CONSENT_KEY in changes) void showConsentBadge();
  });

  void browser.alarms.create(BANNER_SESSION_CHECK_ALARM, {
    periodInMinutes: 1,
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== "complete" || !isBannerPage(tab.url)) return;
    void closeSignedInTab(
      tabId,
      async () => (await checkBanner()) === "connected",
    );
  });
  browser.tabs.onRemoved.addListener((tabId) => void forgetSignInTab(tabId));

  browser.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === BANNER_SESSION_CHECK_ALARM) {
      await watchBannerWhileArmed();
    } else if (alarm.name === AUTO_REG_RUN_ALARM && !submissionInProgress) {
      submissionInProgress = true;
      try {
        await submitAutoRegQueue();
      } finally {
        submissionInProgress = false;
      }
    }
  });
});
