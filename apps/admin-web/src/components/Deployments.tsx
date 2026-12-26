import { Archive, Download, KeyRound, Layers3, Play, RotateCw, Square } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { api } from "../services/api";
import { Empty } from "./Dashboard";
import { GithubReview } from "./GithubReview";
import { PhotosSetup } from "./PhotosSetup";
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
  const [sample, setSample] = useState("");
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
          installed={upgrade?.source ? { ...upgrade.source, name: upgrade.name } : undefined}
          csrf={csrf}
          onDeploy={() => {
            setUpgrade(undefined);
            setShowForm(false);
            void refresh();
          }}
        />
      )}
      {showForm && (
        <details className="settings">
          <summary>Configuración avanzada</summary>
          <details>
            <summary>Preparar un plan de Photos Dev</summary>
            <PhotosSetup csrf={csrf} />
          </details>
          <details>
            <summary>Probar una imagen Docker</summary>
            <form key={sample} className="settings deployment-form" onSubmit={submit}>
              <h2>Despliegue de prueba</h2>
              <div className="toolbar">
                <button
                  type="button"
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    setRows(1);
                    setSample(`prueba-nginx-${crypto.randomUUID().slice(0, 6)}`);
                  }}
                >
                  Rellenar ejemplo de Nginx
                </button>
                {sample && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => setSample("")}
                  >
                    Limpiar ejemplo
                  </button>
                )}
              </div>
              <label>
                Nombre del despliegue
                <input
                  name="name"
                  required
                  pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
                  placeholder="laboratorio-web"
                  defaultValue={sample}
                />
              </label>
              {Array.from({ length: rows }, (_, index) => (
                <fieldset key={`service-${index}`}>
                  <legend>Servicio {index + 1}</legend>
                  <label>
                    Nombre
                    <input
                      name={`service-${index}`}
                      required
                      pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]"
                      defaultValue={sample && index === 0 ? "web-lab" : undefined}
                    />
                  </label>
                  <label>
                    Imagen Docker con etiqueta
                    <input
                      name={`image-${index}`}
                      required
                      placeholder="docker.io/nginxinc/nginx-unprivileged:stable-alpine"
                      defaultValue={
                        sample && index === 0
                          ? "docker.io/nginxinc/nginx-unprivileged:stable-alpine"
                          : undefined
                      }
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
              {rows < 4 && (
                <button type="button" className="secondary" onClick={() => setRows(rows + 1)}>
                  Añadir otro servicio
                </button>
              )}
              <label className="confirmation">
                <input type="checkbox" name="confirm" required /> Confirmo estas imágenes para una prueba
                en red Docker interna, sin puertos publicados.
              </label>
              <button type="submit" className="primary" disabled={busy}>
                {busy ? "Enviando…" : "Crear despliegue"}
              </button>
            </form>
          </details>
        </details>
      )}
      {!items && !error && <p role="status">Consultando despliegues…</p>}
      {items?.length === 0 && (
        <Empty title="Sin despliegues">Los despliegues de prueba aparecerán aquí al registrarlos.</Empty>
      )}
      {items?.length ? (
        <div className="table-box deployment-table">
          <table>
            <thead>
              <tr>
                <th>Despliegue</th>
                <th>Estado</th>
                <th>Imágenes fijadas</th>
                <th>Acciones</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.name}>
                  <td>
                    {item.name}
                    {item.name === "portal-web" &&
                      item.status === "running" &&
                      item.sources?.some(
                        (s) =>
                          s.name === "web" &&
                          s.image.startsWith("docker.io/nginxinc/nginx-unprivileged:"),
                      ) && (
                        <a href="https://private-server.lan:8443/" target="_blank" rel="noreferrer">
                          {" "}
                          Abrir aplicación
                        </a>
                      )}
                    <div>
                      <small>
                        {new Date(item.history?.at(-1)?.at ?? item.created).toLocaleString("es")} · Red
                        interna
                      </small>
                    </div>
                    <details>
                      <summary>Detalles</summary>
                      <p>
                        {item.data
                          ? item.data.root + "/deployments/" + item.data.folder + "/"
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
                    {Object.entries(item.images).map(([name, reference]) => (
                      <div key={name}>
                        <strong>{name}</strong> ·{" "}
                        <small title={reference}>{reference.slice(0, 52)}</small>
                      </div>
                    ))}
                  </td>
                  <td>
                    <div className="toolbar">
                      {allowCreate && (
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
                                (item.data ||
                                  (item.source && !["running", "stopped"].includes(item.status)))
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
                                item.status === "retired" ||
                                (id === "update" && !item.sources?.length)
                              }
                              aria-label={`${label} ${item.name}`}
                              title={label}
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
