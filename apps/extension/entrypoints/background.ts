import { searchProfessors } from "@workspace/api-client";
import {
  buildResultRecord,
  failedResultRecord,
  type AutoRegBatchResultRecord,
} from "@workspace/shared/lib/auto-reg-batch-result";
import { armProblem } from "@workspace/shared/lib/auto-reg-queue";
import { matchingProfile } from "@workspace/shared/lib/instructors";
import type {
  AutoRegQueue,
  AutoRegSnapshot,
} from "@workspace/shared/types/auto-reg";
import type { BannerConnection } from "@workspace/shared/types/store";
import { setUpApiClient } from "@/lib/api-client";
import { submitWithRetry } from "@/lib/auto-reg-retry";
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
  AUTO_REG_RUN_STATE_KEY,
  getAutoRegRunState,
  patchAutoRegRunState,
  type AutoRegRunState,
} from "@/lib/auto-reg-run-state";
import {
  AUTO_REG_QUEUE_KEY,
  getAutoRegQueue,
  saveAutoRegQueue,
} from "@/lib/auto-reg-queue-storage";
import {
  DATA_CONSENT_KEY,
  DATA_CONSENT_REQUIRED,
  hasDataConsent,
} from "@/lib/data-consent";
import {
  onMessage,
  sendTabMessage,
  type ExtensionMessage,
  type ExtensionResponse,
} from "@/lib/messaging";
import * as ssb from "@/lib/ssb-api";
import { BANNER_PAGES } from "@/lib/temple-urls";
import { runAudit } from "@/lib/dars-api";
import { lookUpTranscript } from "@/lib/transcript-api";

/** Fires every minute: the run reminder, and watching Banner while armed. */
const AUTO_REG_REMINDER_ALARM = "betterssb:autoRegReminder";
const AUTO_REG_REMINDER_LEAD_MINUTES = 5;
const AUTO_REG_RUN_ALARM = "betterssb:autoRegRun";
const AUTO_REG_REMINDER_NOTIFICATION = "betterssb:autoRegReminder";
const AUTO_REG_DONE_NOTIFICATION = "betterssb:autoRegDone";
const AUTO_REG_FAILED_NOTIFICATION = "betterssb:autoRegFailed";
const BANNER_SIGNED_OUT_NOTIFICATION = "betterssb:bannerSignedOut";

const NOTIFICATION_ICON = "icon/128.png";
/** On the toolbar icon until the student agrees to the popup's data disclosure. */
const CONSENT_NEEDED_BADGE = "!";
const NOTIFICATION_MESSAGE_MAX_LENGTH = 220;

function unknownMessage(msg: ExtensionMessage): ExtensionResponse {
  return { success: false, error: `Unknown message type: ${msg.type}` };
}

function notify(id: string, title: string, message: string): void {
  void browser.notifications.create(id, {
    type: "basic",
    iconUrl: NOTIFICATION_ICON,
    title,
    message: message.slice(0, NOTIFICATION_MESSAGE_MAX_LENGTH),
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

async function handleBannerMessage(
  msg: ExtensionMessage,
): Promise<ExtensionResponse> {
  switch (msg.type) {
    case "SSB_REG_GET_TERMS":
      return answerFromTemple(() => ssb.getRegistrationTerms());
    case "SSB_REG_GET_PLANS": {
      const { term } = msg.payload;
      return answerFromTemple(async () => {
        await ssb.openRegistration(term);
        return ssb.getPlans();
      });
    }
    case "SSB_GET_TRANSCRIPT":
      return answerFromTemple(lookUpTranscript);
    default:
      return unknownMessage(msg);
  }
}

/** An armed run submits through Banner, so a sign-out is worth interrupting for. */
async function warnArmedSignOut(): Promise<void> {
  if (!(await getAutoRegRunState()).armed) return;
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
  const stored = await browser.storage.local.get(BANNER_CONNECTION_KEY);
  const before: unknown = stored[BANNER_CONNECTION_KEY];
  if (before === connection) return connection;
  await browser.storage.local.set({ [BANNER_CONNECTION_KEY]: connection });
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
  if (!(await getAutoRegRunState()).armed) return;
  if ((await checkBanner()) !== "connected") return;
  await restartBannerPageTimers();
}

function snapshotOf(
  queue: AutoRegQueue,
  run: AutoRegRunState,
): AutoRegSnapshot {
  return { ...queue, armed: run.armed, lastResult: run.lastResult };
}

/**
 * Auto-register requests from the website (through the web bridge) and the
 * popup. Arming is checked here, so no caller can arm an incomplete queue.
 */
async function handleAutoRegMessage(
  msg: ExtensionMessage,
): Promise<ExtensionResponse> {
  const queue = await getAutoRegQueue();
  const run = await getAutoRegRunState();
  switch (msg.type) {
    case "AUTOREG_GET":
      return { success: true, data: snapshotOf(queue, run) };
    case "AUTOREG_SAVE_QUEUE": {
      if (run.armed) {
        return {
          success: false,
          error: "Turn off auto-register to change your classes.",
        };
      }
      await saveAutoRegQueue(msg.payload.queue);
      return { success: true };
    }
    case "AUTOREG_ARM": {
      const problem = armProblem(queue, Date.now());
      if (problem) return { success: false, error: problem };
      await patchAutoRegRunState({ armed: true, dedupeRunKey: "" });
      await watchBannerWhileArmed();
      return { success: true };
    }
    case "AUTOREG_DISARM":
      await patchAutoRegRunState({ armed: false });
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
  if ((await getAutoRegRunState()).armed) {
    browser.power.requestKeepAwake("system");
  } else {
    browser.power.releaseKeepAwake();
  }
}

/** Sets the one-shot run alarm; the queue is submitted only from it. */
async function syncAutoRegRunAlarm(): Promise<void> {
  await browser.alarms.clear(AUTO_REG_RUN_ALARM);
  const { armed } = await getAutoRegRunState();
  const { scheduledRunAt } = await getAutoRegQueue();
  if (!armed || !scheduledRunAt) return;

  const when = new Date(scheduledRunAt).getTime();
  if (!Number.isFinite(when) || when <= Date.now()) return;

  await browser.alarms.create(AUTO_REG_RUN_ALARM, { when });
}

function minutesUntil(iso: string): number {
  return (new Date(iso).getTime() - Date.now()) / 60_000;
}

function isDue(scheduledRunAt: string): boolean {
  const at = new Date(scheduledRunAt).getTime();
  return Number.isFinite(at) && at <= Date.now();
}

/** Stable idempotency key for one run of a queue (time + term + CRNs). */
function dedupeRunKeyOf(queue: AutoRegQueue): string {
  return `${queue.scheduledRunAt}|${queue.term}|${queue.crns.join(",")}`;
}

/** Notifies once when an armed run is a few minutes away. */
async function remindBeforeAutoRegRun(): Promise<void> {
  const { armed, reminderForScheduledRunAt } = await getAutoRegRunState();
  if (!armed) return;

  const { scheduledRunAt } = await getAutoRegQueue();
  if (!scheduledRunAt || reminderForScheduledRunAt === scheduledRunAt) return;

  const minutesLeft = minutesUntil(scheduledRunAt);
  if (!(minutesLeft > 0 && minutesLeft <= AUTO_REG_REMINDER_LEAD_MINUTES))
    return;

  await patchAutoRegRunState({ reminderForScheduledRunAt: scheduledRunAt });
  const shownMinutes = Math.ceil(minutesLeft);
  notify(
    AUTO_REG_REMINDER_NOTIFICATION,
    "Registration starts soon",
    `Your registration time starts in about ${shownMinutes} minute${shownMinutes === 1 ? "" : "s"}.`,
  );
}

async function finishAutoRegRun(
  record: AutoRegBatchResultRecord,
): Promise<void> {
  await patchAutoRegRunState({ lastResult: record, armed: false });
  await browser.alarms.clear(AUTO_REG_RUN_ALARM);
}

/**
 * Submits the armed queue to Banner, retrying while Banner errors, and
 * records the outcome. The run key keeps the alarm from starting it twice.
 */
async function submitAutoRegQueue(): Promise<void> {
  const run = await getAutoRegRunState();
  if (!run.armed) return;

  const queue = await getAutoRegQueue();
  if (!isDue(queue.scheduledRunAt) || !queue.term || queue.crns.length === 0) {
    return;
  }

  const dedupeRunKey = dedupeRunKeyOf(queue);
  if (run.dedupeRunKey === dedupeRunKey) return;
  await patchAutoRegRunState({ dedupeRunKey });

  const outcome = await submitWithRetry(
    () => ssb.executeRegistrationSubmit(queue.term, queue.crns),
    async () => (await getAutoRegRunState()).armed,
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
  const record = buildResultRecord(
    batchResponse,
    queue.crns,
    stagingFailures,
    at,
  );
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
  const text = (await hasDataConsent()) ? "" : CONSENT_NEEDED_BADGE;
  await browser.action.setBadgeText({ text });
}

async function handleMessage(
  msg: ExtensionMessage,
  sender: Browser.runtime.MessageSender,
): Promise<ExtensionResponse> {
  if (!(await hasDataConsent())) {
    return { success: false, error: DATA_CONSENT_REQUIRED };
  }
  if (msg.type.startsWith("SSB_")) return handleBannerMessage(msg);
  if (msg.type.startsWith("AUTOREG_")) return handleAutoRegMessage(msg);
  switch (msg.type) {
    case "BANNER_STATUS":
      return { success: true, data: await checkBanner() };
    case "BANNER_OPEN_SIGN_IN":
      // From the website, its own tab; from the popup, none.
      await openBannerSignInTab(sender.tab?.id);
      return { success: true };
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

  onMessage(async (msg, sendResponse, sender) => {
    try {
      sendResponse(await handleMessage(msg, sender));
    } catch (err) {
      sendResponse({
        success: false,
        error: err instanceof Error ? err.message : "Background script error",
      });
    }
  });

  void syncAutoRegRunAlarm();
  void syncKeepAwake();
  void showConsentBadge();

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (AUTO_REG_RUN_STATE_KEY in changes || AUTO_REG_QUEUE_KEY in changes) {
      void syncAutoRegRunAlarm();
    }
    if (AUTO_REG_RUN_STATE_KEY in changes) void syncKeepAwake();
    if (DATA_CONSENT_KEY in changes) void showConsentBadge();
  });

  void browser.alarms.create(AUTO_REG_REMINDER_ALARM, { periodInMinutes: 1 });

  browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status !== "complete" || !isBannerPage(tab.url)) return;
    void closeSignedInTab(
      tabId,
      async () => (await checkBanner()) === "connected",
    );
  });
  browser.tabs.onRemoved.addListener((tabId) => void forgetSignInTab(tabId));

  browser.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === AUTO_REG_REMINDER_ALARM) {
      await remindBeforeAutoRegRun();
      await watchBannerWhileArmed();
    } else if (alarm.name === AUTO_REG_RUN_ALARM) await submitAutoRegQueue();
  });
});
