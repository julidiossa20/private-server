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
import { ComposeVariables } from "./ComposeVariables";
import { Empty } from "./Dashboard";
import { DeploymentLog, type EventLine } from "./DeploymentLog";
import { GithubReview } from "./GithubReview";
import { InventoryRow, Status } from "./Inventory";
import { RecoveryPanel } from "./RecoveryPanel";
import { RetiredPurge } from "./RetiredPurge";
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
  native?: { folder: string; uuid?: string; port?: number };
  source?: { repository: string; reference: string; commit: string; file: string };
  sources?: { name: string; image: string }[];
};
type Action = "start" | "stop" | "restart" | "update" | "retire";
const statusNames: Record<string, string> = {
  "failed-restored": "Fallida · configuración recuperada",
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
  const [focus, setFocus] = useState("");
  const [tab, setTab] = useState("Resumen");
  const [items, setItems] = useState<Deployment[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [upgrade, setUpgrade] = useState<Deployment>();
  const [showForm, setShowForm] = useState(false);
  const [rows, setRows] = useState(1);
  const [selectedLog, setSelectedLog] = useState<string>();
  const [entries, setEntries] = useState<EventLine[]>([]);
  useEffect(() => {
    setEntries([]);
    if (!selectedLog) return;
    const controller = new AbortController();
    const update = () =>
      api<EventLine[]>("/deployments/" + selectedLog + "/events", {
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

  const [trash, setTrash] = useState(false);
  const [purging, setPurging] = useState<string>();
  const visible = items?.filter((i) => (i.status === "retired") === trash);
  const current = visible?.find((i) => i.name === focus) ?? visible?.[0];
  const retiredCount = items?.filter((i) => i.status === "retired").length ?? 0;
  if (!allowCreate)
    return (
      <div className="ps-inventory">
        {error && <p role="alert">{error}</p>}
        {items
          ?.filter((i) => i.status !== "retired")
          .map((i) => (
            <article key={i.name}>
              <strong>{i.name}</strong>
              <Status state={i.status}>{statusNames[i.status]}</Status>
              {i.applicationUrl && i.status === "running" && !i.storageBlocked ? (
                <a href={i.applicationUrl}>Abrir aplicación ↗</a>
              ) : (
                <span>Sin acceso web disponible</span>
              )}
            </article>
          ))}
        {items?.length === 0 && <p>Sin aplicaciones</p>}
      </div>
    );
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="page-bar">
        <fieldset className="segmented project-tabs" aria-label="Estado de los despliegues">
          {[false, true].map((value) => (
            <button
              type="button"
              key={String(value)}
              aria-pressed={trash === value}
              onClick={() => {
                setTrash(value);
                setFocus("");
                setShowForm(false);
                setSelectedLog(undefined);
                setVariables(undefined);
                setUpgrade(undefined);
              }}
            >
              {value ? (
                <>
                  <Trash2 size={16} /> Papelera de despliegues ({retiredCount})
                </>
              ) : (
                "Mis despliegues"
              )}
            </button>
          ))}
        </fieldset>
        {allowCreate && items && !trash && (
          <RecoveryPanel
            csrf={csrf}
            sites={items
              .filter((entry) => entry.native && entry.status !== "retired")
              .map((entry) => entry.name)}
          />
        )}
        {allowCreate && items && !trash && (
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
      </div>
      {trash && (
        <p>
          Al retirar un proyecto se conservan los datos. Selecciona una fila para revisar sus recursos y
          su historial. Eliminar del panel conserva los archivos externos y archiva la configuración
          interna. Eliminar definitivamente muestra antes qué imágenes, revisiones y configuración
          exclusivas se borran, qué se conserva por estar compartido y cuánto espacio se libera.
        </p>
      )}
      {purging && (
        <RetiredPurge
          csrf={csrf}
          name={purging}
          onClose={() => setPurging(undefined)}
          onDone={() => void refresh()}
        />
      )}
      {showForm && (
        <GithubReview
          key={upgrade?.name ?? "new"}
          onImages={submit}
          installed={
            upgrade?.source
              ? {
                  ...upgrade.source,
                  name: upgrade.name,
                  folder: upgrade.native?.folder,
                  internal: upgrade.native?.uuid === "internal",
                }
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
      {trash && visible?.length === 0 && (
        <Empty title="Papelera vacía">Aquí aparecerán los despliegues que retires.</Empty>
      )}
      {!trash && visible?.length === 0 && (
        <Empty title="Sin despliegues">Selecciona Nuevo despliegue para instalar una aplicación.</Empty>
      )}
      {visible?.length ? (
        <div className="ps-inventory">
          <div className="ps-grid">
            <div className="ps-row">
              <b>Aplicación</b>
              <b>Estado</b>
              <b>Dominio</b>
              <b>Acciones</b>
            </div>
            {visible.map((i) => (
              <InventoryRow
                key={i.name}
                selected={i.name === current?.name}
                select={() => {
                  setFocus(i.name);
                  setTab("Resumen");
                }}
              >
                <strong>{i.name}</strong>
                <Status state={i.storageBlocked ? "failed" : i.status}>
                  {i.storageBlocked ? "Disco bloqueado" : statusNames[i.status]}
                </Status>
                <span>
                  {i.applicationUrl ? new URL(i.applicationUrl, location.origin).host : "Sin asignar"}
                </span>
                <span title="Ver acciones y detalles">•••</span>
              </InventoryRow>
            ))}
          </div>
          {visible
            .filter((i) => i === current)
            .map((item) => (
              <section key={item.name}>
                <h2>{item.name}</h2>
                {item.source && (
                  <small>
                    {item.source.reference} · {item.source.commit.slice(0, 10)}
                  </small>
                )}
                {item.storageBlocked && (
                  <p role="alert">Almacenamiento no disponible. Comprueba el montaje y UUID.</p>
                )}
                <div className="ps-buttons">
                  {item.applicationUrl && item.status === "running" && !item.storageBlocked && (
                    <a className="primary" href={item.applicationUrl} target="_blank" rel="noreferrer">
                      Abrir aplicación ↗
                    </a>
                  )}
                  {allowCreate &&
                    actions
                      .filter(
                        (a) =>
                          a.id !== "retire" &&
                          (!trash || a.id === "start") &&
                          (a.id !== "start" || item.status !== "running") &&
                          (a.id !== "stop" || item.status === "running") &&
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
                          className="secondary"
                          disabled={
                            busy ||
                            item.status === "installing" ||
                            (item.status === "retired" && id !== "start") ||
                            (id === "update" && !item.native && !item.sources?.length)
                          }
                          aria-label={`${trash ? "Restaurar" : label} ${item.name}`}
                          title={
                            item.native && item.status === "failed" && id === "start"
                              ? "Reintentar instalación o inicio"
                              : item.status === "retired" && id === "start"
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
                            void change(item.name, id, trash ? "Restaurar" : label);
                          }}
                        >
                          <Icon size={16} /> {trash ? "Restaurar" : label}
                        </button>
                      ))}

                  <details>
                    <summary>Más ▾</summary>
                    <div className="ps-menu">
                      <button
                        type="button"
                        className="secondary"
                        title="Registros"
                        aria-label={"Registros de " + item.name}
                        onClick={() => {
                          setEntries([]);
                          setSelectedLog(item.name);
                        }}
                      >
                        <ScrollText size={16} /> Registros
                      </button>
                      {allowCreate && item.status === "retired" && (
                        <button
                          type="button"
                          className="secondary"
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
                          <Trash2 size={16} /> Eliminar del panel
                        </button>
                      )}
                      {allowCreate && item.status === "retired" && (
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          aria-label={"Eliminar definitivamente " + item.name}
                          onClick={() => setPurging(item.name)}
                        >
                          <Trash2 size={16} /> Eliminar definitivamente…
                        </button>
                      )}
                      {allowCreate && !item.native && !trash && (
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`Variables de ${item.name}`}
                          title="Variables"
                          onClick={() => setVariables(item.name)}
                        >
                          <KeyRound size={16} /> Variables
                        </button>
                      )}

                      {item.native?.port && (
                        <button
                          type="button"
                          onClick={() => {
                            history.replaceState(null, "", "#dominios?project=" + item.name);
                            window.dispatchEvent(new Event("assign-domain"));
                          }}
                        >
                          Asignar dominio
                        </button>
                      )}
                      {item.status !== "retired" && (
                        <button
                          type="button"
                          disabled={busy || item.status === "installing"}
                          onClick={() => void change(item.name, "retire", "Retirar")}
                        >
                          Retirar
                        </button>
                      )}
                    </div>
                  </details>
                </div>
                <nav className="ps-tabs" aria-label="Detalles del despliegue">
                  {["Resumen", "Servicios", "Variables", "Historial"].map((t) => (
                    <button
                      type="button"
                      aria-pressed={tab === t}
                      key={t}
                      onClick={() => {
                        setTab(t);
                        setFocus(item.name);
                      }}
                    >
                      {t}
                    </button>
                  ))}
                </nav>
                {tab === "Resumen" && (
                  <div className="ps-facts">
                    <div>
                      <b>Aplicación</b>
                      {item.name}
                    </div>
                    <div>
                      <b>Estado</b>
                      {statusNames[item.status]}
                    </div>
                    <div>
                      <b>Servicios</b>
                      {Object.keys(item.images).length}
                    </div>
                    <div>
                      <b>Dominio</b>
                      {item.applicationUrl
                        ? new URL(item.applicationUrl, location.origin).host
                        : "Sin asignar"}
                    </div>
                    <div>
                      <b>Almacenamiento</b>
                      {item.native
                        ? item.native.uuid === "internal"
                          ? "Sin datos persistentes"
                          : "/mnt/private-storage/deployments/" + item.native.folder
                        : (item.data?.folder ?? "Temporal")}
                    </div>
                    <div>
                      <b>Última operación</b>
                      {new Date(item.history?.at(-1)?.at ?? item.created).toLocaleString("es")}
                    </div>
                    {item.data?.volumes.map((v) => (
                      <div key={v.service}>
                        {v.service} · {v.folder} → {v.target}
                      </div>
                    ))}
                  </div>
                )}
                {tab === "Servicios" &&
                  Object.entries(item.images).map(([key, image]) => (
                    <p key={key}>
                      <b>{key}</b> · {image}
                    </p>
                  ))}
                {tab === "Variables" &&
                  (item.native ? (
                    <>
                      {item.operation === "variables" &&
                        item.status === "running" &&
                        item.history?.at(-1)?.status === "failed-restored" && (
                          <div role="status" className="settings-recovered">
                            <b>No se aplicaron los nuevos cambios</b>
                            <p>Se recuperó la configuración anterior. {item.name} sigue en marcha.</p>
                          </div>
                        )}
                      <ComposeVariables
                        key={item.name}
                        name={item.name}
                        csrf={csrf}
                        running={item.status === "running"}
                        refresh={refresh}
                      />
                    </>
                  ) : (
                    <button type="button" onClick={() => setVariables(item.name)}>
                      Consultar variables
                    </button>
                  ))}
                {tab === "Historial" && (
                  <>
                    {item.history?.map((h) => (
                      <p key={h.at}>
                        {new Date(h.at).toLocaleString("es")} ·{" "}
                        {actions.find((a) => a.id === h.operation)?.label ?? h.operation} ·{" "}
                        {statusNames[h.status]}
                      </p>
                    ))}
                    <button type="button" onClick={() => setSelectedLog(item.name)}>
                      Ver registros
                    </button>
                  </>
                )}
              </section>
            ))}
        </div>
      ) : null}
      {selectedLog &&
        items
          ?.filter((d) => d.name === selectedLog)
          .map((item) => (
            <DeploymentLog
              key={item.name}
              item={item}
              entries={entries}
              close={() => setSelectedLog(undefined)}
              statusNames={statusNames}
            />
          ))}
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
