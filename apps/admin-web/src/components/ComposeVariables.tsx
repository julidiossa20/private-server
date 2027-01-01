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
  const [reset, setReset] = useState<string[]>([]);
  const [serial, setSerial] = useState(0);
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
  }, [path, running, serial]);
  const remove = reset.filter((key) =>
    data?.fields.some((f) => f.name === key && f.configured && !f.managed && !f.required),
  );
  const changes = Object.fromEntries(
    Object.entries(draft).filter(
      ([key, value]) =>
        !remove.includes(key) &&
        value.trim() &&
        value !== data?.fields.find((f) => f.name === key)?.value,
    ),
  );
  const count = Object.keys(changes).length + remove.length;
  function setValue(key: string, value: string) {
    setDraft((old) => ({ ...old, [key]: value }));
    setReset((old) => old.filter((k) => k !== key));
    setError("");
    setNotice("");
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!data || busy || !running || !count) return;
    if (
      !confirm(
        "Aplicar los cambios a " +
          name +
          (remove.length ? ". Se retirarán " + remove.join(", ") + ". Se van a recrear" : " y recrear") +
          " los servicios afectados. Puede haber una interrupción breve. ¿Continuar?",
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
        body: JSON.stringify({ revision: data.revision, changes, remove, confirmed: true }),
      });
      setDraft({});
      setReset([]);
      setSerial((n) => n + 1);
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
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!running && <p>La edición estará disponible cuando la aplicación esté en marcha.</p>}
      {data &&
        (() => {
          const editable = data.fields.filter((f) => !f.managed);
          const main = editable.filter((v) => v.required || v.kind === "password" || v.kind === "email");
          const extra = editable.filter((v) => !main.includes(v));
          const render = (v: Variable) => {
            const current = draft[v.name] ?? v.value ?? "";
            const removing = remove.includes(v.name);
            const options = v.kind === "flag" ? ["0", "1"] : v.options;
            const edited = Object.hasOwn(draft, v.name);
            const id = "configured-" + v.name;
            const disabled = busy || !running;
            const password = v.secret && (v.kind === "password" || /PASSWORD$/.test(v.name));
            return (
              <div key={v.name} className="setting-item">
                <label htmlFor={id}>
                  {v.kind === "email" || v.kind === "password"
                    ? v.kind === "email"
                      ? "Correo del administrador"
                      : "Contraseña de recuperación"
                    : v.name}
                </label>
                <small>
                  {v.kind === "email" || v.kind === "password" ? v.name + " · " : ""}
                  {v.required ? "Obligatoria" : "Opcional"} · {v.uses.join(", ")}
                </small>
                <span className="setting-badge">
                  {removing
                    ? "Se retirará"
                    : changes[v.name]
                      ? "Nuevo valor"
                      : v.configured
                        ? "Configurada"
                        : "Valor de Compose"}
                </span>
                {!removing && (!v.secret || !v.configured || edited) ? (
                  options ? (
                    <select
                      id={id}
                      disabled={disabled}
                      value={current}
                      onChange={(e) => setValue(v.name, e.target.value)}
                    >
                      <option value="">Conservar valor actual</option>
                      {options.map((x) => (
                        <option key={x} value={x}>
                          {x === "1" ? "Activado (1)" : x === "0" ? "Desactivado (0)" : x}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={id}
                      name={v.name}
                      type={v.secret ? "password" : v.kind === "email" ? "email" : "text"}
                      autoComplete={v.secret ? "new-password" : "off"}
                      placeholder="Sin cambios"
                      maxLength={password ? 128 : 2048}
                      minLength={password ? 12 : undefined}
                      disabled={disabled}
                      value={current}
                      onChange={(e) => setValue(v.name, e.target.value)}
                    />
                  )
                ) : (
                  <span>{removing ? "Se usará el valor predeterminado de Compose." : "••••••••"}</span>
                )}
                {v.help && <small>{v.help}</small>}
                <div className="setting-actions">
                  {v.secret && v.configured && !edited && !removing && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={disabled}
                      onClick={() => setValue(v.name, "")}
                    >
                      {password ? "Sustituir contraseña" : "Sustituir secreto"}
                    </button>
                  )}
                  {(password || v.kind === "secret") && !removing && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={disabled}
                      onClick={() =>
                        setValue(
                          v.name,
                          Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) =>
                            x.toString(16).padStart(2, "0"),
                          ).join("") + "Az9!",
                        )
                      }
                    >
                      Generar
                    </button>
                  )}
                  {v.configured && !v.required && !removing && (
                    <button
                      type="button"
                      className="secondary"
                      disabled={disabled}
                      onClick={() => setReset((cur) => cur.concat(v.name))}
                    >
                      {password ? "Retirar contraseña" : "Retirar variable"}
                    </button>
                  )}
                  {(edited || removing) && (
                    <button
                      type="button"
                      disabled={disabled}
                      className="secondary"
                      onClick={() => {
                        setReset((cur) => cur.filter((x) => x !== v.name));
                        setDraft(
                          Object.fromEntries(Object.entries(draft).filter(([k]) => k !== v.name)),
                        );
                      }}
                    >
                      Conservar actual
                    </button>
                  )}
                </div>
              </div>
            );
          };
          return (
            <>
              {main.length > 0 && (
                <>
                  <h3>Configuración de administración y acceso</h3>
                  {main.map(render)}
                </>
              )}
              {extra.length > 0 && (
                <details>
                  <summary>Opciones avanzadas · {extra.length} variables</summary>
                  {extra.map(render)}
                </details>
              )}
              <details>
                <summary>Variables administradas automáticamente</summary>
                {data.fields
                  .filter((v) => v.managed)
                  .map((v) => (
                    <p key={v.name}>
                      {v.name} · {v.configured ? "Configurada" : "Gestionada por el contrato"}
                    </p>
                  ))}
              </details>
              <small>
                Los secretos no se muestran. Retirar las credenciales de inicialización no borra cuentas
                ni cambia sus contraseñas en la base de datos.
              </small>
              <div>
                <button type="submit" disabled={!running || busy || !count}>
                  Guardar y aplicar
                </button>
              </div>
            </>
          );
        })()}
    </form>
  );
}
