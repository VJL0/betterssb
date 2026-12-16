import { useEffect, useState } from "react";
import { isPlanKey, planKey } from "@workspace/shared/lib/store";
import type { TermPlan } from "@workspace/shared/types/store";
import type { IndexedDbStore } from "@/lib/store/indexeddb-store";
import { useStore, type DocumentStatus } from "@/lib/store/store-context";

async function loadPlans(store: IndexedDbStore): Promise<TermPlan[]> {
  const keys = (await store.keys()).filter(isPlanKey);
  const plans = await Promise.all(keys.map((key) => store.get(key)));
  return plans
    .filter((p): p is TermPlan => p !== null)
    .sort((a, b) => a.term.localeCompare(b.term));
}

/** Every term's plan, oldest term first, kept current as any of them changes. */
export function usePlans(): {
  plans: TermPlan[];
  status: DocumentStatus;
  save: (plan: TermPlan) => Promise<void>;
  remove: (term: string) => Promise<void>;
} {
  const store = useStore();
  const [plans, setPlans] = useState<TermPlan[]>([]);
  const [status, setStatus] = useState<DocumentStatus>("loading");

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      loadPlans(store).then(
        (loaded) => {
          if (cancelled) return;
          setPlans(loaded);
          setStatus("ready");
        },
        () => !cancelled && setStatus("error"),
      );
    void load();
    const unsubscribe = store.subscribe((key) => {
      if (isPlanKey(key)) void load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [store]);

  async function save(plan: TermPlan) {
    setPlans((current) =>
      [...current.filter((p) => p.term !== plan.term), plan].sort((a, b) =>
        a.term.localeCompare(b.term),
      ),
    );
    await store.set(planKey(plan.term), plan);
  }

  async function remove(term: string) {
    setPlans((current) => current.filter((p) => p.term !== term));
    await store.delete(planKey(term));
  }

  return { plans, status, save, remove };
}
