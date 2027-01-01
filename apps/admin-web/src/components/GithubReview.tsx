import { CircleCheck, FolderGit2, HardDrive, RefreshCw, Rocket, TriangleAlert } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { useLiveOperation } from "../hooks/useLiveOperation";
import { ApiError, api } from "../services/api";
import { DeployVariables } from "./DeployVariables";
import {
  classifyVariables,
  type DeployVariable,
  isAutomatic,
  looksLikeExample,
  repositoryLabel,
  type ServerEnv,
  suggestName,
} from "./deploy-variables";
import { guide } from "./field-guide";
import { ErrorSummary } from "./form-errors";
import { OperationProgress } from "./OperationProgress";
import {
  configurationErrors,
  type FieldErrors,
  groupErrors,
  hostnameError,
  repositoryErrors,
  storageErrors,
} from "./wizardValidation";
import "../styles/wizard-fields.css";

type Disk = {
  state: string;
  path?: string;
  uuid?: string;
  free?: number;
  model?: string;
  capacity?: number;
};
type Entry = { service: string; target: number };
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
    entries: Entry[];
    tasks: string[];
    /** Optional in newer servers. */
    networks?: string[];
    plan: { profiles: string[]; web?: Entry; origins?: string };
  };
  plan?: string;
  /** Optional one-screen summary from newer servers. Older servers omit it. */
  selection?: { ambiguous?: boolean };
  summary?: {
    project?: { ambiguousFile?: boolean };
    variables?: { items?: { key: string; category?: string }[] };
  };
  review: {
    services: { name: string; image: string | null; build: boolean }[];
    variables: DeployVariable[];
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
type Busy = "" | "analyze" | "validate" | "deploy" | "disk";

const labels: Record<string, string> = {
  url: "Repositorio",
  revision: "Rama o revisión",
  file: "Archivo Compose",
  name: "Nombre del proyecto",
  hostname: "Dominio privado",
  entry: "Servicio publicado",
  folder: "Carpeta de datos",
  expectedUuid: "Almacenamiento",
};
const gib = (bytes: number) =>
  (bytes / 1024 ** 3).toLocaleString("es", { maximumFractionDigits: 1 }) + " GiB";

function defaultEntry(native: Inspection["native"]) {
  if (!native) return "-1";
  const web = native.plan.web;
  const index = native.entries.findIndex((e) => e.service === web?.service && e.target === web?.target);
  if (index !== -1) return String(index);
  if (native.entries.length === 1) return "0";
  // Several candidates and no declaration: the administrator must choose.
  return native.entries.length > 1 ? "" : "-1";
}

/**
 * Single deployment screen: paste a GitHub URL, analyse, complete the variables that cannot be
 * resolved automatically and deploy. Technical choices stay inside «Configuración avanzada».
 */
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
  const [composeFile, setComposeFile] = useState(installed?.file ?? "");
  const [inspection, setInspection] = useState<Inspection>();
  const [name, setName] = useState(installed?.name ?? "");
  const [hostname, setHostname] = useState<string>();
  const [publish, setPublish] = useState(true);
  const [entry, setEntry] = useState("-1");
  const [folder, setFolder] = useState<string>();
  const [values, setValues] = useState<Record<string, string>>({});
  const [stored, setStored] = useState<string[]>([]);
  const [disk, setDisk] = useState<Disk>();
  const [diskFailed, setDiskFailed] = useState(false);
  const [issues, setIssues] = useState<FieldErrors>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Busy>("");
  const [confirming, setConfirming] = useState(false);
  const prefix = useId();
  const form = useRef<HTMLFormElement>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);
  const live = useLiveOperation(["deployment"], busy === "deploy");
  const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };

  const review = inspection?.review;
  const native = inspection?.native;
  const entries = native?.entries ?? [];
  const ambiguous = Boolean(native && !native.plan.web && entries.length > 1);
  const web = entries[Number(entry)];
  const hasWeb = entry !== "" && Boolean(web);
  const suggestedHost = name ? name + ".home.arpa" : "";
  const primaryHost =
    hasWeb && !installed && publish ? (hostname ?? suggestedHost).trim().toLowerCase() : "";
  const origins = native?.plan.origins;
  const persistent = Boolean(review?.volumes.length || (installed?.folder && !installed.internal));
  const dataFolder = installed?.folder || folder || name;
  const variables = (review?.variables ?? []).map((v) =>
    stored.includes(v.name) ? { ...v, configured: true } : v,
  );
  const serverManaged = new Set(
    (inspection?.summary?.variables?.items ?? [])
      .filter((item) => item.category === "automatic" && item.key !== origins)
      .map((item) => item.key),
  );
  const managed = (v: DeployVariable) =>
    isAutomatic(v) || serverManaged.has(v.name) || Boolean(v.name === origins && primaryHost);
  const groups = classifyVariables(variables, { managed, stored, updating: Boolean(installed) });
  const variableLabel = (key: string) => {
    const variable = variables.find((item) => item.name === key);
    return variable && native ? guide(variable).label : "Variable " + key;
  };
  const ready = Boolean(inspection?.plan && review && !review.blockers.length);
  const diskReady = disk?.state === "operativo" && Boolean(disk.uuid);

  function field(key: string) {
    return {
      "data-field": key,
      "aria-invalid": issues[key] ? true : undefined,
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
  function focusField(key: string) {
    const target = Array.from(form.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []).find(
      (element) => element.dataset.field === key,
    );
    if (!target) return;
    target.closest("details")?.setAttribute("open", "");
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }
  function fail(fields: FieldErrors) {
    const first = Object.keys(fields)[0];
    if (!first) return;
    setConfirming(false);
    setIssues(fields);
    setError("");
    requestAnimationFrame(() => focusField(first));
  }
  function handleError(reason: unknown, defaultField?: string) {
    const text = reason instanceof Error ? reason.message : "No se pudo completar la comprobación.";
    const key = (reason instanceof ApiError ? reason.field : undefined) ?? defaultField;
    setConfirming(false);
    if (!key || !(key in labels || key.startsWith("values."))) {
      setError(text);
      return;
    }
    if (key === "expectedUuid") setDisk(undefined);
    fail({ [key]: text });
  }
  async function loadDisk() {
    setBusy("disk");
    setDiskFailed(false);
    try {
      const external = await api<Disk>("/storage");
      setDisk(external);
      if (external.state !== "operativo" || !external.uuid)
        setIssues({
          expectedUuid:
            "El almacenamiento externo no está disponible. Conecta o monta la unidad y vuelve a comprobarla.",
        });
    } catch {
      setDisk(undefined);
      setDiskFailed(true);
      setIssues({
        expectedUuid:
          "No se pudo consultar el almacenamiento. Comprueba el montaje y vuelve a intentarlo.",
      });
    } finally {
      setBusy("");
    }
  }

  async function analyze() {
    if (busy) return;
    const errors = repositoryErrors(url, revision);
    if (Object.keys(errors).length) return fail(errors);
    setBusy("analyze");
    setError("");
    setIssues({});
    setConfirming(false);
    let next: Inspection;
    try {
      let keys: string[] = [];
      if (installed?.folder) {
        const known = await api<{ keys: string[]; revision: string }>(
          "/deployments/" + installed.name + "/variables",
        );
        if (known.revision !== installed.commit)
          throw Error("La versión instalada cambió. Vuelve a abrir la actualización.");
        keys = known.keys;
      }
      next = await api<Inspection>("/repositories/inspect", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url: url.trim(),
          revision: revision.trim() || undefined,
          file: composeFile.trim() || undefined,
          // Keys only, never values: the server then lists just the new mandatory variables.
          configured: installed ? keys : undefined,
        }),
      });
      if (installed && next.commit === installed.commit)
        throw Error("La revisión propuesta ya está instalada.");
      if (installed && next.file !== installed.file)
        throw Error("La nueva revisión requiere otro archivo Compose.");
      if (
        installed &&
        (next.repository !== installed.repository || (!next.native && next.review?.volumes.length))
      )
        throw Error("La actualización requiere el mismo repositorio y datos temporales.");
      if (
        inspection?.commit !== next.commit ||
        inspection?.repository !== next.repository ||
        inspection?.file !== next.file
      )
        setValues({});
      setStored(keys);
      setInspection(next);
      setEntry(defaultEntry(next.native));
      setHostname(undefined);
      setPublish(true);
      setDisk(undefined);
      setDiskFailed(false);
      if (!installed && (!name || inspection?.repository !== next.repository)) {
        setName(suggestName(next.repository));
        setFolder(undefined);
      }
    } catch (reason) {
      setBusy("");
      handleError(
        reason,
        revision && /rama|commit|revisión/i.test(reason instanceof Error ? reason.message : "")
          ? "revision"
          : composeFile && /compose|archivo/i.test(reason instanceof Error ? reason.message : "")
            ? "file"
            : "url",
      );
      return;
    }
    setBusy("");
    if (next.review?.volumes.length || (installed?.folder && !installed.internal)) await loadDisk();
  }

  function payload() {
    const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ""));
    return {
      name,
      hostname: primaryHost || undefined,
      replaceCommit: installed?.commit,
      extra: [],
      values: filled,
      plan: inspection?.plan,
      compose: native
        ? {
            profiles: native.plan.profiles,
            tasks: native.tasks,
            web: hasWeb ? (web ?? null) : null,
            origins: origins || undefined,
          }
        : undefined,
      folder: persistent ? dataFolder : undefined,
      expectedUuid: persistent ? disk?.uuid : undefined,
    };
  }

  function localErrors(): FieldErrors {
    const errors: FieldErrors = {
      ...configurationErrors({
        name,
        variables: [...groups.required, ...groups.optional.filter((v) => Object.hasOwn(values, v.name))]
          .filter((v) => !v.input?.group)
          .map((v) => ({ name: v.name, required: v.required && !v.configured })),
        scope: "",
        extra: [],
        values,
      }),
    };
    if (ambiguous && entry === "")
      errors.entry = "Elige qué servicio quieres publicar o selecciona «Solo red interna».";
    if (primaryHost) {
      const problem = hostnameError(primaryHost);
      if (problem) errors.hostname = problem;
    }
    if (!installed) Object.assign(errors, groupErrors(groups.required, values));
    for (const v of variables)
      if (v.secret && values[v.name] && looksLikeExample(values[v.name] ?? ""))
        errors["values." + v.name] ??=
          "Este valor parece de un archivo de ejemplo. Escribe un valor propio o pulsa Generar.";
    if (persistent) {
      const storage = storageErrors(dataFolder, disk?.uuid ?? "", disk?.state);
      if (storage.folder) errors.folder = storage.folder;
      if (storage.expectedUuid)
        errors.expectedUuid =
          "El almacenamiento externo no está disponible. Conecta o monta la unidad y vuelve a comprobarla.";
    }
    return errors;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!inspection) return analyze();
    setError("");
    setIssues({});
    if (!ready)
      return fail({
        file: "Elige un archivo Compose compatible en Configuración avanzada y vuelve a analizar.",
      });
    if (!confirming) {
      const errors = localErrors();
      if (Object.keys(errors).length) return fail(errors);
      setBusy("validate");
      try {
        await api("/repositories/validate", {
          method: "POST",
          headers,
          body: JSON.stringify({ ...payload(), step: 2 }),
        });
        setConfirming(true);
        requestAnimationFrame(() => {
          confirmation.current?.focus();
          confirmation.current?.scrollIntoView({ block: "center" });
        });
      } catch (reason) {
        handleError(reason);
      } finally {
        setBusy("");
      }
      return;
    }
    setBusy("deploy");
    try {
      await api("/repositories/deploy", {
        method: "POST",
        headers,
        body: JSON.stringify({ ...payload(), confirmed: true }),
      });
      setValues({});
      onDeploy();
    } catch (reason) {
      handleError(reason);
    } finally {
      setBusy("");
    }
  }

  const sourceFields = (
    <fieldset className="advanced-group">
      <legend>Archivo Compose y revisión</legend>
      <label>
        Rama o revisión
        <input
          {...field("revision")}
          value={revision}
          autoComplete="off"
          spellCheck={false}
          placeholder="Rama predeterminada"
          onChange={(e) => setRevision(e.target.value)}
        />
        {message("revision")}
      </label>
      <label>
        Archivo Compose
        <input
          {...field("file")}
          value={composeFile}
          readOnly={Boolean(installed)}
          list={prefix + "files"}
          autoComplete="off"
          spellCheck={false}
          placeholder={inspection?.file ?? "Detectar automáticamente"}
          onChange={(e) => setComposeFile(e.target.value)}
        />
        <datalist id={prefix + "files"}>
          {inspection?.files.map((file) => (
            <option key={file} value={file} />
          ))}
        </datalist>
        {message("file")}
      </label>
      {inspection && (
        <button
          type="button"
          className="secondary"
          disabled={Boolean(busy)}
          onClick={() => void analyze()}
        >
          <RefreshCw size={16} aria-hidden /> Volver a analizar
        </button>
      )}
    </fieldset>
  );

  return (
    <form
      ref={form}
      noValidate={!imageMode}
      onChangeCapture={(e) => {
        if (imageMode) return;
        const key = (e.target as HTMLElement).dataset.field;
        setError("");
        setConfirming(false);
        if (key)
          setIssues((old) => {
            if (!(key in old)) return old;
            const next = { ...old };
            delete next[key];
            return next;
          });
      }}
      className="settings deployment-form project-wizard deploy-screen"
      onSubmit={imageMode ? onImages : submit}
      autoComplete="off"
    >
      <header className="deploy-title">
        <h2>{installed ? "Actualizar " + installed.name : "Nuevo despliegue"}</h2>
        {!imageMode && (
          <small>
            {installed
              ? "Analiza la nueva revisión. Las variables y los datos guardados se conservan."
              : "Pega la URL de GitHub, pulsa Analizar, completa las variables y despliega."}
          </small>
        )}
      </header>
      {!installed && !inspection && children && (
        <label>
          Origen
          <select
            value={imageMode ? "docker" : "github"}
            onChange={(event) => setImageMode(event.target.value === "docker")}
          >
            <option value="github">Repositorio de GitHub</option>
            <option value="docker">Imágenes Docker</option>
          </select>
        </label>
      )}
      {imageMode ? (
        children
      ) : (
        <>
          <ErrorSummary
            errors={issues}
            labels={Object.fromEntries(
              Object.keys(issues).map((key) => [
                key,
                labels[key] ?? (key.startsWith("values.") ? variableLabel(key.slice(7)) : key),
              ]),
            )}
            onSelect={focusField}
          />
          <div className="deploy-source">
            <label htmlFor={prefix + "url"}>
              URL del repositorio de GitHub <span className="mandatory">*</span>
            </label>
            <div className="deploy-url">
              <input
                {...field("url")}
                id={prefix + "url"}
                readOnly={Boolean(installed)}
                type="url"
                inputMode="url"
                required
                spellCheck={false}
                placeholder="https://github.com/organizacion/proyecto"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setValues({});
                  setInspection(undefined);
                }}
              />
              <button
                type="button"
                className={inspection ? "secondary" : "primary"}
                disabled={Boolean(busy)}
                onClick={() => void analyze()}
              >
                {busy === "analyze" ? "Analizando…" : inspection ? "Volver a analizar" : "Analizar"}
              </button>
            </div>
            {message("url")}
            {!inspection && (
              <small>
                Repositorios públicos de GitHub. Puedes pegar la URL de una rama (…/tree/develop).
              </small>
            )}
          </div>
          {busy === "analyze" && (
            <OperationProgress
              compact
              icon={FolderGit2}
              title="Analizando el repositorio"
              state="running"
              detail="Se leen el archivo Compose y las variables declaradas. No se ejecuta código del repositorio."
            />
          )}
          {!inspection && (
            <details className="deploy-details deploy-advanced">
              <summary>Configuración avanzada</summary>
              {sourceFields}
            </details>
          )}
          {inspection && (
            <>
              <div className="deploy-repo">
                <FolderGit2 size={20} aria-hidden />
                <div>
                  <strong>{repositoryLabel(inspection.repository)}</strong>
                  <small>
                    {inspection.reference} · {inspection.file ?? "Sin archivo Compose"} ·{" "}
                    {inspection.commit.slice(0, 7)}
                  </small>
                </div>
                <span className={"status " + (ready ? "healthy" : "warn")}>
                  <span />
                  {ready ? "Analizado" : "Revisión necesaria"}
                </span>
              </div>
              <div className="deploy-row">
                <label>
                  Nombre del proyecto <span className="mandatory">*</span>
                  <input
                    {...field("name")}
                    required
                    readOnly={Boolean(installed)}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={32}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  {message("name")}
                </label>
                {installed ? (
                  <div className="deploy-readonly">
                    <span>Dominio privado</span>
                    <output>Se conserva la publicación actual</output>
                  </div>
                ) : hasWeb && publish ? (
                  <label>
                    Dominio privado <span className="mandatory">*</span>
                    <input
                      {...field("hostname")}
                      autoComplete="off"
                      spellCheck={false}
                      inputMode="url"
                      value={hostname ?? suggestedHost}
                      onChange={(e) => setHostname(e.target.value)}
                    />
                    {message("hostname")}
                    {!issues.hostname && (
                      <small>Crea el registro DNS en el router si aún no existe.</small>
                    )}
                  </label>
                ) : (
                  <div className="deploy-readonly">
                    <span>Dominio privado</span>
                    <output>
                      {entries.length
                        ? "Sin publicar · Solo red interna"
                        : "Sin servicio web publicable"}
                    </output>
                  </div>
                )}
              </div>
              {ambiguous && (
                <label>
                  Servicio que quieres publicar <span className="mandatory">*</span>
                  <select {...field("entry")} value={entry} onChange={(e) => setEntry(e.target.value)}>
                    <option value="" disabled>
                      Elige un servicio
                    </option>
                    <option value="-1">Solo red interna</option>
                    {entries.map((s, i) => (
                      <option key={s.service + s.target} value={i}>
                        {s.service} · puerto {s.target}
                      </option>
                    ))}
                  </select>
                  {message("entry")}
                  <small>
                    El proyecto declara varios servicios web y no indica cuál es el principal.
                  </small>
                </label>
              )}
              <article className={"deploy-storage" + (persistent && !diskReady ? " unavailable" : "")}>
                <HardDrive size={20} aria-hidden />
                <div>
                  {persistent ? (
                    <>
                      <strong>{disk?.model || "Almacenamiento externo"}</strong>
                      <small>Almacenamiento persistente asignado automáticamente</small>
                      <code>
                        {(disk?.path ?? "/mnt/private-storage") + "/deployments/" + dataFolder + "/"}
                      </code>
                      {diskReady && disk?.free !== undefined && <small>{gib(disk.free)} libres</small>}
                    </>
                  ) : (
                    <>
                      <strong>Disco interno</strong>
                      <small>
                        Sin datos persistentes. El código y las imágenes se guardan en el disco del
                        sistema.
                      </small>
                    </>
                  )}
                </div>
                {persistent ? (
                  <span
                    className={
                      "status " +
                      (busy === "disk" || (!disk && !diskFailed)
                        ? "info"
                        : diskReady
                          ? "healthy"
                          : "danger")
                    }
                  >
                    <span />
                    {busy === "disk" || (!disk && !diskFailed)
                      ? "Comprobando"
                      : diskReady
                        ? "Disponible"
                        : "No disponible"}
                  </span>
                ) : (
                  <span className="status">
                    <span />
                    No necesario
                  </span>
                )}
                {persistent && !diskReady && busy !== "disk" && (disk || diskFailed) && (
                  <button
                    type="button"
                    className="secondary"
                    {...field("expectedUuid")}
                    onClick={() => void loadDisk()}
                  >
                    <RefreshCw size={16} aria-hidden /> Volver a comprobar
                  </button>
                )}
              </article>
              {message("expectedUuid")}
              {!issues.expectedUuid && message("folder")}
              <hr />
              <DeployVariables
                variables={variables}
                required={groups.required}
                optional={groups.optional}
                automatic={groups.automatic}
                values={values}
                onChange={(next) => {
                  setValues(next);
                  setConfirming(false);
                }}
                attrs={field}
                message={message}
                updating={Boolean(installed)}
                native={Boolean(native)}
                origins={origins}
                parseOnServer={(text) =>
                  api<ServerEnv>("/repositories/env", {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ text, plan: inspection?.plan }),
                  })
                }
              />
              <details className="deploy-details deploy-advanced">
                <summary>Configuración avanzada</summary>
                <div className="advanced-grid">
                  {sourceFields}
                  <fieldset className="advanced-group">
                    <legend>Publicación y opciones especiales</legend>
                    {entries.length > 0 && !installed && (
                      <label className="confirmation">
                        <input
                          type="checkbox"
                          checked={publish}
                          onChange={(e) => setPublish(e.target.checked)}
                        />
                        Publicar mediante HTTPS privado
                      </label>
                    )}
                    {entries.length > 0 && !ambiguous && (
                      <label>
                        Servicio publicado
                        <select value={entry} onChange={(e) => setEntry(e.target.value)}>
                          <option value="-1">Solo red interna</option>
                          {entries.map((s, i) => (
                            <option key={s.service + s.target} value={i}>
                              {s.service} · puerto {s.target}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {persistent && (
                      <label>
                        Carpeta de datos
                        <input
                          {...field("folder")}
                          readOnly={Boolean(installed?.folder)}
                          autoComplete="off"
                          spellCheck={false}
                          maxLength={32}
                          value={dataFolder}
                          onChange={(e) => setFolder(e.target.value)}
                        />
                        {message("folder")}
                        <small>Usa una carpeta nueva para una instalación independiente.</small>
                      </label>
                    )}
                    {!entries.length && (
                      <p className="deploy-hint">La aplicación no publica servicios web.</p>
                    )}
                  </fieldset>
                  <dl className="advanced-facts">
                    <dt>Servicios</dt>
                    <dd>
                      {review?.services
                        .map(
                          (s) => s.name + (s.build ? " (compilación)" : s.image ? " · " + s.image : ""),
                        )
                        .join(", ") || "—"}
                    </dd>
                    <dt>Perfiles</dt>
                    <dd>{native?.plan.profiles.join(", ") || "Predeterminados"}</dd>
                    <dt>Tareas</dt>
                    <dd>{native?.tasks.join(", ") || "Sin tareas previas"}</dd>
                    <dt>Redes</dt>
                    <dd>{native?.networks?.join(", ") || "Red interna propia del proyecto"}</dd>
                    <dt>Puertos</dt>
                    <dd>
                      {[
                        ...entries.map((e) => e.service + ":" + e.target),
                        ...(review?.details.flatMap((d) => d.ports.map((p) => d.service + ":" + p)) ??
                          []),
                      ]
                        .filter((item, index, all) => all.indexOf(item) === index)
                        .join(", ") || "Sin puertos"}
                      . No se publican puertos en el anfitrión.
                    </dd>
                    <dt>Volúmenes</dt>
                    <dd>
                      {review?.volumes
                        .map((v) => v.service + " · " + (v.source || "anónimo") + " → " + v.target)
                        .join(", ") || "Sin volúmenes persistentes"}
                    </dd>
                    {persistent && disk?.uuid && (
                      <>
                        <dt>Identidad del disco</dt>
                        <dd>
                          <code>{disk.uuid}</code>
                        </dd>
                      </>
                    )}
                    <dt>Revisión</dt>
                    <dd>
                      <code>{inspection.commit}</code>
                    </dd>
                  </dl>
                  {[...inspection.documentation, ...inspection.dockerfiles, ...inspection.examples]
                    .length > 0 && (
                    <div className="advanced-links">
                      <strong>Documentación del proyecto</strong>
                      {[
                        ...inspection.documentation,
                        ...inspection.dockerfiles,
                        ...inspection.examples,
                      ].map((path) => (
                        <a
                          key={path}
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
                      ))}
                    </div>
                  )}
                </div>
              </details>
              {review?.blockers.length ? (
                <div className="deploy-notice warn" role="status">
                  <TriangleAlert size={18} aria-hidden />
                  <div>
                    <strong>El proyecto necesita ajustes antes de desplegarse</strong>
                    <ul>
                      {review.blockers.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : ready ? (
                <div className="deploy-notice ok">
                  <CircleCheck size={18} aria-hidden />
                  <div>
                    <span>Configuración del proyecto detectada correctamente.</span>
                    {(inspection.summary?.project?.ambiguousFile ?? inspection.selection?.ambiguous) && (
                      <p>
                        El repositorio tiene varios archivos Compose. Se usa {inspection.file}; puedes
                        cambiarlo en Configuración avanzada.
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="deploy-notice warn" role="status">
                  <TriangleAlert size={18} aria-hidden />
                  <div>
                    <strong>No se ha identificado un archivo Compose desplegable</strong>
                    <p>Elige el archivo en Configuración avanzada y vuelve a analizar.</p>
                    <button type="button" className="link-button" onClick={() => focusField("file")}>
                      Elegir archivo Compose
                    </button>
                  </div>
                </div>
              )}
              {confirming && (
                <section className="deploy-confirm" aria-labelledby={prefix + "confirm"}>
                  <h3 id={prefix + "confirm"} ref={confirmation} tabIndex={-1}>
                    {installed ? "Confirma la actualización" : "Confirma el despliegue"}
                  </h3>
                  <ul>
                    <li>
                      Se {installed ? "actualizará" : "instalará"} <b>{name}</b> desde{" "}
                      {repositoryLabel(inspection.repository)} ({inspection.reference} ·{" "}
                      {inspection.commit.slice(0, 7)}).
                    </li>
                    <li>
                      Servicios: {review?.services.map((s) => s.name).join(", ")}
                      {review?.services.some((s) => s.build) ? ". Se compilan en el servidor." : "."}
                    </li>
                    <li>
                      {primaryHost ? (
                        <>
                          Se publica en <b>https://{primaryHost}</b> (red privada, no en Internet).
                        </>
                      ) : installed ? (
                        "Se conserva la publicación actual."
                      ) : (
                        "No se publica ningún servicio: solo red interna."
                      )}
                    </li>
                    <li>
                      {persistent
                        ? "Datos persistentes en " +
                          (disk?.path ?? "/mnt/private-storage") +
                          "/deployments/" +
                          dataFolder +
                          "/."
                        : "Sin datos persistentes."}
                    </li>
                    <li>
                      Variables: {Object.values(values).filter(Boolean).length} indicadas,{" "}
                      {groups.automatic.length} gestionadas por el servidor
                      {installed ? " y las guardadas se conservan" : ""}. Los valores privados no se
                      muestran.
                    </li>
                    {native?.tasks.length ? (
                      <li>Tareas de preparación: {native.tasks.join(", ")}.</li>
                    ) : null}
                  </ul>
                </section>
              )}
              {busy === "deploy" && (
                <OperationProgress
                  compact
                  icon={Rocket}
                  title={(installed ? "Actualizando " : "Desplegando ") + name}
                  state="running"
                  done={live?.done}
                  total={live?.total}
                  unit="pasos"
                  detail={
                    live?.detail ?? "Se descarga la revisión verificada y se preparan los servicios."
                  }
                  startedAt={live?.startedAt}
                  updatedAt={live?.updatedAt}
                />
              )}
              {error && (
                <p role="alert" className="error">
                  {error}
                </p>
              )}
              <div className="deploy-actions">
                {confirming && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirming(false)}
                  >
                    Volver a editar
                  </button>
                )}
                <button
                  type="submit"
                  className="primary deploy-submit"
                  disabled={Boolean(busy) || !ready}
                  aria-busy={busy === "validate" || busy === "deploy" ? true : undefined}
                >
                  <Rocket size={18} aria-hidden />
                  {busy === "validate"
                    ? "Comprobando…"
                    : busy === "deploy"
                      ? installed
                        ? "Actualizando…"
                        : "Desplegando…"
                      : confirming
                        ? installed
                          ? "Confirmar y actualizar"
                          : "Confirmar y desplegar"
                        : installed
                          ? "Actualizar aplicación"
                          : "Desplegar aplicación"}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </form>
  );
}
