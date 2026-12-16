import { hasDataConsent } from "@/lib/data-consent";
import type { ExtensionMessage } from "@/lib/messaging";
import { BANNER_PAGES } from "@/lib/temple-urls";
import { restartBannerPageTimer } from "./keep-alive";

/**
 * Banner pages: the ratings overlay. Banner calls themselves run
 * in the background with the student's cookies, so this tab isn't needed for
 * them; it only restarts its idle timer while a run is armed.
 */
export default defineContentScript({
  matches: [BANNER_PAGES],

  async main() {
    // The overlay sends instructor names to the API, so it waits for consent.
    if (!(await hasDataConsent())) return;
    const { startOverlay } = await import("./overlay");

    browser.runtime.onMessage.addListener(
      (msg: ExtensionMessage, _sender, sendResponse) => {
        if (msg.type !== "BANNER_RESTART_TIMER") return;
        restartBannerPageTimer();
        sendResponse({ success: true });
      },
    );

    startOverlay();
  },
});
