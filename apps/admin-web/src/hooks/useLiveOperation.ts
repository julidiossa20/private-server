import { useEffect, useState } from "react";
import type { ActiveOperation } from "../components/ActiveOperations";
import { api } from "../services/api";

/**
 * Live state of an executor operation while the caller waits for it. The data comes from the
 * server tracker (/deployments/operations), so counters are real and survive a page reload.
 */
export function useLiveOperation(kinds: string[], active: boolean, interval = 2000) {
  const [operation, setOperation] = useState<ActiveOperation>();
  const key = kinds.join(",");
  useEffect(() => {
    if (!active) {
      setOperation(undefined);
      return;
    }
    const wanted = key.split(",");
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const { operations } = await api<{ operations: ActiveOperation[] }>("/deployments/operations");
        if (!cancelled) setOperation(operations.find((item) => wanted.includes(item.kind)));
      } catch {
        // A failed poll never invents progress; the caller keeps its indeterminate state.
      }
      if (!cancelled) timer = setTimeout(poll, interval);
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, active, interval]);
  return operation;
}

/** Operation of these kinds already running when the page opens (for example after a reload). */
export function useResumedOperation(kinds: string[]) {
  const [running, setRunning] = useState(false);
  const key = kinds.join(",");
  useEffect(() => {
    const wanted = key.split(",");
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const found = await api<{ operations: ActiveOperation[] }>("/deployments/operations")
        .then(({ operations }) => operations.some((item) => wanted.includes(item.kind)))
        .catch(() => false);
      if (cancelled) return;
      setRunning(found);
      if (found) timer = setTimeout(poll, 3000);
    }
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  return running;
}
