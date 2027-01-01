import { ClipboardPaste, Eye, EyeOff, FileUp, KeyRound, Plus, Trash2 } from "lucide-react";
import { type ClipboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { ApiError } from "../services/api";
import {
  automaticDescription,
  type DeployVariable,
  describeMerge,
  type EnvEntry,
  type EnvMerge,
  fromServerEnv,
  maxEnvChars,
  maxValueLength,
  mergeEnv,
  parseEnv,
  pendingLabel,
  type ServerEnv,
} from "./deploy-variables";
import { guide } from "./field-guide";
import type { FieldErrors } from "./wizardValidation";

type Attrs = (key: string) => Record<string, unknown>;

function inputType(variable: DeployVariable, visible: boolean) {
  if (variable.secret) return visible ? "text" : "password";
  const kind = guide(variable).kind;
  return kind === "email" ? "email" : kind === "number" ? "number" : kind === "url" ? "url" : "text";
}

function randomSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Environment variables of the single deployment screen: only what the user must provide is
 * shown by default. Values stay in memory; messages name keys, never values.
 */
export function DeployVariables({
  variables,
  required,
  optional,
  automatic,
  values,
  onChange,
  attrs,
  message,
  updating = false,
  native = true,
  origins,
  parseOnServer,
}: {
  variables: DeployVariable[];
  required: DeployVariable[];
  optional: DeployVariable[];
  automatic: DeployVariable[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  attrs: Attrs;
  message: (key: string) => ReactNode;
  updating?: boolean;
  native?: boolean;
  origins?: string;
  /** Server-side .env interpretation (POST /api/repositories/env). Falls back to local parsing. */
  parseOnServer?: (text: string) => Promise<ServerEnv>;
}) {
  const id = useId();
  const [visible, setVisible] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [text, setText] = useState("");
  const [local, setLocal] = useState<FieldErrors>({});
  const [report, setReport] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const managedNames = new Set(automatic.map((variable) => variable.name));
  const pending = required.filter((variable) => !values[variable.name]?.trim()).length;
  const extra = optional.filter((variable) => Object.hasOwn(values, variable.name));
  const available = optional.filter((variable) => !Object.hasOwn(values, variable.name));
  const grouped = required.some((variable) => variable.input?.group);

  function localAttrs(name: string) {
    return {
      "data-field": name,
      "aria-invalid": local[name] ? true : undefined,
      "aria-describedby": local[name] ? id + name : undefined,
    };
  }
  function localMessage(name: string) {
    return local[name] ? (
      <span className="field-message" id={id + name} role="alert">
        {local[name]}
      </span>
    ) : null;
  }
  async function apply(source: string, errorKey: string) {
    if (source.length > maxEnvChars) {
      setLocal({ [errorKey]: "El texto puede tener como máximo 12 000 caracteres." });
      return false;
    }
    let parsed: { entries: EnvEntry[]; invalidLines: number[]; skipped?: EnvMerge["skipped"] } =
      parseEnv(source);
    if (parseOnServer)
      try {
        parsed = fromServerEnv(await parseOnServer(source));
      } catch (reason) {
        // Server messages never include values; an unreachable or older server falls back to local parsing.
        if (reason instanceof ApiError && reason.status < 500 && reason.status !== 404) {
          setLocal({ [errorKey]: reason.message });
          return false;
        }
      }
    const result = mergeEnv(
      parsed.entries,
      variables,
      (variable) => managedNames.has(variable.name),
      values,
      parsed.invalidLines,
    );
    result.skipped.unshift(...(parsed.skipped ?? []));
    setLocal({});
    onChange(result.values);
    setReport(describeMerge(result));
    return true;
  }
  function addOne() {
    const name = key.trim().toUpperCase();
    const variable = variables.find((item) => item.name === name);
    const next: FieldErrors = {};
    if (!name) next["new.key"] = "Escribe el nombre de la variable, por ejemplo SMTP_HOST.";
    else if (!/^[A-Z_][A-Z0-9_]{0,95}$/.test(name))
      next["new.key"] = "Usa letras, números y guiones bajos, sin empezar por un número.";
    else if (managedNames.has(name))
      next["new.key"] = "El servidor gestiona esta variable. No hace falta indicarla.";
    else if (!variable && native)
      next["new.key"] =
        "El proyecto no declara esta variable. Añádela al Compose o a .env.example del repositorio.";
    else if (required.some((item) => item.name === name))
      next["new.key"] = "Esta variable ya aparece en la lista. Complétala allí.";
    if (!value) next["new.value"] = "Escribe el valor de la variable.";
    else if (value.length > maxValueLength || /[\0\n\r]/.test(value))
      next["new.value"] = "Introduce un valor en una sola línea de hasta 2048 caracteres.";
    setLocal(next);
    if (Object.keys(next).length) return;
    onChange({ ...values, [name]: value });
    setReport(`Variable ${name} añadida.`);
    setKey("");
    setValue("");
    setAdding(false);
  }
  function pasteIntoKey(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text");
    if (!/\n/.test(pasted) || !pasted.includes("=")) return;
    event.preventDefault();
    void apply(pasted, "new.key").then((done) => done && setAdding(false));
  }
  async function importFile(selected: File | undefined) {
    if (!selected) return;
    if (selected.size > maxEnvChars * 4) {
      setLocal({ "new.file": "El archivo .env puede tener como máximo 12 000 caracteres." });
      return;
    }
    await apply(await selected.text(), "new.file");
  }
  function remove(name: string) {
    const next = { ...values };
    delete next[name];
    onChange(next);
    setReport(`Variable ${name} eliminada.`);
  }

  function renderField(variable: DeployVariable, removable: boolean) {
    const info = guide(variable);
    const shown = visible.includes(variable.name);
    const inputId = "runtime-" + variable.name;
    const mandatory = variable.required && !variable.input?.group && !variable.configured;
    const input = (
      <input
        {...attrs("values." + variable.name)}
        id={inputId}
        type={inputType(variable, shown)}
        min={info.kind === "number" ? info.min : undefined}
        max={info.kind === "number" ? info.max : undefined}
        required={mandatory}
        autoComplete={variable.secret ? "new-password" : "off"}
        spellCheck={false}
        placeholder={
          variable.configured
            ? "Se conserva el valor guardado"
            : (info.example ?? (variable.secret ? "Valor protegido" : variable.fallback))
        }
        value={values[variable.name] ?? ""}
        onChange={(event) => onChange({ ...values, [variable.name]: event.target.value })}
      />
    );
    return (
      <div className="env-field" key={variable.name}>
        <label htmlFor={inputId}>
          <span>
            {native ? info.label : variable.name}
            {mandatory && <span className="mandatory"> *</span>}
          </span>
          <small>
            <code>{variable.name}</code>
            {native && info.help ? " · " + info.help : ""}
            {info.default ? " · Predeterminado: " + info.default : ""}
            {!native && variable.uses.length ? " · " + variable.uses.join(", ") : ""}
          </small>
        </label>
        <div className="env-input">
          {variable.secret ? (
            <div className="password-field">
              {input}
              <button
                type="button"
                className="icon-button"
                aria-label={(shown ? "Ocultar " : "Mostrar ") + variable.name}
                aria-pressed={shown}
                aria-controls={inputId}
                onClick={() =>
                  setVisible(
                    shown
                      ? visible.filter((name) => name !== variable.name)
                      : [...visible, variable.name],
                  )
                }
              >
                {shown ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
              </button>
            </div>
          ) : (
            input
          )}
          {variable.secret && !updating && /(?:SECRET|TOKEN|PASSWORD|KEY)$/.test(variable.name) && (
            <button
              type="button"
              className="secondary"
              title="Crea una clave aleatoria de 32 bytes para una instalación nueva"
              onClick={() => onChange({ ...values, [variable.name]: randomSecret() })}
            >
              <KeyRound size={16} aria-hidden /> Generar
            </button>
          )}
          {removable && (
            <button
              type="button"
              className="secondary danger"
              aria-label={"Quitar " + variable.name}
              onClick={() => remove(variable.name)}
            >
              <Trash2 size={16} aria-hidden /> Quitar
            </button>
          )}
        </div>
        {message("values." + variable.name)}
      </div>
    );
  }

  return (
    <section className="deploy-block env-block" aria-labelledby={id + "title"}>
      <header className="deploy-block-head">
        <h3 id={id + "title"}>Variables de entorno</h3>
        <span className={"status " + (pending ? "warn" : "healthy")} aria-live="polite">
          <span />
          {pendingLabel(pending)}
        </span>
      </header>
      {updating && (
        <p className="deploy-hint">
          Las variables guardadas se conservan. Solo se piden las variables nuevas obligatorias.
        </p>
      )}
      {required.length === 0 && (
        <p className="deploy-hint">
          {updating
            ? "No hay variables nuevas obligatorias."
            : "El proyecto no necesita datos adicionales para desplegarse."}
        </p>
      )}
      {grouped && (
        <p className="deploy-hint">
          Completa los datos de la cuenta inicial o déjalos todos en blanco si los datos ya la contienen.
        </p>
      )}
      {required.map((variable) => renderField(variable, false))}
      {extra.map((variable) => renderField(variable, true))}
      <div className="env-actions">
        <button
          type="button"
          className="secondary"
          aria-expanded={adding}
          onClick={() => {
            setAdding(!adding);
            setPasting(false);
            setLocal({});
          }}
        >
          <Plus size={16} aria-hidden /> Añadir variable
        </button>
        <button
          type="button"
          className="secondary"
          aria-expanded={pasting}
          onClick={() => {
            setPasting(!pasting);
            setAdding(false);
            setLocal({});
          }}
        >
          <ClipboardPaste size={16} aria-hidden /> Pegar varias líneas
        </button>
        <button type="button" className="secondary" onClick={() => file.current?.click()}>
          <FileUp size={16} aria-hidden /> Importar .env
        </button>
        <input
          ref={file}
          hidden
          type="file"
          accept=".env,.txt,text/plain"
          aria-label="Archivo .env"
          onChange={(event) => {
            void importFile(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {localMessage("new.file")}
      {adding && (
        <div className="env-add">
          <label>
            Nombre
            <input
              {...localAttrs("new.key")}
              list={id + "keys"}
              value={key}
              autoComplete="off"
              spellCheck={false}
              placeholder="SMTP_HOST"
              onPaste={pasteIntoKey}
              onChange={(event) => setKey(event.target.value)}
            />
            <datalist id={id + "keys"}>
              {available.map((variable) => (
                <option key={variable.name} value={variable.name}>
                  {guide(variable).label}
                </option>
              ))}
            </datalist>
            {localMessage("new.key")}
          </label>
          <label>
            Valor
            <input
              {...localAttrs("new.value")}
              type={
                variables.find((item) => item.name === key.trim().toUpperCase())?.secret
                  ? "password"
                  : "text"
              }
              value={value}
              autoComplete="new-password"
              spellCheck={false}
              onChange={(event) => setValue(event.target.value)}
            />
            {localMessage("new.value")}
          </label>
          <button type="button" className="secondary" onClick={addOne}>
            Añadir
          </button>
        </div>
      )}
      {pasting && (
        <div className="env-paste">
          <label>
            Pega líneas con formato CLAVE=VALOR
            <textarea
              {...localAttrs("new.paste")}
              rows={5}
              maxLength={maxEnvChars}
              value={text}
              spellCheck={false}
              autoComplete="off"
              placeholder={"SMTP_HOST=smtp.example.com\nSMTP_PORT=587"}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {localMessage("new.paste")}
          <small>
            Las líneas que empiezan por # se ignoran. Los valores no se muestran en los avisos.
          </small>
          <button
            type="button"
            className="secondary"
            onClick={() =>
              void apply(text, "new.paste").then((done) => {
                if (!done) return;
                setText("");
                setPasting(false);
              })
            }
          >
            Aplicar variables
          </button>
        </div>
      )}
      {report && (
        <p className="deploy-hint" role="status">
          {report}
        </p>
      )}
      {available.length > 0 && (
        <details className="deploy-details">
          <summary>Variables opcionales disponibles · {available.length}</summary>
          <ul className="env-list">
            {available.map((variable) => (
              <li key={variable.name}>
                <code>{variable.name}</code>
                <span>
                  {guide(variable).label}
                  {variable.configured ? " · Guardada" : ""}
                  {guide(variable).default ? " · Predeterminado: " + guide(variable).default : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {automatic.length > 0 && (
        <details className="deploy-details">
          <summary>
            Variables gestionadas automáticamente
            <span className="status healthy">
              <span />
              {updating ? "Conservadas" : "Generadas"}
            </span>
          </summary>
          <ul className="env-list">
            {automatic.map((variable) => (
              <li key={variable.name}>
                <code>{variable.name}</code>
                <span>{automaticDescription(variable, origins)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
