import {
  Activity,
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Boxes,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  Database,
  File,
  Folder,
  HardDrive,
  History,
  Info,
  Layers,
  Lock,
  ChevronRight as NextIcon,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../services/api";
import "./terra.css";
import { formatSize } from "./Dashboard";

type Unit = {
  id: string;
  model?: string;
  vendor?: string;
  capacity: number;
  serial?: string;
  uuid?: string;
  fs?: string;
};

import { DiskExplorer, type DiskEntry as Entry } from "./DiskExplorer";

type Data = {
  disks: (Unit & { partitions: Unit[]; external: boolean })[];
  events: { at: string; message: string }[];
  percentage: number;
  threshold: number;
  items: Entry[];
  limited: boolean;
  bytes?: number;
};
type App = {
  name: string;
  native?: { uuid: string; folder: string };
  data?: { uuid: string; folder: string };
  status: string;
  images: Record<string, string>;
};
const tabs = [
  "Resumen",
  "Carpetas",
  "Papelera",
  "Aplicaciones",
  "Salud",
  "Historial",
  "Retirada segura",
];
const marks = [Info, Folder, Trash2, AppWindow, Activity, History, ShieldCheck];
const sizeTB = (n: number) =>
  new Intl.NumberFormat("es", { maximumFractionDigits: 2 }).format(n / 1e12) + " TB";
const appStates: Record<string, string> = {
  running: "En marcha",
  stopped: "Detenida",
  failed: "Fallida",
  degraded: "Degradada",
  installing: "En curso",
  retired: "Retirada",
  interrupted: "Interrumpida",
};
function Cabinet() {
  return (
    <div className="wd-art" aria-label="Ilustración del TerraMaster D4-320" role="img">
      <div className="das-box">
        <div className="das-label">
          <span>TERRAMASTER</span>
          <small>D4-320</small>
        </div>
        {[1, 2, 3, 4].map((i) => (
          <i key={i} />
        ))}
        <div className="das-light">
          <b /> <b /> <b /> <b /> <b />
        </div>
      </div>
    </div>
  );
}
export function DiskCenter({
  csrf,
  disk,
  refresh,
}: {
  csrf: string;
  disk: {
    uuid?: string;
    state: string;
    path?: string;
    total?: number;
    free?: number;
    reserved?: number;
    fs?: string;
  };
  refresh: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [overview, setOverview] = useState(true);
  const [view, setView] = useState(0);
  const [path, setPath] = useState<string[]>([]);
  const [data, setData] = useState<Data>();
  const [apps, setApps] = useState<App[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [prepare, setPrepare] = useState(false);
  const [changes, setChanges] = useState(0);
  const roles = apps.filter((a) => disk.uuid && (a.native ?? a.data)?.uuid === disk.uuid);
  const active = roles.filter((a) => !["retired", "stopped"].includes(a.status));
  useEffect(() => {
    const controller = new AbortController();
    void api<App[]>("/deployments", { signal: controller.signal })
      .then(setApps)
      .catch(() => {
        if (!controller.signal.aborted) setError("No se pudieron comprobar las dependencias.");
      });
    return () => controller.abort();
  }, [changes]);
  async function scan(segments: string[], measure = false, threshold?: number) {
    setLoading(true);
    setError("");
    try {
      const next = await api<Data>("/deployments/storage/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ segments, measure, threshold }),
      });
      setData(next);
      setPath(segments);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lectura bloqueada.");
      return false;
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void scan([]);
  }, [disk.uuid]);
  const external = data?.disks.filter((d) => d.external) ?? [];
  const current = external.find((d) => d.partitions.some((p) => p.uuid === disk.uuid && disk.uuid));
  const used =
    disk.total != null && disk.free != null ? disk.total - disk.free - (disk.reserved ?? 0) : undefined;
  const folder = path[0] === "deployments" ? path[1] : undefined;
  const app = roles.find((a) => (a.native ?? a.data)?.folder === folder);
  const stats = (
    <div className="tm-stats">
      {Object.entries({
        "Capacidad instalada": current?.capacity ? sizeTB(current.capacity) : "Sin verificar",
        "Espacio utilizado": formatSize(used),
        Disponible: formatSize(disk.free),
        Discos: external.length + " de 4",
      }).map(([label, v]) => (
        <div key={label}>
          <Database />
          <span>{label}</span>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
  function show(tab: number) {
    setOverview(false);
    setView(tab);
  }
  const mounted = Boolean(disk.uuid && current);
  const currentTitle = current?.model?.replaceAll("_", " ") ?? "Disco externo";
  const title = current?.capacity
    ? (current.model?.split("_")[0] ?? "USB") + " · " + sizeTB(current.capacity)
    : currentTitle;
  const short = disk.uuid ? disk.uuid.slice(0, 8) + "…" + disk.uuid.slice(-6) : "Sin verificar";
  const meter = (
    <div className="tm-meter">
      <progress value={data?.percentage ?? 0} max="100" aria-label="Uso del volumen" />
      <b>{data ? data.percentage + " %" : "Sin lectura"}</b>
    </div>
  );
  const deps = (
    <div className="tm-related">
      <h3>
        <Layers /> Aplicaciones dependientes
      </h3>
      {roles.map((a) => (
        <button type="button" key={a.name} onClick={() => show(3)}>
          <Boxes />
          {a.name}
          <small className={a.status === "running" ? "tm-good" : ""}>
            {appStates[a.status] ?? "Por comprobar"}
          </small>
        </button>
      ))}
      {!roles.length && <p>No hay dependencias confirmadas.</p>}
    </div>
  );
  return (
    <section className="disk-center tm">
      <header className="tm-title">
        {!overview && (
          <button type="button" aria-label="Volver a discos" onClick={() => setOverview(true)}>
            <ArrowLeft />
          </button>
        )}
        {overview ? (
          <p className="tm-lead">Administra tus discos y protege tus datos.</p>
        ) : (
          <div>
            <h2>{title}</h2>
            <small>TerraMaster / Discos</small>
          </div>
        )}
        {!overview && (
          <span className={mounted ? "tm-good" : "tm-tag"}>{mounted ? "Montado" : disk.state}</span>
        )}
        <button
          type="button"
          disabled={loading}
          className="secondary"
          onClick={() => {
            refresh();
            setChanges((c) => c + 1);
            void scan(path);
          }}
        >
          <RefreshCw size={17} /> Actualizar
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {data && disk.uuid && data.percentage >= data.threshold && (
        <p role="alert">Alerta de capacidad · Se alcanzó el umbral del {data.threshold} %.</p>
      )}
      {overview ? (
        <>
          <section className="tm-hero">
            <Cabinet />
            <div>
              <h2>
                TerraMaster D4-320{" "}
                <span className={external.length ? "tm-good" : "tm-tag"}>
                  {external.length ? "USB detectado" : "Sin lectura USB"}
                </span>
              </h2>
              <p>USB · 4 bahías · Discos independientes</p>
              <h3>
                Bahías <small>Posición física sin verificar</small>
              </h3>
              <div className="tm-bays">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n}>
                    <b>Bahía {n}</b>
                    <HardDrive />
                    <small>Sin asignar</small>
                  </div>
                ))}
              </div>
            </div>
          </section>
          <div className="tm-dashboard">
            <article>
              {stats}
              {disk.uuid && (
                <>
                  {meter}
                  <small>
                    Uso del volumen · {formatSize(used)} de {formatSize(disk.total)} · Reserva{" "}
                    {formatSize(disk.reserved)}
                  </small>
                </>
              )}
            </article>
            <article className="tm-protect">
              <h3>
                <ShieldCheck /> Protección de datos
              </h3>
              <p role="alert">
                <ShieldAlert /> Copia independiente sin verificar
              </p>
              <p>Una segunda carpeta en esta unidad no protege frente al fallo físico del disco.</p>
            </article>
            <article>
              <h3>
                <HardDrive /> Discos y volúmenes
              </h3>
              {external.map((d) => (
                <div className="tm-device" key={d.id}>
                  <HardDrive />
                  <b>{d.model?.replaceAll("_", " ") ?? d.id}</b>
                  <span>{sizeTB(d.capacity)}</span>
                  {current?.id === d.id ? (
                    <>
                      <span className="tm-good">{disk.fs} · Montado</span>
                      <button type="button" className="secondary" onClick={() => show(0)}>
                        Ver detalles
                      </button>
                      <button type="button" className="secondary" onClick={() => show(1)}>
                        <Folder />
                        Carpetas
                      </button>
                    </>
                  ) : (
                    <span>Sin registrar</span>
                  )}
                </div>
              ))}
              {!external.length && <p>Sin discos externos identificados.</p>}
            </article>
            <article>{deps}</article>
          </div>
        </>
      ) : (
        <>
          <section className="tm-drive">
            <div className="wd-picture" aria-hidden="true">
              <div>
                <i />
                WD<strong>{current?.capacity ? sizeTB(current.capacity) : ""}</strong>
              </div>
            </div>
            <div>
              <strong className={mounted ? "tm-good" : "tm-tag"}>
                {active.length ? "En uso" : disk.state}
              </strong>
              <p>
                Formato <b>{disk.fs}</b>
              </p>
              <p>
                Montaje <code>{disk.path}</code>
              </p>
              {meter}
              <small>
                {formatSize(used)} utilizados · {formatSize(disk.free)} libres
              </small>
            </div>
            <div>
              <p>
                SMART <span className="tm-tag">Sin lectura</span>
              </p>
              <p>
                UUID{" "}
                <button
                  title={disk.uuid}
                  type="button"
                  disabled={!disk.uuid}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(disk.uuid ?? "");
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2200);
                    } catch {
                      setError("Usa el UUID en Identidad y montaje.");
                    }
                  }}
                >
                  {copied ? "Copiado" : short}
                  {copied ? <Check /> : <Copy />}
                </button>
              </p>
            </div>
          </section>
          <nav aria-label="Información del disco">
            {tabs.map((tab, i) => {
              const Icon = marks[i] ?? Info;
              return (
                <button type="button" key={tab} aria-pressed={i === view} onClick={() => setView(i)}>
                  <Icon />
                  {tab}
                </button>
              );
            })}
          </nav>
          {view === 0 && (
            <>
              {stats}
              {data?.disks.map((d) => (
                <details key={d.id} open={d.external}>
                  <summary>
                    {d.external ? "USB" : "Interno"} · {d.model ?? d.id} · {formatSize(d.capacity)}
                  </summary>
                  <p>
                    {d.vendor} · Serie {d.serial ?? "no disponible"}
                  </p>
                  {d.partitions.map((p) => (
                    <p key={p.id}>
                      {p.id} · {p.fs} · {formatSize(p.capacity)} ·{" "}
                      {p.uuid === disk.uuid && disk.uuid ? "Registrado y montado" : "Sin verificar"}
                      <br />
                      <code>{p.uuid}</code>
                    </p>
                  ))}
                </details>
              ))}
              <label>
                Avisar al alcanzar
                <select
                  value={data?.threshold ?? 80}
                  disabled={loading}
                  onChange={(event) => void scan(path, false, Number(event.target.value))}
                >
                  {[80, 90, 95].map((n) => (
                    <option key={n} value={n}>
                      {n} %
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          {view === 6 && (
            <aside className="tm-safe">
              <h3>
                <ShieldCheck /> Preparar retirada segura
              </h3>
              <p role="alert">
                <CircleAlert />
                {active.length
                  ? "En uso por " + active.map((a) => a.name).join(", ")
                  : "Dependencias del panel sin actividad confirmada."}
              </p>
              <button
                disabled={loading}
                type="button"
                className="primary"
                onClick={() => {
                  setPrepare(!prepare);
                  setChanges((c) => c + 1);
                  void scan(path);
                }}
              >
                {prepare ? "Cancelar" : "Preparar retirada"}
              </button>
              <small>Solo comprobación · No desmonta ni apaga la unidad.</small>
              <p>
                <Info />
                Apagado individual · Sin verificar
              </p>
              <ol>
                <li>Comprobar aplicaciones y procesos</li>
                <li>Detener los servicios dependientes</li>
                <li>Sincronizar las escrituras pendientes</li>
                <li>Verificar el desmontaje del volumen</li>
                <li>Confirmar aislamiento del adaptador USB</li>
              </ol>
              {prepare && (
                <>
                  <ul>
                    <li>Identidad · {disk.uuid ? "Montaje registrado" : "Bloqueado"}</li>
                    <li>Servicios · {active.length} dependencias activas o sin verificar</li>
                    <li>Bloquear escrituras y sincronizar</li>
                    <li>Comprobar procesos y desmontaje</li>
                  </ul>
                  <p role="alert">
                    Comprobación de seguridad completada. El volumen sigue montado y no está listo para
                    extraer. El puente USB no acredita aislamiento eléctrico por bahía.
                  </p>
                </>
              )}
            </aside>
          )}
          {(view === 1 || view === 2) && (
            <div className="disk-files">
              {disk.uuid && data ? (
                <DiskExplorer
                  trashOnly={view === 2}
                  showTrash={() => setView(2)}
                  key={disk.uuid + (view === 2 ? "trash" : "files")}
                  uuid={disk.uuid}
                  csrf={csrf}
                  root={disk.path ?? ""}
                  model={current?.model?.replaceAll("_", " ") ?? "WD"}
                  data={data}
                  busy={loading}
                  path={path}
                  scan={scan}
                  owner={folder ? (app?.name ?? "Sin despliegue asociado") : undefined}
                />
              ) : (
                <p>Se necesita un montaje registrado y verificado para explorar.</p>
              )}
            </div>
          )}
          {view === 3 && (
            <>
              <h3>
                <Database /> Aplicaciones asociadas
              </h3>
              {roles.map((a) => (
                <details key={a.name}>
                  <summary>
                    {a.name} · {Object.keys(a.images).length} servicios registrados
                  </summary>
                  <code>
                    {disk.path}/deployments/{(a.native ?? a.data)?.folder}
                  </code>
                  {Object.keys(a.images).map((k) => (
                    <p key={k}>{k}</p>
                  ))}
                </details>
              ))}
              {!roles.length && <p>Sin asociaciones verificadas.</p>}
            </>
          )}
          {view === 4 && (
            <article>
              <h3>
                <Activity /> Salud de la unidad
              </h3>
              <dl>
                {Object.entries({
                  Identidad: mounted ? "UUID verificado" : disk.state,
                  Formato: disk.fs,
                  "Umbral de ocupación": data ? data.threshold + " %" : "Sin lectura",
                  "Lectura SMART": "Sin verificar",
                  "Horas encendido": "Sin lectura",
                  Temperatura: "Sin sensor accesible",
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <p>
                El control individual de energía permanece bloqueado hasta verificar el aislamiento USB.
              </p>
            </article>
          )}
          {view === 5 && (
            <article>
              <h3>
                <History /> Historial de la unidad
              </h3>
              {data?.events
                .slice()
                .reverse()
                .map((v) => (
                  <p key={v.at}>
                    {new Date(v.at).toLocaleString("es")} · {v.message}
                  </p>
                ))}
            </article>
          )}
        </>
      )}
    </section>
  );
}
