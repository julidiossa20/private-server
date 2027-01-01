import { Activity, Archive, Database, HardDrive, RefreshCw, Rocket, Trash2, Usb } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../services/api";
import { OperationProgress } from "./OperationProgress";

export type ActiveOperation = {
  id: string;
  kind: string;
  label: string;
  startedAt: string;
  updatedAt: string;
  detail?: string;
  done?: number;
  total?: number;
  unit?: "items" | "steps";
  files?: number;
};

type UpdateOverview = {
  running: boolean;
  pending: boolean;
  status: {
    updatedAt: string;
    operation?: {
      id: string;
      action: "check" | "update";
      startedAt: string;
      finishedAt?: string;
      steps: { label: string; state: string; detail?: string }[];
    };
  } | null;
};

const icons: Record<string, typeof Activity> = {
  deployment: Rocket,
  trash: Trash2,
  retired: Trash2,
  residuals: Trash2,
  docker: HardDrive,
  archives: Archive,
  policy: HardDrive,
  measure: HardDrive,
  "import-mount": Usb,
  "import-inspect": Usb,
  "import-disk": Usb,
  recovery: Database,
  update: RefreshCw,
};

/** Latest Private Server update while it runs, in the same shape as executor operations. */
function fromUpdate(overview: UpdateOverview): ActiveOperation | undefined {
  const operation = overview.status?.operation;
  if (!overview.running || !operation || operation.action !== "update" || operation.finishedAt)
    return undefined;
  const running = operation.steps.find((step) => step.state === "running");
  return {
    id: "update-" + operation.id,
    kind: "update",
    label: "Actualización de Private Server",
    startedAt: operation.startedAt,
    updatedAt: overview.status?.updatedAt ?? operation.startedAt,
    detail: running ? running.label + (running.detail ? " · " + running.detail : "") : undefined,
    done: operation.steps.filter((step) => ["done", "skipped"].includes(step.state)).length,
    total: operation.steps.length,
    unit: "steps",
  };
}

/** Compact header access to every long operation, rebuilt from server state on each poll. */
export function ActiveOperations() {
  const [operations, setOperations] = useState<ActiveOperation[]>([]);
  const [problem, setProblem] = useState("");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const count = operations.length;
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      if (document.visibilityState === "visible") {
        const [executor, update] = await Promise.allSettled([
          api<{ operations: ActiveOperation[] }>("/deployments/operations"),
          api<UpdateOverview>("/system/updates"),
        ]);
        if (cancelled) return;
        const list = executor.status === "fulfilled" ? executor.value.operations : [];
        const current = update.status === "fulfilled" ? fromUpdate(update.value) : undefined;
        setOperations(current ? [current, ...list] : list);
        setProblem(
          executor.status === "rejected"
            ? "No se pudo consultar el ejecutor; las operaciones del servidor pueden no aparecer."
            : "",
        );
      }
      timer = setTimeout(load, count || open ? 4000 : 20_000);
    }
    load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [count, open]);
  useEffect(() => {
    if (!open) return;
    function close(event: MouseEvent | KeyboardEvent) {
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !box.current?.contains(event.target as Node)
      )
        setOpen(false);
    }
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  if (!count && !problem) return null;
  return (
    <div className="ops-menu" ref={box}>
      <button
        type="button"
        className="icon-button ops-trigger"
        aria-expanded={open}
        aria-controls="active-operations"
        aria-label={
          problem && !count
            ? "Estado de operaciones no disponible"
            : count + (count === 1 ? " operación en curso" : " operaciones en curso")
        }
        onClick={() => setOpen(!open)}
      >
        <Activity size={20} className={count ? "pulse" : undefined} />
        <span className={"ops-count" + (problem && !count ? " warn" : "")}>{count || "!"}</span>
      </button>
      {open && (
        <section id="active-operations" className="ops-popover" aria-label="Operaciones en curso">
          <h2>Operaciones en curso</h2>
          {problem && <p className="op-note warn">{problem}</p>}
          {operations.map((item) => {
            const timed = !["executor", "recovery", "import-disk"].includes(item.kind);
            return (
              <OperationProgress
                key={item.id}
                compact
                icon={icons[item.kind] ?? Activity}
                title={item.label}
                state="running"
                done={item.done}
                total={item.total}
                unit={item.unit === "steps" ? "etapas" : "elementos"}
                detail={item.detail}
                startedAt={timed ? item.startedAt : undefined}
                updatedAt={timed ? item.updatedAt : undefined}
                // Only operations that report counters can be judged stalled by their silence.
                staleAfterMs={
                  item.done === undefined
                    ? Number.POSITIVE_INFINITY
                    : item.kind === "deployment"
                      ? 15 * 60_000
                      : 5 * 60_000
                }
              />
            );
          })}
        </section>
      )}
    </div>
  );
}
