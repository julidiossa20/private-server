import {
  AlertTriangle,
  ArrowRight,
  Check,
  CircleDashed,
  CloudDownload,
  GitBranch,
  History,
  LoaderCircle,
  PackageCheck,
  Radar,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../services/api";
import { OperationProgress } from "./OperationProgress";
import "./updates.css";

type StepState = "pending" | "running" | "done" | "failed" | "skipped";
type Step = { id: string; label: string; state: StepState; detail?: string; at?: string };
type Change = { sha: string; title: string; author: string; date: string };
type Availability = {
  checkedAt: string;
  branch: string;
  headCommit: string;
  commit?: string;
  version?: string;
  publishedAt?: string;
  artifact?: { name: string; size: number; sha256: string };
  comparison: "ahead" | "identical" | "behind" | "diverged" | "unknown";
  totalChanges: number;
  changes: Change[];
  packageReady: boolean;
  origin?: "ci" | "server";
  message?: string;
};
type Recovery = { state: "done" | "failed"; detail: string; databaseRestored: boolean };
type Operation = {
  id: string;
  action: "check" | "update";
  requestedBy: string;
  startedAt: string;
  finishedAt?: string;
  from?: string;
  to?: string;
  steps: Step[];
  result?: "succeeded" | "failed" | "recovered" | "recovery-failed" | "interrupted";
  error?: string;
  recovery?: Recovery;
  cleanupWarning?: string;
  log: string[];
};
type Overview = {
  installed: {
    repository: string;
    branch: string;
    commit: string;
    version: string;
    builtAt: string;
    source: "ci" | "manual" | "server";
  } | null;
  config: { repository: string; branch: string } | null;
  ready: boolean;
  running: boolean;
  pending: boolean;
  status: {
    state: "idle" | "checking" | "updating" | "recovering";
    interrupted?: boolean;
    updatedAt: string;
    operation?: Operation;
    available?: Availability;
    lastCheck?: { at: string; ok: boolean; error?: string };
  } | null;
  history: {
    id: string;
    requestedBy: string;
    startedAt: string;
    finishedAt: string;
    from?: string;
    to?: string;
    result: NonNullable<Operation["result"]>;
    error?: string;
    recovery?: Recovery;
  }[];
};

const results: Record<NonNullable<Operation["result"]>, [string, string]> = {
  succeeded: ["Completada", "healthy"],
  failed: ["Fallida sin cambios", "danger"],
  recovered: ["Recuperada", "warn"],
  "recovery-failed": ["Recuperación fallida", "danger"],
  interrupted: ["Interrumpida", "warn"],
};

const short = (commit?: string) => (commit ? commit.slice(0, 12) : "—");
const sourceLabels = { ci: "CI", manual: "manual", server: "compilado en el servidor" } as const;
const when = (value?: string) =>
  value ? new Date(value).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" }) : "—";
const mebibytes = (bytes: number) =>
  (bytes / 1024 ** 2).toLocaleString("es", { maximumFractionDigits: 1 }) + " MiB";

function StepIcon({ state }: { state: StepState }) {
  if (state === "done") return <Check size={16} />;
  if (state === "failed") return <X size={16} />;
  if (state === "running") return <LoaderCircle size={16} className="spin" />;
  return <CircleDashed size={16} />;
}

/** The six stages shown in the vertical flow, derived only from real updater state. */
function flowStages(overview: Overview, updateReady: boolean) {
  const operation = overview.status?.operation;
  const update = operation?.action === "update" ? operation : undefined;
  const available = overview.status?.available;
  const busy = overview.running && overview.status?.state !== "checking";
  const failed = Boolean(update?.result && update.result !== "succeeded");
  const succeeded = update?.result === "succeeded" && update.to === overview.installed?.commit;
  const state = (done: boolean, active = false): StepState =>
    done ? "done" : active ? "running" : "pending";
  return [
    {
      icon: GitBranch,
      title: "GitHub",
      detail: overview.config
        ? `${overview.config.repository} · ${overview.config.branch}`
        : "Origen sin configurar",
      state: state(Boolean(available?.headCommit), overview.status?.state === "checking"),
    },
    {
      icon: PackageCheck,
      title: "Paquete",
      detail: available?.artifact
        ? "Paquete Linux verificado por CI · " + mebibytes(available.artifact.size)
        : available?.origin === "server" && available.packageReady
          ? "Se compilará en este servidor desde " + available.branch
          : (available?.message ?? "Paquete de CI o compilado en el servidor"),
      state: state(Boolean(available?.packageReady)),
    },
    {
      icon: Radar,
      title: "Detección",
      detail: updateReady
        ? "Revisión nueva detectada"
        : available
          ? "Sin revisiones nuevas"
          : "Pulsa «Buscar actualizaciones»",
      state: state(updateReady || succeeded),
    },
    {
      icon: RefreshCw,
      title: "Pulsas Actualizar",
      detail: update
        ? `Solicitada por ${update.requestedBy} · ${when(update.startedAt)}`
        : "Solo por acción explícita",
      state: state(Boolean(update) && (busy || Boolean(update?.result))),
    },
    {
      icon: ShieldCheck,
      title: "Actualizador independiente",
      detail: busy
        ? (update?.steps.find((step) => step.state === "running")?.label ?? "Preparando")
        : failed
          ? (results[update?.result ?? "failed"]?.[0] ?? "Con incidencias")
          : "Servicio systemd que sobrevive al reinicio del panel",
      state: failed ? ("failed" as const) : state(Boolean(update?.result), busy),
    },
    {
      icon: Check,
      title: "Nueva versión operativa",
      detail: succeeded ? `Revisión ${short(update?.to)} en marcha` : "Salud y revisión comprobadas",
      state: state(succeeded),
    },
  ];
}

export function SystemUpdates({ csrf }: { csrf: string }) {
  const [overview, setOverview] = useState<Overview>();
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const loadedCommit = useRef<string | undefined>(undefined);
  const loaded = useRef(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const value = await api<Overview>("/system/updates", { signal });
      loadedCommit.current ??= value.installed?.commit;
      loaded.current = true;
      setOverview(value);
      setOffline(false);
    } catch (reason) {
      if (signal?.aborted) return;
      // While the updater restarts the API the panel is briefly unreachable: keep the last state.
      if (loaded.current) setOffline(true);
      else setError(reason instanceof Error ? reason.message : "No se pudo consultar.");
    }
  }, []);

  const active = Boolean(overview?.running || overview?.pending || offline);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => void load(controller.signal), active ? 2000 : 30_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [active, load]);

  useEffect(() => {
    if (confirming) dialog.current?.showModal();
    else dialog.current?.close();
  }, [confirming]);

  async function send(path: string, body?: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(body ?? {}),
      });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo enviar la solicitud.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (!overview)
    return (
      <p className={error ? "error" : "loading"} role={error ? "alert" : "status"}>
        {error || "Consultando el actualizador…"}
      </p>
    );

  const { installed, config, status } = overview;
  const available = status?.available;
  const operation = status?.operation;
  const updateReady = Boolean(
    available?.packageReady && available.commit && available.commit !== installed?.commit,
  );
  const working = overview.running || overview.pending;
  const newVersionLoaded =
    Boolean(installed?.commit) &&
    loadedCommit.current !== undefined &&
    installed?.commit !== loadedCommit.current;
  const lastUpdate = overview.history.find((item) => item.result === "succeeded");
  const stages = flowStages(overview, updateReady);

  return (
    <div className="updates">
      {offline && (
        <p className="update-banner info" role="status">
          <LoaderCircle size={18} className="spin" /> El panel se está reiniciando. La actualización
          continúa en el servidor; esta página se reconectará sola.
        </p>
      )}
      {newVersionLoaded && (
        <p className="update-banner success" role="status">
          <Check size={18} /> Private Server se ha actualizado.
          <button type="button" className="secondary" onClick={() => location.reload()}>
            Recargar panel
          </button>
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!overview.ready && (
        <section className="update-card">
          <header className="update-card-head">
            <span className="tile-icon">
              <AlertTriangle />
            </span>
            <div>
              <h2>Actualizador pendiente de instalar</h2>
              <p>Se necesita un único paso del administrador con sudo en el servidor.</p>
            </div>
          </header>
          <p className="update-muted">
            Instala una vez un paquete que incluya el actualizador con{" "}
            <code>sudo bash install.sh …</code>. Después las actualizaciones se inician desde aquí sin
            volver a usar sudo. Consulta «docs/actualizaciones.md» en el repositorio.
          </p>
        </section>
      )}
      <div className="updates-grid">
        <section className="update-card" aria-labelledby="update-title">
          <header className="update-card-head">
            <span className="tile-icon">
              <CloudDownload />
            </span>
            <div>
              <h2 id="update-title">Private Server</h2>
              <p>Panel, API y ejecutor de la plataforma</p>
            </div>
            <span className={"status " + (status?.interrupted ? "warn" : "healthy")}>
              <span />
              {status?.interrupted ? "Revisar" : working ? "Actualizando" : "Operativo"}
            </span>
          </header>

          <div className="revision-block">
            <div>
              <small>Revisión instalada</small>
              <b className="mono">{short(installed?.commit)}</b>
              <small>
                {installed ? `v${installed.version} · ${sourceLabels[installed.source]}` : "Sin datos"}
              </small>
            </div>
            <ArrowRight className="revision-arrow" size={20} aria-hidden="true" />
            <div>
              <small>Revisión disponible</small>
              <b className={"mono" + (updateReady ? " accent" : "")}>
                {short(available?.commit ?? available?.headCommit)}
              </b>
              <small>{available ? "Revisado " + when(available.checkedAt) : "Sin comprobar"}</small>
            </div>
            {updateReady && <span className="status info">Nueva actualización disponible</span>}
            {available && !updateReady && available.comparison === "identical" && (
              <span className="status healthy">Al día</span>
            )}
          </div>

          <dl className="key-values">
            <div>
              <dt>Repositorio</dt>
              <dd>{config?.repository ?? "Sin configurar"}</dd>
            </div>
            <div>
              <dt>Canal</dt>
              <dd>{config?.branch ?? "—"}</dd>
            </div>
            <div>
              <dt>Última actualización</dt>
              <dd>{when(lastUpdate?.finishedAt ?? installed?.builtAt)}</dd>
            </div>
            {available?.message && (
              <div>
                <dt>Estado del paquete</dt>
                <dd>{available.message}</dd>
              </div>
            )}
            {status?.lastCheck && !status.lastCheck.ok && (
              <div>
                <dt>Última búsqueda</dt>
                <dd className="danger-text">{status.lastCheck.error}</dd>
              </div>
            )}
          </dl>

          {updateReady && available && available.changes.length > 0 && (
            <div className="changes">
              <h3>
                Cambios incluidos
                {available.totalChanges > available.changes.length &&
                  ` (${available.changes.length} de ${available.totalChanges})`}
              </h3>
              <ul>
                {available.changes.map((change) => (
                  <li key={change.sha}>
                    <Check size={16} />
                    <span>
                      {change.title}
                      <small>
                        {short(change.sha)} · {change.author}
                      </small>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="update-actions">
            <button
              type="button"
              className="primary update-main"
              disabled={!overview.ready || working || busy || !updateReady}
              onClick={() => setConfirming(true)}
            >
              <RefreshCw size={18} />
              Actualizar Private Server
            </button>
            <p className="update-muted">Se conservará la revisión anterior para recuperación.</p>
            <button
              type="button"
              className="secondary"
              disabled={!overview.ready || working || busy}
              aria-busy={status?.state === "checking"}
              onClick={() => void send("/system/updates/check")}
            >
              <Radar size={16} /> Buscar actualizaciones
            </button>
          </div>

          <div className="protection">
            <h3>Protección de la actualización</h3>
            <ul>
              <li>
                <ShieldCheck size={16} /> Conservar aplicaciones desplegadas
              </li>
              <li>
                <ShieldCheck size={16} /> Conservar datos de TerraMaster
              </li>
              <li>
                <ShieldCheck size={16} /> Conservar dominios, certificados y variables
              </li>
              <li>
                <ShieldCheck size={16} /> Recuperación automática ante fallos
              </li>
            </ul>
          </div>
        </section>

        <section className="update-card" aria-labelledby="flow-title">
          <h2 id="flow-title" className="update-subtitle">
            Progreso
          </h2>
          <ol className="update-flow">
            {stages.map((stage, index) => (
              <li
                key={stage.title}
                className={"flow-" + stage.state + (index === stages.length - 1 ? " flow-final" : "")}
              >
                <span className="flow-dot">
                  <stage.icon size={16} />
                </span>
                <div>
                  <b>{stage.title}</b>
                  <small>{stage.detail}</small>
                </div>
              </li>
            ))}
          </ol>
          {operation?.action === "update" && (
            <>
              <OperationProgress
                icon={RefreshCw}
                title={"Actualización a " + short(operation.to)}
                state={
                  !operation.result
                    ? status?.interrupted
                      ? "interrupted"
                      : "running"
                    : operation.result === "succeeded"
                      ? operation.cleanupWarning
                        ? "warning"
                        : "done"
                      : operation.result === "failed" || operation.result === "recovery-failed"
                        ? "failed"
                        : operation.result === "recovered"
                          ? "warning"
                          : "interrupted"
                }
                done={
                  operation.steps.filter((step) => step.state === "done" || step.state === "skipped")
                    .length
                }
                total={operation.steps.length}
                unit="etapas"
                detail={(() => {
                  const step = operation.steps.find((item) => item.state === "running");
                  return step ? step.label + (step.detail ? " · " + step.detail : "") : undefined;
                })()}
                result={operation.cleanupWarning}
                startedAt={operation.startedAt}
                updatedAt={operation.finishedAt ?? status?.updatedAt}
                staleAfterMs={30 * 60_000}
              />
              <h3 className="update-subtitle">Pasos detallados</h3>
              <ol className="update-steps">
                {operation.steps.map((step) => (
                  <li key={step.id} className={"step-" + step.state}>
                    <StepIcon state={step.state} />
                    <span>
                      {step.label}
                      {step.detail && <small>{step.detail}</small>}
                    </span>
                  </li>
                ))}
              </ol>
              {operation.error && (
                <p className="update-banner danger" role="alert">
                  <AlertTriangle size={18} /> {operation.error}
                </p>
              )}
              {operation.recovery && (
                <p
                  className={
                    "update-banner " + (operation.recovery.state === "done" ? "warn" : "danger")
                  }
                >
                  <RotateCcw size={18} />
                  {operation.recovery.state === "done"
                    ? "Se recuperó la revisión anterior. "
                    : "La recuperación automática falló. "}
                  {operation.recovery.detail}
                  {operation.recovery.databaseRestored &&
                    " Se restauró la base de datos administrativa."}
                </p>
              )}
              {operation.log.length > 0 && (
                <details className="update-log">
                  <summary>Registro técnico</summary>
                  <pre>{operation.log.join("\n")}</pre>
                </details>
              )}
            </>
          )}
        </section>
      </div>

      <section className="update-card">
        <h2 className="update-subtitle">
          <History size={18} /> Historial
        </h2>
        {overview.history.length ? (
          <div className="table-box">
            <table>
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Revisión</th>
                  <th>Resultado</th>
                  <th>Administrador</th>
                </tr>
              </thead>
              <tbody>
                {overview.history.map((item) => (
                  <tr key={item.id}>
                    <td>{when(item.finishedAt)}</td>
                    <td className="mono">
                      {short(item.from)} → {short(item.to)}
                    </td>
                    <td>
                      <span className={"status " + results[item.result][1]}>
                        <span />
                        {results[item.result][0]}
                      </span>
                      {item.error && <small className="history-error">{item.error}</small>}
                    </td>
                    <td>{item.requestedBy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="update-muted">Todavía no hay actualizaciones registradas.</p>
        )}
      </section>

      <dialog ref={dialog} className="update-dialog" onClose={() => setConfirming(false)}>
        <h2>¿Actualizar Private Server?</h2>
        <p>
          Se instalará la revisión <b className="mono">{short(available?.commit)}</b>{" "}
          {available?.origin === "server"
            ? "compilándola en este servidor desde el código de la rama (tarda unos minutos más)."
            : "publicada por CI."}{" "}
          El panel se reiniciará unos segundos; las aplicaciones desplegadas, sus datos y la
          configuración no se modifican. Si algo falla se recupera la revisión anterior.
        </p>
        <div className="dialog-actions">
          <button type="button" className="secondary" onClick={() => setConfirming(false)}>
            Cancelar
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() =>
              void send("/system/updates/apply", { revision: available?.commit, confirmed: true })
            }
          >
            <RefreshCw size={16} /> Actualizar ahora
          </button>
        </div>
      </dialog>
    </div>
  );
}
