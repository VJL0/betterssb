import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
  closeSignedInTab,
  forgetSignInTab,
  isBannerPage,
  openBannerSignInTab,
} from "./banner-sign-in-tab";
import { BANNER_REGISTRATION_URL } from "./temple-urls";

const WEBSITE = "https://betterssb.vercel.app/register";
const TERM_SELECTION =
  "https://prd-xereg.temple.edu/StudentRegistrationSsb/ssb/term/termSelection?mode=registration";

const signedIn = () => Promise.resolve(true);
const signedOut = () => Promise.resolve(false);

async function openFromWebsite() {
  const website = await fakeBrowser.tabs.create({ url: WEBSITE });
  await openBannerSignInTab(website.id);
  const signIn = (
    await fakeBrowser.tabs.query({ url: BANNER_REGISTRATION_URL })
  )[0];
  if (website.id == null || signIn?.id == null) throw new Error("No tabs");
  return { websiteId: website.id, signInId: signIn.id };
}

// fakeBrowser's own `tabs.remove` looks the tab's id up as a window id.
const removeTab = vi.fn();
beforeEach(() => {
  removeTab.mockReset().mockResolvedValue(undefined);
  vi.spyOn(fakeBrowser.tabs, "remove").mockImplementation(removeTab);
});

describe("isBannerPage", () => {
  it("is Banner's site only", () => {
    expect(isBannerPage(TERM_SELECTION)).toBe(true);
    expect(isBannerPage("https://fim.temple.edu/idp/profile/cas/login")).toBe(
      false,
    );
    expect(isBannerPage(undefined)).toBe(false);
  });
});

describe("closeSignedInTab", () => {
  it("closes the sign-in tab once signed in and goes back to the website", async () => {
    const { websiteId, signInId } = await openFromWebsite();
    await closeSignedInTab(signInId, signedIn);
    expect(removeTab).toHaveBeenCalledWith(signInId);
    expect((await fakeBrowser.tabs.get(websiteId)).active).toBe(true);
  });

  it("leaves the tab open while the student is still signing in", async () => {
    const { signInId } = await openFromWebsite();
    await closeSignedInTab(signInId, signedOut);
    expect(removeTab).not.toHaveBeenCalled();
  });

  it("leaves Banner tabs it didn't open alone", async () => {
    await openFromWebsite();
    const own = await fakeBrowser.tabs.create({ url: TERM_SELECTION });
    await closeSignedInTab(own.id ?? -1, signedIn);
    expect(removeTab).not.toHaveBeenCalled();
  });

  it("forgets a sign-in tab the student closed", async () => {
    const { signInId } = await openFromWebsite();
    await forgetSignInTab(signInId);
    await closeSignedInTab(signInId, signedIn);
    expect(removeTab).not.toHaveBeenCalled();
  });
});
