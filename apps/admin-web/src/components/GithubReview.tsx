import { type FormEvent, useState } from "react";
import { api } from "../services/api";

type Inspection = {
  repository: string;
  reference: string;
  commit: string;
  documentation: string[];
  dockerfiles: string[];
  examples: string[];
  files: string[];
  file: string | null;
  native?: { name: string; profiles: string[] };
  plan?: string;
  review: {
    services: { name: string; image: string | null; build: boolean }[];
    variables: { name: string; secret: boolean; required: boolean; fallback?: string; uses: string[] }[];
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
  installed?: { folder?:string; name: string; repository: string; reference: string; file: string; commit: string };
}) {
  const [imageMode, setImageMode] = useState(false);
  const [url, setUrl] = useState(installed?.repository ?? "");
  const [revision, setRevision] = useState(installed?.reference ?? "");
  const [step, setStep] = useState(0);
  const [disk, setDisk] = useState<{ state: string; path?: string; uuid?: string; free?: number }>();
  const [scope, setScope] = useState("");
  const [extra, setExtra] = useState<{ name: string; service: string }[]>([]);
  const [folder, setFolder] = useState("");
  const [name, setName] = useState(installed?.name ?? "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [inspection, setInspection] = useState<Inspection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
  const review = inspection?.review;
  const steps = ["Repositorio", "Configuración", "Almacenamiento", "Revisar y desplegar"];
  async function inspect(file?: string) {
    setBusy(true);
    setError("");
    try {
      const next = await api<Inspection>("/repositories/inspect", {
        method: "POST",
        headers,
        body: JSON.stringify({
          url,
          revision: file ? inspection?.commit : revision || undefined,
          file: file ?? installed?.file,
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
      if(installed?.folder && (!next.native||next.commit!==installed.commit))throw Error("La nueva revisión requiere aprobación.");
      if (installed && !next.native && next.commit === installed.commit)
        throw Error("La revisión propuesta ya está instalada.");
      if (installed && next.file !== installed.file)
        throw Error("La nueva revisión requiere otro archivo Compose.");
      if (installed && (next.repository !== installed.repository || (!next.native && next.review?.volumes.length)))
        throw Error("La actualización requiere el mismo repositorio y datos temporales.");
      setInspection(next);
      setDisk(undefined);
      if (next.review?.volumes.length)
        setDisk(await api<{ state: string; path?: string; uuid?: string; free?: number }>("/storage"));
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
      if (next.native) setName(next.native.name);
      if(installed?.folder)setFolder(installed.folder);
      setStep(1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo analizar el proyecto.");
    } finally {
      setBusy(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (step === 0) return inspect();
    if (
      step === 1 &&
      extra.some(
        (x) =>
          review?.variables.some((v) => v.name === x.name) ||
          extra.filter((row) => row.name === x.name).length > 1,
      )
    ) {
      setError("Hay nombres de variable repetidos.");
      return;
    }
    if (step < 3) {
      setError("");
      setStep(step + 1);
      return;
    }
    if (!inspection?.plan || !review || review.blockers.length) return;
    setBusy(true);
    setError("");
    try {
      await api("/repositories/deploy", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name,
          replaceCommit: installed?.commit,
          drafts: scope || undefined,
          extra,
          folder: review.volumes.length ? folder || name : undefined,
          expectedUuid: review.volumes.length ? disk?.uuid : undefined,
          values,
          plan: inspection.plan,
          confirmed: true,
        }),
      });
      setValues({});
      onDeploy();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Revisa el proyecto antes de continuar.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="settings deployment-form project-wizard"
      onSubmit={imageMode ? onImages : submit}
      autoComplete="off"
    >
      {step === 0 && !installed && children && (
        <label>
          Origen
          <select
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
                {i + 1} · {title}
              </li>
            ))}
          </ol>
          <h2>{steps[step]}</h2>
          {installed && (
            <p>
              Actualizar {installed.name} · Versión actual {installed.commit.slice(0, 10)}. Confirma los
              valores de la nueva instalación. Los datos temporales se reemplazan.
            </p>
          )}
          {step === 0 && (
            <>
              <label>
                URL del repositorio
                <input
                  readOnly={Boolean(installed || inspection?.native)}
                  type="url"
                  required
                  placeholder="https://github.com/julidiossa20/photos"
                  value={url}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setValues({});
                    setInspection(undefined);
                    setScope("");
                    setExtra([]);
                  }}
                />
              </label>
              <>
                <label>
                  Rama o commit
                  <input
                    value={revision}
                    onChange={(e) => setRevision(e.target.value)}
                    placeholder="Rama predeterminada"
                  />
                </label>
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
                Nombre del proyecto
                <input
                  required
                  pattern="[a-z](?:[a-z0-9]|-){1,30}[a-z0-9]"
                  readOnly={Boolean(installed)}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <p>{inspection.native ? "Docker Compose · Revisión aprobada" : "Solo red interna"}</p>
              {review?.services.length ? (
                <p>
                  {review.services.length} servicios · {review.volumes.length} montajes ·{" "}
                  {review.variables.length} variables
                </p>
              ) : null}
              {!installed && inspection.files.length > 1 && (
                <label>
                  Definición recomendada y alternativas
                  <select
                    disabled={busy}
                    value={inspection.file ?? ""}
                    onChange={(e) => void inspect(e.target.value)}
                  >
                    {inspection.files.map((file) => (
                      <option key={file}>{file}</option>
                    ))}
                  </select>
                </label>
              )}
              {!review && (
                <p role="alert">
                  No se encontró un archivo Compose compatible. Dockerfiles encontrados:{" "}
                  {inspection.dockerfiles.join(", ") || "ninguno"}.
                </p>
              )}
              {review?.blockers.length ? (
                <section className="notice" role="status">
                  <h3>Revisión necesaria</h3>
                  <p>
                    Este proyecto necesita ajustes antes de instalarse. Puedes consultar el
                    almacenamiento y revisar las causas.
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
                  <select value={scope} onChange={(e) => setScope(e.target.value)}>
                    <option value="">Completar aquí</option>
                    <option value="test">Borrador de pruebas de {name}</option>
                    <option value="development">Borrador de desarrollo de {name}</option>
                    <option value="production">Borrador de producción de {name}</option>
                  </select>
                  <small>
                    Los valores que escribas sustituyen a los del borrador solo en este despliegue.
                  </small>
                </label>
              )}
              {installed?.folder?<p>Se conservarán las variables y los datos. Compose volverá a crear los servicios de la revisión instalada.</p>:review?.variables.map((v) => {
                const bound =
                  Boolean(inspection.native) ||
                  Object.values(review.bindings).some((b) => Object.hasOwn(b, v.name));
                return (
                  <div className="runtime-field" key={v.name}>
                    <label htmlFor={"runtime-" + v.name}>
                      {v.name} {v.required ? "(obligatoria)" : "(opcional)"}
                      <small>
                        {v.uses.join(", ")} ·{" "}
                        {/POSTGRES|SQL|DATABASE|^PG/.test(v.name)
                          ? "Base de datos"
                          : v.secret
                            ? "Seguridad"
                            : /ORIGIN|URL|PORT|HOST|DNS/.test(v.name)
                              ? "Red"
                              : /VOLUME|STORAGE|FILE|MEDIA/.test(v.name)
                                ? "Almacenamiento"
                                : "Aplicación"}
                      </small>
                    </label>
                    {bound && inspection.plan ? (
                      <input
                        id={"runtime-" + v.name}
                        type={v.secret ? "password" : "text"}
                        required={v.required && !scope}
                        autoComplete="new-password"
                        placeholder={scope ? "Usar el valor guardado" : v.fallback}
                        value={values[v.name] ?? ""}
                        onChange={(e) => setValues({ ...values, [v.name]: e.target.value })}
                      />
                    ) : (
                      <output id={"runtime-" + v.name}>Detectada para revisión</output>
                    )}
                    {v.secret &&
                      bound &&
                      inspection.plan &&
                      /(?:SECRET|TOKEN|PASSWORD|KEY)$/.test(v.name) && (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() =>
                            setValues({
                              ...values,
                              [v.name]: Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
                                n.toString(16).padStart(2, "0"),
                              ).join(""),
                            })
                          }
                        >
                          Generar para una instalación nueva
                        </button>
                      )}
                  </div>
                );
              })}
              {inspection.plan && !inspection.native && review && (
                <>
                  {extra.map((x, i) => (
                    <fieldset key={x.service + ":" + i}>
                      <legend>Variable adicional {i + 1}</legend>
                      <label>
                        Servicio
                        <select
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
                      </label>
                      <label>
                        Nombre
                        <input
                          required
                          pattern="[A-Z_][A-Z0-9_]{0,95}"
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
                      </label>
                      <label>
                        Valor privado
                        <input
                          autoComplete="new-password"
                          type="password"
                          required={!scope}
                          value={values[x.name] ?? ""}
                          onChange={(e) => setValues({ ...values, [x.name]: e.target.value })}
                        />
                      </label>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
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
                <summary>Configuración avanzada</summary>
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
              <label>
                Ubicación de datos
                <select disabled>
                  <option>
                    {review?.volumes.length
                      ? "Almacenamiento externo · " + (disk?.path ?? "sin montar")
                      : "Temporal · sin persistencia"}
                  </option>
                </select>
              </label>
              {Boolean(review?.volumes.length) && (
                <>
                  {disk?.state === "operativo" ? (
                    <>
                      <label>
                        Carpeta de este proyecto
                        <input
                          pattern="[a-z](?:[a-z0-9]|-){1,30}[a-z0-9]"
                          readOnly={Boolean(installed?.folder)} value={folder || name}
                          onChange={(e) => setFolder(e.target.value)}
                        />
                      </label>
                      <p>
                        {disk.path}/deployments/{folder || name}/
                      </p>
                      {disk.free !== undefined && (
                        <p>{(disk.free / 1024 ** 3).toFixed(1)} GiB disponibles</p>
                      )}
                    </>
                  ) : (
                    <p role="alert">
                      Almacenamiento no disponible. El despliegue no se ha iniciado para proteger sus
                      datos.
                    </p>
                  )}
                  <details>
                    <summary>Configuración avanzada · Volúmenes</summary>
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
              <h3>{name}</h3>
              <p>{inspection.repository}</p>
              <p>
                {review?.variables.filter((v) => v.required).length ?? 0} variables obligatorias ·{" "}
                {scope ? "Borrador: " + scope : "Valores de esta sesión"}
              </p>
              {inspection.plan &&
                review?.volumes.map((v) => (
                  <p key={v.service + v.target}>
                    {v.service} · {(folder || name) + "/" + v.source} → {v.target}
                  </p>
                ))}
              <p>
                {inspection.file} · {inspection.commit.slice(0, 10)}
              </p>
              <p>
                {inspection.native
                  ? "Docker Compose · " + inspection.native.profiles.join(", ")
                  : "Red interna"}{" "}
                {review?.volumes.length
                  ? disk?.path + "/deployments/" + (folder || name) + "/"
                  : "Datos temporales."}
              </p>
              {review?.services.map((s) => (
                <p key={s.name}>
                  {s.name} · {s.image || "Compilación"}
                </p>
              ))}
              {review?.blockers.map((b) => (
                <p key={b} role="alert">
                  {b}
                </p>
              ))}
              {inspection.plan && (
                <label className="confirmation">
                  <input required type="checkbox" />
                  Confirmo la revisión, las variables y el almacenamiento seleccionados.
                </label>
              )}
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
                  setStep(step - 1);
                }}
              >
                Atrás
              </button>
            )}
            {(step !== 3 || inspection?.plan) && (
              <button
                type="submit"
                className="primary"
                disabled={
                  busy ||
                  (step === 1 && !review) ||
                  (step >= 2 &&
                    Boolean(review?.volumes.length) &&
                    disk?.state !== "operativo" &&
                    Boolean(inspection?.plan))
                }
              >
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