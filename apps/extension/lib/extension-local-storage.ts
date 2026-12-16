/** A chrome.storage.local value, unknown until the caller checks its shape. */
export async function get(key: string): Promise<unknown> {
  const result = await browser.storage.local.get(key);
  return result[key] ?? null;
}

export async function set<T>(key: string, value: T): Promise<void> {
  await browser.storage.local.set({ [key]: value });
}
