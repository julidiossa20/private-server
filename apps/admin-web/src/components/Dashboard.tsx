import {
  Activity,
  CircleAlert,
  Cpu,
  Database,
  HardDrive,
  Layers3,
  MemoryStick,
  Network,
  Server,
  Terminal,
  Thermometer,
  Timer,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../services/api";
import type { Host } from "../services/api";

export function formatSize(bytes: number | null | undefined) {
  return typeof bytes === "number"
    ? `${(bytes / 1024 ** 3).toLocaleString("es", { maximumFractionDigits: 1 })} GiB`
    : "Sin lectura";
}

export function Status({ children }: { children: string }) {
  return (
    <span
      className={
        "status " +
        (children === "operativo"
          ? "healthy"
          : children === "detenido" || children === "degradado"
            ? "warn"
            : "muted-state")
      }
    >
      <span />
      {children}
    </span>
  );
}

export function Card({
  icon,
  label,
  value,
  detail,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
  detail?: string;
}) {
  return (
    <article className="metric-card">
      <div className="tile-icon">{icon}</div>
      <div>
        <h3>{label}</h3>
        <div className="metric-value">{value}</div>
        {detail && <small>{detail}</small>}
      </div>
    </article>
  );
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

export function Dashboard({ host, error }: { host?: Host; error?: string }) {
  const [disk, setDisk] = useState("Consultando");
  const [apps, setApps] = useState<{ name: string; status: string }[]>();
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    void api<{ state: string }>("/storage", { signal })
      .then((d) => setDisk(d.state))
      .catch(() => setDisk("Sin lectura"));
    void api<{ name: string; status: string }[]>("/deployments", { signal })
      .then((items) => setApps(items.filter((i) => i.status !== "retired")))
      .catch(() => setApps(undefined));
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
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error} Se muestran las últimas lecturas.
        </p>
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
          value={`${Math.floor(host.uptime / 3600)} h ${Math.floor((host.uptime % 3600) / 60)} min`}
          detail={host.kernel}
        />
      </div>
      <h2 className="section-title">Servicios de infraestructura</h2>
      <div className="card-grid">
        <Card icon={<Layers3 />} label="Docker Engine" value={<Status>{host.services.docker}</Status>} />
        <Card icon={<Network />} label="Nginx" value={<Status>{host.services.nginx}</Status>} />
        <Card icon={<Terminal />} label="SSH" value={<Status>{host.services.ssh}</Status>} />
        <Card
          icon={<CircleAlert />}
          label="Brume 3"
          value={<Status>sin integración</Status>}
          detail="Gestión en el router"
        />
      </div>
      <h2 className="section-title">Recursos</h2>
      <div className="card-grid">
        <Card
          icon={<Cpu />}
          label="CPU"
          value={host.cpuUsage === null ? "Calculando…" : `${host.cpuUsage} %`}
          detail={`${host.cores} núcleos lógicos`}
        />
        <Card
          icon={<MemoryStick />}
          label="RAM disponible"
          value={formatSize(host.memory.available)}
          detail={`Total ${formatSize(host.memory.total)}`}
        />
        <Card
          icon={<HardDrive />}
          label="Disco del sistema libre"
          value={formatSize(host.disk?.free)}
          detail={`Total ${formatSize(host.disk?.total)}`}
        />
        <Card
          icon={<Thermometer />}
          label="Temperatura máxima"
          value={hottest === null ? "Sin lectura" : `${hottest} °C`}
          detail={`${host.temperatures.length} zonas térmicas`}
        />
        <Card
          icon={<Activity />}
          label="Swap libre"
          value={formatSize(host.swap?.free)}
          detail={`Total ${formatSize(host.swap?.total)}`}
        />
        <Card icon={<Database />} label="TerraMaster" value={<Status>{disk}</Status>} />
      </div>
      <h2 className="section-title">Aplicaciones</h2>
      <div className="card-grid">
        {apps?.map((a) => (
          <Card
            key={a.name}
            icon={<Layers3 />}
            label={a.name}
            value={
              <Status>
                {(
                  {
                    running: "En marcha",
                    stopped: "Detenida",
                    installing: "En curso",
                    failed: "Fallida",
                    degraded: "Degradada",
                  } as Record<string, string>
                )[a.status] ?? "Revisar"}
              </Status>
            }
          />
        ))}
        {!apps?.length && <p>{apps ? "Sin aplicaciones activas" : "Sin datos del ejecutor"}</p>}
      </div>
    </>
  );
}
