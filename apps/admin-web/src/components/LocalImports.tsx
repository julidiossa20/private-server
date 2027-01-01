import {
  Check,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Image,
  ScanSearch,
  Usb,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useLiveOperation } from "../hooks/useLiveOperation";
import { ApiError, api } from "../services/api";
import { DocumentImportProgress, useDocumentImport } from "./DocumentImport";
import { FieldMessage, useFieldErrors } from "./form-errors";
import { OperationProgress } from "./OperationProgress";

type ImportVolume = {
  uuid: string;
  device: string;
  label?: string;
  fs: string;
  model?: string;
  bus?: string;
  capacity: number;
  state: string;
  folder?: string;
  openFiles?: number | null;
};
type Inventory = { ready: boolean; busy: boolean; volumes: ImportVolume[] };
type Inspection = {
  total: number;
  free: number;
  folders: { name: string; files: number; media: number; bytes: number }[];
  media: { photos: number; videos: number; bytes: number };
  oversized: number;
  unsupported: number;
  skipped: number;
  complete: boolean;
  rejected?: Record<string, number>;
  archives?: number;
  large?: number;
};
type BrowseEntry = {
  name: string;
  kind: "folder" | "file";
  bytes?: number;
  supported?: boolean;
  note?: string;
};
type Listing = { path: string; entries: BrowseEntry[]; truncated: boolean };
type App = { name: string; status: string; applicationUrl?: string | null };

/**
 * Destinations share one shape: the application ingests the files with its own import process.
 * Photos is driven from its own interface; Documents is started and followed from here through
 * its local import contract, signed in with the account that owns the server inbox.
 */
type ImportTarget = {
  key: "photos" | "documents";
  name: string;
  accepts: string;
  match: RegExp;
  importPath: string;
  pendingPath: string;
};
const importTargets: [ImportTarget, ...ImportTarget[]] = [
  {
    key: "photos",
    name: "Photos",
    accepts: "Fotos JPG y PNG y vídeos MP4 de hasta 2 GiB.",
    match: /photo/i,
    importPath: "/library/manage",
    pendingPath: "/library/organize",
  },
  {
    key: "documents",
    name: "Documents",
    accepts:
      "PDF, JPG, PNG, DOCX, XLSX, PPTX, ODT, ODS, ODP, TXT y CSV, y archivos ZIP del primer nivel del disco. TXT y CSV, hasta 8 MiB.",
    match: /document|photo/i,
    importPath: "/documents/",
    pendingPath: "/documents/organize",
  },
];

const steps = [
  "Conectar",
  "Seleccionar contenido",
  "Destino",
  "Importar",
  "Procesar",
  "Pendientes de organizar",
];
const selectionLimit = 200;

const stateHelp: Record<string, string> = {
  disponible: "Listo para montar en modo de solo lectura.",
  montado: "Montado en solo lectura. Desmóntalo antes de desconectarlo.",
  sistema: "Disco del sistema. Nunca se ofrece para importar.",
  almacenamiento: "Almacenamiento principal de Private Server.",
  "en uso": "Ya está montado por otro servicio.",
  "no compatible": "Formato no compatible. Usa ext4, exFAT, FAT32 o NTFS.",
  "sin verificar": "No se pudo identificar el disco del sistema. Se bloquea por seguridad.",
};

function size(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const power = Math.min(units.length - 1, Math.floor(Math.log10(bytes) / 3));
  return (bytes / 1000 ** power).toLocaleString("es", { maximumFractionDigits: 1 }) + " " + units[power];
}

function failure(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback;
}

function Analysis({ result, target }: { result: Inspection; target: ImportTarget }) {
  const used = result.total - result.free;
  const rejected = Object.entries(result.rejected ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <div className="import-analysis">
      <div className="import-space">
        <span>
          Disco: {size(used)} usados de {size(result.total)} · {size(result.free)} libres
        </span>
        <progress value={used} max={result.total || 1} aria-label="Ocupación del disco" />
      </div>
      <dl>
        {target.key === "documents" ? (
          <>
            <div>
              <dt>Documentos compatibles</dt>
              <dd>{result.media.photos.toLocaleString("es")}</dd>
            </div>
            {(result.archives ?? 0) > 0 && (
              <div>
                <dt>Archivos ZIP</dt>
                <dd>{(result.archives ?? 0).toLocaleString("es")}</dd>
              </div>
            )}
          </>
        ) : (
          <>
            <div>
              <dt>Fotos compatibles</dt>
              <dd>{result.media.photos.toLocaleString("es")}</dd>
            </div>
            <div>
              <dt>Vídeos compatibles</dt>
              <dd>{result.media.videos.toLocaleString("es")}</dd>
            </div>
          </>
        )}
        <div>
          <dt>Tamaño a importar</dt>
          <dd>{size(result.media.bytes)}</dd>
        </div>
        <div>
          <dt>Se rechazarán</dt>
          <dd>{(result.unsupported + result.oversized).toLocaleString("es")}</dd>
        </div>
      </dl>
      {(result.oversized > 0 ||
        result.skipped > 0 ||
        !result.complete ||
        rejected.length > 0 ||
        (result.archives ?? 0) > 0 ||
        (result.large ?? 0) > 0) && (
        <ul className="import-notes">
          {rejected.length > 0 && (
            <li>
              Formatos que {target.name} no admite:{" "}
              {rejected
                .slice(0, 12)
                .map(
                  ([ext, count]) => (ext || "sin extensión") + " (" + count.toLocaleString("es") + ")",
                )
                .join(", ")}
              {rejected.length > 12 ? "…" : ""}. Se quedan en el disco sin cambios.
            </li>
          )}
          {result.oversized > 0 && (
            <li>
              {target.key === "documents"
                ? (result.oversized === 1
                    ? "1 archivo TXT o CSV supera"
                    : result.oversized + " archivos TXT o CSV superan") +
                  " 8 MiB, el límite de Documents para texto."
                : (result.oversized === 1
                    ? "1 archivo supera"
                    : result.oversized + " archivos superan") +
                  " 2 GiB, el límite por archivo de " +
                  target.name +
                  "."}{" "}
              Se quedan en el disco sin cambios.
            </li>
          )}
          {(result.archives ?? 0) > 0 && (
            <li>
              {target.name} abrirá{" "}
              {result.archives === 1 ? "el archivo ZIP" : result.archives + " archivos ZIP"} y contará su
              contenido al importar; el tamaño mostrado es el del ZIP comprimido.
            </li>
          )}
          {(result.large ?? 0) > 0 && (
            <li>
              {result.large === 1 ? "1 archivo supera" : result.large + " archivos superan"} 256 MiB, el
              límite de {target.name} por omisión. Si no lo has ampliado con DOCUMENT_MAX_BYTES,{" "}
              {target.name} los rechazará y aparecerán en el registro de rechazados.
            </li>
          )}
          {result.skipped > 0 && (
            <li>{result.skipped} carpetas o archivos no se pudieron leer o están en otro disco.</li>
          )}
          {!result.complete && (
            <li>La selección es muy grande: el análisis se detuvo antes de recorrerla entera.</li>
          )}
        </ul>
      )}
      {result.folders.length > 0 && (
        <div className="resource-list">
          <table>
            <thead>
              <tr>
                <th>Carpeta</th>
                <th>Archivos</th>
                <th>Compatibles</th>
                <th>Tamaño</th>
              </tr>
            </thead>
            <tbody>
              {result.folders.map((folder) => (
                <tr key={folder.name}>
                  <td>{folder.name === "." ? "Raíz del disco" : folder.name}</td>
                  <td>{folder.files.toLocaleString("es")}</td>
                  <td>{folder.media.toLocaleString("es")}</td>
                  <td>{size(folder.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Stepper({ current }: { current: number }) {
  return (
    <ol className="import-stepper" aria-label="Pasos de la importación">
      {steps.map((label, index) => (
        <li
          key={label}
          data-state={index < current ? "done" : index === current ? "current" : "pending"}
          aria-current={index === current ? "step" : undefined}
        >
          <span aria-hidden="true">{index < current ? <Check size={14} /> : index + 1}</span>
          <small>{label}</small>
        </li>
      ))}
    </ol>
  );
}

export function LocalImports({ csrf }: { csrf: string }) {
  const [inventory, setInventory] = useState<Inventory>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState("");
  const [active, setActive] = useState<string>();
  const [step, setStep] = useState(1);
  const [listing, setListing] = useState<Listing>();
  const [selection, setSelection] = useState<string[]>([]);
  const [targetKey, setTargetKey] = useState<ImportTarget["key"]>("photos");
  const [apps, setApps] = useState<App[]>();
  const [appName, setAppName] = useState("");
  const [analysis, setAnalysis] = useState<Inspection>();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [startError, setStartError] = useState("");
  const documents = useDocumentImport(csrf);
  const destination = useFieldErrors<HTMLFieldSetElement>();
  const inspecting = working === "inspect";
  const inspectLive = useLiveOperation(["import-inspect"], inspecting);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setInventory(await api<Inventory>("/deployments/imports/disks", { signal }));
    } catch (error) {
      if (!signal?.aborted)
        setError(failure(error, "No se pudieron consultar los discos. Pulsa «Buscar discos»."));
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const volumes = inventory?.volumes ?? [];
  const volume = volumes.find((item) => item.uuid === active && item.state === "montado");
  const target = importTargets.find((item) => item.key === targetKey) ?? importTargets[0];
  const candidates = (apps ?? []).filter((item) => item.status === "running" && item.applicationUrl);
  const app = candidates.find((item) => item.name === appName);
  const appUrl = app?.applicationUrl?.replace(/\/+$/, "") ?? "";
  const openFiles = volume?.openFiles ?? 0;
  const documentLink = documents.overview?.connected;
  const linked = targetKey === "documents" && documentLink?.app === appName;
  const documentJob = documents.overview?.job;

  // While the application reads the disk, refresh the open-file count so the state is real.
  useEffect(() => {
    if (!volume || step < 4) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [volume, step, load]);

  // A disk that disappears or is unmounted ends the guided flow.
  useEffect(() => {
    if (active && inventory && !volume) {
      setActive(undefined);
      setMessage("El disco ya no está montado. Vuelve a conectarlo para continuar.");
    }
  }, [active, inventory, volume]);

  const post = <T,>(path: string, body: object) =>
    api<T>("/deployments/imports/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(body),
    });

  async function browse(uuid: string, path: string) {
    setWorking("browse");
    setError("");
    try {
      setListing(await post<Listing>("browse", { uuid, path, target: targetKey }));
    } catch (error) {
      setError(failure(error, "No se pudo abrir la carpeta. Vuelve a la raíz del disco."));
    } finally {
      setWorking("");
    }
  }

  function start(item: ImportVolume) {
    setActive(item.uuid);
    setStep(1);
    setSelection([]);
    setAnalysis(undefined);
    setMessage("");
    void browse(item.uuid, "");
  }

  async function change(item: ImportVolume, action: "mount" | "unmount") {
    if (
      action === "unmount" &&
      !window.confirm("El disco dejará de estar disponible para importar. ¿Desmontarlo ahora?")
    )
      return;
    setWorking(item.uuid);
    setMessage("");
    setError("");
    try {
      await post(action, { uuid: item.uuid });
      if (action === "unmount") setActive(undefined);
      setMessage(
        action === "mount"
          ? "Disco montado en solo lectura. Pulsa «Elegir contenido» para continuar."
          : "Disco desmontado. Ya puedes desconectarlo con seguridad.",
      );
    } catch (error) {
      setError(
        failure(error, "No se completó la operación. Comprueba la conexión del disco y reinténtalo."),
      );
    } finally {
      setWorking("");
      await load();
    }
  }

  async function loadApps() {
    if (apps) return;
    try {
      const list = await api<App[]>("/deployments");
      setApps(list);
      const running = list.filter((item) => item.status === "running" && item.applicationUrl);
      const guess = running.find((item) => target.match.test(item.name)) ?? running[0];
      if (guess) setAppName((current) => current || guess.name);
    } catch (error) {
      setApps([]);
      setError(failure(error, "No se pudieron consultar las aplicaciones. Vuelve a intentarlo."));
    }
  }

  function toggle(path: string) {
    setSelection((current) =>
      current.includes(path)
        ? current.filter((item) => item !== path)
        : current.length >= selectionLimit
          ? current
          : [...current.filter((item) => !item.startsWith(path + "/")), path],
    );
  }

  async function confirmDestination() {
    const problems: Record<string, string> = {};
    if (!app)
      problems.app = candidates.length
        ? "Elige la aplicación que recibirá los archivos."
        : "No hay ninguna instancia de " +
          target.name +
          " en marcha. Despliégala o iníciala desde Aplicaciones.";
    if (targetKey === "documents") {
      const deep = selection.find((path) => path.includes("/"));
      if (deep)
        problems.target =
          "Documents importa el disco entero o sus carpetas y ZIP del primer nivel, y «" +
          deep +
          "» está más adentro. Vuelve a «Seleccionar contenido» y marca su carpeta principal.";
      if (!linked) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
          problems.email =
            "Escribe el correo de la cuenta propietaria de la importación, por ejemplo nombre@dominio.es.";
        if (!password) problems.password = "Escribe la contraseña de esa cuenta de Documents.";
      }
    }
    if (!destination.report(problems)) return;
    if (targetKey === "documents" && !linked) {
      setWorking("connect");
      try {
        await documents.send("connect", { app: appName, email: email.trim(), password });
        setPassword("");
      } catch (error) {
        const field = error instanceof ApiError && error.field ? error.field : "password";
        destination.report({
          [["app", "email", "password"].includes(field) ? field : "password"]: failure(
            error,
            "No se pudo conectar con Documents. Comprueba que la aplicación está en marcha y reinténtalo.",
          ),
        });
        return;
      } finally {
        setWorking("");
      }
    }
    setStep(3);
    void inspect();
  }

  async function startDocuments() {
    if (!volume?.folder) return;
    setWorking("start");
    setStartError("");
    try {
      await documents.send("start", { app: appName, folder: volume.folder, paths: selection });
      setStep(4);
    } catch (error) {
      setStartError(failure(error, "Documents no pudo empezar la importación. Reinténtalo."));
    } finally {
      setWorking("");
    }
  }

  async function documentAction(action: "cancel" | "resume" | "disconnect") {
    if (
      action === "cancel" &&
      !window.confirm("Se detendrá después del archivo en curso. ¿Cancelar la importación?")
    )
      return;
    setWorking("documents");
    try {
      await documents.send(action);
    } catch (error) {
      documents.setError(
        failure(error, "No se pudo completar la operación con Documents. Reinténtalo."),
      );
    } finally {
      setWorking("");
    }
  }

  async function reconnect(secret: string) {
    const job = documents.overview?.job;
    if (!job) return undefined;
    setWorking("documents");
    try {
      await documents.send("connect", { app: job.app, email: job.email, password: secret });
      return undefined;
    } catch (error) {
      return failure(error, "No se pudo conectar con Documents. Reinténtalo.");
    } finally {
      setWorking("");
    }
  }

  async function inspect() {
    if (!volume) return;
    setWorking("inspect");
    setError("");
    setAnalysis(undefined);
    try {
      setAnalysis(
        await post<Inspection>("inspect", {
          uuid: volume.uuid,
          paths: selection.length ? selection : undefined,
          target: targetKey,
        }),
      );
    } catch (error) {
      setError(
        failure(error, "No se pudo analizar la selección. Comprueba que el disco sigue conectado."),
      );
    } finally {
      setWorking("");
    }
  }

  const here = listing?.path ?? "";
  const crumbs = here ? here.split("/") : [];
  const chosen = selection.length
    ? selection.map((path) => (volume?.folder ?? "") + "/" + path)
    : [volume?.folder ?? ""];

  return (
    <details
      className="local-imports"
      open={Boolean(active) || Boolean(documentJob) || volumes.some((item) => item.state === "montado")}
    >
      <summary>Importar desde USB o disco externo</summary>
      <p>
        Conecta el disco, elige qué importar y a qué aplicación. La propia aplicación copia los archivos
        uno a uno a su biblioteca en TerraMaster, sin pasar por el navegador ni por el disco interno. El
        disco original se monta en solo lectura y nunca se modifica.
      </p>
      {inventory && !inventory.ready && (
        <p role="status">
          Falta instalar el servicio de montaje. Vuelve a ejecutar el instalador de Private Server.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!inventory && !error && <p role="status">Buscando discos…</p>}
      {documents.error && <p role="alert">{documents.error}</p>}
      {documentJob && !(volume && step >= 4 && target.key === "documents") && (
        <DocumentImportProgress
          state={documentJob}
          connected={Boolean(documentLink)}
          working={Boolean(working)}
          onAction={(action) => void documentAction(action)}
          onConnect={reconnect}
        />
      )}

      {volume ? (
        <div className="import-flow">
          <Stepper
            current={
              step === 4 && target.key === "documents" && documentJob?.view?.status === "completed"
                ? 5
                : step
            }
          />
          <div className="import-head">
            <Usb size={20} aria-hidden="true" />
            <div>
              <strong>{volume.label || volume.model || volume.device}</strong>
              <span>
                {[volume.fs, size(volume.capacity), "solo lectura"].filter(Boolean).join(" · ")}
              </span>
            </div>
            <div className="import-actions">
              <button
                type="button"
                className="secondary"
                disabled={Boolean(working)}
                onClick={() => setActive(undefined)}
              >
                Cambiar de disco
              </button>
            </div>
          </div>

          {step === 1 && (
            <section className="import-step" aria-labelledby="import-select">
              <h3 id="import-select">Seleccionar contenido</h3>
              <p className="hint">
                Marca carpetas o archivos. Sin selección se importa el disco entero. Las carpetas se
                recorren con todo su contenido.
              </p>
              <nav className="import-crumbs" aria-label="Ruta en el disco">
                <button
                  type="button"
                  disabled={Boolean(working)}
                  aria-current={!here ? "location" : undefined}
                  onClick={() => void browse(volume.uuid, "")}
                >
                  <HardDrive size={16} /> Raíz
                </button>
                {crumbs.map((part, index) => (
                  <span key={crumbs.slice(0, index + 1).join("/")}>
                    <ChevronRight size={14} aria-hidden="true" />
                    <button
                      type="button"
                      disabled={Boolean(working)}
                      aria-current={index === crumbs.length - 1 ? "location" : undefined}
                      onClick={() => void browse(volume.uuid, crumbs.slice(0, index + 1).join("/"))}
                    >
                      {part}
                    </button>
                  </span>
                ))}
              </nav>
              <ul className="import-browser" aria-busy={working === "browse"}>
                {listing?.entries.map((entry) => {
                  const path = here ? here + "/" + entry.name : entry.name;
                  const inside = selection.some((item) => here === item || here.startsWith(item + "/"));
                  return (
                    <li key={path} data-kind={entry.kind}>
                      <label>
                        <input
                          type="checkbox"
                          checked={inside || selection.includes(path)}
                          disabled={inside || Boolean(working)}
                          onChange={() => toggle(path)}
                        />
                        {entry.kind === "folder" ? (
                          <Folder size={18} aria-hidden="true" />
                        ) : entry.supported ? (
                          <Image size={18} aria-hidden="true" />
                        ) : (
                          <FileText size={18} aria-hidden="true" />
                        )}
                        <span>{entry.name}</span>
                      </label>
                      {entry.kind === "folder" ? (
                        <button
                          type="button"
                          className="secondary"
                          disabled={Boolean(working)}
                          aria-label={"Abrir " + entry.name}
                          onClick={() => void browse(volume.uuid, path)}
                        >
                          <FolderOpen size={16} /> Abrir
                        </button>
                      ) : (
                        <small data-supported={entry.supported ? "true" : "false"}>
                          {entry.bytes !== undefined ? size(entry.bytes) + " · " : ""}
                          {entry.supported
                            ? (entry.note ?? "Compatible")
                            : "No admitido en " + target.name}
                        </small>
                      )}
                    </li>
                  );
                })}
                {listing && !listing.entries.length && <li className="hint">Carpeta vacía.</li>}
              </ul>
              {listing?.truncated && (
                <p className="hint">
                  Se muestran los primeros 500 elementos. Entra en subcarpetas para ver el resto.
                </p>
              )}
              <p className="hint" role="status">
                {selection.length
                  ? selection.length +
                    (selection.length === 1 ? " elemento seleccionado" : " elementos seleccionados") +
                    (selection.length >= selectionLimit ? " (máximo por lote)" : "")
                  : "Se importará el disco entero."}
              </p>
              <div className="form-actions">
                {selection.length > 0 && (
                  <button type="button" className="secondary" onClick={() => setSelection([])}>
                    Quitar selección
                  </button>
                )}
                <button
                  type="button"
                  className="primary"
                  disabled={Boolean(working)}
                  onClick={() => {
                    setStep(2);
                    void loadApps();
                  }}
                >
                  Continuar
                </button>
              </div>
            </section>
          )}

          {step === 2 && (
            <section className="import-step" aria-labelledby="import-target">
              <h3 id="import-target">Destino</h3>
              <fieldset ref={destination.form} className="import-targets-choice">
                <legend>Aplicación que recibe los archivos</legend>
                {importTargets.map((item) => (
                  <label key={item.key}>
                    <input
                      type="radio"
                      {...destination.field("target")}
                      value={item.key}
                      checked={targetKey === item.key}
                      onChange={() => {
                        setTargetKey(item.key);
                        destination.clear("target");
                      }}
                    />
                    <span>
                      <strong>{item.name}</strong>
                      <small>{item.accepts}</small>
                    </span>
                  </label>
                ))}
                <FieldMessage name="target" errors={destination.errors} />
                <label>
                  Instancia de {target.name}
                  <select
                    {...destination.field("app")}
                    value={appName}
                    disabled={!apps}
                    onChange={(event) => {
                      setAppName(event.target.value);
                      destination.clear("app");
                    }}
                  >
                    <option value="">{apps ? "Selecciona una aplicación" : "Cargando…"}</option>
                    {candidates.map((item) => (
                      <option key={item.name} value={item.name}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  <FieldMessage name="app" errors={destination.errors} />
                </label>
                {targetKey === "documents" &&
                  (linked ? (
                    <p className="hint">
                      Conectado como {documentLink?.email}. Los documentos llegarán a su bandeja de
                      entrada.
                    </p>
                  ) : (
                    <>
                      <p className="hint">
                        Documents importa con la cuenta propietaria de la importación desde el servidor
                        (TAKEOUT_INBOX_OWNER). La contraseña solo se usa para iniciar sesión: no se
                        guarda.
                      </p>
                      <label>
                        Correo de la cuenta
                        <input
                          type="email"
                          {...destination.field("email")}
                          autoComplete="off"
                          inputMode="email"
                          maxLength={254}
                          value={email}
                          onChange={(event) => {
                            setEmail(event.target.value);
                            destination.clear("email");
                          }}
                        />
                        <FieldMessage name="email" errors={destination.errors} />
                      </label>
                      <label>
                        Contraseña
                        <input
                          type="password"
                          {...destination.field("password")}
                          autoComplete="off"
                          maxLength={128}
                          value={password}
                          onChange={(event) => {
                            setPassword(event.target.value);
                            destination.clear("password");
                          }}
                        />
                        <FieldMessage name="password" errors={destination.errors} />
                      </label>
                    </>
                  ))}
              </fieldset>
              <div className="form-actions">
                <button type="button" className="secondary" onClick={() => setStep(1)}>
                  Atrás
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={Boolean(working)}
                  onClick={() => void confirmDestination()}
                >
                  {working === "connect" ? "Conectando…" : "Analizar selección"}
                </button>
              </div>
            </section>
          )}

          {step === 3 && (
            <section className="import-step" aria-labelledby="import-run">
              <h3 id="import-run">Importar</h3>
              {inspecting && (
                <OperationProgress
                  compact
                  icon={ScanSearch}
                  title="Análisis de la selección"
                  state="running"
                  detail={inspectLive?.detail ?? "Recorriendo carpetas sin modificar el disco."}
                  startedAt={inspectLive?.startedAt}
                  updatedAt={inspectLive?.updatedAt}
                  staleAfterMs={Number.POSITIVE_INFINITY}
                />
              )}
              {analysis && <Analysis result={analysis} target={target} />}
              {analysis && target.key === "documents" && (
                <p className="hint">
                  Documents leerá {chosen.length === 1 ? "esta ruta" : "estas rutas"} del disco en solo
                  lectura y dejará cada documento en la bandeja de entrada de{" "}
                  {documentLink?.email ?? "la cuenta conectada"}, sin duplicar los que ya tenga:{" "}
                  {chosen.slice(0, 6).join(", ")}
                  {chosen.length > 6 ? " y " + (chosen.length - 6) + " más" : ""}.
                </p>
              )}
              {startError && (
                <div className="error-summary" role="alert">
                  <strong>{startError}</strong>
                  <button type="button" className="link-button" onClick={() => setStep(1)}>
                    Cambiar la selección
                  </button>
                </div>
              )}
              {analysis && target.key === "photos" && (
                <ol className="import-guide">
                  <li>
                    Abre {app?.name ?? target.name} con la cuenta que debe recibir los archivos: la
                    importación se guarda en la biblioteca de esa persona.
                  </li>
                  <li>
                    En Importar, elige «Importar desde el servidor o un disco conectado» y marca
                    {chosen.length === 1 ? " esta ruta" : " estas rutas"}:
                    <ul className="plain-list">
                      {chosen.slice(0, 20).map((path) => (
                        <li key={path}>
                          <code>{path}</code>
                        </li>
                      ))}
                      {chosen.length > 20 && <li>y {chosen.length - 20} más.</li>}
                    </ul>
                  </li>
                  <li>
                    {target.name} copia archivo a archivo, descarta duplicados, registra los rechazados y
                    permite pausar, reanudar o reintentar desde su historial.
                  </li>
                </ol>
              )}
              <div className="form-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={inspecting}
                  onClick={() => setStep(2)}
                >
                  Atrás
                </button>
                {appUrl && analysis && target.key === "photos" && (
                  <a
                    className="button primary"
                    href={appUrl + target.importPath}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setStep(4)}
                  >
                    <ExternalLink size={16} /> Abrir {target.name} para importar
                  </a>
                )}
                {analysis && target.key === "documents" && (
                  <button
                    type="button"
                    className="primary"
                    disabled={Boolean(working) || !analysis.media.photos || !linked}
                    onClick={() => void startDocuments()}
                  >
                    <FileText size={16} /> {working === "start" ? "Iniciando…" : "Importar en Documents"}
                  </button>
                )}
              </div>
              {analysis && target.key === "documents" && !analysis.media.photos && (
                <p className="hint">
                  No hay documentos compatibles en la selección. Vuelve atrás y elige otra carpeta.
                </p>
              )}
              {analysis && target.key === "documents" && !linked && (
                <p className="hint">
                  La conexión con Documents se cerró. Vuelve al paso Destino para conectar de nuevo.
                </p>
              )}
            </section>
          )}

          {step >= 4 && target.key === "documents" && documentJob && (
            <section className="import-step" aria-labelledby="import-documents">
              <h3 id="import-documents">
                {documentJob.view?.status === "completed" ? "Pendientes de organizar" : "Procesar"}
              </h3>
              <DocumentImportProgress
                state={documentJob}
                connected={Boolean(documentLink)}
                appUrl={appUrl}
                working={Boolean(working)}
                onAction={(action) => void documentAction(action)}
                onConnect={reconnect}
              />
              {documentJob.view?.status === "completed" && (
                <p>
                  Lo importado queda en la bandeja de entrada de Documents, pendiente de organizar: no se
                  publica ni se comparte hasta que lo revises.
                </p>
              )}
              <div className="form-actions">
                <button
                  type="button"
                  className="secondary"
                  disabled={Boolean(working) || openFiles > 0}
                  title={openFiles > 0 ? "El disco sigue en uso" : undefined}
                  onClick={() => void change(volume, "unmount")}
                >
                  {working === volume.uuid ? "Desmontando…" : "Desmontar y retirar"}
                </button>
              </div>
            </section>
          )}

          {step >= 4 && target.key === "photos" && (
            <section className="import-step" aria-labelledby="import-process">
              <h3 id="import-process">{step === 4 ? "Procesar" : "Pendientes de organizar"}</h3>
              {step === 4 && (
                <OperationProgress
                  compact
                  icon={Usb}
                  title={"Lectura del disco por " + target.name}
                  state={openFiles ? "running" : "done"}
                  detail={
                    volume.openFiles === null
                      ? "No se pudo comprobar si el disco está en uso. Revisa el avance en " +
                        target.name +
                        "."
                      : openFiles
                        ? openFiles +
                          (openFiles === 1 ? " archivo abierto" : " archivos abiertos") +
                          " ahora. El avance por archivos y tamaño se muestra en " +
                          target.name +
                          "."
                        : "Nadie lee el disco en este momento. Si la importación terminó, revisa el resultado en " +
                          target.name +
                          "."
                  }
                  staleAfterMs={Number.POSITIVE_INFINITY}
                />
              )}
              {step === 5 && (
                <p>
                  Lo importado queda pendiente de revisión en {target.name}: no se publica ni se comparte
                  hasta que lo organices.
                </p>
              )}
              <div className="form-actions">
                {appUrl && (
                  <a
                    className="button secondary"
                    href={appUrl + (step === 4 ? target.importPath : target.pendingPath)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={16} />{" "}
                    {step === 4 ? "Ver el avance en " + target.name : "Abrir pendientes de organizar"}
                  </a>
                )}
                {step === 4 ? (
                  <button type="button" className="primary" onClick={() => setStep(5)}>
                    La importación ha terminado
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={Boolean(working) || openFiles > 0}
                    title={openFiles > 0 ? "El disco sigue en uso" : undefined}
                    onClick={() => void change(volume, "unmount")}
                  >
                    {working === volume.uuid ? "Desmontando…" : "Desmontar y retirar"}
                  </button>
                )}
              </div>
              {step === 5 && openFiles > 0 && (
                <p className="hint">
                  El disco sigue en uso ({openFiles} archivos abiertos). Espera a que {target.name}{" "}
                  termine o pausa la importación antes de retirarlo.
                </p>
              )}
            </section>
          )}
        </div>
      ) : (
        <>
          {inventory && !volumes.length && (
            <p>
              No hay discos con un sistema de archivos reconocible. Conecta el disco y pulsa «Buscar
              discos».
            </p>
          )}
          {volumes.length > 0 && (
            <ul>
              {volumes.map((item) => (
                <li key={item.uuid} data-state={item.state}>
                  <div className="import-head">
                    <HardDrive size={20} aria-hidden="true" />
                    <div>
                      <strong>{item.label || item.model || item.device}</strong>
                      <span>
                        {[item.model, item.bus?.toUpperCase(), item.fs, size(item.capacity)]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <span>
                        {item.state} · {stateHelp[item.state] ?? ""}
                        {item.state === "montado" && item.openFiles
                          ? " En uso: " + item.openFiles + " archivos abiertos."
                          : ""}
                      </span>
                    </div>
                    <div className="import-actions">
                      {item.state === "disponible" && (
                        <button
                          type="button"
                          className="primary"
                          disabled={!inventory?.ready || Boolean(working)}
                          onClick={() => void change(item, "mount")}
                        >
                          {working === item.uuid ? "Montando…" : "Montar en solo lectura"}
                        </button>
                      )}
                      {item.state === "montado" && (
                        <>
                          <button
                            type="button"
                            className="primary"
                            disabled={Boolean(working)}
                            onClick={() => start(item)}
                          >
                            Elegir contenido
                          </button>
                          <button
                            type="button"
                            className="secondary"
                            disabled={Boolean(working) || Boolean(item.openFiles)}
                            title={item.openFiles ? "El disco sigue en uso" : undefined}
                            onClick={() => void change(item, "unmount")}
                          >
                            {working === item.uuid ? "Desmontando…" : "Desmontar y retirar"}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="secondary"
            disabled={Boolean(working)}
            onClick={() => void load()}
          >
            Buscar discos
          </button>
        </>
      )}
    </details>
  );
}
