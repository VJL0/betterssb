/** Baked in at build time from `.env` (see `.env.example`). */

/** The backend's origin. Generated API paths already start with /api. */
export const API_ORIGIN: string = import.meta.env.WXT_API_ORIGIN;

/** The BetterSSB website, where the popup sends deeper tasks. */
export const WEB_ORIGIN: string = import.meta.env.WXT_WEB_ORIGIN;
