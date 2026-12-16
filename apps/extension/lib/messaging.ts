import type {
  BridgeRequestPayloads,
  BridgeResponse,
} from "@workspace/shared/lib/bridge";

/** Each message type's payload; `switch (msg.type)` narrows `msg.payload` to it. */
export interface MessagePayloads extends BridgeRequestPayloads {
  FETCH_RATING: { name: string };
  /** To a Banner tab: restart the page's own idle-logout timer. */
  BANNER_RESTART_TIMER: Record<string, never>;
}

export type MessageType = keyof MessagePayloads;

/** A message of type `K` (any type by default), with that type's payload. */
export type ExtensionMessage<K extends MessageType = MessageType> = {
  [T in K]: { type: T; payload: MessagePayloads[T] };
}[K];

export type ExtensionResponse = Omit<BridgeResponse, "source" | "dir" | "id">;

export function sendMessage(msg: ExtensionMessage): Promise<ExtensionResponse> {
  return browser.runtime.sendMessage<ExtensionMessage, ExtensionResponse>(msg);
}

/** Asks the background worker for data and validates the reply at the boundary. */
export async function askBackground<T>(
  msg: ExtensionMessage,
  isReply: (data: unknown) => data is T,
): Promise<T> {
  const response = await sendMessage(msg);
  if (!response?.success) {
    throw new Error(response?.error ?? "The extension didn't respond.");
  }
  if (!isReply(response.data)) {
    throw new Error("The extension sent an unexpected reply.");
  }
  return response.data;
}

export function sendTabMessage(
  tabId: number,
  msg: ExtensionMessage,
): Promise<ExtensionResponse> {
  return browser.tabs.sendMessage<ExtensionMessage, ExtensionResponse>(
    tabId,
    msg,
  );
}
