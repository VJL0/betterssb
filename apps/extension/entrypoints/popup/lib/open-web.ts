import { WEB_ORIGIN } from "@/lib/config";

/** Opens a BetterSSB website page in a new tab, e.g. "/register". */
export async function openWeb(path: string): Promise<void> {
  await browser.tabs.create({ url: new URL(path, WEB_ORIGIN).href });
}
