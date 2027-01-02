import {
  Activity,
  AppWindow,
  ArrowLeft,
  Boxes,
  Check,
  Copy,
  Database,
  Folder,
  HardDrive,
  History,
  Info,
  Layers,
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

type Smart = {
  available: boolean;
  passed?: boolean;
  temperature?: number;
  powerOnHours?: number;
  reallocated?: number;
  pending?: number;
  uncorrectable?: number;
  deviceType?: string;
  message?: string;
  warnings: string[];
};
type Part = Unit & { label?: string; mountpoints?: string[]; role?: string };
type Drive = Unit & {
  partitions: Part[];
  external: boolean;
  transport?: string;
  role?: string;
  unformatted?: boolean;
  sharedSerial?: boolean;
  smart?: Smart;
};

import { DiskExplorer, type DiskEntry as Entry } from "./DiskExplorer";

type Data = {
  disks: Drive[];
  smartCheckedAt?: string;
  smartctl?: boolean;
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
const tabs = ["Resumen", "Carpetas", "Papelera", "Aplicaciones", "Salud", "Historial"];
const marks = [Info, Folder, Trash2, AppWindow, Activity, History];
const sizeTB = (n: number) =>
  n >= 1e12
    ? new Intl.NumberFormat("es", { maximumFractionDigits: 2 }).format(n / 1e12) + " TB"
    : new Intl.NumberFormat("es", { maximumFractionDigits: 0 }).format(n / 1e9) + " GB";
const roleLabels: Record<string, string> = {
  almacenamiento: "Almacenamiento del panel",
  sistema: "Disco del sistema",
  importación: "Montado para importar",
  "en uso": "Montado fuera del panel",
};
function roleLabel(d: Drive, registered: boolean) {
  if (d.role && roleLabels[d.role]) return roleLabels[d.role];
  if (registered) return roleLabels.almacenamiento;
  if (d.unformatted) return "Sin formato";
  return "Sin montar";
}
const transports: Record<string, string> = { usb: "USB", sata: "SATA", nvme: "NVMe", ata: "ATA" };
function smartText(smart?: Smart) {
  if (!smart) return "SMART sin leer";
  if (!smart.available) return "SMART · " + (smart.message ?? "sin datos");
  return [
    smart.passed === false
      ? "SMART con fallo"
      : smart.warnings.length
        ? "SMART con avisos"
        : "SMART correcto",
    smart.temperature !== undefined ? smart.temperature + " °C" : "",
    smart.powerOnHours !== undefined ? smart.powerOnHours.toLocaleString("es") + " h encendido" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
function smartTone(smart?: Smart) {
  return smart?.available && smart.passed !== false && !smart.warnings.length ? "tm-good" : "tm-tag";
}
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
  const [reading, setReading] = useState(false);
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
  async function readSmart() {
    setReading(true);
    setError("");
    try {
      await api("/deployments/storage/smart", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: "{}",
      });
      await scan(path);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo leer SMART.");
    } finally {
      setReading(false);
    }
  }
  const external = data?.disks.filter((d) => d.external) ?? [];
  const internal = data?.disks.filter((d) => !d.external) ?? [];
  const current = data?.disks.find((d) => d.partitions.some((p) => p.uuid === disk.uuid && disk.uuid));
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
        "Discos USB": String(external.length),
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
                  {external.length
                    ? external.length + (external.length === 1 ? " disco USB" : " discos USB")
                    : "Sin discos USB"}
                </span>
              </h2>
              <p>USB · 4 bahías · Discos independientes</p>
              {data && external.length < 4 && (
                <p className="tm-hint">
                  El sistema operativo ve {external.length} {external.length === 1 ? "disco" : "discos"}{" "}
                  por USB. Si hay más bahías ocupadas, comprueba que la caja esté encendida, con su
                  fuente de alimentación y en modo de discos independientes, y pulsa «Actualizar». Los
                  discos sin formato también aparecen aquí.
                </p>
              )}
            </div>
          </section>
          <div className="tm-dashboard">
            <article>
              {stats}
              {disk.uuid && (
                <>
                  {meter}
                  <small>
                    Uso del volumen · {formatSize(used)} de {formatSize(disk.total)}
                    {typeof disk.reserved === "number" && ` · Reserva ${formatSize(disk.reserved)}`}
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
            <article className="tm-detected">
              <h3>
                <HardDrive /> Discos detectados
                <button
                  type="button"
                  className="secondary"
                  disabled={reading || loading}
                  onClick={() => void readSmart()}
                >
                  <Activity size={16} /> {reading ? "Leyendo SMART…" : "Leer SMART"}
                </button>
              </h3>
              {[...external, ...internal].map((d) => (
                <div className="tm-device" key={d.id}>
                  <HardDrive />
                  <div className="tm-device-info">
                    <b>{d.model ?? d.id}</b>
                    <small>
                      {[
                        transports[d.transport ?? ""] ?? (d.external ? "USB" : "Interno"),
                        sizeTB(d.capacity),
                        "/dev/" + d.id,
                        d.sharedSerial
                          ? "serie compartida por el puente USB"
                          : d.serial
                            ? "serie " + d.serial
                            : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                    <small>
                      {d.unformatted
                        ? "Sin particiones ni sistema de archivos · el panel no formatea discos"
                        : d.partitions
                            .map(
                              (p) =>
                                p.id +
                                " " +
                                (p.fs ?? "sin formato") +
                                (p.label ? " «" + p.label + "»" : "") +
                                " " +
                                sizeTB(p.capacity),
                            )
                            .join(" · ") || (d.fs ? d.fs + " sin particiones" : "Sin particiones")}
                    </small>
                    <small className={smartTone(d.smart)}>{smartText(d.smart)}</small>
                    {d.smart?.warnings.map((w) => (
                      <small key={w} role="alert">
                        {w}
                      </small>
                    ))}
                  </div>
                  <span
                    className={
                      (d.role && d.role !== "libre") || current?.id === d.id ? "tm-good" : "tm-tag"
                    }
                  >
                    {roleLabel(d, current?.id === d.id)}
                  </span>
                  {current?.id === d.id && (
                    <>
                      <button type="button" className="secondary" onClick={() => show(0)}>
                        Ver detalles
                      </button>
                      <button type="button" className="secondary" onClick={() => show(1)}>
                        <Folder />
                        Carpetas
                      </button>
                    </>
                  )}
                  {d.role === "libre" && d.partitions.some((p) => p.fs && p.uuid) && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        const target =
                          document.querySelector<HTMLDetailsElement>("details.local-imports");
                        if (!target) return;
                        target.open = true;
                        target.scrollIntoView({ behavior: "smooth" });
                      }}
                    >
                      Montar en solo lectura
                    </button>
                  )}
                </div>
              ))}
              {data && !data.disks.length && <p>Sin discos identificados.</p>}
              {data?.smartCheckedAt && (
                <small>Última lectura SMART {new Date(data.smartCheckedAt).toLocaleString("es")}</small>
              )}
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
                SMART <span className={smartTone(current?.smart)}>{smartText(current?.smart)}</span>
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
              {data?.disks
                .filter((d) => d.id === current?.id)
                .map((d) => (
                  <details key={d.id} open>
                    <summary>
                      {d.external ? "USB" : "Interno"} · {d.model ?? d.id} · {formatSize(d.capacity)}
                    </summary>
                    <p>
                      {d.vendor} · Serie {d.serial ?? "no disponible"}
                    </p>
                    {d.partitions.map((p) => (
                      <p key={p.id}>
                        {p.id} · {p.fs ?? "sin formato"} · {formatSize(p.capacity)} ·{" "}
                        {p.uuid === disk.uuid && disk.uuid
                          ? "Registrado y montado"
                          : p.mountpoints?.length
                            ? "Montado en " + p.mountpoints.join(", ")
                            : "Sin montar"}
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
                  "Lectura SMART": current?.smart
                    ? current.smart.available
                      ? current.smart.passed === false
                        ? "Fallo"
                        : "Correcta"
                      : (current.smart.message ?? "Sin datos")
                    : "Sin leer · pulsa «Leer SMART» en la vista general",
                  Temperatura:
                    current?.smart?.temperature !== undefined
                      ? current.smart.temperature + " °C"
                      : "Sin lectura",
                  "Horas encendido":
                    current?.smart?.powerOnHours !== undefined
                      ? current.smart.powerOnHours.toLocaleString("es") + " h"
                      : "Sin lectura",
                  "Sectores reasignados": current?.smart?.reallocated ?? "Sin lectura",
                  "Sectores pendientes": current?.smart?.pending ?? "Sin lectura",
                  "Tipo de acceso": current?.smart?.deviceType ?? "Automático",
                }).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              {current?.smart?.warnings.map((w) => (
                <p key={w} role="alert">
                  {w}
                </p>
              ))}
              {data?.smartCheckedAt && (
                <small>Última lectura {new Date(data.smartCheckedAt).toLocaleString("es")}</small>
              )}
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
