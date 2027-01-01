import { Archive, Eraser, FileClock, FolderX, HardDrive, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useLiveOperation } from "../hooks/useLiveOperation";
import { api } from "../services/api";
import { formatBytes, OperationProgress } from "./OperationProgress";
import type { DiskReport } from "./SystemDisk";

type Residual = {
  kind: "archived" | "extraction" | "revision";
  name: string;
  bytes: number;
  age: number;
};
type Group = "retired" | "revisions" | "downloads" | "logs";
type Action =
  | { type: "residual"; name: string }
  | { type: "archive"; id: string }
  | { type: "docker"; target: "cache" | "images" };
type Item = {
  id: string;
  group: Group;
  title: string;
  detail: string;
  bytes: number;
  /** Measured files are recoverable; Docker figures are estimates because layers can be shared. */
  exact: boolean;
  action: Action;
};
type Outcome = { freed: number; removed: number; failures: string[] };

const groups: Record<Group, { title: string; icon: typeof Archive; empty: string }> = {
  retired: {
    title: "Proyectos retirados",
    icon: FolderX,
    empty: "No hay proyectos en la papelera de despliegues.",
  },
  revisions: {
    title: "Revisiones antiguas",
    icon: FileClock,
    empty: "Todas las revisiones guardadas están en uso o son necesarias para recuperar.",
  },
  downloads: {
    title: "Descargas temporales",
    icon: Archive,
    empty: "No quedan descargas ni cachés pendientes.",
  },
  logs: {
    title: "Registros antiguos",
    icon: Eraser,
    empty:
      "Cada proyecto conserva solo sus 150 eventos más recientes y el panel rota sus registros, así que no hay registros antiguos que limpiar.",
  },
};

function internal(report: DiskReport, titles: string[]) {
  return (report.usage ?? [])
    .filter((row) => !row.outside && titles.includes(row.title))
    .reduce((sum, row) => sum + (row.bytes ?? 0), 0);
}

function days(ms: number) {
  const value = Math.floor(ms / 86_400_000);
  return value < 1 ? "de hoy" : value === 1 ? "de hace 1 día" : "de hace " + value + " días";
}

/** The four parts of the internal disk and what each one holds. */
function segments(report: DiskReport) {
  const docker = report.zone === "system" ? report.docker : null;
  const parts = [
    {
      title: "Imágenes Docker",
      bytes: docker?.layers ?? 0,
      hint: "Imágenes de las aplicaciones y sus capas compartidas.",
    },
    {
      title: "Revisiones y recuperación",
      bytes: internal(report, [
        "Revisiones descargadas",
        "Puntos PostgreSQL",
        "Historial de actualizaciones",
        "Configuraciones archivadas",
      ]),
      hint: "Código descargado, puntos de recuperación e historial.",
    },
    {
      title: "Cachés y otros",
      bytes: (docker?.cacheSize ?? 0) + internal(report, ["Registros", "Extracciones temporales"]),
      hint: "Caché de compilación, registros y temporales.",
    },
  ];
  const system = Math.max(0, report.used - parts.reduce((sum, part) => sum + part.bytes, 0));
  return [
    { title: "Sistema y aplicaciones", bytes: system, hint: "Sistema operativo, servicios y paneles." },
    ...parts,
  ];
}

export function StorageOverview({
  report,
  csrf,
  busy,
  revision,
  onDone,
}: {
  report: DiskReport;
  csrf: string;
  busy: boolean;
  revision: number;
  onDone: () => void;
}) {
  const [residuals, setResiduals] = useState<Residual[]>();
  const [retired, setRetired] = useState<string[]>();
  const [chosen, setChosen] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [running, setRunning] = useState<{ step: number; total: number; title: string }>();
  const [outcome, setOutcome] = useState<Outcome>();
  const live = useLiveOperation(["residuals", "archives", "docker", "policy"], !!running);
  useEffect(() => {
    const controller = new AbortController();
    const post = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
    api<Residual[]>("/deployments/storage/residuals", {
      method: "POST",
      headers: post,
      body: JSON.stringify({ action: "preview" }),
      signal: controller.signal,
    })
      .then(setResiduals)
      .catch(() => {
        if (!controller.signal.aborted) setResiduals(undefined);
      });
    api<{ name: string; status: string }[]>("/deployments", { signal: controller.signal })
      .then((items) =>
        setRetired(items.filter((item) => item.status === "retired").map((item) => item.name)),
      )
      .catch(() => {
        if (!controller.signal.aborted) setRetired(undefined);
      });
    return () => controller.abort();
  }, [revision, csrf]);

  const docker = report.zone === "system" ? report.docker : null;
  const rows = segments(report);
  const items: Item[] = [
    ...(residuals ?? []).map(
      (row): Item => ({
        id: "residual-" + row.name,
        group: row.kind === "extraction" ? "downloads" : "revisions",
        title:
          row.kind === "revision"
            ? "Revisión " + row.name.slice(0, 12) + " sin uso"
            : row.kind === "archived"
              ? "Configuración archivada de un proyecto quitado"
              : "Extracción interrumpida",
        detail: days(row.age),
        bytes: row.bytes,
        exact: true,
        action: { type: "residual", name: row.name },
      }),
    ),
    ...(report.archives ?? []).map(
      (row): Item => ({
        id: "archive-" + row.id,
        group: "downloads",
        title: "Paquete comprimido de la revisión " + row.key.slice(0, 12),
        detail: "El código extraído se conserva" + (row.age !== undefined ? " · " + days(row.age) : ""),
        bytes: row.bytes,
        exact: true,
        action: { type: "archive", id: row.id },
      }),
    ),
    ...(docker && docker.estimate > 0
      ? [
          {
            id: "docker-cache",
            group: "downloads" as const,
            title: "Caché de compilación sin uso",
            detail: "Docker la vuelve a crear en la próxima compilación.",
            bytes: docker.estimate,
            exact: false,
            action: { type: "docker" as const, target: "cache" as const },
          },
        ]
      : []),
    ...(docker && (docker.dangling ?? 0) > 0
      ? [
          {
            id: "docker-images",
            group: "downloads" as const,
            title: "Imágenes sin etiqueta ni contenedor (" + docker.dangling + ")",
            detail: "Restos de compilaciones anteriores. Pueden compartir capas con imágenes en uso.",
            bytes: docker.danglingBytes ?? 0,
            exact: false,
            action: { type: "docker" as const, target: "images" as const },
          },
        ]
      : []),
  ];
  const selected = items.filter((item) => chosen.includes(item.id));
  const exact = selected.filter((item) => item.exact).reduce((sum, item) => sum + item.bytes, 0);
  const estimated = selected.reduce((sum, item) => sum + item.bytes, 0);
  const locked = busy || !!running;

  async function clean() {
    const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
    const names = selected.flatMap((item) =>
      item.action.type === "residual" ? [item.action.name] : [],
    );
    const ids = selected.flatMap((item) => (item.action.type === "archive" ? [item.action.id] : []));
    const targets = selected.flatMap((item) =>
      item.action.type === "docker" ? [item.action.target] : [],
    );
    const steps: [string, () => Promise<{ freed: number; removed: number }>][] = [];
    if (names.length)
      steps.push([
        "Carpetas sin uso",
        async () => {
          const answer = await api<{ removed: string[]; freed: number }>(
            "/deployments/storage/residuals",
            {
              method: "POST",
              headers,
              body: JSON.stringify({ action: "clean", confirmation: "LIBERAR", names }),
            },
          );
          return { freed: answer.freed, removed: answer.removed.length };
        },
      ]);
    if (ids.length)
      steps.push([
        "Paquetes comprimidos",
        async () => {
          const answer = await api<{ removed: string[]; delta: number }>(
            "/deployments/storage/archives",
            {
              method: "POST",
              headers,
              body: JSON.stringify({ ids, confirmation: "LIBERAR" }),
            },
          );
          return { freed: Math.max(0, answer.delta), removed: answer.removed.length };
        },
      ]);
    for (const target of targets)
      steps.push([
        target === "cache" ? "Caché de compilación" : "Imágenes sin etiqueta",
        async () => {
          const answer = await api<{ delta: number }>("/deployments/storage/docker", {
            method: "POST",
            headers,
            body: JSON.stringify({ target, confirmation: "LIBERAR" }),
          });
          return { freed: Math.max(0, answer.delta), removed: 1 };
        },
      ]);
    const result: Outcome = { freed: 0, removed: 0, failures: [] };
    setReviewing(false);
    setOutcome(undefined);
    for (const [index, [title, run]] of steps.entries()) {
      setRunning({ step: index, total: steps.length, title });
      try {
        const answer = await run();
        result.freed += answer.freed;
        result.removed += answer.removed;
      } catch (reason) {
        result.failures.push(
          title + ": " + (reason instanceof Error ? reason.message : "no se completó."),
        );
      }
    }
    setRunning(undefined);
    setChosen([]);
    setOutcome(result);
    onDone();
  }

  return (
    <>
      <article className="storage-overview">
        <header>
          <p>
            <strong>{formatBytes(report.used)}</strong> de {formatBytes(report.total)} utilizados
          </p>
          <span className="storage-free">{formatBytes(report.available)} libres</span>
        </header>
        <div className="storage-bar" role="img" aria-label="Reparto del espacio utilizado">
          {rows.map((row, index) =>
            row.bytes > 0 && report.total ? (
              <span
                key={row.title}
                className={"segment-" + index}
                style={{ width: (row.bytes * 100) / report.total + "%" }}
                title={row.title + " · " + formatBytes(row.bytes)}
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
                <small>{row.hint}</small>
              </span>
              <b>{formatBytes(row.bytes)}</b>
            </li>
          ))}
        </ul>
        {report.zone !== "system" && (
          <p className="op-note">
            Docker guarda sus datos fuera del disco interno; sus recursos no cuentan en este reparto.
          </p>
        )}
      </article>

      <article className="storage-cleanup">
        <header>
          <h3>Recursos pendientes de limpieza</h3>
          {selected.length > 0 && !running && (
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => setReviewing(true)}
            >
              <Trash2 size={17} /> Revisar selección ({selected.length})
            </button>
          )}
        </header>
        <p className="protected-note">
          <ShieldCheck size={16} /> Los datos persistentes de TerraMaster quedan protegidos de esta
          limpieza, igual que la revisión activa de cada proyecto y la necesaria para recuperarlo.
        </p>
        <div className="cleanup-groups">
          {(Object.keys(groups) as Group[]).map((group) => {
            const { title, icon: Icon, empty } = groups[group];
            const list = items.filter((item) => item.group === group);
            const total =
              group === "retired" ? undefined : list.reduce((sum, item) => sum + item.bytes, 0);
            return (
              <section key={group} className="cleanup-group" aria-label={title}>
                <h4>
                  <span className="op-icon" aria-hidden="true">
                    <Icon size={16} />
                  </span>
                  {title}
                  <small>
                    {group === "retired"
                      ? retired
                        ? retired.length + (retired.length === 1 ? " proyecto" : " proyectos")
                        : "Sin lectura"
                      : group === "logs"
                        ? "0 B"
                        : formatBytes(total ?? 0)}
                  </small>
                </h4>
                {group === "retired" ? (
                  retired?.length ? (
                    <>
                      <ul className="plain-list">
                        {retired.map((name) => (
                          <li key={name}>{name}</li>
                        ))}
                      </ul>
                      <p className="hint">
                        Cada proyecto se elimina desde{" "}
                        <a href="#despliegues">Despliegues › Papelera de despliegues</a>, donde verás qué
                        imágenes y revisiones son exclusivas y cuáles están compartidas.
                      </p>
                    </>
                  ) : (
                    <p className="hint">{retired ? empty : "No se pudo consultar la papelera."}</p>
                  )
                ) : list.length ? (
                  list.map((item) => (
                    <label className="archive-item" key={item.id}>
                      <input
                        type="checkbox"
                        disabled={locked || item.bytes === 0}
                        checked={chosen.includes(item.id)}
                        onChange={(event) => {
                          setOutcome(undefined);
                          setChosen(
                            event.target.checked
                              ? [...chosen, item.id]
                              : chosen.filter((id) => id !== item.id),
                          );
                        }}
                      />
                      <span>
                        <strong>{item.title}</strong>
                        <small>
                          {formatBytes(item.bytes)} {item.exact ? "recuperables" : "estimados"} ·{" "}
                          {item.detail}
                        </small>
                      </span>
                    </label>
                  ))
                ) : (
                  <p className="hint">
                    {group === "revisions" && !residuals
                      ? "No se pudo consultar las revisiones."
                      : empty}
                  </p>
                )}
              </section>
            );
          })}
        </div>

        {reviewing && selected.length > 0 && (
          <section className="cleanup-review" aria-label="Revisión antes de liberar espacio">
            <h4>Se eliminará</h4>
            <ul className="plain-list">
              {selected.map((item) => (
                <li key={item.id}>
                  {item.title} · {formatBytes(item.bytes)} {item.exact ? "" : "(estimado)"}
                </li>
              ))}
            </ul>
            <dl className="impact">
              <div>
                <dt>Recuperable con seguridad</dt>
                <dd>{formatBytes(exact)}</dd>
              </div>
              <div>
                <dt>Estimado en total</dt>
                <dd>{formatBytes(estimated)}</dd>
              </div>
            </dl>
            {estimated > exact && (
              <p className="op-note">
                Docker comparte capas entre imágenes: parte del espacio estimado puede no liberarse si
                otra imagen en uso las necesita.
              </p>
            )}
            <p className="op-note">
              Se conservan: volúmenes, imágenes en uso, la revisión activa, los puntos de recuperación
              necesarios y los datos de TerraMaster.
            </p>
            <div className="form-actions">
              <button type="button" className="secondary" onClick={() => setReviewing(false)}>
                Cancelar
              </button>
              <button type="button" className="primary" disabled={locked} onClick={() => void clean()}>
                Liberar {formatBytes(estimated)}
              </button>
            </div>
          </section>
        )}

        {running && (
          <OperationProgress
            icon={HardDrive}
            title="Limpieza del almacenamiento interno"
            state="running"
            done={running.step}
            total={running.total}
            unit="pasos"
            detail={
              running.title +
              (live?.total ? " · " + (live.done ?? 0) + " de " + live.total + " elementos" : "") +
              (live?.detail ? " · " + live.detail : "")
            }
            startedAt={live?.startedAt}
            updatedAt={live?.updatedAt}
          />
        )}
        {outcome && (
          <OperationProgress
            icon={HardDrive}
            title="Limpieza del almacenamiento interno"
            state={outcome.failures.length ? (outcome.removed ? "warning" : "failed") : "done"}
            result={
              "Espacio realmente liberado en el disco: " +
              formatBytes(outcome.freed) +
              " (" +
              outcome.removed +
              (outcome.removed === 1 ? " recurso)." : " recursos).")
            }
            error={
              outcome.failures.length
                ? outcome.failures.join(" ") + " Actualiza y vuelve a intentarlo."
                : undefined
            }
          />
        )}
      </article>
    </>
  );
}
