import { Power, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../services/api";

type Action = "reboot" | "poweroff";
type Blocker = { label: string; hard: boolean };
type State = { executor: boolean; blockers: Blocker[] };
const words: Record<Action, string> = { reboot: "REINICIAR", poweroff: "APAGAR" };
const titles: Record<Action, string> = { reboot: "Reiniciar servidor", poweroff: "Apagar servidor" };

async function reachable() {
  try {
    const response = await fetch("/api/health", {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Reboot and shutdown with a typed confirmation; the server checks operations again before acting. */
export function PowerControls({ csrf }: { csrf: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [action, setAction] = useState<Action>();
  const [state, setState] = useState<State>();
  const [typed, setTyped] = useState("");
  const [acknowledge, setAcknowledge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"" | "rebooting" | "back" | "off">("");

  async function open(next: Action) {
    setAction(next);
    setTyped("");
    setAcknowledge(false);
    setError("");
    setState(undefined);
    dialog.current?.showModal();
    try {
      setState(await api<State>("/system/power"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo consultar el estado.");
    }
  }

  useEffect(() => {
    if (phase !== "rebooting") return;
    let stopped = false;
    let wentDown = false;
    const started = Date.now();
    const timer = setInterval(async () => {
      const up = await reachable();
      if (stopped) return;
      if (!up) wentDown = true;
      // If the panel never looked down, wait long enough for the restart before reconnecting.
      if (up && (wentDown || Date.now() - started > 90000)) {
        stopped = true;
        clearInterval(timer);
        setPhase("back");
        setTimeout(() => window.location.reload(), 1500);
      }
    }, 4000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [phase]);

  async function confirm() {
    if (!action) return;
    setBusy(true);
    setError("");
    try {
      await api("/system/power", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ action, confirmation: typed, acknowledgeOperations: acknowledge }),
      });
      setPhase(action === "reboot" ? "rebooting" : "off");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo enviar la orden.");
      if (cause instanceof ApiError && cause.status === 409)
        setState(await api<State>("/system/power").catch(() => state));
    } finally {
      setBusy(false);
    }
  }

  const hard = state?.blockers.filter((item) => item.hard) ?? [];
  const soft = state?.blockers.filter((item) => !item.hard) ?? [];
  const ready =
    action !== undefined &&
    state?.executor === true &&
    !hard.length &&
    (!soft.length || acknowledge) &&
    typed === words[action];

  return (
    <section className="settings power-controls">
      <p>
        Reinicia el equipo tras un cambio del sistema o apágalo antes de moverlo o desconectar discos.
        Las aplicaciones se detienen y vuelven a arrancar solas al encender.
      </p>
      <div className="power-actions">
        <button type="button" className="secondary" onClick={() => void open("reboot")}>
          <RotateCcw size={16} /> Reiniciar servidor
        </button>
        <button type="button" className="secondary danger-text" onClick={() => void open("poweroff")}>
          <Power size={16} /> Apagar servidor
        </button>
      </div>
      <dialog
        ref={dialog}
        className="purge-dialog"
        aria-labelledby="power-title"
        onCancel={(event) => phase && event.preventDefault()}
      >
        {action && (
          <>
            <h2 id="power-title">{titles[action]}</h2>
            {phase === "" && (
              <>
                <p>
                  {action === "reboot"
                    ? "El servidor se reinicia en unos segundos. El panel, las aplicaciones y las conexiones se cortan durante uno o dos minutos y vuelven solos."
                    : "El servidor se apaga en unos segundos y deja de responder por completo."}
                </p>
                {action === "poweroff" && (
                  <p className="error" role="alert">
                    Después solo se puede encender pulsando el botón físico del equipo. No hay forma de
                    encenderlo desde el panel ni a distancia.
                  </p>
                )}
                {!state && !error && <p className="loading">Comprobando operaciones en curso…</p>}
                {state && !state.executor && (
                  <p className="error" role="alert">
                    El ejecutor del panel no responde. Usa el botón físico o SSH.
                  </p>
                )}
                {state && !state.blockers.length && state.executor && (
                  <p className="purge-note">No hay operaciones en curso.</p>
                )}
                {hard.length > 0 && (
                  <div className="purge-note" role="alert">
                    <b>Espera a que terminen antes de continuar:</b>
                    <ul>
                      {hard.map((item) => (
                        <li key={item.label}>{item.label}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {soft.length > 0 && (
                  <div className="purge-note">
                    <b>Operaciones que se interrumpirán:</b>
                    <ul>
                      {soft.map((item) => (
                        <li key={item.label}>{item.label}</li>
                      ))}
                    </ul>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={acknowledge}
                        onChange={(event) => setAcknowledge(event.target.checked)}
                      />{" "}
                      Entiendo que se interrumpen y tendré que repetirlas.
                    </label>
                  </div>
                )}
                <label className="purge-confirm">
                  <span>
                    Escribe <b>{words[action]}</b> para confirmar
                  </span>
                  <input
                    value={typed}
                    onChange={(event) => setTyped(event.target.value)}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                  />
                </label>
              </>
            )}
            {phase === "rebooting" && (
              <p className="loading" role="status">
                Reiniciando… El panel se reconectará solo cuando el servidor vuelva.
              </p>
            )}
            {phase === "back" && <p role="status">El servidor ha vuelto. Recargando el panel…</p>}
            {phase === "off" && (
              <p role="status">
                Apagado solicitado. Cuando las luces del equipo se apaguen, enciéndelo físicamente con su
                botón.
              </p>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              {phase === "" && (
                <>
                  <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className="primary danger"
                    disabled={!ready || busy}
                    aria-busy={busy}
                    onClick={() => void confirm()}
                  >
                    {action === "reboot" ? <RotateCcw size={16} /> : <Power size={16} />}{" "}
                    {busy ? "Enviando…" : titles[action]}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </dialog>
    </section>
  );
}
