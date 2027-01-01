import { Download, HardDrive, LockKeyhole } from "lucide-react";
import { useState } from "react";
import { useLiveOperation } from "../hooks/useLiveOperation";
import { api } from "../services/api";
import { ErrorSummary, FieldMessage, useFieldErrors } from "./form-errors";
import { OperationProgress } from "./OperationProgress";

type VolumeReport = {
  uuid: string;
  folder: string;
  used: boolean;
  occupied: boolean;
  volumes: {
    key: string;
    uid: number;
    gid: number;
    entries: number;
    pg?: { major: string; active: boolean };
  }[];
  release?: {
    name: string;
    repository: string;
    digest: string;
    reference: string;
    commit: string;
    file: string;
    fields: number;
    domains: string[];
    created: string;
  };
};

export function RecoveryPanel({ csrf, sites }: { csrf: string; sites: string[] }) {
  const [report, setReport] = useState<VolumeReport>();
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [mode, setMode] = useState<"export" | "inspect" | "folder">(sites.length ? "export" : "inspect");
  const [uuid, setUuid] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const [file, setFile] = useState<File>();
  const [project, setProject] = useState("");
  const [password, setPassword] = useState("");
  const [approval, setApproval] = useState("");
  const [opened, setOpened] = useState(false);
  const live = useLiveOperation(["recovery"], pending && opened);
  const fields = useFieldErrors();
  function reset() {
    fields.report({});
    setApproval("");
    setNote("");
    setPassword("");
    setFile(undefined);
    setReport(undefined);
    setFolder("");
    setProject("");
  }
  async function discover() {
    setPending(true);
    try {
      const mounted = await api<{ uuid?: string; state: string; folders?: string[] }>("/storage");
      if (!mounted.uuid || !mounted.folders || mounted.state !== "operativo")
        throw Error("Comprueba el montaje y el UUID del disco registrado.");
      setUuid(mounted.uuid);
      setFolders(mounted.folders);
    } catch {
      setNote("No se pudo verificar el disco registrado o sus carpetas.");
    } finally {
      setPending(false);
    }
  }
  async function attach() {
    const source = report?.release;
    if (
      !source ||
      !file ||
      pending ||
      report.used ||
      report.occupied ||
      approval !== report.folder ||
      password.length < 16
    )
      return;
    if (
      !window.confirm(
        "Se iniciarán servicios con los datos existentes. Confirma que el servidor anterior está apagado y tienes una copia comprobada de PostgreSQL.",
      )
    )
      return;
    setPending(true);
    setNote("Verificando la revisión exacta y sus volúmenes…");
    const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
    try {
      const revision = await api<{ approved: string }>("/repositories/recover-source", {
        method: "POST",
        headers,
        body: JSON.stringify({
          repository: source.repository,
          commit: source.commit,
          file: source.file,
          digest: source.digest,
          uuid: report.uuid,
        }),
      });
      if (revision.approved !== source.commit) throw Error("La revisión no coincide.");
      await api("/deployments/recovery/attach", {
        method: "POST",
        headers,
        body: JSON.stringify({ approval, passphrase: password, bundle: JSON.parse(await file.text()) }),
      });
      setNote(
        "Solicitud registrada. Sigue el arranque en Despliegues y revisa las rutas HTTPS antes de abrir la aplicación.",
      );
      setReport(undefined);
      setApproval("");
    } catch (error) {
      setNote(
        error instanceof Error && !(error instanceof SyntaxError)
          ? error.message
          : "No se pudo verificar el archivo.",
      );
    } finally {
      setPending(false);
      setPassword("");
    }
  }
  async function submit() {
    if (pending) return;
    const problems: Record<string, string> = {};
    if (mode === "folder" && !folder)
      problems.folder = "Elige la carpeta persistente del despliegue que quieres identificar.";
    if (mode === "export" && !project)
      problems.project = "Elige la aplicación cuya configuración quieres guardar.";
    if (mode === "inspect" && !file)
      problems.bundle = "Elige el archivo .psconfig que exportaste desde el panel.";
    else if (mode === "inspect" && file && file.size > 14000)
      problems.bundle =
        "Ese archivo es demasiado grande para ser una configuración exportada. Elige el .psconfig correcto.";
    if (mode !== "folder" && password.length < 16)
      problems.passphrase = password
        ? "La frase debe tener al menos 16 caracteres. Usa la misma que al exportar."
        : "Escribe la frase de protección" +
          (mode === "export" ? " (16 caracteres o más)." : " usada al exportar.");
    if (!fields.report(problems)) return;
    setPending(true);
    setNote("");
    setReport(undefined);
    try {
      if (mode === "inspect" && (!file || file.size > 14000))
        throw Error("Selecciona el archivo cifrado de un proyecto.");
      const body =
        mode === "folder"
          ? { folder, uuid }
          : mode === "export"
            ? { name: project, passphrase: password }
            : { bundle: JSON.parse(await file!.text()), passphrase: password };
      const path = "/deployments/recovery/" + (mode === "export" ? "export" : "inspect");
      const result = await api<VolumeReport & { sealed?: unknown }>(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(body),
      });
      if (mode === "export") {
        if (!result.sealed) throw Error();
        const link = document.createElement("a");
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(result.sealed)], { type: "application/octet-stream" }),
        );
        link.href = url;
        link.download = project + "-private-server.psconfig";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        setNote("Guarda el archivo y la frase en lugares separados, fuera del equipo.");
      } else setReport(result);
    } catch (err) {
      setNote(
        err instanceof Error && err.message && !(err instanceof SyntaxError)
          ? err.message
          : "Revisa el archivo, la clave y la carpeta de datos.",
      );
    } finally {
      setPassword("");
      setPending(false);
    }
  }
  return (
    <section className="restore-inspect">
      <button
        type="button"
        className="secondary"
        disabled={pending}
        aria-expanded={opened}
        onClick={() => {
          reset();
          setOpened(!opened);
        }}
      >
        <HardDrive size={18} />
        {opened ? "Cerrar recuperación" : "Recuperar despliegue"}
      </button>
      {opened && (
        <article>
          <h2>Recuperar despliegue</h2>
          <p>
            Identifica el almacenamiento registrado y comprueba la configuración antes de iniciar
            servicios.
          </p>
          <div className="ps-buttons">
            {(["inspect", "folder", "export"] as const).map((key) => (
              <button
                type="button"
                key={key}
                className={mode === key ? "primary" : "secondary"}
                disabled={pending}
                onClick={() => {
                  reset();
                  setMode(key);
                  if (key === "folder") void discover();
                }}
              >
                {
                  {
                    inspect: "Importar archivo cifrado",
                    folder: "Identificar carpeta",
                    export: "Exportar configuración",
                  }[key]
                }
              </button>
            ))}
          </div>
          <form
            ref={fields.form}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <ErrorSummary
              errors={fields.errors}
              labels={{
                folder: "Carpeta persistente",
                project: "Despliegue",
                bundle: "Configuración cifrada",
                passphrase: "Frase de protección",
              }}
              onSelect={fields.focus}
            />
            {mode === "folder" ? (
              <>
                <p>
                  Disco registrado <code>{uuid || "Pendiente de verificar"}</code>
                </p>
                <label>
                  Carpeta persistente
                  <select
                    disabled={pending}
                    required
                    {...fields.field("folder")}
                    value={folder}
                    onChange={(e) => {
                      setFolder(e.target.value);
                      setReport(undefined);
                      fields.clear("folder");
                    }}
                  >
                    <option value="">Selecciona un despliegue</option>
                    {folders.map((f) => (
                      <option key={f}>{f}</option>
                    ))}
                  </select>
                  <FieldMessage name="folder" errors={fields.errors} />
                </label>
              </>
            ) : (
              <>
                {mode === "export" ? (
                  <label>
                    Despliegue
                    <select
                      disabled={pending}
                      value={project}
                      required
                      {...fields.field("project")}
                      onChange={(e) => {
                        setProject(e.target.value);
                        fields.clear("project");
                      }}
                    >
                      <option value="">Selecciona una aplicación</option>
                      {sites.map((site) => (
                        <option key={site}>{site}</option>
                      ))}
                    </select>
                    <FieldMessage name="project" errors={fields.errors} />
                  </label>
                ) : (
                  <label>
                    Configuración cifrada
                    <input
                      type="file"
                      key={mode}
                      accept=".psconfig"
                      disabled={pending}
                      required
                      {...fields.field("bundle")}
                      onChange={(event) => {
                        setReport(undefined);
                        setFile(event.target.files?.[0]);
                        fields.clear("bundle");
                      }}
                    />
                    <FieldMessage name="bundle" errors={fields.errors} />
                  </label>
                )}
                <label>
                  Frase de protección (16 caracteres o más)
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={password}
                    minLength={16}
                    maxLength={256}
                    required
                    disabled={pending}
                    {...fields.field("passphrase")}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      fields.clear("passphrase");
                    }}
                  />
                  <FieldMessage name="passphrase" errors={fields.errors} />
                </label>
                <p>
                  <LockKeyhole size={16} /> Incluye variables, identificadores, nombre del dominio y
                  revisión. Guarda los certificados y claves TLS por separado.
                </p>
              </>
            )}
            <button type="submit" className="primary" disabled={pending}>
              {mode === "export" ? (
                <>
                  <Download /> Guardar archivo cifrado
                </>
              ) : (
                "Verificar datos existentes"
              )}
            </button>
          </form>
          {pending && mode !== "folder" && (
            <OperationProgress
              compact
              icon={mode === "export" ? Download : HardDrive}
              title={
                mode === "export" ? "Cifrado de la configuración" : "Verificación de datos existentes"
              }
              state="running"
              detail={live?.detail ?? "Leyendo y comprobando sin modificar los datos."}
              startedAt={live?.startedAt}
              updatedAt={live?.updatedAt}
              staleAfterMs={Number.POSITIVE_INFINITY}
            />
          )}
          {note && <p role="status">{note}</p>}
          {report && (
            <div className="restore-report">
              <h3>
                {report.folder} · {report.uuid}
              </h3>
              {report.release ? (
                <p>
                  {report.release.repository} · {report.release.reference} ·{" "}
                  {report.release.commit.slice(0, 12)} · {report.release.fields} variables ·{" "}
                  {report.release.domains.join(", ")}
                </p>
              ) : (
                <p>
                  Faltan el repositorio firmado, la revisión y las credenciales para vincular esta
                  carpeta.
                </p>
              )}
              {report.volumes.map((v) => (
                <p key={v.key}>
                  <strong>{v.key}</strong> · {v.entries} entradas · UID {v.uid} / GID {v.gid}{" "}
                  {v.pg && (
                    <span>
                      {" "}
                      · PostgreSQL {v.pg.major} {v.pg.active ? " · Bloqueo de arranque detectado" : ""}
                    </span>
                  )}
                </p>
              ))}
              <p role="status">
                {report.used || report.occupied
                  ? "Carpeta ocupada. Mantén una sola instancia de PostgreSQL."
                  : "Inspección de solo lectura completada. Falta validar la revisión y el arranque."}
              </p>
              {report.release &&
                !report.used &&
                !report.occupied &&
                report.volumes.filter((v) => v.pg).length === 1 && (
                  <div>
                    <h4>Vincular los datos existentes</h4>
                    <p>
                      Para conservar la versión comprobada, se verifica el código por su identificador
                      completo. Revisa antes el disco y las carpetas. El acceso HTTPS se configura
                      después.
                    </p>
                    <label>
                      Vuelve a escribir la frase del archivo
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={password}
                        maxLength={256}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>
                    <label>
                      Confirma el nombre de la carpeta: {report.folder}
                      <input
                        value={approval}
                        autoComplete="off"
                        onChange={(event) => setApproval(event.target.value)}
                      />
                    </label>
                    <button
                      className="primary"
                      type="button"
                      disabled={pending || approval !== report.folder || password.length < 16}
                      onClick={() => void attach()}
                    >
                      Recuperar aplicación
                    </button>
                  </div>
                )}
            </div>
          )}
        </article>
      )}
    </section>
  );
}
