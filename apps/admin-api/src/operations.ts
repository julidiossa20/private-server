import { randomUUID } from "node:crypto";

export type OperationKind =
  | "deployment"
  | "trash"
  | "retired"
  | "residuals"
  | "docker"
  | "archives"
  | "policy"
  | "measure"
  | "import-mount"
  | "import-inspect"
  | "import-disk"
  | "recovery"
  | "executor";

/** Live state of a long operation as reported by the executor; never estimated. */
export type ActiveOperation = {
  id: string;
  kind: OperationKind;
  label: string;
  startedAt: string;
  updatedAt: string;
  detail?: string;
  done?: number;
  total?: number;
  unit?: "items" | "steps";
  files?: number;
};

export type OperationHandle = {
  update(change: Partial<Pick<ActiveOperation, "detail" | "done" | "total" | "files" | "unit">>): void;
  end(): void;
};

export function createTracker(clock = () => new Date().toISOString()) {
  const tasks = new Map<string, ActiveOperation>();
  return {
    start(
      kind: OperationKind,
      label: string,
      extra: Partial<Pick<ActiveOperation, "detail" | "done" | "total" | "unit">> = {},
    ): OperationHandle {
      const id = randomUUID();
      const at = clock();
      tasks.set(id, { id, kind, label, startedAt: at, updatedAt: at, ...extra });
      return {
        update(change) {
          const task = tasks.get(id);
          if (task) tasks.set(id, { ...task, ...change, updatedAt: clock() });
        },
        end() {
          tasks.delete(id);
        },
      };
    },
    list() {
      return [...tasks.values()];
    },
  };
}

/** Runs `work` while it is visible as an active operation, whatever its outcome. */
export async function tracked<T>(
  tracker: ReturnType<typeof createTracker>,
  kind: OperationKind,
  label: string,
  work: (handle: OperationHandle) => Promise<T>,
) {
  const handle = tracker.start(kind, label);
  try {
    return await work(handle);
  } finally {
    handle.end();
  }
}

/** Human-readable blockers for the updater preflight. */
export function blockingLabels(operations: ActiveOperation[]) {
  return [...new Set(operations.map((item) => item.label))];
}
