import { type FormEvent, useEffect, useState } from "react";
import { api } from "../services/api";

type Variable = {
  name: string;
  secret: boolean;
  managed: boolean;
  required: boolean;
  configured: boolean;
  uses: string[];
  value?: string;
  kind?: string;
  help?: string;
  options?: string[];
};
type Settings = { fields: Variable[]; revision: string };
type Props = { name: string; csrf: string; running: boolean; refresh: () => Promise<void> };

export function ComposeVariables({ name, csrf, running, refresh }: Props) {
  const [data, setData] = useState<Settings>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const path = "/deployments/" + name + "/configuration";
  useEffect(() => {
    const controller = new AbortController();
    if (!running) return;
    void api<Settings>(path, { signal: controller.signal })
      .then((v) => {
        if (!controller.signal.aborted) {
          setData(v);
          setError("");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError("No se pudo leer el Compose instalado. Comprueba el montaje y la revisión.");
      });
    return () => controller.abort();
  }, [path, running]);
  const changes = Object.fromEntries(
    Object.entries(draft).filter(
      ([key, value]) => value.trim() && value !== data?.fields.find((f) => f.name === key)?.value,
    ),
  );
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!data || busy || !running || !Object.keys(changes).length) return;
    if (
      !confirm(
        "Aplicar los cambios a " +
          name +
          " y recrear los servicios afectados. Puede haber una interrupción breve. ¿Continuar?",
      )
    )
      return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ revision: data.revision, changes, confirmed: true }),
      });
      setDraft({});
      setData(undefined);
      setNotice("Cambios enviados. Consulta el resultado en Historial.");
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudieron aplicar los cambios.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="compose-config" autoComplete="off" onSubmit={(e) => void save(e)}>
      <p>
        Variables del Compose instalado. Los secretos se pueden sustituir. Deja en blanco lo que quieras
        conservar.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!running && <p>La edición se habilita cuando la aplicación está en marcha.</p>}
      {data && (
        <>
          <div className="compose-fields">
            {data.fields
              .filter((v) => !v.managed)
              .map((v) => {
                const current = draft[v.name] ?? v.value ?? "";
                const options = v.kind === "flag" ? ["0", "1"] : v.options;
                return (
                  <label key={v.name} htmlFor={"configured-" + v.name}>
                    <b>{v.name}</b>
                    <small>
                      {v.uses.join(", ")} ·{" "}
                      {v.configured ? "Configurada" : v.required ? "Obligatoria" : "Valor de Compose"}
                      {v.secret ? " · Secreto" : ""}
                    </small>
                    {options ? (
                      <select
                        id={"configured-" + v.name}
                        value={current}
                        disabled={busy || !running}
                        onChange={(e) => setDraft({ ...draft, [v.name]: e.target.value })}
                      >
                        <option value="">Conservar valor de Compose</option>
                        {options.map((v) => (
                          <option key={v} value={v}>
                            {v === "1" ? "Activado (1)" : v === "0" ? "Desactivado (0)" : v}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id={"configured-" + v.name}
                        name={v.name}
                        type={v.secret ? "password" : v.kind === "email" ? "email" : "text"}
                        disabled={busy || !running}
                        autoComplete={v.secret ? "new-password" : "off"}
                        placeholder={v.configured && v.secret ? "•••••••• · Guardada" : "Sin cambios"}
                        maxLength={v.kind === "password" ? 128 : 2048}
                        minLength={v.kind === "password" ? 12 : undefined}
                        value={current}
                        onChange={(e) => setDraft({ ...draft, [v.name]: e.target.value })}
                      />
                    )}
                    {v.help && <small>{v.help}</small>}
                  </label>
                );
              })}
          </div>
          <details>
            <summary>Variables administradas por el servidor</summary>
            {data.fields
              .filter((v) => v.managed)
              .map((v) => (
                <p key={v.name}>
                  {v.name} · {v.configured ? "Configurada" : "Gestionada por el contrato"}
                </p>
              ))}
          </details>
          <p>
            Las credenciales iniciales de una aplicación no sustituyen por sí solas a las cuentas de su
            base de datos.
          </p>
          <button type="submit" disabled={!running || busy || !Object.keys(changes).length}>
            Guardar y aplicar
          </button>
        </>
      )}
    </form>
  );
}
