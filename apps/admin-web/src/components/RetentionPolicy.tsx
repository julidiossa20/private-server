import { HardDrive, ShieldCheck } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "../services/api";
import { FieldMessage, useFieldErrors } from "./form-errors";
import { formatBytes, since } from "./OperationProgress";

type Policy = { auto: boolean; revisionsDays: number; downloadsDays: number; archivedDays: number };
type PolicyState = {
  policy: Policy;
  lastRun?: { at: string; removed: number; freed: number; error?: string };
  due: { items: number; bytes: number };
};

const fields = [
  ["revisionsDays", "Revisiones sin uso", "Código descargado que ningún proyecto usa."],
  ["downloadsDays", "Descargas temporales", "Paquetes comprimidos y extracciones interrumpidas."],
  ["archivedDays", "Configuraciones archivadas", "Restos de proyectos quitados del panel."],
] as const;

/** Retention limits for the internal disk. Automatic removal only when explicitly enabled. */
export function RetentionPolicy({ csrf, revision }: { csrf: string; revision: number }) {
  const [state, setState] = useState<PolicyState>();
  const [values, setValues] = useState<Policy>();
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const { errors, report, clear, field, form } = useFieldErrors();
  useEffect(() => {
    const controller = new AbortController();
    api<PolicyState>("/deployments/storage/policy", { signal: controller.signal })
      .then((value) => {
        setState(value);
        setValues(value.policy);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setMessage("No se pudo leer la política de retención. Pulsa Actualizar para reintentarlo.");
      });
    return () => controller.abort();
  }, [revision]);
  if (!values) return message ? <p role="alert">{message}</p> : null;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!values) return;
    const problems: Record<string, string> = {};
    for (const [name, label] of fields) {
      const value = values[name];
      if (!Number.isInteger(value) || value < 1 || value > 365)
        problems[name] = label + ": indica un número entero de días entre 1 y 365.";
    }
    if (!report(problems)) return;
    if (
      values.auto &&
      !state?.policy.auto &&
      !window.confirm(
        "Con la limpieza automática activada, el servidor borrará cada 6 horas los recursos sin uso que superen estos días. La revisión activa, la necesaria para recuperar y los datos de TerraMaster nunca se tocan. ¿Activarla?",
      )
    )
      return;
    setSaving(true);
    setMessage("");
    try {
      await api("/deployments/storage/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(values),
      });
      setState((current) => (current ? { ...current, policy: values } : current));
      setMessage(
        values.auto
          ? "Política guardada. La limpieza automática se aplicará en la próxima revisión."
          : "Política guardada. No se borrará nada sin que lo confirmes.",
      );
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : "No se pudo guardar la política.");
    } finally {
      setSaving(false);
    }
  }
  const last = state?.lastRun;
  return (
    <article className="retention-policy">
      <h3>
        <HardDrive size={18} /> Política de retención
      </h3>
      <p>
        Define cuánto tiempo se conservan los recursos sin uso. Por defecto solo sirve de guía: nada se
        borra sin tu confirmación.
        {state && state.due.items > 0 && (
          <>
            {" "}
            Ahora superan el plazo <strong>{state.due.items}</strong> recursos (
            {formatBytes(state.due.bytes)}).
          </>
        )}
      </p>
      <form ref={form} onSubmit={(event) => void save(event)} noValidate>
        <div className="retention-fields">
          {fields.map(([name, label, hint]) => (
            <label key={name}>
              <span>{label}</span>
              <span className="input-suffix">
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={365}
                  step={1}
                  {...field(name)}
                  value={Number.isNaN(values[name]) ? "" : values[name]}
                  onChange={(event) => {
                    clear(name);
                    setValues({ ...values, [name]: event.target.valueAsNumber });
                  }}
                />
                días
              </span>
              <small>{hint}</small>
              <FieldMessage name={name} errors={errors} />
            </label>
          ))}
        </div>
        <label className="switch-row">
          <input
            type="checkbox"
            name="auto"
            checked={values.auto}
            onChange={(event) => setValues({ ...values, auto: event.target.checked })}
          />
          <span>
            <strong>Limpieza automática</strong>
            <small>
              Cada 6 horas, solo si no hay despliegues ni actualizaciones en curso. Queda registrada en
              Actividad.
            </small>
          </span>
        </label>
        <p className="protected-note">
          <ShieldCheck size={16} /> La revisión activa, la necesaria para recuperar y los datos de
          TerraMaster quedan siempre protegidos.
        </p>
        <div className="form-actions">
          <button className="primary" type="submit" disabled={saving}>
            {saving ? "Guardando…" : "Guardar política"}
          </button>
        </div>
        {last && (
          <p className={last.error ? "op-note warn" : "op-note"}>
            Última limpieza automática {since(last.at)}: {last.removed} recursos,{" "}
            {formatBytes(last.freed)} liberados.{last.error ? " " + last.error : ""}
          </p>
        )}
        <p role="status">{message}</p>
      </form>
    </article>
  );
}
