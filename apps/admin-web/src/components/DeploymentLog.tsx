import { Activity, AlertCircle, ArrowDown, CheckCircle2, Layers, Terminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import "./operation-log.css";
export type EventLine = { time: string; message: string; progress?: { done: number; total: number } };
type Summary = {
  name: string;
  status: string;
  operation: string;
  created: string;
  durationMs: number | null;
  native?: { folder: string };
  images: Record<string, string>;
  source?: { commit: string; reference: string; file: string };
  history?: { at: string; operation: string; status: string }[];
};
const labels: Record<string, string> = {
  install: "Instalación",
  start: "Inicio",
  stop: "Parada",
  restart: "Reinicio",
  boot: "Arranque automático",
  revision: "Cambio de revisión",
  update: "Actualización",
  retire: "Retirada",
};
function line(text: string) {
  if (text.startsWith("Inicio · ")) return "Inicio · " + (labels[text.slice(9)] ?? "Operación");
  if (text.startsWith("Error · ")) {
    const [operation, ...details] = text.slice(8).split(" · ");
    return ["Error", labels[operation ?? ""] ?? "Operación", ...details].join(" · ");
  }
  return text;
}
function duration(ms: number) {
  const secs = Math.floor(ms / 1000);
  return Math.floor(secs / 60) + " min " + (secs % 60) + " s";
}
const stamp = (time: string) => new Date(time).toLocaleTimeString("es", { hour12: false });
export function DeploymentLog({
  item,
  entries,
  close,
  statusNames,
}: {
  item: Summary;
  entries: EventLine[];
  close: () => void;
  statusNames: Record<string, string>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [follow, setFollow] = useState(true);
  const [clock, setClock] = useState(Date.now());
  const live = item.status === "installing";
  const i = entries.findLastIndex((e) => e.message.startsWith("Inicio · "));
  const rows = entries.slice(i < 0 ? 0 : i);
  const last = rows.at(-1);
  const diagnostic = rows.findLast((event) => event.message.startsWith("Fallo · "))?.message;
  const phase = rows.findLast((r) => r.progress)?.progress;
  const failed =
    item.status === "failed" || item.status === "interrupted" || last?.message.startsWith("Error");
  const complete =
    !failed &&
    (last?.message === "Operación completada" || (!live && item.history?.at(-1)?.status === "running"));
  const rate = complete
    ? 100
    : phase
      ? Math.min(99, Math.floor((100 * phase.done) / phase.total))
      : undefined;
  const current = rows.findLast((r) => r.message.startsWith("Imagen · "))?.message;
  const started = rows[0]?.time;
  useEffect(() => {
    const el = ref.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  useEffect(() => {
    if (follow && feed.current && entries.length) feed.current.scrollTop = feed.current.scrollHeight;
  }, [follow, entries]);
  return (
    <dialog ref={ref} className="deploy-log" aria-label="Registros de despliegue" onCancel={close}>
      <header>
        <span>
          <Activity />
          Registros · {item.name}
        </span>
        <button type="button" className="secondary" onClick={close}>
          <X size={17} /> Cerrar
        </button>
      </header>
      <div className="log-grid">
        <section>
          <div className="log-label">
            <h3>
              <Terminal /> Pasos del ejecutor
            </h3>
            <span>{live ? "En vivo" : "Última operación"}</span>
          </div>
          <div
            className="log-feed"
            ref={feed}
            role="log"
            aria-live="polite"
            onScroll={(e) => {
              const box = e.currentTarget;
              setFollow(box.scrollHeight - box.scrollTop - box.clientHeight < 30);
            }}
          >
            {!entries.length && <p>No hay pasos guardados.</p>}
            {entries.map((event, k) => {
              const bad = /^(Error|Fallo)|salida \d+|interrumpida/.test(event.message);
              const ok = /correcto|completada/.test(event.message);
              const Icon = bad ? AlertCircle : ok ? CheckCircle2 : Chevron;
              return (
                <div key={event.time + k} data-state={bad ? "bad" : ok ? "ok" : ""}>
                  <time title={new Date(event.time).toLocaleString("es")}>{stamp(event.time)}</time>
                  <Icon size={15} />
                  <span>{line(event.message)}</span>
                </div>
              );
            })}
          </div>
          {!follow && (
            <button type="button" className="secondary" onClick={() => setFollow(true)}>
              <ArrowDown size={16} /> Volver al final
            </button>
          )}
        </section>
        <section className="log-summary">
          <h3>
            <Layers /> Resumen
          </h3>
          <div className="log-label">
            <b>{labels[item.operation] ?? "Operación"}</b>
            <strong>{rate !== undefined ? rate + " %" : statusNames[item.status]}</strong>
          </div>
          <progress max={100} value={rate} aria-label="Progreso por etapas" />
          <small>
            {phase
              ? phase.done + " de " + phase.total + " etapas completadas"
              : complete
                ? "Finalizada"
                : "Sin recuento de etapas"}
            {failed ? " · Error" : ""}
          </small>
          <p role="status">
            {current && live && last?.message.startsWith("Compilando") ? current + " · " : ""}
            {failed && diagnostic ? diagnostic : last ? line(last.message) : statusNames[item.status]}
          </p>
          <dl>
            {Object.entries({
              Aplicación: statusNames[item.status],
              "Última operación": live
                ? "En curso"
                : failed
                  ? "Fallida"
                  : complete
                    ? "Completada"
                    : undefined,
              Duración:
                live && started
                  ? duration(Math.max(0, clock - Date.parse(started)))
                  : item.durationMs != null
                    ? duration(item.durationMs)
                    : undefined,
              Rama: item.source?.reference,
              Revisión: item.source?.commit.slice(0, 10),
              Compose: item.source?.file,
              Carpeta: item.native?.folder,
            }).map(([k, v]) =>
              v ? (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ) : null,
            )}
          </dl>
          <details>
            <summary>Servicios ({Object.keys(item.images).length})</summary>
            {Object.entries(item.images).map(([k, v]) => (
              <p key={k}>
                {k} · {v.split(" · ").at(-1)}
              </p>
            ))}
          </details>
          <details>
            <summary>Historial de operaciones</summary>
            <button
              type="button"
              className="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(
                    rows.map((row) => row.time + " " + line(row.message)).join("\n"),
                  );
                  setCopyStatus("Registro copiado");
                } catch {
                  setCopyStatus("Selecciona y copia el registro manualmente");
                }
              }}
            >
              Copiar última operación
            </button>
            <span role="status">{copyStatus}</span>
            {item.history
              ?.slice()
              .reverse()
              .map((h) => (
                <p key={h.at}>
                  {new Date(h.at).toLocaleString("es")} · {labels[h.operation] ?? "Operación"} ·{" "}
                  {statusNames[h.status] ?? h.status}
                </p>
              ))}
          </details>
        </section>
      </div>
    </dialog>
  );
}
function Chevron() {
  return <span aria-hidden="true">›</span>;
}
