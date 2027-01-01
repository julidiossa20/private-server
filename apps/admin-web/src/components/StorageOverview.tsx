import { useState } from "react";
import { api } from "../services/api";
import { formatSize } from "./Dashboard";
import type { DiskReport } from "./SystemDisk";

type State = "protected" | "review" | "clean";
const states: Record<State, string> = { protected: "Protegido", review: "Revisar", clean: "Limpiable" };

function internal(report: DiskReport, titles: string[]) {
  return (report.usage ?? [])
    .filter((row) => !row.outside && titles.includes(row.title))
    .reduce((sum, row) => sum + (row.bytes ?? 0), 0);
}

export function StorageOverview({
  report,
  csrf,
  busy,
  onDone,
}: {
  report: DiskReport;
  csrf: string;
  busy: boolean;
  onDone: () => void;
}) {
  const [targets, setTargets] = useState<("cache" | "images")[]>([]);
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState("");
  const docker = report.zone === "system" ? report.docker : null;
  const archives = (report.archives ?? []).reduce((sum, row) => sum + row.bytes, 0);
  const parts = [
    { title: "Imágenes Docker", bytes: docker?.layers ?? 0, state: "review" as State },
    { title: "Caché de compilación", bytes: docker?.cacheSize ?? 0, state: "clean" as State },
    {
      title: "Puntos de recuperación",
      bytes: internal(report, [
        "Puntos PostgreSQL",
        "Historial de actualizaciones",
        "Configuraciones archivadas",
      ]),
      state: "review" as State,
    },
    {
      title: "Registros y temporales",
      bytes: internal(report, ["Registros", "Extracciones temporales"]) + archives,
      state: "review" as State,
    },
  ];
  const rest = Math.max(0, report.used - parts.reduce((sum, part) => sum + part.bytes, 0));
  const rows = [{ title: "Sistema y servicios", bytes: rest, state: "protected" as State }, ...parts];
  const options = docker
    ? [
        {
          key: "cache" as const,
          title: "Caché de compilación sin uso",
          detail: "Docker la vuelve a crear en la próxima compilación.",
          bytes: docker.estimate,
        },
        {
          key: "images" as const,
          title: "Imágenes sin etiqueta ni contenedor (" + (docker.dangling ?? 0) + ")",
          detail: "Restos de compilaciones anteriores que ningún servicio usa.",
          bytes: docker.danglingBytes ?? 0,
        },
      ]
    : [];
  async function clean() {
    const chosen = options.filter((option) => targets.includes(option.key));
    if (
      !chosen.length ||
      !window.confirm(
        "Se liberará:\n" +
          chosen
            .map((option) => "· " + option.title + " (" + formatSize(option.bytes) + " estimados)")
            .join("\n") +
          "\n\nLos volúmenes, las imágenes en uso y los puntos de recuperación se conservan. ¿Continuar?",
      )
    )
      return;
    setWorking(true);
    setResult("");
    let delta = 0;
    const done: string[] = [];
    try {
      for (const option of chosen) {
        const answer = await api<{ delta: number }>("/deployments/storage/docker", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify({ target: option.key, confirmation: "LIBERAR" }),
        });
        delta += answer.delta;
        done.push(option.title);
      }
      setResult(
        "Limpieza completada. Espacio disponible recuperado: " + formatSize(Math.max(0, delta)) + ".",
      );
    } catch {
      setResult(
        (done.length ? "Completado: " + done.join(", ") + ". " : "") +
          "No se pudo terminar la limpieza. Espera a que acabe cualquier despliegue y actualiza el inventario.",
      );
    } finally {
      setWorking(false);
      setTargets([]);
      onDone();
    }
  }
  const selected = options.filter((option) => targets.includes(option.key));
  return (
    <>
      <article className="storage-overview">
        <header>
          <p>
            <strong>{formatSize(report.used)}</strong> de {formatSize(report.total)} utilizados
          </p>
          <span className="storage-free">{formatSize(report.available)} libres</span>
        </header>
        <div className="storage-bar" role="img" aria-label="Reparto del espacio utilizado">
          {rows.map((row, index) =>
            row.bytes > 0 && report.total ? (
              <span
                key={row.title}
                className={"segment-" + index}
                style={{ width: (row.bytes * 100) / report.total + "%" }}
                title={row.title + " · " + formatSize(row.bytes)}
              />
            ) : null,
          )}
        </div>
        <ul className="storage-categories">
          {rows.map((row, index) => (
            <li key={row.title}>
              <i className={"segment-" + index} aria-hidden="true" />
              <span>
                <strong>{row.title}</strong>
                <small>{formatSize(row.bytes)}</small>
              </span>
              <em className={"storage-state " + row.state}>{states[row.state]}</em>
            </li>
          ))}
        </ul>
        {report.zone !== "system" && (
          <p>
            Docker guarda sus datos fuera del disco interno; sus recursos no cuentan en este reparto.
          </p>
        )}
      </article>
      <article className="storage-cleanup">
        <h3>Limpieza selectiva</h3>
        <p>
          Consulta los recursos y selecciona cuáles eliminar. El sistema, los volúmenes, las imágenes en
          uso y los puntos de recuperación están protegidos. Las descargas de revisiones se liberan más
          abajo.
        </p>
        {options.length === 0 ? (
          <p>No hay recursos de Docker limpiables en el disco interno.</p>
        ) : (
          options.map((option) => (
            <label className="archive-item" key={option.key}>
              <input
                type="checkbox"
                disabled={busy || working || option.bytes === 0}
                checked={targets.includes(option.key)}
                onChange={(event) =>
                  setTargets(
                    event.target.checked
                      ? [...targets, option.key]
                      : targets.filter((key) => key !== option.key),
                  )
                }
              />
              <span>
                <strong>{option.title}</strong> · {formatSize(option.bytes)}
                <small>{option.detail}</small>
              </span>
            </label>
          ))
        )}
        <button
          type="button"
          className="secondary"
          disabled={busy || working || !selected.length}
          onClick={() => void clean()}
        >
          {working
            ? "Liberando…"
            : "Revisar y liberar " + formatSize(selected.reduce((sum, option) => sum + option.bytes, 0))}
        </button>
        <p role="status">{result}</p>
      </article>
    </>
  );
}
