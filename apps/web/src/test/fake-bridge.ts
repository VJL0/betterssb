import {
  BRIDGE_SOURCE,
  EXTENSION_VERSION_ATTRIBUTE,
  parseBridgeRequest,
} from "@workspace/shared/lib/bridge";
import { armProblem } from "@workspace/shared/lib/auto-reg-queue";
import type { AutoRegState } from "@workspace/shared/types/auto-reg";
import type { DarsAuditLookup } from "@workspace/shared/lib/dars";
import type { TranscriptLookup } from "@workspace/shared/lib/transcript";
import type { SSBRegPlanHeader, SSBTerm } from "@workspace/shared/types/ssb";
import type { BannerConnection } from "@workspace/shared/lib/banner-connection";

export const EMPTY_AUTO_REGISTER: AutoRegState = {
  queue: { term: "", crns: [], scheduledRunAt: "" },
  run: { status: "idle", lastResult: null },
};

/**
 * Stands in for the extension's web-bridge content script: answers bridge
 * requests from in-memory settings and auto-register state, using the same
 * allowlist and the same arming rules as the extension.
 *
 * Replies are dispatched with `source: window`, as a browser's postMessage
 * does; jsdom's postMessage leaves `source` null.
 */
export function installFakeBridge({
  banner = "connected" as BannerConnection,
  showBannerRatings = true,
  autoRegister = EMPTY_AUTO_REGISTER,
  registrationTerms = [] as SSBTerm[],
  bannerPlans = [] as SSBRegPlanHeader[],
  /** What Banner Self-Service's transcript answers. */
  transcript = { status: "signed-out" } as TranscriptLookup,
  /** What DARS answers; without one, DARS fails. */
  darsAudit = null as DarsAuditLookup | null,
  /** False for an extension that refuses to open Banner's sign-in. */
  canOpenSignIn = true,
} = {}) {
  const bannerRatings = { shown: showBannerRatings };
  const auto = { current: { ...autoRegister } };
  let bannerConnection = banner;
  let signInOpened = 0;
  const origin = window.location.origin;
  document.documentElement.setAttribute(EXTENSION_VERSION_ATTRIBUTE, "9.9.9");

  function post(data: Record<string, unknown>) {
    window.dispatchEvent(
      new MessageEvent("message", { data, origin, source: window }),
    );
  }

  function reply(id: string, body: Record<string, unknown>) {
    post({ source: BRIDGE_SOURCE, dir: "response", id, ...body });
  }

  function emitAutoRegisterChange() {
    post({ source: BRIDGE_SOURCE, dir: "event", type: "AUTOREG_CHANGED" });
  }

  function onMessage(event: MessageEvent) {
    const parsed = parseBridgeRequest(event.data);
    if (!parsed) return;
    const { id, message } = parsed;
    if (!message)
      return reply(id, {
        success: false,
        error: "That request isn't allowed.",
      });
    switch (message.type) {
      case "BANNER_STATUS":
        return reply(id, { success: true, data: bannerConnection });
      case "BANNER_OPEN_SIGN_IN":
        if (!canOpenSignIn) {
          return reply(id, { success: false, error: "No tabs in tests." });
        }
        signInOpened += 1;
        return reply(id, { success: true });
      case "BANNER_RATINGS_GET":
        return reply(id, { success: true, data: bannerRatings.shown });
      case "BANNER_RATINGS_SET":
        bannerRatings.shown = message.payload.show;
        return reply(id, { success: true });
      case "DARS_RUN_AUDIT":
        return darsAudit
          ? reply(id, { success: true, data: darsAudit })
          : reply(id, { success: false, error: "No DARS in tests." });
      case "AUTOREG_GET":
        return reply(id, { success: true, data: auto.current });
      case "AUTOREG_SAVE_QUEUE":
        if (auto.current.run.status !== "idle") {
          return reply(id, {
            success: false,
            error: "Turn off auto-register to change your classes.",
          });
        }
        auto.current = { ...auto.current, queue: message.payload.queue };
        reply(id, { success: true });
        return emitAutoRegisterChange();
      case "AUTOREG_ARM": {
        const problem = armProblem(auto.current.queue, Date.now());
        if (problem) return reply(id, { success: false, error: problem });
        auto.current.run = { ...auto.current.run, status: "armed" };
        reply(id, { success: true });
        return emitAutoRegisterChange();
      }
      case "AUTOREG_DISARM":
        auto.current.run = { ...auto.current.run, status: "idle" };
        reply(id, { success: true });
        return emitAutoRegisterChange();
      case "BANNER_REG_TERMS":
        return reply(id, { success: true, data: registrationTerms });
      case "BANNER_REG_PLANS":
        return reply(id, {
          success: true,
          data: { plans: bannerPlans, selectPlanConfig: [] },
        });
      case "BANNER_TRANSCRIPT":
        return reply(id, { success: true, data: transcript });
    }
  }

  window.addEventListener("message", onMessage);
  return {
    auto,
    bannerRatings,
    /** How many times the page asked the extension to open Banner's sign-in. */
    get signInOpened() {
      return signInOpened;
    },
    /** The student signs in to or out of Banner, as the extension sees it. */
    setBanner(connection: BannerConnection) {
      bannerConnection = connection;
      post({
        source: BRIDGE_SOURCE,
        dir: "event",
        type: "BANNER_CHANGED",
        connection,
      });
    },
    uninstall() {
      window.removeEventListener("message", onMessage);
      document.documentElement.removeAttribute(EXTENSION_VERSION_ATTRIBUTE);
    },
  };
}
