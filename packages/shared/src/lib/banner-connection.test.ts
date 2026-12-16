import { describe, expect, it } from "vitest";
import { isBannerConnection } from "./banner-connection";

describe("isBannerConnection", () => {
  it("accepts only the three connection states", () => {
    expect(isBannerConnection("signed-out")).toBe(true);
    expect(isBannerConnection("online")).toBe(false);
    expect(isBannerConnection(undefined)).toBe(false);
  });
});
