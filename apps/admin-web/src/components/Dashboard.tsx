import {
  Activity,
  Cpu,
  Database,
  HardDrive,
  Layers3,
  MemoryStick,
  MoreVertical,
  Network,
  RefreshCw,
  Server,
  Terminal,
  Thermometer,
  Timer,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { Host } from "../services/api";
import { api } from "../services/api";

export function formatSize(bytes: number | null | undefined) {
  return typeof bytes === "number"
    ? `${(bytes / 1024 ** 3).toLocaleString("es", { maximumFractionDigits: 1 })} GiB`
    : "Sin lectura";
}

type Tone = "healthy" | "warn" | "danger" | "info" | "muted-state";

export function Status({ children, tone }: { children: string; tone?: Tone }) {
  return (
    <span
      className={
        "status " +
        (tone ??
          (children === "operativo"
            ? "healthy"
            : children === "detenido" || children === "degradado"
              ? "warn"
              : "muted-state"))
      }
    >
      <span />
      {children.charAt(0).toUpperCase() + children.slice(1)}
    </span>
  );
}

const serviceStates: Record<string, [string, Tone]> = {
  active: ["activo", "healthy"],
  activating: ["iniciando", "info"],
  reloading: ["recargando", "info"],
  deactivating: ["deteniéndose", "warn"],
  inactive: ["inactivo", "warn"],
  failed: ["fallido", "danger"],
  operativo: ["activo", "healthy"],
  detenido: ["detenido", "warn"],
  degradado: ["fallido", "danger"],
  "no disponible": ["no instalado", "muted-state"],
};

/** Translates a systemd unit state into a labelled badge. */
export function ServiceStatus({ state }: { state: string }) {
  const [label, tone] = serviceStates[state] ?? [state || "sin lectura", "muted-state" as Tone];
  return <Status tone={tone}>{label}</Status>;
}

export function formatUptime(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days ? `${days} d ${hours} h` : `${hours} h ${minutes} min`;
}

export function Card({
  icon,
  label,
  value,
  detail,
  meter,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  detail?: string;
  /** Used percentage (0-100) drawn as a bar under the value. */
  meter?: number | null;
}) {
  const level = typeof meter === "number" ? Math.min(100, Math.max(0, meter)) : undefined;
  return (
    <article className={"metric-card" + (level === undefined ? "" : " with-meter")}>
      <div className="tile-icon">{icon}</div>
      <div>
        <h3>{label}</h3>
        <div className="metric-value">{value}</div>
        {level !== undefined && (
          <div
            className={"progress-bar" + (level >= 90 ? " danger" : level >= 75 ? " warn" : "")}
            aria-hidden="true"
          >
            <span style={{ width: level + "%" }} />
          </div>
        )}
        {detail && <small>{detail}</small>}
      </div>
    </article>
  );
}

const appStates: Record<string, [string, Tone]> = {
  running: ["Activo", "healthy"],
  stopped: ["Detenida", "muted-state"],
  installing: ["En curso", "info"],
  failed: ["Fallida", "danger"],
  degraded: ["Degradada", "warn"],
};
type DashboardApp = { name: string; status: string; applicationUrl?: string | null };
type UpdateSummary = {
  installed: { commit: string; builtAt: string } | null;
  status: { available?: { packageReady: boolean; commit?: string; totalChanges: number } } | null;
};

function percent(used: number | null | undefined, total: number | null | undefined) {
  return typeof used === "number" && typeof total === "number" && total > 0
    ? (used * 100) / total
    : null;
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="empty">
      <Layers3 size={43} strokeWidth={1.5} />
      <h2>{title}</h2>
      <p>{children}</p>
    </div>
  );
}

export function Dashboard({
  host,
  error,
  onNavigate,
}: {
  host?: Host;
  error?: string;
  onNavigate: (section: "aplicaciones" | "configuracion") => void;
}) {
  const [disk, setDisk] = useState("Consultando");
  const [apps, setApps] = useState<DashboardApp[]>();
  const [update, setUpdate] = useState<UpdateSummary>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void api<{ state: string }>("/storage", { signal })
      .then((d) => setDisk(d.state))
      .catch(() => setDisk("Sin lectura"));
    void api<DashboardApp[]>("/deployments", { signal })
      .then((items) => setApps(items.filter((i) => i.status !== "retired")))
      .catch(() => setApps(undefined));
    void api<UpdateSummary>("/system/updates", { signal })
      .then(setUpdate)
      .catch(() => setUpdate(undefined));
    return () => controller.abort();
  }, [host?.uptime]);
  if (!host)
    return (
      <p className={error ? "error" : "loading"} role={error ? "alert" : "status"}>
        {error ?? "Consultando el servidor…"}
      </p>
    );
  const hottest = host.temperatures.length
    ? Math.max(...host.temperatures.map((zone) => zone.celsius))
    : null;
  const available = update?.status?.available;
  const updateReady =
    available?.packageReady && available.commit && available.commit !== update?.installed?.commit;
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error} Se muestran las últimas lecturas.
        </p>
      )}
      {updateReady && (
        <div className="update-notice" role="status">
          <RefreshCw size={20} />
          <div>
            <b>Nueva actualización de Private Server disponible</b>
            <small>
              {available.totalChanges === 1
                ? "1 cambio listo para instalar."
                : `${available.totalChanges} cambios listos para instalar.`}
            </small>
          </div>
          <button type="button" className="secondary" onClick={() => onNavigate("configuracion")}>
            Ver actualización
          </button>
        </div>
      )}
      <div className="overview">
        <article className="host-card">
          <div className="host-emblem">
            <Server size={40} strokeWidth={1.5} />
          </div>
          <div className="host-description">
            <span>Servidor dedicado</span>
            <h2>{host.hostname}</h2>
            <Status>operativo</Status>
          </div>
          <dl>
            {update?.installed && (
              <div>
                <dt>Versión instalada</dt>
                <dd>
                  {update.installed.commit.slice(0, 7)} ·{" "}
                  {new Date(update.installed.builtAt).toLocaleDateString("es")}
                </dd>
              </div>
            )}
            <div>
              <dt>Procesador</dt>
              <dd>{host.processor ?? "Sin lectura"}</dd>
            </div>
            <div>
              <dt>Memoria</dt>
              <dd>{formatSize(host.memory.total)}</dd>
            </div>
            <div>
              <dt>Sistema</dt>
              <dd>{host.os}</dd>
            </div>
          </dl>
        </article>
        <Card
          icon={<Timer />}
          label="Tiempo activo"
          value={formatUptime(host.uptime)}
          detail={"Último arranque " + new Date(Date.now() - host.uptime * 1000).toLocaleString("es")}
        />
      </div>
      <h2 className="section-title">Servicios de infraestructura</h2>
      <div className="card-grid">
        <Card
          icon={<Layers3 />}
          label="Docker Engine"
          value={<ServiceStatus state={host.services.docker} />}
        />
        <Card icon={<Network />} label="Nginx" value={<ServiceStatus state={host.services.nginx} />} />
        <Card icon={<Terminal />} label="SSH" value={<ServiceStatus state={host.services.ssh} />} />
        <Card
          icon={<Server />}
          label="Ejecutor del panel"
          value={<ServiceStatus state={host.services.executor ?? ""} />}
        />
      </div>
      <h2 className="section-title">Recursos</h2>
      <div className="card-grid resources">
        <Card
          icon={<Cpu />}
          label="CPU"
          value={host.cpuUsage === null ? "Calculando…" : `${host.cpuUsage} %`}
          meter={host.cpuUsage}
          detail={`${host.cores} núcleos lógicos`}
        />
        <Card
          icon={<MemoryStick />}
          label="RAM disponible"
          value={formatSize(host.memory.available)}
          meter={
            host.memory.available === null
              ? null
              : percent(host.memory.total - host.memory.available, host.memory.total)
          }
          detail={`Total ${formatSize(host.memory.total)}`}
        />
        <Card
          icon={<HardDrive />}
          label="Disco del sistema libre"
          value={formatSize(host.disk?.free)}
          meter={host.disk ? percent(host.disk.total - host.disk.free, host.disk.total) : null}
          detail={`Total ${formatSize(host.disk?.total)}`}
        />
        <Card
          icon={<Thermometer />}
          label="Temperatura máxima"
          value={hottest === null ? "Sin lectura" : `${hottest} °C`}
          detail={`${host.temperatures.length} ${host.temperatures.length === 1 ? "zona térmica" : "zonas térmicas"}`}
        />
        {Boolean(host.swap?.total) && (
          <Card
            icon={<Activity />}
            label="Swap libre"
            value={formatSize(host.swap?.free)}
            detail={`Total ${formatSize(host.swap?.total)}`}
          />
        )}
        <Card icon={<Database />} label="TerraMaster" value={<Status>{disk}</Status>} />
      </div>
      <h2 className="section-title">Aplicaciones</h2>
      {apps?.length ? (
        <ul className="app-list">
          {apps.map((item) => {
            const [label, tone] = appStates[item.status] ?? ["Revisar", "warn"];
            return (
              <li key={item.name}>
                <span className="tile-icon">
                  <Layers3 />
                </span>
                <b>{item.name}</b>
                <Status tone={tone}>{label}</Status>
                <details className="row-menu">
                  <summary aria-label={"Acciones de " + item.name}>
                    <MoreVertical size={18} />
                  </summary>
                  <div role="menu">
                    <button type="button" role="menuitem" onClick={() => onNavigate("aplicaciones")}>
                      Ver en Aplicaciones
                    </button>
                    {item.applicationUrl && (
                      <a role="menuitem" href={item.applicationUrl} target="_blank" rel="noreferrer">
                        Abrir aplicación
                      </a>
                    )}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="loading">{apps ? "Sin aplicaciones activas." : "Sin datos del ejecutor."}</p>
      )}
    </>
  );
}
