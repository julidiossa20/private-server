import { useEffect, useState } from "react";
import {
  HardDrive,
  Folder,
  Lock,
  File,
  ShieldCheck,
  Database,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import { api } from "../services/api";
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
type Entry = {
  name: string;
  folder: boolean;
  mode: string;
  modified: string;
  bytes?: number;
  locked: boolean;
};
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
const tabs = ["Resumen", "Carpetas", "Aplicaciones", "Salud", "Historial"];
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
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lectura bloqueada.");
      setData(undefined);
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
  return (
    <section className="disk-center">
      <header>
        <span className="disk-icon">
          <HardDrive size={36} />
        </span>
        <div>
          <h2>{current?.model?.replaceAll("_", " ") ?? "Almacenamiento externo"}</h2>
          <small>
            {disk.fs} · {disk.path}
          </small>
        </div>
        <button
          type="button"
          className="secondary"
          title="Actualizar inventario"
          disabled={loading}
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
      {data && disk.uuid && (
        <>
          <progress max="100" value={data.percentage} aria-label="Ocupación" />
          <strong>{data.percentage} % ocupado</strong>
          {data.percentage >= data.threshold && (
            <p role="alert">Alerta de capacidad · Se alcanzó el umbral del {data.threshold} %.</p>
          )}
          <div className="space-stats">
            {Object.entries({
              Total: disk.total,
              Utilizado: used,
              Reservado: disk.reserved,
              Disponible: disk.free,
            }).map(([label, bytes]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{formatSize(bytes)}</strong>
              </div>
            ))}
          </div>
        </>
      )}
      <nav aria-label="Información del disco">
        {tabs.map((tab, i) => (
          <button type="button" key={tab} aria-pressed={i === view} onClick={() => setView(i)}>
            {tab}
          </button>
        ))}
      </nav>
      {view === 0 && (
        <>
          <h3>Cuatro bahías</h3>
          <div className="bays">
            {[1, 2, 3, 4].map((n) => (
              <div key={n}>
                <HardDrive />
                <b>Bahía {n}</b>
                <small>Sin asignar</small>
              </div>
            ))}
          </div>
          <p>{external.length} discos USB detectados · Posición física sin verificar.</p>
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
      {view === 1 && (
        <div className="disk-columns">
          <article>
            <h3>
              <Folder /> Explorador · Solo lectura
            </h3>
            <div className="disk-path">
              <button type="button" disabled={loading} onClick={() => void scan([])}>
                Raíz
              </button>
              {path.map((part, i) => (
                <button
                  disabled={loading}
                  type="button"
                  key={i + part}
                  onClick={() => void scan(path.slice(0, i + 1))}
                >
                  <ChevronRight size={14} />
                  {part}
                </button>
              ))}
            </div>
            {disk.uuid && (
              <>
                <code>
                  {disk.path}/{path.join("/")}
                </code>
                {folder && <p>{app ? "Aplicación · " + app.name : "Sin despliegue asociado"}</p>}
                <button
                  type="button"
                  disabled={loading}
                  className="secondary"
                  onClick={() => void scan(path, true)}
                >
                  {loading
                    ? "Consultando…"
                    : data?.bytes !== undefined
                      ? formatSize(data.bytes)
                      : "Calcular tamaño"}
                </button>
              </>
            )}
            {data?.items.map((f) => (
              <div className="disk-file" key={f.name}>
                <button
                  type="button"
                  disabled={loading || f.locked || !f.folder}
                  onClick={() => void scan([...path, f.name])}
                  title={f.locked ? "Contenido protegido" : f.name}
                >
                  {f.locked ? <Lock /> : f.folder ? <Folder /> : <File />}
                  {f.name}
                </button>
                <small>
                  {f.folder ? "Carpeta" : formatSize(f.bytes)} · {f.mode}
                  <br />
                  {new Date(f.modified).toLocaleDateString("es")}
                </small>
              </div>
            ))}
            {data?.limited && <p>Vista limitada a 300 entradas.</p>}
          </article>
          <aside>
            <h3>
              <ShieldCheck /> Retirada segura
            </h3>
            <p>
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
                void scan([]);
              }}
            >
              {prepare ? "Cerrar verificación" : "Simular retirada"}
            </button>
            {prepare && (
              <>
                <ol>
                  <li>Identidad · {disk.uuid ? "Montaje registrado" : "Bloqueado"}</li>
                  <li>Servicios · {active.length} pendientes de comprobar</li>
                  <li>Bloquear escrituras y sincronizar</li>
                  <li>Comprobar procesos y desmontaje</li>
                </ol>
                <p role="alert">
                  Retirada bloqueada. No se ha desmontado el volumen. El puente USB no acredita
                  aislamiento eléctrico por bahía.
                </p>
              </>
            )}
          </aside>
        </div>
      )}
      {view === 2 && (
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
      {view === 3 && (
        <>
          <h3>Salud de la unidad</h3>
          <p>Temperatura, SMART y horas de uso · Sin lectura disponible</p>
          <p>Suspensión y apagado por bahía bloqueados hasta verificar compatibilidad.</p>
        </>
      )}
      {view === 4 && (
        <>
          {data?.events
            .slice()
            .reverse()
            .map((v) => (
              <p key={v.at}>
                {new Date(v.at).toLocaleString("es")} · {v.message}
              </p>
            ))}
        </>
      )}
    </section>
  );
}
