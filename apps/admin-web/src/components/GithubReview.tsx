import { type FormEvent, useId, useRef, useState } from "react";
import { ApiError, api } from "../services/api";
import { guide, type InputGuide } from "./field-guide";
import { ErrorSummary } from "./form-errors";

import {
  configurationErrors,
  type FieldErrors,
  fieldStep,
  repositoryErrors,
  storageErrors,
} from "./wizardValidation";
import "../styles/wizard-fields.css";

import { CircleCheck, HardDrive, Rocket, Settings } from "lucide-react";

function StepIcon({ index }: { index: number }) {
  const Icon = [Rocket, Settings, HardDrive, CircleCheck][index] ?? Rocket;
  return <Icon aria-hidden size={19} />;
}
type Disk = {
  state: string;
  path?: string;
  uuid?: string;
  free?: number;
  model?: string;
  capacity?: number;
};
type Inspection = {
  repository: string;
  reference: string;
  commit: string;
  documentation: string[];
  dockerfiles: string[];
  examples: string[];
  files: string[];
  file: string | null;
  native?: {
    digest: string;
    automatic?: boolean;
    profiles: string[];
    entries: { service: string; target: number }[];
    tasks: string[];
    plan: { profiles: string[]; web?: { service: string; target: number }; origins?: string };
  };
  plan?: string;
  review: {
    services: { name: string; image: string | null; build: boolean }[];
    variables: {
      name: string;
      secret: boolean;
      required: boolean;
      fallback?: string;
      uses: string[];
      input?: InputGuide;
    }[];
    volumes: { service: string; source: string; target: string; kind: string }[];
    details: {
      service: string;
      database: boolean;
      dependsOn: string[];
      ports: string[];
      healthcheck: boolean;
      args: string[];
    }[];
    bindings: Record<string, Record<string, string>>;
    blockers: string[];
  } | null;
};

export function GithubReview({
  csrf,
  children,
  onImages,
  onDeploy,
  installed,
}: {
  csrf: string;
  children?: React.ReactNode;
  onImages?: (event: FormEvent<HTMLFormElement>) => void;
  onDeploy: () => void;
  installed?: {
    folder?: string;
    internal?: boolean;
    name: string;
    repository: string;
    reference: string;
    file: string;
    commit: string;
  };
}) {
  const [imageMode, setImageMode] = useState(false);
  const [url, setUrl] = useState(installed?.repository ?? "");
  const [revision, setRevision] = useState(installed?.reference ?? "");
  const [step, setStep] = useState(0);
  const [disk, setDisk] = useState<Disk>();
  const [selected, setSelected] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [issues, setIssues] = useState<FieldErrors>({});
  const prefix = useId();
  const form = useRef<HTMLFormElement>(null);
  function field(key: string) {
    return {
      "data-field": key,
      "aria-invalid": !!issues[key],
      "aria-describedby": issues[key] ? prefix + key : undefined,
    };
  }
  function message(key: string) {
    return issues[key] ? (
      <span className="field-message" id={prefix + key} role="alert">
        {issues[key]}
      </span>
    ) : null;
  }
  function fail(fields: FieldErrors) {
    const first = Object.keys(fields)[0];
    if (!first) return;
    const target = fieldStep(first);
    setStep(target);
    setConfirmed(false);
    setIssues(fields);
    setError("");
    requestAnimationFrame(() => {
      const input = Array.from(form.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []).find(
        (el) => el.dataset.field === first,
      );
      if (input) {
        input.closest("details")?.setAttribute("open", "");
        input.focus({ preventScroll: true });
        input.scrollIntoView({ block: "center" });
      }
    });
  }
  function handleError(reason: unknown, defaultField?: string) {
    const text = reason instanceof Error ? reason.message : "No se pudo completar la comprobación.";
    const key = (reason instanceof ApiError ? reason.field : undefined) ?? defaultField;
    if (!key) {
      setError(text);
      return;
    }
    const match = /^extra\.(\d+)\.value$/.exec(key);
    const resolved = match ? "values." + (extra[Number(match[1])]?.name ?? "") : key;
    if (resolved === "expectedUuid") setDisk(undefined);
    fail({ [resolved]: text });
  }
  async function loadDisk() {
    setBusy(true);
    try {
      const external = await api<Disk>("/storage");
      setDisk(external);
      setSelected(external.uuid ?? "");
      if (external.state !== "operativo" || !external.uuid)
        setIssues({
          expectedUuid: "La unidad no está disponible. Verifica el disco y actualiza la lista.",
        });
      else setIssues({});
    } catch {
      setDisk(undefined);
      setSelected("");
      setIssues({ expectedUuid: "No se pudo consultar la unidad. Vuelve a comprobar el montaje." });
    } finally {
      setBusy(false);
    }
  }
  const [scope, setScope] = useState("");
  const [extra, setExtra] = useState<{ name: string; service: string }[]>([]);
  const [folder, setFolder] = useState("");
  const [profiles, setProfiles] = useState<string[]>([]);
  const [tasks, setTasks] = useState<string[]>([]);
  const [entry, setEntry] = useState("");
  const [origins, setOrigins] = useState("");
  const [composeFile, setComposeFile] = useState("");
  const [name, setName] = useState(installed?.name ?? "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [inspection, setInspection] = useState<Inspection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
  const review = inspection?.review;
  const persistent = Boolean(review?.volumes.length || (installed?.folder && !installed.internal));

  const [hostname, setHostname] = useState("");
  const [domainEnabled, setDomainEnabled] = useState(true);
  const hasWeb = Boolean(inspection?.native?.entries[Number(entry)]);
  const primaryHost =
    hasWeb && !installed && domainEnabled
      ? hostname.trim().toLowerCase() || (name.trim() ? name + ".home.arpa" : "")
      : "";
  const managed = (field: { name: string; input?: InputGuide }) =>
    Boolean(field.input?.automatic || (field.name === origins && primaryHost));
  const human = review?.variables.filter((v) => !managed(v)) ?? [];
  const managedInputs = review?.variables.filter(managed) ?? [];
  const primaryFields = human.filter((v) => v.required || v.input?.group);
  const optionalFields = human.filter((v) => !primaryFields.includes(v));

  function renderField(v: NonNullable<typeof review>["variables"][number]) {
    const info = guide(v);
    const bound =
      Boolean(inspection?.native) ||
      Object.values(review?.bindings ?? {}).some((b) => Object.hasOwn(b, v.name));
    return (
      <div className="runtime-field" key={v.name}>
        <label htmlFor={"runtime-" + v.name}>
          {inspection?.native ? info.label : v.name}{" "}
          {v.required && !scope ? (
            <span className="mandatory">*</span>
          ) : scope && v.required ? (
            "(borrador)"
          ) : (
            "(opcional)"
          )}
          <small>
            {inspection?.native ? (
              <>
                {info.help} · {v.name} {info.default && "· Predeterminado: " + info.default}
              </>
            ) : (
              v.uses.join(", ")
            )}
          </small>
        </label>
        {bound && inspection?.plan ? (
          <input
            {...field("values." + v.name)}
            id={"runtime-" + v.name}
            type={
              v.secret
                ? "password"
                : info.kind === "email"
                  ? "email"
                  : info.kind === "number"
                    ? "number"
                    : info.kind === "url"
                      ? "url"
                      : "text"
            }
            min={info.kind === "number" ? info.min : undefined}
            max={info.kind === "number" ? info.max : undefined}
            minLength={info.kind === "password" ? info.min : undefined}
            required={v.required && !scope}
            autoComplete="new-password"
            placeholder={
              scope || installed
                ? "Conservar el valor guardado"
                : (info.example ?? (v.secret ? "Valor protegido" : v.fallback))
            }
            value={values[v.name] ?? ""}
            onChange={(e) => setValues({ ...values, [v.name]: e.target.value })}
          />
        ) : (
          <output id={"runtime-" + v.name}>Detectada para revisión</output>
        )}
        {message("values." + v.name)}
        {v.secret && bound && inspection?.plan && /(?:SECRET|TOKEN|PASSWORD|KEY)$/.test(v.name) && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setIssues((old) => {
                const next = { ...old };
                delete next["values." + v.name];
                return next;
              });
              setValues({
                ...values,
                [v.name]: Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
                  n.toString(16).padStart(2, "0"),
                ).join(""),
              });
            }}
          >
            Generar para una instalación nueva
          </button>
        )}
      </div>
    );
  }
  const steps = ["Repositorio", "Configuración", "Almacenamiento", "Revisar y desplegar"];
  async function inspect(file?: string) {
    setBusy(true);
    setError("");
    setIssues({});
    try {
      const next = await api<Inspection>("/repositories/inspect", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: url.trim(),
          revision: file ? inspection?.commit : revision.trim() || undefined,
          file: file ?? installed?.file ?? (composeFile.trim() || undefined),
        }),
      });
      if (
        inspection?.commit !== next.commit ||
        inspection?.repository !== next.repository ||
        inspection?.file !== next.file
      ) {
        setValues({});
        setExtra([]);
        setScope("");
        setFolder("");
      }
      if (installed && next.commit === installed.commit)
        throw Error("La revisión propuesta ya está instalada.");
      if (installed && next.file !== installed.file)
        throw Error("La nueva revisión requiere otro archivo Compose.");
      if (
        installed &&
        (next.repository !== installed.repository || (!next.native && next.review?.volumes.length))
      )
        throw Error("La actualización requiere el mismo repositorio y datos temporales.");
      if (installed?.folder && next.review) {
        const known = await api<{ keys: string[]; revision: string }>(
          "/deployments/" + installed.name + "/variables",
        );
        if (known.revision !== installed.commit)
          throw Error("La versión instalada cambió. Vuelve a abrir la actualización.");
        for (const v of next.review.variables) {
          if (known.keys.includes(v.name)) {
            v.required = false;
            v.fallback = "Guardada · Dejar en blanco para conservar";
          } else if (v.required) v.uses = ["Nueva · completa este valor", ...v.uses];
        }
      }
      setInspection(next);
      setHostname("");
      setDomainEnabled(true);
      setDisk(undefined);
      setSelected("");
      if (!installed && (!name || inspection?.repository !== next.repository)) {
        const suggestion =
          next.repository
            .split("/")
            .at(-1)
            ?.toLowerCase()
            .replace(/[^a-z0-9-]/g, "-")
            .slice(0, 32)
            .replace(/^-+|-+$/g, "") ?? "";
        setName(
          /^[a-z]/.test(suggestion) && suggestion.length >= 3
            ? suggestion
            : ("app-" + (suggestion || "demo")).slice(0, 32),
        );
      }

      setProfiles(next.native?.plan.profiles ?? []);
      setTasks(next.native?.tasks ?? []);
      setEntry(
        String(
          next.native?.entries.findIndex(
            (e) =>
              e.service === next.native?.plan.web?.service && e.target === next.native?.plan.web?.target,
          ) === -1
            ? next.native?.entries.length === 1
              ? 0
              : -1
            : next.native?.entries.findIndex(
                (e) =>
                  e.service === next.native?.plan.web?.service &&
                  e.target === next.native?.plan.web?.target,
              ),
        ),
      );
      setOrigins(next.native?.plan.origins ?? "");
      if (installed?.folder) setFolder(installed.folder);
      setStep(1);
    } catch (e) {
      handleError(
        e,
        file
          ? "file"
          : revision && /rama|commit|revisión/i.test(e instanceof Error ? e.message : "")
            ? "revision"
            : "url",
      );
    } finally {
      setBusy(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setIssues({});
    if (step === 0) {
      const errors = repositoryErrors(url, revision);
      if (Object.keys(errors).length) return fail(errors);
      return inspect();
    }
    if (!review || !inspection?.plan || review.blockers.length)
      return fail({
        file: "Elige un archivo Compose compatible y corrige los bloqueos antes de continuar.",
      });
    if (step === 1) {
      const errors = configurationErrors({
        name,
        variables: human.filter(
          (v) =>
            inspection.native || Object.values(review.bindings).some((b) => Object.hasOwn(b, v.name)),
        ),
        extra,
        scope,
        values,
      });
      if (
        primaryHost &&
        (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:lan|home\.arpa|internal)$/.test(primaryHost) ||
          primaryHost.length > 180 ||
          /^private-server\.(?:lan|home\.arpa|internal)$/.test(primaryHost))
      )
        return fail({ hostname: "Escribe un dominio privado como galeria.home.arpa." });
      if (!installed && !scope) {
        const parts = primaryFields.filter((v) => v.input?.group);
        for (const field of parts)
          if (
            !values[field.name] &&
            parts.some((v) => v.input?.group === field.input?.group && values[v.name])
          )
            return fail({
              ["values." + field.name]: "Completa el grupo o deja todos sus campos en blanco.",
            });
      }
      if (Object.keys(errors).length) return fail(errors);
    }
    if (step >= 2 && persistent) {
      const errors = storageErrors(folder, selected, disk?.state);
      if (selected !== disk?.uuid)
        errors.expectedUuid = "El disco seleccionado ha cambiado. Verifica su identidad.";
      if (Object.keys(errors).length) return fail(errors);
    }
    if (step === 3 && !confirmed)
      return fail({
        confirmed: "Confirma la revisión, las variables y el almacenamiento para desplegar.",
      });
    const payload = {
      name,
      hostname: primaryHost || undefined,
      replaceCommit: installed?.commit,
      drafts: scope || undefined,
      extra,
      values,
      plan: inspection.plan,
      compose: inspection.native
        ? {
            profiles,
            tasks,
            web: entry === "-1" ? null : (inspection.native.entries[Number(entry)] ?? null),
            origins: origins || undefined,
          }
        : undefined,
      folder: step >= 2 && persistent ? folder : undefined,
      expectedUuid: step >= 2 && persistent ? selected : undefined,
    };
    setBusy(true);
    try {
      if (step < 3) {
        await api("/repositories/validate", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...payload, step }),
        });
        if (step === 1 && persistent) {
          if (!installed && !folder) setFolder(name);
          await loadDisk();
        }
        setStep(step + 1);
        return;
      }
      await api("/repositories/deploy", {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload, confirmed: true }),
      });
      setValues({});
      onDeploy();
    } catch (e) {
      handleError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      ref={form}
      noValidate={!imageMode}
      onChangeCapture={(e) => {
        if (imageMode) return;
        const target = e.target as HTMLElement;
        const key = target.dataset.field;
        setError("");
        if (key)
          setIssues((old) => {
            const next = { ...old };
            delete next[key];
            if (key === "scope")
              for (const k of Object.keys(next)) if (k.startsWith("values.")) delete next[k];
            return next;
          });
      }}
      className="settings deployment-form project-wizard"
      onSubmit={imageMode ? onImages : submit}
      autoComplete="off"
    >
      {step === 0 && !installed && children && (
        <label>
          Origen <span className="mandatory">*</span>
          <select
            required
            value={imageMode ? "docker" : "github"}
            onChange={(event) => setImageMode(event.target.value === "docker")}
          >
            <option value="github">GitHub</option>
            <option value="docker">Imágenes Docker</option>
          </select>
        </label>
      )}
      {imageMode ? (
        children
      ) : (
        <>
          <ol aria-label="Pasos del despliegue">
            {steps.map((title, i) => (
              <li key={title} aria-current={i === step ? "step" : undefined}>
                <StepIcon index={i} />
                <b>
                  {i + 1}. {title}
                </b>
                <small>
                  {
                    [
                      "Elige el origen de la aplicación.",
                      "Define su nombre y acceso.",
                      "Selecciona dónde guardar los datos.",
                      "Comprueba la versión y confirma.",
                    ][i]
                  }
                </small>
              </li>
            ))}
          </ol>
          <ErrorSummary
            errors={issues}
            labels={Object.fromEntries(
              Object.keys(issues).map((key) => [
                key,
                {
                  url: "Repositorio",
                  revision: "Rama o etiqueta",
                  name: "Nombre del proyecto",
                  folder: "Carpeta de datos",
                  expectedUuid: "Disco de datos",
                  confirmed: "Confirmación",
                }[key] ??
                  (key.startsWith("values.") ? "Variable " + key.slice(7) : "Variable adicional"),
              ]),
            )}
            onSelect={(key) => {
              setStep(fieldStep(key));
              requestAnimationFrame(() =>
                Array.from(form.current?.querySelectorAll<HTMLElement>("[data-field]") ?? [])
                  .find((element) => element.dataset.field === key)
                  ?.focus(),
              );
            }}
          />
          <h2>{steps[step]}</h2>
          <small>
            Los campos con <strong className="mandatory">*</strong> son obligatorios.
          </small>
          {installed && (
            <p>
              Actualizar {installed.name} · Versión actual {installed.commit.slice(0, 10)}. Confirma los
              valores de la nueva instalación. Los datos temporales se reemplazan.
            </p>
          )}
          {step === 0 && (
            <>
              <label>
                URL del repositorio <span className="mandatory">*</span>
                <input
                  {...field("url")}
                  readOnly={Boolean(installed)}
                  type="url"
                  required
                  placeholder="https://github.com/organizacion/proyecto"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setValues({});
                    setInspection(undefined);
                    setScope("");
                    setExtra([]);
                  }}
                />
                {message("url")}
              </label>
              <>
                <details>
                  <summary>Opciones avanzadas · rama o archivo Compose</summary>
                  <label>
                    Rama o versión
                    <input
                      {...field("revision")}
                      value={revision}
                      onChange={(e) => setRevision(e.target.value)}
                      placeholder="Rama predeterminada"
                    />
                    {message("revision")}
                  </label>
                  {!installed && (
                    <label>
                      Ruta Compose (opcional)
                      <input
                        {...field("file")}
                        value={composeFile}
                        placeholder="Detectar automáticamente"
                        onChange={(e) => setComposeFile(e.target.value)}
                      />
                      {message("file")}
                    </label>
                  )}
                </details>
              </>
              <small>
                Solo repositorios públicos de GitHub. Si es privado, el acceso de lectura aún no está
                disponible.
              </small>
            </>
          )}
          {step === 1 && inspection && (
            <>
              <label>
                Nombre de la aplicación <span className="mandatory">*</span>
                <input
                  required
                  pattern="[a-z](?:[a-z0-9]|-){1,30}[a-z0-9]"
                  {...field("name")}
                  readOnly={Boolean(installed)}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                {message("name")}
                {inspection.native && (
                  <small>Usaremos este nombre para sugerir el dominio y la carpeta de datos.</small>
                )}
              </label>
              {inspection.native && (
                <>
                  <section className="contract-summary">
                    <strong>Configuración automática disponible</strong>
                    <p>
                      El servidor ha identificado los servicios, las dependencias y las variables de la
                      aplicación.
                    </p>
                    <details>
                      <summary>Opciones avanzadas · detalles técnicos</summary>
                      <dl>
                        <dt>Archivo aprobado</dt>
                        <dd>{inspection.file}</dd>
                        <dt>Entrada</dt>
                        <dd>
                          {inspection.native.entries[Number(entry)]?.service ?? "Red interna"}{" "}
                          {inspection.native.entries[Number(entry)]?.target}
                        </dd>
                        <dt>Perfiles</dt>
                        <dd>{profiles.join(", ") || "Predeterminados"}</dd>
                        <dt>Preparación</dt>
                        <dd>{tasks.join(", ") || "Sin tareas previas"}</dd>
                        <dt>Origen web</dt>
                        <dd>{origins || "Gestionado por la aplicación"}</dd>
                      </dl>
                    </details>
                  </section>
                  {!inspection.native.plan.web && inspection.native.entries.length > 1 && (
                    <label>
                      ¿Qué servicio quieres publicar?
                      <select value={entry} onChange={(e) => setEntry(e.target.value)}>
                        <option value="-1">Solo red interna</option>
                        {inspection.native.entries.map((s, i) => (
                          <option key={s.service + s.target} value={i}>
                            {s.service} · {s.target}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <section className="project-fields">
                    {hasWeb && !installed && (
                      <>
                        <label className="confirmation">
                          <input
                            type="checkbox"
                            checked={domainEnabled}
                            onChange={(e) => setDomainEnabled(e.target.checked)}
                          />
                          Publicar mediante HTTPS privado
                        </label>
                        {domainEnabled && (
                          <label>
                            Dominio privado <span className="mandatory">*</span>
                            <input
                              {...field("hostname")}
                              placeholder={name + ".home.arpa"}
                              value={hostname}
                              onChange={(e) => setHostname(e.target.value)}
                            />
                            <small>
                              Usaremos {primaryHost} para el certificado y el origen web. Añade el
                              registro en el DNS del router.
                            </small>
                            {message("hostname")}
                          </label>
                        )}
                      </>
                    )}
                    {managedInputs.length > 0 && (
                      <div className="notice">
                        <b>
                          {installed
                            ? "Se conservan los datos de la instalación"
                            : "Lo prepara el servidor"}
                        </b>
                        <p>
                          {Array.from(new Set(managedInputs.map((v) => guide(v).label))).join(" · ")}
                          {hasWeb ? " · Puerto privado disponible" : ""}
                        </p>
                      </div>
                    )}
                  </section>
                </>
              )}
              {review?.blockers.length ? (
                <section className="notice" role="status">
                  <h3>Revisión necesaria</h3>
                  <p>
                    Este proyecto necesita ajustes antes de instalarse. Revisa los motivos antes de
                    continuar.
                  </p>
                  <details>
                    <summary>Ver motivos ({review.blockers.length})</summary>
                    {review.blockers.map((reason) => (
                      <div key={reason}>{reason}</div>
                    ))}
                  </details>
                </section>
              ) : null}
              {inspection.plan && !inspection.native && (
                <label>
                  Variables guardadas
                  <select {...field("scope")} value={scope} onChange={(e) => setScope(e.target.value)}>
                    <option value="">Completar aquí</option>
                    <option value="test">Borrador de pruebas de {name}</option>
                    <option value="development">Borrador de desarrollo de {name}</option>
                    <option value="production">Borrador de producción de {name}</option>
                  </select>
                  {message("scope")}
                  <small>
                    Los valores que escribas sustituyen a los del borrador solo en este despliegue.
                  </small>
                </label>
              )}
              {installed?.folder && (
                <p>
                  Completa las variables nuevas. Los campos guardados permanecen ocultos. Deja su valor
                  en blanco para conservarlo.
                </p>
              )}
              {inspection.native && primaryFields.length > 0 && <h3>Datos de la aplicación</h3>}
              {inspection.native && primaryFields.some((v) => v.input?.group) && (
                <p>
                  Completa correo y contraseña si quieres preparar la cuenta inicial. Deja ambos en
                  blanco para mantener la configuración existente.
                </p>
              )}
              {inspection.native && human.length === 0 && (
                <small>El contrato incluye todo lo necesario para configurar los servicios.</small>
              )}
              {inspection.native ? (
                <>
                  {primaryFields.map(renderField)}
                  {optionalFields.length > 0 && (
                    <details className="compose-options">
                      <summary>
                        Opciones avanzadas · {optionalFields.length} variables opcionales
                      </summary>
                      {optionalFields.map(renderField)}
                    </details>
                  )}
                </>
              ) : (
                review?.variables.map(renderField)
              )}
              {inspection.plan && !inspection.native && review && (
                <>
                  {extra.map((x, i) => (
                    <fieldset key={x.service + ":" + i}>
                      <legend>Variable adicional {i + 1}</legend>
                      <label>
                        Servicio <span className="mandatory">*</span>
                        <select
                          required
                          {...field("extra." + i + ".service")}
                          value={x.service}
                          onChange={(e) =>
                            setExtra(
                              extra.map((a, j) => (j === i ? { ...a, service: e.target.value } : a)),
                            )
                          }
                        >
                          {review.services.map((s) => (
                            <option key={s.name}>{s.name}</option>
                          ))}
                        </select>
                        {message("extra." + i + ".service")}
                      </label>
                      <label>
                        Nombre <span className="mandatory">*</span>
                        <input
                          required
                          pattern="[A-Z_][A-Z0-9_]{0,95}"
                          {...field("extra." + i + ".name")}
                          value={x.name}
                          onChange={(e) => {
                            const key = e.target.value.toUpperCase();
                            setExtra(extra.map((a, j) => (j === i ? { ...a, name: key } : a)));
                            setValues((old) => {
                              const next = { ...old };
                              delete next[x.name];
                              return next;
                            });
                          }}
                        />
                        {message("extra." + i + ".name")}
                      </label>
                      <label>
                        Valor privado {!scope && <span className="mandatory">*</span>}
                        <input
                          autoComplete="new-password"
                          type="password"
                          required={!scope}
                          {...field("values." + x.name)}
                          value={values[x.name] ?? ""}
                          onChange={(e) => setValues({ ...values, [x.name]: e.target.value })}
                        />
                        {message("values." + x.name)}
                      </label>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setIssues({});
                          setExtra(extra.filter((_, j) => i !== j));
                          setValues((old) => {
                            const next = { ...old };
                            delete next[x.name];
                            return next;
                          });
                        }}
                      >
                        Quitar
                      </button>
                    </fieldset>
                  ))}
                  {extra.length < 12 && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        setExtra([...extra, { service: review.services[0]?.name ?? "", name: "" }])
                      }
                    >
                      Añadir variable
                    </button>
                  )}
                </>
              )}
              <details>
                <summary>Documentación y dependencias</summary>
                <p>
                  {inspection.reference} · {inspection.commit.slice(0, 10)}
                </p>
                {[...inspection.documentation, ...inspection.dockerfiles, ...inspection.examples].map(
                  (path) => (
                    <div key={path}>
                      <a
                        target="_blank"
                        rel="noreferrer"
                        href={
                          inspection.repository +
                          "/blob/" +
                          inspection.commit +
                          "/" +
                          path.split("/").map(encodeURIComponent).join("/")
                        }
                      >
                        {path}
                      </a>
                    </div>
                  ),
                )}
                {review?.details.map((d) => (
                  <p key={d.service}>
                    {d.service} {d.database ? " · PostgreSQL" : ""}{" "}
                    {d.healthcheck ? " · Con comprobación de salud" : ""}{" "}
                    {d.ports.length ? " · Puertos internos " + d.ports.join(", ") : ""}{" "}
                    {d.dependsOn.length ? " · Depende de " + d.dependsOn.join(", ") : ""}{" "}
                    {d.args.length ? " · Compilación " + d.args.join(", ") : ""}
                  </p>
                ))}
              </details>
            </>
          )}
          {step === 2 && (
            <>
              <h3>Almacenamiento de la aplicación</h3>
              {persistent ? (
                <article className="disk-choice">
                  <strong>{disk?.model || "Disco registrado"}</strong>
                  <span>{disk?.state ?? "Sin verificar"}</span>
                  {disk?.capacity !== undefined && (
                    <p>
                      Capacidad ·{" "}
                      {(disk.capacity / 1024 ** 3).toLocaleString("es", { maximumFractionDigits: 1 })}{" "}
                      GiB
                    </p>
                  )}
                  {disk?.free !== undefined && (
                    <p>
                      Disponible ·{" "}
                      {(disk.free / 1024 ** 3).toLocaleString("es", { maximumFractionDigits: 1 })} GiB
                    </p>
                  )}
                  <details>
                    <summary>Identificación del disco</summary>
                    <code>{disk?.uuid ?? "Sin conexión"}</code>
                  </details>
                </article>
              ) : (
                <p className="notice">
                  Sin datos persistentes. Se usará el disco interno para el código y las imágenes.
                </p>
              )}
              {message("expectedUuid")}
              {Boolean(persistent) && (
                <>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => void loadDisk()}
                  >
                    Actualizar discos
                  </button>
                  {disk?.state === "operativo" ? (
                    <>
                      <label>
                        Carpeta de este proyecto <span className="mandatory">*</span>
                        <input
                          pattern="[a-z](?:[a-z0-9]|-){1,30}[a-z0-9]"
                          required
                          {...field("folder")}
                          readOnly={Boolean(installed?.folder)}
                          value={folder}
                          onChange={(e) => setFolder(e.target.value)}
                        />
                        {message("folder")}
                      </label>
                      <p>
                        Destino · {disk.path}/deployments/{folder}/
                      </p>
                      <p>
                        Se guardarán aquí los datos de{" "}
                        {Array.from(new Set(review?.volumes.map((v) => v.service))).join(", ")}.
                      </p>
                    </>
                  ) : (
                    <p role="alert">
                      Almacenamiento no disponible. El despliegue no se ha iniciado para proteger sus
                      datos.
                    </p>
                  )}
                  <details>
                    <summary>Opciones avanzadas · volúmenes</summary>
                    {review?.volumes.map((v) => (
                      <p key={v.service + v.target}>
                        {v.service} · {v.source || "Anónimo"} → {v.target}
                      </p>
                    ))}
                  </details>
                </>
              )}
            </>
          )}
          {step === 3 && inspection && (
            <>
              <div className="deploy-cards">
                <article>
                  <h3>Aplicación y versión</h3>
                  <strong>{name}</strong>
                  <p>
                    {inspection.reference} · {inspection.commit.slice(0, 12)}
                  </p>
                </article>
                <article>
                  <h3>Repositorio</h3>
                  <p>{inspection.repository}</p>
                  <details>
                    <summary>Opciones avanzadas · archivo Compose</summary>
                    <small>{inspection.file}</small>
                  </details>
                </article>
                <article>
                  <h3>Acceso privado</h3>
                  {primaryHost
                    ? "https://" + primaryHost
                    : installed
                      ? "Se conservará la publicación actual"
                      : "Red interna"}
                </article>
                <article>
                  <h3>Almacenamiento</h3>
                  {persistent ? (
                    <>
                      <p>
                        {disk?.model} · {folder}
                      </p>
                      <details>
                        <summary>Datos que se conservarán</summary>
                        {review?.volumes.map((v) => (
                          <p key={v.service + v.target}>
                            {v.service} · {v.source} → {v.target}
                          </p>
                        ))}
                      </details>
                    </>
                  ) : (
                    "Sin volúmenes persistentes"
                  )}
                </article>
                <article>
                  <h3>Servicios detectados</h3>
                  <details>
                    <summary>{review?.services.length} servicios · Ver imágenes</summary>
                    {review?.services.map((s) => (
                      <p key={s.name}>
                        {s.name} · {s.image || "Compilación local"}
                      </p>
                    ))}
                  </details>
                </article>
                <article>
                  <h3>Comprobaciones previas</h3>
                  <p>Revisión y campos validados. Se comprobará la disponibilidad al arrancar.</p>
                </article>
                <article>
                  <h3>Configuración automática</h3>
                  <p>
                    {installed
                      ? "Se conservan los valores existentes salvo los cambios indicados."
                      : "Los valores privados se guardan en el servidor."}
                  </p>
                  <details>
                    <summary>Preparación de servicios</summary>
                    {tasks.join(", ") || "Sin tareas previas"} ·{" "}
                    {profiles.join(", ") || "Perfil predeterminado"}
                  </details>
                </article>
              </div>
              {review?.blockers.map((b) => (
                <p key={b} role="alert">
                  {b}
                </p>
              ))}
              {inspection.plan && (
                <label className="confirmation">
                  <input
                    required
                    {...field("confirmed")}
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    type="checkbox"
                  />
                  Confirmo la revisión, las variables y el almacenamiento seleccionados.{" "}
                  <span className="mandatory">*</span>
                </label>
              )}
              {message("confirmed")}
            </>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="toolbar">
            {step > 0 && (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => {
                  setError("");
                  setConfirmed(false);
                  setIssues({});
                  setStep(step - 1);
                }}
              >
                Atrás
              </button>
            )}
            {(step !== 3 || inspection?.plan) && (
              <button type="submit" className="primary" disabled={busy}>
                {busy
                  ? "Procesando…"
                  : step === 0
                    ? "Analizar proyecto"
                    : step === 3
                      ? installed
                        ? "Actualizar"
                        : "Desplegar"
                      : "Continuar"}
              </button>
            )}
          </div>
        </>
      )}
    </form>
  );
}
