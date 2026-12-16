/** One request the extension sent: to Banner or DARS with the student's sign-in, or to the BetterSSB API. */
export interface RequestLogEntry {
  method: string;
  /** The full URL, minus the cache-busting and session-id parameters. */
  url: string;
  /** The HTTP status; 0 for a redirect Banner wasn't followed through, null when it never answered. */
  status: number | null;
  /** When it was sent, or the latest of the repeats `count` stands for. */
  at: string;
  /** How many identical requests this entry stands for, when more than one. */
  count?: number;
}

/** The extension's requests, newest first, kept in chrome.storage.local for the popup. */
export interface RequestLog {
  entries: RequestLogEntry[];
  updatedAt: string;
}
