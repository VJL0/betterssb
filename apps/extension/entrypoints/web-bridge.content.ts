/**
 * Relays allowed website requests to the background worker and posts replies
 * and state-change events back to the website.
 */
import { AUTO_REG_STATE_KEY } from "@/lib/auto-reg-storage";
import { BANNER_CONNECTION_KEY } from "@/lib/banner-session";
import { WEB_ORIGIN } from "@/lib/config";
import { originMatchPattern } from "@/lib/match-pattern";
import { sendMessage, type ExtensionResponse } from "@/lib/messaging";
import { isBannerConnection } from "@workspace/shared/lib/banner-connection";
import {
  BRIDGE_SOURCE,
  EXTENSION_VERSION_ATTRIBUTE,
  parseBridgeRequest,
  type BridgeEvent,
  type BridgeEventData,
  type BridgeResponse,
} from "@workspace/shared/lib/bridge";

export default defineContentScript({
  // Only the website (WXT_WEB_ORIGIN): any page here can drive the bridge.
  matches: [originMatchPattern(WEB_ORIGIN)],

  // An extension reload leaves the old copy running in open tabs, unable to
  // reach the background. `ctx` stops its listeners, so only the new copy
  // answers, rather than the old one refusing requests it doesn't know.
  main(ctx) {
    const origin = new URL(WEB_ORIGIN).origin;
    // The injected match pattern also covers other ports on this host.
    if (window.location.origin !== origin) return;

    // Lets the page detect that the extension is installed.
    document.documentElement.setAttribute(
      EXTENSION_VERSION_ATTRIBUTE,
      browser.runtime.getManifest().version,
    );

    const postEvent = (data: BridgeEventData) => {
      const event: BridgeEvent = {
        source: BRIDGE_SOURCE,
        dir: "event",
        ...data,
      };
      window.postMessage(event, origin);
    };

    const onStorageChanged = (
      changes: Record<string, Browser.storage.StorageChange>,
    ) => {
      if (AUTO_REG_STATE_KEY in changes) postEvent({ type: "AUTOREG_CHANGED" });
      const bannerChange = changes[BANNER_CONNECTION_KEY];
      if (bannerChange) {
        const connection: unknown = bannerChange.newValue;
        postEvent({
          type: "BANNER_CHANGED",
          connection: isBannerConnection(connection) ? connection : undefined,
        });
      }
    };
    browser.storage.local.onChanged.addListener(onStorageChanged);
    ctx.onInvalidated(() =>
      browser.storage.local.onChanged.removeListener(onStorageChanged),
    );

    ctx.addEventListener(window, "message", async (event: MessageEvent) => {
      if (event.source !== window || event.origin !== origin) return;
      const parsed = parseBridgeRequest(event.data);
      if (!parsed) return;
      const { id, message } = parsed;

      const reply = (res: ExtensionResponse) => {
        const response: BridgeResponse = {
          source: BRIDGE_SOURCE,
          dir: "response",
          id,
          ...res,
        };
        window.postMessage(response, origin);
      };

      if (!message) {
        reply({ success: false, error: "That request isn't allowed." });
        return;
      }
      try {
        reply(await sendMessage(message));
      } catch (err) {
        reply({
          success: false,
          error:
            err instanceof Error ? err.message : "Extension request failed",
        });
      }
    });
  },
});
