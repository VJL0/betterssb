import { isResultRecord } from "@workspace/shared/lib/auto-reg-batch-result";
import { parseAutoRegQueue } from "@workspace/shared/lib/bridge";
import { isRecord } from "@workspace/shared/lib/guards";
import type { AutoRegState } from "@workspace/shared/types/auto-reg";
import * as extensionLocalStorage from "@/lib/extension-local-storage";

export const AUTO_REG_STATE_KEY = "betterssb:autoRegState";
const PREVIOUS_QUEUE_KEY = "betterssb:autoRegQueue";
const PREVIOUS_RUN_STATE_KEY = "betterssb:autoRegRunState";
const EMPTY_QUEUE = { term: "", crns: [], scheduledRunAt: "" };

let pendingUpdate: Promise<unknown> = Promise.resolve();

export async function getAutoRegState(): Promise<AutoRegState> {
  const values = await browser.storage.local.get([
    AUTO_REG_STATE_KEY,
    PREVIOUS_QUEUE_KEY,
    PREVIOUS_RUN_STATE_KEY,
  ]);
  const current: unknown = values[AUTO_REG_STATE_KEY];
  const saved = isRecord(current)
    ? current
    : {
        queue: values[PREVIOUS_QUEUE_KEY],
        run: values[PREVIOUS_RUN_STATE_KEY],
      };
  const run = isRecord(saved.run) ? saved.run : saved;

  let status: AutoRegState["run"]["status"] = "idle";
  if (run.status === "armed" || run.status === "running") {
    status = run.status;
  } else if (run.status === undefined && run.armed === true) {
    const started =
      typeof run.started === "boolean"
        ? run.started
        : typeof run.dedupeRunKey === "string" && run.dedupeRunKey !== "";
    status = started ? "running" : "armed";
  }

  return {
    queue: parseAutoRegQueue(saved.queue ?? saved) ?? EMPTY_QUEUE,
    run: {
      status,
      lastResult: isResultRecord(run.lastResult) ? run.lastResult : null,
    },
  };
}

/** Serializes transition checks and writes made by the background worker. */
export function updateAutoRegState(
  update: (state: AutoRegState) => AutoRegState | null,
): Promise<AutoRegState | null> {
  const result = pendingUpdate.then(async () => {
    const next = update(await getAutoRegState());
    if (next) await extensionLocalStorage.set(AUTO_REG_STATE_KEY, next);
    return next;
  });
  pendingUpdate = result.catch(() => undefined);
  return result;
}
