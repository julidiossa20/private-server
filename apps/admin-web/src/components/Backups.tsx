import { Archive, Database, History, RotateCcw, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../services/api";
import { Card, formatSize } from "./Dashboard";
import type { DiskReport } from "./SystemDisk";

type Disk = { state: string; uuid?: string; total?: number; free?: number };
type Project = {
  name: string;
  status: string;
  data?: { folder: string; volumes: { service: string; folder: string; target: string }[] };
};
type Reading<T> = T | "error" | undefined;

const recoveryTitles = [
  "Puntos PostgreSQL",
  "Historial de actualizaciones",
  "Configuraciones archivadas",
];
const texts = {
  risk:
    "Los datos persistentes viven en TerraMaster y hoy no existe una segunda copia en otro " +
    "dispositivo. " +
    "Si ese disco falla, no hay una copia de la que recuperar. Una copia guardada en el mismo disco " +
    "no protege ante su avería.",
  next:
    "Para activar las copias se necesita un segundo dispositivo de almacenamiento conectado " +
    "al servidor " +
    "y una restauración de prueba verificada. Mientras tanto no se ejecuta ninguna copia automática, " +
    "tampoco durante los despliegues.",
  points:
    "Son copias temporales de bases de datos y configuraciones que se crean antes de una " +
    "actualización " +
    "con migraciones. Se guardan en el disco interno del servidor y sirven para volver a la revisión " +
    "anterior, no para protegerse de la pérdida de un disco.",
  manage: "Se gestionan en Almacenamiento del sistema.",
  restore:
    "Sin destino independiente no hay copias que restaurar. Ante un fallo de TerraMaster, sigue el " +
    "procedimiento de recuperación del almacenamiento: comprueba la identidad del disco por UUID y no " +
    "inicialices bases de datos vacías encima de datos existentes.",
};

function read<T>(path: string, signal: AbortSignal, set: (value: Reading<T>) => void) {
  void api<T>(path, { signal })
    .then(set)
    .catch(() => {
      if (!signal.aborted) set("error");
    });
}

function volumes(project: Project) {
  return (project.data?.volumes ?? [])
    .map((volume) => `${volume.service} → ${volume.target}`)
    .join(", ");
}

export function Backups() {
  const [disk, setDisk] = useState<Reading<Disk>>();
  const [projects, setProjects] = useState<Reading<Project[]>>();
  const [system, setSystem] = useState<Reading<DiskReport>>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    read<Disk>("/storage", controller.signal, setDisk);
    read<Project[]>("/deployments", controller.signal, setProjects);
    read<DiskReport>("/deployments/storage/system", controller.signal, setSystem);
    return () => controller.abort();
  }, [attempt]);

  const persistent = Array.isArray(projects) ? projects.filter((project) => project.data) : [];
  const mounted = disk && disk !== "error" && disk.state === "operativo" ? disk : undefined;
  const used =
    mounted?.total !== undefined && mounted.free !== undefined
      ? mounted.total - mounted.free
      : undefined;
  const recovery =
    system && system !== "error"
      ? (system.usage ?? [])
          .filter((row) => !row.outside && recoveryTitles.includes(row.title))
          .reduce((sum, row) => sum + (row.bytes ?? 0), 0)
      : undefined;
  const diskDetail =
    disk === "error"
      ? "No se pudo consultar TerraMaster"
      : disk && !mounted
        ? `TerraMaster: ${disk.state}`
        : "Ocupado en TerraMaster";

  return (
    <section className="backups" aria-labelledby="backups-destination">
      <article className="backups-alert">
        <ShieldAlert size={28} aria-hidden="true" />
        <div>
          <h2 id="backups-destination">No hay un destino de copia independiente</h2>
          <p>{texts.risk}</p>
          <p>{texts.next}</p>
        </div>
      </article>

      <h2 className="section-title">Estado</h2>
      <div className="card-grid">
        <Card
          icon={<Archive />}
          label="Destino"
          value={
            <span className="status warn">
              <span />
              Sin configurar
            </span>
          }
          detail="Ningún dispositivo independiente registrado"
        />
        <Card icon={<History />} label="Última copia" value="Ninguna" detail="Sin historial de copias" />
        <Card
          icon={<Database />}
          label="Datos por proteger"
          value={disk === undefined ? "Consultando…" : formatSize(used)}
          detail={diskDetail}
        />
        <Card
          icon={<RotateCcw />}
          label="Conservación"
          value="Sin definir"
          detail="Se fijará al configurar el destino"
        />
      </div>

      <h2 className="section-title">Datos incluidos en una copia</h2>
      {projects === undefined && <p role="status">Consultando aplicaciones…</p>}
      {projects === "error" && (
        <p className="error" role="alert">
          No se pudieron consultar las aplicaciones.
        </p>
      )}
      {Array.isArray(projects) &&
        (persistent.length ? (
          <div className="table-box">
            <table>
              <thead>
                <tr>
                  <th>Aplicación</th>
                  <th>Carpeta en TerraMaster</th>
                  <th>Volúmenes</th>
                </tr>
              </thead>
              <tbody>
                {persistent.map((project) => (
                  <tr key={project.name}>
                    <td>{project.name}</td>
                    <td>
                      <code>{project.data?.folder}</code>
                    </td>
                    <td>{volumes(project)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Ninguna aplicación declara datos persistentes en TerraMaster.</p>
        ))}

      <h2 className="section-title">Puntos de recuperación de despliegues</h2>
      <p>{texts.points}</p>
      <p className="backups-figure" role="status">
        {system === undefined
          ? "Midiendo el disco interno…"
          : system === "error"
            ? "No se pudo medir el disco interno."
            : `Ocupan ${formatSize(recovery)} en el disco interno. ${texts.manage}`}
      </p>

      <h2 className="section-title">Restauración</h2>
      <p>{texts.restore}</p>
      <button type="button" className="secondary" onClick={() => setAttempt((value) => value + 1)}>
        Comprobar de nuevo
      </button>
    </section>
  );
}
