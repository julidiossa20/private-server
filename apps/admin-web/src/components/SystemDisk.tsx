import { RefreshCw, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../services/api";
import { formatSize } from "./Dashboard";
import { ResidualCleanup } from "./ResidualCleanup";
import { StorageOverview } from "./StorageOverview";
import "./system-disk.css";

export type DiskReport = {
  limits?: number[] | null;
  usage?: { title: string; outside: boolean; bytes: number | null }[];
  archives: { id: string; key: string; bytes: number }[] | null;
  total: number;
  used: number;
  available: number;
  free: number;
  external: string | null;
  networks: number | null;
  zone: "system" | "external" | "unknown" | "other";
  docker: null | {
    layers: number;
    images: number;
    shared: number | null;
    writable: number | null;
    cacheSize: number;
    estimate: number;
    unlinkedImages: number;
    dangling?: number;
    danglingBytes?: number;
    volumes: number;
    unusedVolumes: number;
    services: {
      id: string;
      project: string;
      image: string;
      state: string;
      service: string;
      size: number | null;
    }[];
  };
};
const key = "server-disk-thresholds";
function thresholds() {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      Array.isArray(saved) &&
      saved.length === 3 &&
      saved.every((v, i) => Number.isInteger(v) && v > 0 && v <= 100 && (!i || saved[i - 1] < v))
    )
      return saved as number[];
  } catch {}
  return [70, 85, 95];
}

function archiveSize(bytes: number) {
  if (bytes >= 1024 ** 3) return formatSize(bytes);
  const unit = bytes >= 1024 ** 2 ? "MiB" : bytes >= 1024 ? "KiB" : "B";
  const scale = unit === "MiB" ? 1024 ** 2 : unit === "KiB" ? 1024 : 1;
  return (bytes / scale).toLocaleString("es", { maximumFractionDigits: 2 }) + " " + unit;
}
export function SystemDisk({ csrf }: { csrf: string }) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [result, setResult] = useState("");
  async function clean() {
    const selected = report?.archives?.filter((row) => chosen.includes(row.id)) ?? [];
    const bytes = selected.reduce((total, row) => total + row.bytes, 0);
    if (
      loading ||
      !selected.length ||
      selected.length !== chosen.length ||
      !window.confirm(
        "Se eliminarán " +
          selected.length +
          " descargas comprimidas (" +
          archiveSize(bytes) +
          "). Se conservarán el código extraído, las configuraciones y los datos. ¿Continuar?",
      )
    )
      return;
    setLoading(true);
    try {
      const answer = await api<{ removed: string[]; delta: number }>("/deployments/storage/archives", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ ids: chosen, confirmation: "LIBERAR" }),
      });
      setResult(
        "Descargas eliminadas: " +
          answer.removed.length +
          " de " +
          chosen.length +
          ". Cambio de espacio disponible: " +
          (answer.delta < 0 ? "−" : "+") +
          archiveSize(Math.abs(answer.delta)) +
          ".",
      );
    } catch {
      setResult("No se pudo completar la limpieza. Revisa el inventario actualizado.");
    } finally {
      setChosen([]);
      setRevision((n) => n + 1);
    }
  }
  const [report, setReport] = useState<DiskReport>();
  const [warning, setWarning] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [limits, setLimits] = useState(thresholds);
  const [values, setValues] = useState(limits);
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setWarning("");
    api<DiskReport>("/deployments/storage/system", { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) {
          setReport(value);
          if (value.limits) {
            setLimits(value.limits);
            setValues(value.limits);
          }
          setChosen([]);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setWarning("No se pudo consultar el disco interno. Revisa la conexión con el ejecutor.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [revision]);
  const docker = report?.docker;
  const ratio = report && report.total ? (report.used * 100) / report.total : 0;
  const level = limits.filter((n) => ratio >= n).length;
  const zones = {
    system: "Sistema",
    external: "TerraMaster",
    other: "Otro montaje",
    unknown: "Sin verificar",
  };
  return (
    <section className="system-disk" aria-label="Uso del disco interno">
      <header>
        <h2>Almacenamiento del sistema</h2>
        <button
          type="button"
          className="secondary"
          disabled={loading}
          onClick={() => setRevision((n) => n + 1)}
        >
          <RefreshCw size={17} /> {loading ? "Consultando…" : "Actualizar"}
        </button>
      </header>
      {warning && <p role="alert">{warning}</p>}
      {report && (
        <>
          <StorageOverview
            report={report}
            csrf={csrf}
            busy={loading}
            onDone={() => setRevision((n) => n + 1)}
          />
          <div className="disk-totals">
            {Object.entries({
              "Capacidad total": report.total,
              Usado: report.used,
              Disponible: report.available,
              "Caché recuperable estimada": report.zone === "system" ? docker?.estimate : null,
            }).map(([label, size]) => (
              <article key={label}>
                <span>{label}</span>
                <strong>{formatSize(size)}</strong>
              </article>
            ))}
          </div>
          <div className="disk-details">
            <article>
              <h3>Uso del disco · {ratio.toLocaleString("es", { maximumFractionDigits: 1 })} %</h3>
              <progress value={report.used} max={report.total} aria-label="Espacio utilizado" />
              <p>
                {formatSize(report.used)} usados · {formatSize(report.free)} libres ·{" "}
                {formatSize(report.free - report.available)} reservados
              </p>
              <strong role="status">
                {["Ocupación normal", "Atención", "Ocupación alta", "Ocupación crítica"][level]}
              </strong>
            </article>
            <article>
              <h3>
                <ShieldCheck /> TerraMaster
              </h3>
              <code>{report.external ?? "Montaje pendiente de verificación"}</code>
              <p>
                El inventario distingue los discos por dispositivo. Las medidas de Docker se muestran por
                separado.
              </p>
            </article>
          </div>
          {!docker ? (
            <p role="alert">Docker no ha proporcionado el inventario.</p>
          ) : (
            <>
              <article>
                <h3>Recursos de Docker · {zones[report.zone]}</h3>
                <p>
                  Las capas compartidas ya forman parte del total de imágenes. Los volúmenes sin
                  referencias pueden contener datos persistentes.
                </p>
                <dl>
                  {Object.entries({
                    ["Imágenes (" + docker.images + ")"]: formatSize(docker.layers),
                    "Capas compartidas": formatSize(docker.shared),
                    "Escrituras de contenedores": formatSize(docker.writable),
                    "Caché exclusiva de compilación": formatSize(docker.cacheSize),
                    Redes: report.networks ?? "Sin lectura",
                    "Volúmenes locales": docker.volumes,
                    "Volúmenes sin contenedor": docker.unusedVolumes,
                    "Imágenes sin contenedor": docker.unlinkedImages,
                  }).map(([label, n]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd>{n}</dd>
                    </div>
                  ))}
                </dl>
              </article>
              <article>
                <header>
                  <h3>Servicios por despliegue</h3>
                  <select
                    aria-label="Filtrar por despliegue"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    <option value="">Todos los proyectos</option>
                    {[...new Set(docker.services.map((row) => row.project))].sort().map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </header>
                <div className="resource-list">
                  <table>
                    <thead>
                      <tr>
                        <th>Proyecto</th>
                        <th>Servicio</th>
                        <th>Imagen</th>
                        <th>Estado</th>
                        <th>Escrituras</th>
                      </tr>
                    </thead>
                    <tbody>
                      {docker.services
                        .filter((row) => !filter || row.project === filter)
                        .map((row) => (
                          <tr key={row.id}>
                            <td>{row.project}</td>
                            <td>{row.service}</td>
                            <td>
                              <code>{row.image}</code>
                            </td>
                            <td>
                              {row.state === "running"
                                ? "En marcha"
                                : row.state === "exited"
                                  ? "Detenido"
                                  : row.state}
                            </td>
                            <td>{formatSize(row.size)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </article>
            </>
          )}
          <article>
            <h3>Archivos de la plataforma</h3>
            <p>
              Los datos externos se muestran por separado. Los tamaños incluyen los paquetes comprimidos.
              Una medición incompleta se indica como pendiente.
            </p>
            <dl>
              {report.usage?.map((row) => (
                <div key={row.title}>
                  <dt>
                    {row.title} · {row.outside ? "Externo" : "Interno"}
                  </dt>
                  <dd>{row.bytes === null ? "Pendiente" : archiveSize(row.bytes)}</dd>
                </div>
              ))}
            </dl>
          </article>
          <article>
            <h3>Descargas internas de revisiones</h3>
            <p>
              Solo se incluyen paquetes comprimidos que ya se extrajeron y verificaron. El código
              instalado y los puntos de recuperación quedan protegidos.
            </p>
            {!report.archives ? (
              <p>Inventario de descargas sin verificar.</p>
            ) : report.archives.length === 0 ? (
              <p>Sin descargas pendientes de limpieza.</p>
            ) : (
              <>
                {report.archives.map((row) => (
                  <label className="archive-item" key={row.id}>
                    <input
                      type="checkbox"
                      disabled={loading}
                      checked={chosen.includes(row.id)}
                      onChange={(event) =>
                        setChosen(
                          event.target.checked
                            ? [...chosen, row.id]
                            : chosen.filter((id) => id !== row.id),
                        )
                      }
                    />
                    Revisión {row.key.slice(0, 12)} · {row.key.slice(41, 49)} · {archiveSize(row.bytes)}
                  </label>
                ))}
                <button
                  type="button"
                  className="secondary"
                  disabled={loading || !chosen.length}
                  onClick={() => void clean()}
                >
                  Revisar y liberar{" "}
                  {archiveSize(
                    report.archives
                      .filter((row) => chosen.includes(row.id))
                      .reduce((sum, row) => sum + row.bytes, 0),
                  )}
                </button>
              </>
            )}
            <p role="status">{result}</p>
          </article>
          <ResidualCleanup csrf={csrf} revision={revision} onDone={() => setRevision((n) => n + 1)} />
          <article>
            <h3>Avisos de ocupación</h3>
            <p>
              Los umbrales se guardan en el servidor. El estado se calcula al actualizar el inventario.
            </p>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  !values.every(
                    (v, i) =>
                      Number.isInteger(v) && v >= 1 && v <= 100 && (!i || v > (values[i - 1] ?? 0)),
                  )
                ) {
                  setMessage("Indica tres porcentajes en orden creciente.");
                  return;
                }
                try {
                  await api<number[]>("/deployments/storage/limits", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
                    body: JSON.stringify(values),
                  });
                  setLimits(values);
                  setMessage("Umbrales guardados.");
                } catch {
                  setMessage("No se pudieron guardar los avisos en el servidor.");
                }
              }}
            >
              {["Atención", "Alta", "Crítica"].map((label, i) => (
                <label key={label}>
                  {label} (%)
                  <input
                    type="number"
                    min={1}
                    max={100}
                    required
                    value={values[i] || ""}
                    onChange={(e) =>
                      setValues(values.map((v, n) => (n === i ? Number(e.target.value) : v)))
                    }
                  />
                </label>
              ))}
              <button className="primary" type="submit">
                Guardar avisos
              </button>
              <span role="status">{message}</span>
            </form>
          </article>
        </>
      )}
    </section>
  );
}
