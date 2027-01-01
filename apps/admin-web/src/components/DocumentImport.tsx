import { FileText, RotateCcw, Square } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../services/api";
import { OperationProgress, type ProgressState } from "./OperationProgress";

export type DocumentJobView = {
  id: string;
  batch: string;
  status: "scanning" | "running" | "completed" | "failed" | "cancelled";
  totalFiles: number;
  totalBytes: number;
  processedFiles: number;
  processedBytes: number;
  imported: number;
  alreadyImported: number;
  duplicates: number;
  rejected: number;
  rejections: { path: string; reason: string }[];
  startedAt?: string;
  updatedAt?: string;
  finishedAt: string | null;
  error: { code: string; message: string } | null;
};
export type DocumentOverview = {
  connected: { app: string; email: string } | null;
  job: {
    app: string;
    email: string;
    names: string[];
    batch: string;
    lost: boolean;
    view: DocumentJobView | null;
  } | null;
};

const finished = (status?: string) =>
  status === "completed" || status === "failed" || status === "cancelled";

/** State of the Documents local import as kept by the panel API; refreshed while it runs. */
export function useDocumentImport(csrf: string) {
  const [overview, setOverview] = useState<DocumentOverview>();
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    try {
      setOverview(await api<DocumentOverview>("/imports/documents"));
    } catch (error) {
      setError(
        error instanceof ApiError ? error.message : "No se pudo consultar la importación en Documents.",
      );
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const view = overview?.job?.view;
  const live = Boolean(
    overview?.job && !overview.job.lost && overview.connected && !finished(view?.status),
  );
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [live, refresh]);
  const send = useCallback(
    async (action: "connect" | "start" | "cancel" | "resume" | "disconnect", body: object = {}) => {
      setError("");
      const next = await api<DocumentOverview>("/imports/documents/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(body),
      });
      setOverview(next);
      return next;
    },
    [csrf],
  );
  return { overview, error, setError, refresh, send };
}

function progressState(job: NonNullable<DocumentOverview["job"]>): ProgressState {
  if (job.lost) return "interrupted";
  const status = job.view?.status;
  if (!status || status === "scanning" || status === "running") return "running";
  if (status === "completed") return job.view?.rejected ? "warning" : "done";
  return status === "failed" ? "failed" : "interrupted";
}

export function DocumentImportProgress({
  state,
  connected,
  appUrl,
  onAction,
  onConnect,
  working,
}: {
  state: NonNullable<DocumentOverview["job"]>;
  connected: boolean;
  appUrl?: string;
  onAction: (action: "cancel" | "resume" | "disconnect") => void;
  /** Signs in again with the saved account; returns the problem to show next to the password. */
  onConnect: (password: string) => Promise<string | undefined>;
  working: boolean;
}) {
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState("");
  const view = state.view;
  const status = view?.status;
  const scanning = status === "scanning";
  const running = !state.lost && !finished(status);
  const needsLink =
    !connected && (running || state.lost || status === "failed" || status === "cancelled");
  async function connect(event: FormEvent) {
    event.preventDefault();
    if (!password) return setProblem("Escribe la contraseña de " + state.email + " para continuar.");
    const message = await onConnect(password);
    setProblem(message ?? "");
    if (!message) setPassword("");
  }
  const counts = view
    ? [
        view.imported + " importados",
        view.duplicates + view.alreadyImported + " ya estaban en Documents",
        view.rejected + " rechazados",
      ].join(" · ")
    : undefined;
  return (
    <div className="document-import">
      <OperationProgress
        icon={FileText}
        title={
          "Importación en Documents · " + state.names.map((name) => name.split("/").pop()).join(", ")
        }
        state={progressState(state)}
        done={scanning ? undefined : view?.processedFiles}
        total={scanning ? undefined : view?.totalFiles}
        unit="archivos"
        bytes={view && !scanning ? { done: view.processedBytes, total: view.totalBytes } : undefined}
        detail={
          state.lost
            ? "Documents se reinició y ya no conserva el trabajo. Pulsa «Reanudar»: continúa con el mismo lote sin duplicar."
            : !connected && running
              ? "El panel se reinició y perdió la conexión con Documents. Vuelve a conectar para seguir el avance."
              : scanning
                ? "Documents está contando los archivos del disco."
                : running
                  ? "Documents copia archivo a archivo a su bandeja de entrada."
                  : undefined
        }
        error={view?.error?.message}
        result={finished(status) ? counts : undefined}
        startedAt={view?.startedAt}
        updatedAt={view?.updatedAt}
      />
      {running && counts && <p className="hint">{counts}</p>}
      {view && view.rejections.length > 0 && (
        <details className="import-rejections">
          <summary>
            Archivos rechazados ({view.rejected.toLocaleString("es")}
            {view.rejected > view.rejections.length ? ", se muestran " + view.rejections.length : ""})
          </summary>
          <p className="hint">
            Se quedan en el disco sin cambios. Revísalos y súbelos a mano si los necesitas.
          </p>
          <ul>
            {view.rejections.map((item) => (
              <li key={item.path}>
                <code>{item.path}</code> <small>{item.reason}</small>
              </li>
            ))}
          </ul>
        </details>
      )}
      {needsLink && (
        <form className="document-relink" onSubmit={(event) => void connect(event)} noValidate>
          <label>
            Contraseña de {state.email} en Documents
            <input
              type="password"
              name="document-password"
              autoComplete="off"
              maxLength={128}
              value={password}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? "document-relink-error" : undefined}
              onChange={(event) => {
                setPassword(event.target.value);
                setProblem("");
              }}
            />
          </label>
          {problem && (
            <small className="field-message" id="document-relink-error">
              {problem}
            </small>
          )}
          <button type="submit" className="primary" disabled={working}>
            Volver a conectar
          </button>
        </form>
      )}
      <div className="form-actions">
        {running && connected && (
          <button
            type="button"
            className="secondary"
            disabled={working}
            onClick={() => onAction("cancel")}
          >
            <Square size={16} /> Cancelar
          </button>
        )}
        {(state.lost || status === "failed" || status === "cancelled") && connected && (
          <button
            type="button"
            className="primary"
            disabled={working}
            onClick={() => onAction("resume")}
          >
            <RotateCcw size={16} /> Reanudar
          </button>
        )}
        {status === "completed" && appUrl && (
          <a
            className="button secondary"
            href={appUrl + "/documents/organize"}
            target="_blank"
            rel="noreferrer"
          >
            Abrir pendientes de organizar
          </a>
        )}
        {!running && (
          <button
            type="button"
            className="secondary"
            disabled={working}
            onClick={() => onAction("disconnect")}
          >
            {status === "completed" ? "Cerrar" : "Descartar"}
          </button>
        )}
      </div>
    </div>
  );
}
