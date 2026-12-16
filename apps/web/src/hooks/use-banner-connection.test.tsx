import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_VERSION_ATTRIBUTE } from "@workspace/shared/lib/bridge";
import { waitForExtension } from "@/lib/extension";
import { installFakeBridge } from "@/test/fake-bridge";
import { useBannerConnection } from "./use-banner-connection";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute(EXTENSION_VERSION_ATTRIBUTE);
});

describe("waitForExtension", () => {
  it("detects the install marker without polling", async () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const pending = waitForExtension();
    document.documentElement.setAttribute(EXTENSION_VERSION_ATTRIBUTE, "1.2.3");

    await expect(pending).resolves.toBe("1.2.3");
    expect(interval).not.toHaveBeenCalled();
  });
});

describe("useBannerConnection", () => {
  it("uses the announced Banner status without asking the worker to check again", async () => {
    const bridge = installFakeBridge();
    const postMessage = vi.spyOn(window, "postMessage");
    try {
      const { result } = renderHook(() => useBannerConnection());
      await waitFor(() => expect(result.current.connection).toBe("connected"));

      act(() => bridge.setBanner("signed-out"));
      await waitFor(() => expect(result.current.connection).toBe("signed-out"));

      const checks = postMessage.mock.calls.filter(
        ([message]) => message?.type === "BANNER_STATUS",
      );
      expect(checks).toHaveLength(1);
    } finally {
      bridge.uninstall();
    }
  });

  it("stops looking for the extension when the page unmounts", () => {
    vi.useFakeTimers();
    const { unmount } = renderHook(() => useBannerConnection());
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
