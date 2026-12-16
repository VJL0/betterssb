import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import overlayCss from "@workspace/ui/globals.css?inline";
import { OverlayApp } from "./overlay-app";
import { createRatingSlotWatcher } from "./rating-slots";
import { createShadowHost, LAYER_SLOT } from "./shadow-host";

const DOCUMENT_RULES_ID = "betterssb-overlay-document-rules";
const PROPERTY_RULES = /@property\s*[^{]*\{[^}]*\}/g;

/** Chrome only registers Tailwind's custom properties at document scope. */
function registerTailwindProperties(css: string): void {
  if (document.getElementById(DOCUMENT_RULES_ID)) return;
  const style = document.createElement("style");
  style.id = DOCUMENT_RULES_ID;
  style.textContent = (css.match(PROPERTY_RULES) ?? []).join("\n");
  document.head.append(style);
}

/**
 * Starts the Banner overlay. One React root lives in a page-level shadow host,
 * which also holds the rating popups; each rating renders through a portal
 * into a small shadow root before its instructor in Banner's table.
 */
export function startOverlay(): void {
  registerTailwindProperties(overlayCss);
  const layer = createShadowHost(overlayCss, LAYER_SLOT, "block");
  document.body.append(layer.host);

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  createRoot(layer.container).render(
    <QueryClientProvider client={queryClient}>
      <OverlayApp
        watcher={createRatingSlotWatcher(overlayCss)}
        popupContainer={layer.container}
      />
    </QueryClientProvider>,
  );
}
