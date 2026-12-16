import * as extensionLocalStorage from "./extension-local-storage";

/** Whether the overlay shows ratings on Banner, set from the website's settings. */
export const SHOW_BANNER_RATINGS_KEY = "betterssb:showBannerRatings";

/** On until the student turns it off. */
export async function getShowBannerRatings(): Promise<boolean> {
  return (await extensionLocalStorage.get(SHOW_BANNER_RATINGS_KEY)) !== false;
}

export async function setShowBannerRatings(show: boolean): Promise<void> {
  await extensionLocalStorage.set(SHOW_BANNER_RATINGS_KEY, show);
}
