import { Check, HardDrive, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../services/api";

type Plan = {
  name: string;
  token: string;
  images: { id: string; tags: string[]; digests: string[]; size: number; exclusive: boolean }[];
  revisions: { key: string; bytes: number; exclusive: boolean }[];
  state: { bytes: number };
  protected: string[];
  freeable: number;
};
type Result = { removed: string[]; failures: string[]; freed: number };

export function bytes(value: number) {
  if (value < 1024 ** 2)
    return (value / 1024).toLocaleString("es", { maximumFractionDigits: 0 }) + " KiB";
  if (value < 1024 ** 3)
    return (value / 1024 ** 2).toLocaleString("es", { maximumFractionDigits: 1 }) + " MiB";
  return (value / 1024 ** 3).toLocaleString("es", { maximumFractionDigits: 2 }) + " GiB";
}

/** Preview and definitive removal of the exclusive resources of a retired project. */
export function RetiredPurge({
  csrf,
  name,
  onClose,
  onDone,
}: {
  csrf: string;
  name: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [plan, setPlan] = useState<Plan>();
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");

  async function call<T>(body: unknown) {
    return api<T>("/deployments/storage/retired", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(body),
    });
  }
  useEffect(() => {
    dialog.current?.showModal();
    void call<Plan>({ action: "preview", name })
      .then(setPlan)
      .catch((reason) => setError(reason instanceof Error ? reason.message : "No se pudo analizar."));
  }, [name]);

  async function purge() {
    if (!plan) return;
    setBusy(true);
    setError("");
    try {
      setResult(await call<Result>({ action: "purge", name, token: plan.token, confirmation: typed }));
      onDone();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo eliminar.");
    } finally {
      setBusy(false);
    }
  }

  const images = plan?.images.filter((image) => image.exclusive) ?? [];
  const revisions = plan?.revisions.filter((revision) => revision.exclusive) ?? [];
  return (
    <dialog ref={dialog} className="purge-dialog" onClose={onClose} aria-labelledby="purge-title">
      <h2 id="purge-title">Eliminar definitivamente {name}</h2>
      {!plan && !error && <p className="loading">Analizando recursos exclusivos…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {plan && !result && (
        <>
          <p className="purge-total">
            <HardDrive size={18} /> Se liberarán aproximadamente <b>{bytes(plan.freeable)}</b>
          </p>
          <div className="purge-columns">
            <section>
              <h3>
                <Trash2 size={16} /> Se elimina
              </h3>
              <ul>
                <li>Configuración e historial del proyecto · {bytes(plan.state.bytes)}</li>
                {images.map((image) => (
                  <li key={image.id}>
                    Imagen {image.tags[0] ?? image.digests[0] ?? image.id.slice(7, 19)} ·{" "}
                    {bytes(image.size)}
                  </li>
                ))}
                {revisions.map((revision) => (
                  <li key={revision.key}>
                    Revisión descargada {revision.key.slice(0, 12)} · {bytes(revision.bytes)}
                  </li>
                ))}
              </ul>
            </section>
            <section>
              <h3>
                <ShieldCheck size={16} /> Se conserva
              </h3>
              <ul>
                {plan.protected.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          </div>
          <p className="purge-note">
            Los datos en TerraMaster solo se borran desde TerraMaster, con una operación independiente y
            confirmada.
          </p>
          <label className="purge-confirm">
            Escribe <b>{name}</b> para confirmar
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </label>
        </>
      )}
      {result && (
        <div className="purge-result" role="status">
          <p>
            <Check size={18} /> Espacio liberado: <b>{bytes(result.freed)}</b>
          </p>
          <ul>
            {result.removed.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {result.failures.map((item) => (
            <p key={item} className="error">
              {item}
            </p>
          ))}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
          {result ? "Cerrar" : "Cancelar"}
        </button>
        {plan && !result && (
          <button
            type="button"
            className="primary danger"
            disabled={busy || typed !== name}
            aria-busy={busy}
            onClick={() => void purge()}
          >
            <Trash2 size={16} /> {busy ? "Eliminando…" : "Eliminar definitivamente"}
          </button>
        )}
      </div>
    </dialog>
  );
}
