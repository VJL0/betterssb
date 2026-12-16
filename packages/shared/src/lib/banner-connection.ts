/** Banner connection, which only the extension can see. */
export type BannerConnection = "connected" | "not-connected" | "signed-out";

const BANNER_CONNECTIONS: ReadonlySet<unknown> = new Set<BannerConnection>([
  "connected",
  "signed-out",
  "not-connected",
]);

export function isBannerConnection(value: unknown): value is BannerConnection {
  return BANNER_CONNECTIONS.has(value);
}
