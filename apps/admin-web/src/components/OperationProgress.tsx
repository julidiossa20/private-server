import type { LucideIcon } from "lucide-react";
import { AlertTriangle, CheckCircle2, Clock3, LoaderCircle, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type ProgressState = "running" | "done" | "failed" | "warning" | "interrupted";

type Sample = { at: number; value: number };

const stateNames: Record<ProgressState, [string, string]> = {
  running: ["En curso", "info"],
  done: ["Completada", "healthy"],
  failed: ["Con error", "danger"],
  warning: ["Con avisos", "warn"],
  interrupted: ["Detenida", "warn"],
};

export function formatBytes(value: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit++;
  }
  return size.toLocaleString("es", { maximumFractionDigits: unit > 1 ? 1 : 0 }) + " " + units[unit];
}

function formatDuration(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return seconds + " s";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return minutes + " min";
  return Math.floor(minutes / 60) + " h " + (minutes % 60) + " min";
}

export function since(at: string | number, now = Date.now()) {
  const elapsed = now - (typeof at === "number" ? at : Date.parse(at));
  if (!Number.isFinite(elapsed)) return "";
  return elapsed < 10_000 ? "hace un momento" : "hace " + formatDuration(elapsed);
}

/**
 * Rate from the first and the latest real samples reported by the server. Nothing is shown
 * until two samples at least 3 s apart exist, so speed and remaining time are never invented.
 */
function useRate(value: number | undefined, at: number | undefined) {
  const first = useRef<Sample>(undefined);
  const [rate, setRate] = useState<number>();
  useEffect(() => {
    if (value === undefined || at === undefined || !Number.isFinite(at)) return;
    if (!first.current || value < first.current.value) {
      first.current = { at, value };
      setRate(undefined);
      return;
    }
    const seconds = (at - first.current.at) / 1000;
    if (seconds >= 3 && value > first.current.value) setRate((value - first.current.value) / seconds);
  }, [value, at]);
  return rate;
}

export type OperationProgressProps = {
  title: string;
  icon?: LucideIcon;
  state: ProgressState;
  /** Counted progress, only when the server reports a real total. */
  done?: number;
  total?: number;
  unit?: string;
  bytes?: { done: number; total?: number };
  detail?: string;
  error?: string;
  result?: string;
  startedAt?: string;
  updatedAt?: string;
  /** After this long without news a running operation is reported as possibly stopped. */
  staleAfterMs?: number;
  compact?: boolean;
};

export function OperationProgress({
  title,
  icon: Icon,
  state,
  done,
  total,
  unit = "elementos",
  bytes,
  detail,
  error,
  result,
  startedAt,
  updatedAt,
  staleAfterMs = 5 * 60_000,
  compact,
}: OperationProgressProps) {
  const [now, setNow] = useState(Date.now());
  const running = state === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [running]);
  const updated = updatedAt ? Date.parse(updatedAt) : undefined;
  const measured = bytes?.done ?? done;
  const rate = useRate(running ? measured : undefined, updated);
  const known = total !== undefined && total > 0 && done !== undefined;
  const byteTotal = bytes?.total && bytes.total > 0 ? bytes.total : undefined;
  const ratio = byteTotal ? (bytes?.done ?? 0) / byteTotal : known ? done / total : undefined;
  const percent = ratio === undefined ? undefined : Math.min(100, Math.floor(ratio * 100));
  const left =
    running && rate && measured !== undefined
      ? byteTotal
        ? (byteTotal - measured) / rate
        : known && bytes === undefined
          ? (total - done) / rate
          : undefined
      : undefined;
  const stale = running && updated !== undefined && now - updated > staleAfterMs;
  const [name, tone] = stale ? ["Sin noticias", "warn"] : stateNames[state];
  const StateIcon =
    state === "done"
      ? CheckCircle2
      : state === "failed"
        ? XCircle
        : state === "running" && !stale
          ? LoaderCircle
          : AlertTriangle;
  const facts = [
    known ? done + " de " + total + " " + unit : done !== undefined ? done + " " + unit : undefined,
    bytes ? formatBytes(bytes.done) + (byteTotal ? " de " + formatBytes(byteTotal) : "") : undefined,
    running && rate && bytes ? formatBytes(rate) + "/s" : undefined,
    left !== undefined && left > 0 ? "quedan unos " + formatDuration(left * 1000) : undefined,
  ].filter(Boolean);
  return (
    <div className={"op-progress" + (compact ? " compact" : "")} data-state={state} role="status">
      <div className="op-head">
        {Icon && (
          <span className="op-icon" aria-hidden="true">
            <Icon size={18} />
          </span>
        )}
        <b>{title}</b>
        <span className={"status " + tone}>
          <StateIcon size={13} className={state === "running" && !stale ? "spin" : undefined} />
          {name}
        </span>
        {percent !== undefined && <strong className="op-percent">{percent} %</strong>}
      </div>
      {(running || percent !== undefined) && (
        <progress
          className={"op-bar " + tone}
          max={100}
          value={percent}
          aria-label={title + (percent === undefined ? " · progreso sin total conocido" : "")}
        />
      )}
      {facts.length > 0 && <p className="op-facts">{facts.join(" · ")}</p>}
      {detail && <p className="op-detail">{detail}</p>}
      {stale && updated !== undefined && (
        <p className="op-note warn">
          <AlertTriangle size={14} /> El servidor no informa de avances {since(updated, now)}. Puede
          haberse detenido; recarga la página o revisa la actividad.
        </p>
      )}
      {error && (
        <p className="op-note danger" role="alert">
          <XCircle size={14} /> {error}
        </p>
      )}
      {result && <p className="op-note">{result}</p>}
      {(updatedAt || startedAt) && (
        <small className="op-time">
          <Clock3 size={13} />
          {startedAt && "Inicio " + new Date(startedAt).toLocaleString("es", { timeStyle: "short" })}
          {startedAt && updatedAt && " · "}
          {updatedAt && "actualizado " + since(updatedAt, now)}
        </small>
      )}
    </div>
  );
}
