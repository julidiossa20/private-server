import { Eraser } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../services/api";
import { bytes } from "./RetiredPurge";

type Residual = { kind: "archived" | "extraction"; name: string; bytes: number; age: number };

const kinds = {
  archived: "Configuración archivada de un proyecto eliminado del panel",
  extraction: "Extracción temporal interrumpida",
};

/** Residual folders left by removed projects or interrupted extractions (older than one hour). */
export function ResidualCleanup({
  csrf,
  revision,
  onDone,
}: {
  csrf: string;
  revision: number;
  onDone: () => void;
}) {
  const [rows, setRows] = useState<Residual[]>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const post = <T,>(body: unknown, signal?: AbortSignal) =>
    api<T>("/deployments/storage/residuals", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(body),
      signal,
    });
  useEffect(() => {
    const controller = new AbortController();
    void post<Residual[]>({ action: "preview" }, controller.signal)
      .then(setRows)
      .catch(() => {
        if (!controller.signal.aborted) setRows(undefined);
      });
    return () => controller.abort();
  }, [revision]);

  if (!rows?.length && !message) return null;
  const total = rows?.reduce((sum, row) => sum + row.bytes, 0) ?? 0;
  async function clean() {
    if (!rows?.length) return;
    if (
      !window.confirm(
        `Se borrarán ${rows.length} carpetas residuales (${bytes(total)}). No contienen datos de aplicaciones ni de TerraMaster. ¿Continuar?`,
      )
    )
      return;
    setBusy(true);
    try {
      const answer = await post<{ removed: string[]; freed: number }>({
        action: "clean",
        confirmation: "LIBERAR",
        names: rows.map((row) => row.name),
      });
      setMessage(
        `Carpetas borradas: ${answer.removed.length}. Espacio liberado: ${bytes(answer.freed)}.`,
      );
      onDone();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "No se pudo completar la limpieza.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="residuals">
      <h3>
        <Eraser size={18} /> Residuos de proyectos retirados
      </h3>
      {message && <p role="status">{message}</p>}
      {rows && rows.length > 0 && (
        <>
          <ul>
            {rows.map((row) => (
              <li key={row.name}>
                {kinds[row.kind]} · {bytes(row.bytes)}
              </li>
            ))}
          </ul>
          <button type="button" className="secondary" disabled={busy} onClick={() => void clean()}>
            {busy ? "Liberando…" : `Liberar ${bytes(total)}`}
          </button>
        </>
      )}
    </article>
  );
}
