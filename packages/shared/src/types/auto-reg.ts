import type { AutoRegBatchResultRecord } from "../lib/auto-reg-batch-result";

export interface AutoRegState {
  queue: {
    term: string;
    crns: string[];
    scheduledRunAt: string;
  };
  run: {
    status: "idle" | "armed" | "running";
    lastResult: AutoRegBatchResultRecord | null;
  };
}
