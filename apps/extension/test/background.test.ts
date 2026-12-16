import { expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { SHOW_BANNER_RATINGS_KEY } from "@/lib/banner-ratings";
import { DATA_CONSENT_REQUIRED } from "@/lib/data-consent";
import background from "@/entrypoints/background";

it("handles the ratings preference before consent while keeping Banner requests gated", async () => {
  const createAlarm = vi
    .spyOn(fakeBrowser.alarms, "create")
    .mockResolvedValue();
  const clearAlarm = vi.spyOn(fakeBrowser.alarms, "clear").mockResolvedValue();
  const releasePower = vi
    .spyOn(fakeBrowser.power, "releaseKeepAwake")
    .mockImplementation(() => {});

  try {
    background.main();
    await vi.waitFor(() => expect(releasePower).toHaveBeenCalledOnce());
    const getRatings = () =>
      fakeBrowser.runtime.sendMessage({
        type: "BANNER_RATINGS_GET",
        payload: {},
      });

    expect(await getRatings()).toEqual({ success: true, data: true });
    expect(
      await fakeBrowser.runtime.sendMessage({
        type: "BANNER_RATINGS_SET",
        payload: { show: false },
      }),
    ).toEqual({ success: true });
    expect(await getRatings()).toEqual({ success: true, data: false });
    expect(
      await fakeBrowser.storage.local.get(SHOW_BANNER_RATINGS_KEY),
    ).toEqual({
      [SHOW_BANNER_RATINGS_KEY]: false,
    });
    expect(
      await fakeBrowser.runtime.sendMessage({
        type: "BANNER_STATUS",
        payload: {},
      }),
    ).toEqual({ success: false, error: DATA_CONSENT_REQUIRED });
  } finally {
    createAlarm.mockRestore();
    clearAlarm.mockRestore();
    releasePower.mockRestore();
  }
});
