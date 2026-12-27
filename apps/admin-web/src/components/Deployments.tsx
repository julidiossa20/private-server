import {
  Archive,
  Download,
  KeyRound,
  Layers3,
  Play,
  RotateCw,
  ScrollText,
  Square,
  Trash2,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "../services/api";
import { Empty } from "./Dashboard";
import { GithubReview } from "./GithubReview";
import { Variables } from "./Variables";

type Deployment = {
  name: string;
  created: string;
  status: string;
  images: Record<string, string>;
  durationMs: number | null;
  data?: {
    root: string;
    folder: string;
    volumes: { service: string; folder: string; target: string }[];
  };
  storageBlocked?: boolean;
  operation: string;
  history?: { at: string; operation: string; status: string }[];
  applicationUrl?: string;
  native?: { folder: string; port?: number };
  source?: { repository: string; reference: string; commit: string; file: string };
  sources?: { name: string; image: string }[];
};
type Action = "start" | "stop" | "restart" | "update" | "retire";
const statusNames: Record<string, string> = {
  installing: "En curso",
  running: "En marcha",
  stopped: "Detenido",
  failed: "Fallido",
  interrupted: "Interrumpido",
  retired: "Retirado",
  degraded: "Degradado",
};
const actions = [
  { id: "start", label: "Iniciar", icon: Play },
  { id: "stop", label: "Detener", icon: Square },
  { id: "restart", label: "Reiniciar", icon: RotateCw },
  { id: "update", label: "Actualizar", icon: Download },
  { id: "retire", label: "Retirar", icon: Archive },
] as const;

export function Deployments({ csrf, allowCreate }: { csrf: string; allowCreate: boolean }) {
  const [items, setItems] = useState<Deployment[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [upgrade, setUpgrade] = useState<Deployment>();
  const [showForm, setShowForm] = useState(false);
  const [rows, setRows] = useState(1);
  const [selectedLog, setSelectedLog] = useState<string>();
  const [entries, setEntries] = useState<{ time: string; message: string }[]>([]);
  useEffect(() => {
    if (!selectedLog) return;
    const controller = new AbortController();
    const update = () =>
      api<{ time: string; message: string }[]>("/deployments/" + selectedLog + "/events", {
        signal: controller.signal,
      })
        .then((data) => {
          if (!controller.signal.aborted) setEntries(data);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("No se pudieron leer los registros.");
        });
    void update();
    const timer = setInterval(update, 4000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [selectedLog]);
  const [variables, setVariables] = useState<string>();
  const refresh = async (signal?: AbortSignal) => {
    try {
      setItems(await api<Deployment[]>("/deployments", { signal }));
    } catch (reason) {
      if (!signal?.aborted)
        setError(reason instanceof Error ? reason.message : "Ejecutor sin conexión.");
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => {
      if (!document.hidden) void refresh(controller.signal);
    }, 8000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, []);

  async function send(path: string, value: unknown) {
    setBusy(true);
    setError("");
    try {
      await api(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(value),
      });
      await refresh();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Operación rechazada.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const services = Array.from({ length: rows }, (_, index) => ({
      name: data.get(`service-${index}`),
      image: data.get(`image-${index}`),
    }));
    if (services.some(({ image }) => typeof image === "string" && /^https?:\/\//i.test(image))) {
      setError(
        "Las URLs de GitHub se inspeccionan en URL del repositorio. Este formulario usa una imagen Docker con etiqueta.",
      );
      return;
    }
    if (
      await send("/deployments", {
        name: data.get("name"),
        services,
        storage: data.get("storage"),
        confirmed: data.get("confirm") === "on",
      })
    )
      setShowForm(false);
  }

  async function change(name: string, operation: Action, label: string) {
    const message =
      operation === "update"
        ? `Consultar otra revisión de las imágenes aprobadas para ${name}. ¿Continuar?`
        : operation === "retire"
          ? `Retirar los contenedores de ${name} y conservar el historial y los volúmenes. ¿Continuar?`
          : `${label} el despliegue ${name} con la revisión instalada.`;
    if (window.confirm(message)) {
      await send(`/deployments/${name}`, { operation, confirmed: true });
    }
  }

  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {allowCreate && items && (
        <button
          className="primary"
          type="button"
          onClick={() => {
            setUpgrade(undefined);
            setShowForm(!showForm);
          }}
        >
          <Layers3 size={17} />
          {showForm ? "Cerrar formulario" : "Nuevo despliegue"}
        </button>
      )}
      {showForm && (
        <GithubReview
          key={upgrade?.name ?? "new"}
          onImages={submit}
          installed={
            upgrade?.source
              ? { ...upgrade.source, name: upgrade.name, folder: upgrade.native?.folder }
              : undefined
          }
          csrf={csrf}
          onDeploy={() => {
            setUpgrade(undefined);
            setShowForm(false);
            void refresh();
          }}
        >
          <label>
            Nombre del despliegue
            <input
              name="name"
              required
              pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
              placeholder="mi-aplicacion"
            />
          </label>
          {Array.from({ length: rows }, (_, index) => (
            <fieldset key={`service-${index}`}>
              <legend>Servicio {index + 1}</legend>
              <label>
                Nombre
                <input name={`service-${index}`} required pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]" />
              </label>
              <label>
                Imagen Docker con etiqueta
                <input
                  name={`image-${index}`}
                  required
                  placeholder="docker.io/nginxinc/nginx-unprivileged:stable-alpine"
                />
              </label>
            </fieldset>
          ))}
          <label>
            Almacenamiento
            <select name="storage">
              <option value="ephemeral">Pruebas sin datos persistentes</option>
              <option value="external">Almacenamiento externo requerido</option>
            </select>
          </label>
          <button type="button" className="secondary" onClick={() => setRows(rows + 1)}>
            Añadir otro servicio
          </button>
          <label className="confirmation">
            <input type="checkbox" name="confirm" required /> Confirmo estas imágenes para una prueba en
            red Docker interna, sin puertos publicados.
          </label>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Enviando…" : "Crear despliegue"}
          </button>
        </GithubReview>
      )}
      {!items && !error && <p role="status">Consultando despliegues…</p>}
      {items?.length === 0 && (
        <Empty title="Sin despliegues">Selecciona Nuevo despliegue para instalar una aplicación.</Empty>
      )}
      {items?.length ? (
        <div className="table-box deployment-table">
          <table>
            <thead>
              <tr>
                <th>Despliegue</th>
                <th>Estado</th>
                <th>Configuración</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.name}>
                  <td>
                    {item.name}
                    {item.native?.port && item.status === "running" && (
                      <a
                        href={`https://${new URL(item.applicationUrl ?? window.location.origin).hostname}:${item.native.port}/`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Abrir aplicación
                      </a>
                    )}
                    {item.applicationUrl &&
                      !item.native &&
                      item.name === "portal-web" &&
                      item.status === "running" &&
                      item.sources?.some(
                        (s) =>
                          s.name === "web" &&
                          s.image.startsWith("docker.io/nginxinc/nginx-unprivileged:"),
                      ) && (
                        <a href={item.applicationUrl} target="_blank" rel="noreferrer">
                          {" "}
                          Abrir aplicación
                        </a>
                      )}
                    <div>
                      <small>
                        {new Date(item.history?.at(-1)?.at ?? item.created).toLocaleString("es")} ·{" "}
                        {item.native ? "Almacenamiento externo" : "Red interna"}
                      </small>
                    </div>
                    <details>
                      <summary>Detalles</summary>
                      <p>
                        {item.data
                          ? item.data.root + "/deployments/" + item.data.folder + "/"
                          : item.native
                            ? "/mnt/private-storage/deployments/" + item.native.folder + "/"
                            : "Datos temporales"}
                      </p>
                      {item.data?.volumes.map((v) => (
                        <div key={v.service}>
                          {v.service} · {v.folder} → {v.target}
                        </div>
                      ))}
                      {item.history?.map((event) => (
                        <div key={event.at}>
                          {new Date(event.at).toLocaleString("es")} ·{" "}
                          {event.operation === "revision"
                            ? "Cambiar revisión"
                            : event.operation === "boot"
                              ? "Inicio automático"
                              : (actions.find((a) => a.id === event.operation)?.label ??
                                "Instalar")}{" "}
                          · {statusNames[event.status] ?? event.status}
                        </div>
                      ))}
                    </details>
                    {item.source && (
                      <div>
                        <small title={item.source.commit}>
                          {item.source.reference} · {item.source.commit.slice(0, 9)}
                        </small>
                      </div>
                    )}
                  </td>
                  <td>
                    {item.storageBlocked
                      ? "Almacenamiento no disponible. El despliegue no se ha iniciado para proteger sus datos."
                      : (statusNames[item.status] ?? item.status)}
                  </td>
                  <td>
                    {item.native && (
                      <>
                        <strong>Docker Compose</strong>
                        <p>{item.source?.file}</p>
                        <small>/mnt/private-storage/deployments/{item.native.folder}</small>
                      </>
                    )}
                    {Object.entries(item.images).map(([name, reference]) => (
                      <div key={name}>
                        <strong>{name}</strong> ·{" "}
                        <small title={reference}>{reference.slice(0, 52)}</small>
                      </div>
                    ))}
                  </td>
                  <td>
                    <div className="toolbar">
                      <button
                        type="button"
                        className="icon-button"
                        title="Registros"
                        aria-label={"Registros de " + item.name}
                        onClick={() => {
                          setEntries([]);
                          setSelectedLog(item.name);
                        }}
                      >
                        <ScrollText size={16} />
                      </button>
                      {allowCreate && item.status === "retired" && (
                        <button
                          type="button"
                          className="icon-button"
                          disabled={busy}
                          title="Eliminar del panel"
                          aria-label={"Eliminar " + item.name}
                          onClick={async () => {
                            const name = window.prompt(
                              "Eliminar del panel y liberar los contenedores retirados. Se conservan los volúmenes y datos externos. Escribe " +
                                item.name +
                                " para confirmar.",
                            );
                            if (
                              name === item.name &&
                              (await send("/deployments/" + item.name, {
                                name,
                                operation: "delete",
                                confirmed: true,
                              }))
                            )
                              setSelectedLog(undefined);
                          }}
                        >
                          <Trash2 size={16} />
                        </button>
                      )}
                      {allowCreate && !item.native && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Variables de ${item.name}`}
                          title="Variables"
                          onClick={() => setVariables(item.name)}
                        >
                          <KeyRound size={16} />
                        </button>
                      )}
                      {allowCreate &&
                        actions
                          .filter(
                            (a) =>
                              !(
                                a.id === "update" &&
                                ((item.native && !["running", "failed"].includes(item.status)) ||
                                  item.data ||
                                  (!item.native &&
                                    item.source &&
                                    !["running", "stopped"].includes(item.status)))
                              ) &&
                              (!item.storageBlocked || ["stop", "retire"].includes(a.id)),
                          )
                          .map(({ id, label, icon: Icon }) => (
                            <button
                              type="button"
                              key={id}
                              className="icon-button"
                              disabled={
                                busy ||
                                item.status === "installing" ||
                                (item.status === "retired" && !(item.native && id === "start")) ||
                                (id === "update" && !item.native && !item.sources?.length)
                              }
                              aria-label={`${label} ${item.name}`}
                              title={
                                item.native && item.status === "retired" && id === "start"
                                  ? "Recuperar instalación con sus datos"
                                  : label
                              }
                              onClick={() => {
                                if (id === "update" && item.source) {
                                  setUpgrade(item);
                                  setShowForm(true);
                                  requestAnimationFrame(() =>
                                    document
                                      .querySelector(".project-wizard")
                                      ?.scrollIntoView({ block: "start" }),
                                  );
                                  return;
                                }
                                void change(item.name, id, label);
                              }}
                            >
                              <Icon size={16} />
                            </button>
                          ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {selectedLog && (
        <dialog
          onKeyDown={(event) => {
            if (event.key === "Escape") setSelectedLog(undefined);
          }}
          open
          aria-label="Registros de despliegue"
          className="settings deployment-form"
          style={{
            position: "fixed",
            top: "15vh",
            maxHeight: "70vh",
            overflowY: "auto",
            width: "min(680px,92vw)",
            zIndex: 12,
            background: "Canvas",
            color: "CanvasText",
          }}
        >
          <button className="secondary" type="button" onClick={() => setSelectedLog(undefined)}>
            Cerrar
          </button>
          <h2>Registros · {selectedLog}</h2>
          <div role="log">
            {items
              ?.find((i) => i.name === selectedLog)
              ?.history?.map((h) => (
                <p key={h.at}>
                  <time>{new Date(h.at).toLocaleString("es")}</time> ·{" "}
                  {actions.find((a) => a.id === h.operation)?.label ??
                    (h.operation === "boot" ? "Inicio automático" : "Despliegue")}{" "}
                  · {statusNames[h.status] ?? h.status}
                </p>
              ))}
            <h3>Pasos del ejecutor</h3>
            {!entries.length && <p>Sin pasos registrados para esta revisión.</p>}
            {entries.map((entry, i) => (
              <p key={entry.time + i}>
                <time>{new Date(entry.time).toLocaleString("es")}</time> · {entry.message}
              </p>
            ))}
          </div>
        </dialog>
      )}
      {variables && (
        <Variables
          key={variables}
          deployment={variables}
          csrf={csrf}
          close={() => setVariables(undefined)}
        />
      )}
    </>
  );
}
