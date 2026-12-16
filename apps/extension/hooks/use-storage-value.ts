import { useEffect, useState } from "react";

/**
 * A chrome.storage.local value, read with `read` and read again whenever
 * `key` changes anywhere in the extension; undefined until the first read.
 * `read` must be stable, such as a module-level function.
 */
export function useStorageValue<T>(
  key: string,
  read: () => Promise<T>,
): T | undefined {
  const [value, setValue] = useState<T>();

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      void read().then((next) => {
        if (!cancelled) setValue(next);
      });
    load();
    const onChanged = (changes: Record<string, unknown>) => {
      if (key in changes) load();
    };
    browser.storage.local.onChanged.addListener(onChanged);
    return () => {
      cancelled = true;
      browser.storage.local.onChanged.removeListener(onChanged);
    };
  }, [key, read]);

  return value;
}
