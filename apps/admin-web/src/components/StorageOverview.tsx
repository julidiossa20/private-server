import {
  Archive,
  Boxes,
  Eraser,
  FileClock,
  FolderX,
  HardDrive,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useLiveOperation } from "../hooks/useLiveOperation";
import { api } from "../services/api";
import { FieldMessage, useFieldErrors } from "./form-errors";
import { formatBytes, OperationProgress } from "./OperationProgress";
import type { DiskReport } from "./SystemDisk";

type Residual = {
  kind: "archived" | "extraction" | "revision";
  name: string;
  bytes: number;
  age: number;
  archivedBy?: string[];
};
type DockerKind = "container" | "image" | "network" | "volume" | "cache";
type DockerItem = {
  kind: DockerKind;
  id: string;
  name: string;
  bytes?: number;
  status: "unused" | "recovery" | "protected";
  detail: string;
  needs?: string[];
};
type DockerJob = {
  phase: "idle" | "running" | "complete";
  done: number;
  total: number;
  removed: string[];
  failures: string[];
  skipped: number;
  freed: number;
};
type Group = "retired" | "revisions" | "docker" | "downloads" | "logs";
type Action =
  | { type: "residual"; name: string }
  | { type: "archive"; id: string }
  | { type: "docker"; key: string; kind: DockerKind; recovery: boolean; needs: string[] };
type Item = {
  id: string;
  group: Group;
  title: string;
  detail: string;
  bytes: number;
  /** Measured files are recoverable; Docker figures are estimates because layers can be shared. */
  exact: boolean;
  /** Holds data that cannot be recovered (Docker volumes); needs its own confirmation. */
  data?: boolean;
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
  docker: {
    title: "Docker sin uso",
    icon: Boxes,
    empty: "No hay imágenes, contenedores, redes, volúmenes ni caché sin uso.",
  },
  downloads: {
    title: "Descargas temporales",
    icon: Archive,
    empty: "No quedan descargas ni extracciones pendientes.",
  },
  logs: {
    title: "Registros antiguos",
    icon: Eraser,
    empty:
      "Cada proyecto conserva solo sus 150 eventos más recientes y el panel rota sus registros, así que no hay registros antiguos que limpiar.",
  },
};
const kindNames: Record<DockerKind, string> = {
  container: "Contenedor detenido",
  image: "Imagen",
  network: "Red",
  volume: "Volumen",
  cache: "Caché",
};
const volumeWord = "ELIMINAR VOLÚMENES";
const headers = (csrf: string) => ({ "Content-Type": "application/json", "X-CSRF-Token": csrf });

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

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
  const [docker, setDocker] = useState<DockerItem[]>();
  const [recovery, setRecovery] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [volumeText, setVolumeText] = useState("");
  const [running, setRunning] = useState<{ step: number; total: number; title: string }>();
  const [outcome, setOutcome] = useState<Outcome>();
  const { errors, report: reportErrors, clear, field, form } = useFieldErrors<HTMLElement>();
  const live = useLiveOperation(["residuals", "archives", "docker", "policy"], !!running);
  useEffect(() => {
    const controller = new AbortController();
    const post = (path: string, body: unknown) =>
      api<unknown>(path, {
        method: "POST",
        headers: headers(csrf),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    post("/deployments/storage/residuals", { action: "preview" })
      .then((rows) => setResiduals(rows as Residual[]))
      .catch(() => {
        if (!controller.signal.aborted) setResiduals(undefined);
      });
    post("/deployments/storage/docker", { action: "preview" })
      .then((answer) => setDocker((answer as { items: DockerItem[] }).items))
      .catch(() => {
        if (!controller.signal.aborted) setDocker(undefined);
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

  const rows = segments(report);
  const dockerKey = (item: DockerItem) => item.kind + ":" + item.id;
  const protectedDocker = (docker ?? []).filter((item) => item.status === "protected");
  const recoveryDocker = (docker ?? []).filter((item) => item.status === "recovery");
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
        detail:
          days(row.age) +
          (row.archivedBy?.length
            ? " · solo la citan configuraciones archivadas de proyectos quitados"
            : ""),
        bytes: row.bytes,
        exact: true,
        action: { type: "residual", name: row.name },
      }),
    ),
    ...(docker ?? [])
      .filter((row) => row.status === "unused" || (row.status === "recovery" && recovery))
      .map(
        (row): Item => ({
          id: "docker-" + dockerKey(row),
          group: "docker",
          title: (row.kind === "cache" ? "" : kindNames[row.kind] + " ") + row.name,
          detail: row.detail,
          bytes: row.bytes ?? 0,
          exact: false,
          data: row.kind === "volume",
          action: {
            type: "docker",
            key: dockerKey(row),
            kind: row.kind,
            recovery: row.status === "recovery",
            needs: row.needs ?? [],
          },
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
  ];
  const visible = new Set(items.map((item) => item.id));
  const selected = items.filter((item) => chosen.includes(item.id));
  const exact = selected.filter((item) => item.exact).reduce((sum, item) => sum + item.bytes, 0);
  const estimated = selected.reduce((sum, item) => sum + item.bytes, 0);
  const volumes = selected.filter((item) => item.data);
  const locked = busy || !!running;
  const everything = items.filter((item) => !item.data).map((item) => item.id);

  function toggle(item: Item, on: boolean) {
    setOutcome(undefined);
    // Containers that still point at an image or volume go with it.
    const needs =
      item.action.type === "docker"
        ? item.action.needs.map((key) => "docker-" + key).filter((id) => visible.has(id))
        : [];
    setChosen(on ? [...new Set([...chosen, item.id, ...needs])] : chosen.filter((id) => id !== item.id));
  }

  async function cleanDocker(keys: string[], includeRecovery: boolean, volumeConfirmation?: string) {
    await api<DockerJob>("/deployments/storage/docker", {
      method: "POST",
      headers: headers(csrf),
      body: JSON.stringify({
        action: "clean",
        confirmation: "LIBERAR",
        items: keys,
        includeRecovery,
        ...(volumeConfirmation ? { volumeConfirmation } : {}),
      }),
    });
    for (;;) {
      await wait(1500);
      const job = await api<DockerJob>("/deployments/storage/docker", {
        method: "POST",
        headers: headers(csrf),
        body: JSON.stringify({ action: "status" }),
      });
      if (job.phase !== "running")
        return {
          freed: job.freed,
          removed: job.removed.length,
          failures: [
            ...job.failures,
            ...(job.skipped
              ? [job.skipped + " recursos ya no existían o pasaron a estar en uso y se conservaron."]
              : []),
          ],
        };
    }
  }

  async function clean() {
    if (
      volumes.length &&
      !reportErrors(
        volumeText === volumeWord
          ? {}
          : { volumes: "Escribe " + volumeWord + " en mayúsculas para borrar los volúmenes." },
      )
    )
      return;
    const names = selected.flatMap((item) =>
      item.action.type === "residual" ? [item.action.name] : [],
    );
    const ids = selected.flatMap((item) => (item.action.type === "archive" ? [item.action.id] : []));
    const dockerItems = selected.flatMap((item) => (item.action.type === "docker" ? [item.action] : []));
    const steps: [string, () => Promise<{ freed: number; removed: number; failures?: string[] }>][] = [];
    if (names.length)
      steps.push([
        "Revisiones y carpetas sin uso",
        async () => {
          const answer = await api<{ removed: string[]; failures?: string[]; freed: number }>(
            "/deployments/storage/residuals",
            {
              method: "POST",
              headers: headers(csrf),
              body: JSON.stringify({ action: "clean", confirmation: "LIBERAR", names }),
            },
          );
          return { freed: answer.freed, removed: answer.removed.length, failures: answer.failures };
        },
      ]);
    if (dockerItems.length)
      steps.push([
        "Recursos de Docker",
        () =>
          cleanDocker(
            dockerItems.map((item) => item.key),
            dockerItems.some((item) => item.recovery),
            volumes.length ? volumeText : undefined,
          ),
      ]);
    if (ids.length)
      steps.push([
        "Paquetes comprimidos",
        async () => {
          const answer = await api<{ removed: string[]; delta: number }>(
            "/deployments/storage/archives",
            {
              method: "POST",
              headers: headers(csrf),
              body: JSON.stringify({ ids, confirmation: "LIBERAR" }),
            },
          );
          return { freed: Math.max(0, answer.delta), removed: answer.removed.length };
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
        result.failures.push(...(answer.failures ?? []).map((text) => title + ": " + text));
      } catch (reason) {
        result.failures.push(
          title + ": " + (reason instanceof Error ? reason.message : "no se completó."),
        );
      }
    }
    setRunning(undefined);
    setChosen([]);
    setVolumeText("");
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

      <article className="storage-cleanup" ref={form}>
        <header>
          <h3>Recursos pendientes de limpieza</h3>
          <div className="form-actions">
            <button
              type="button"
              className="secondary"
              disabled={locked || !everything.length}
              onClick={() => {
                setOutcome(undefined);
                setChosen(everything);
                setReviewing(true);
              }}
            >
              <Sparkles size={17} /> Limpiar todo lo que no se usa
            </button>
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
          </div>
        </header>
        <p className="protected-note">
          <ShieldCheck size={16} /> Los datos persistentes de TerraMaster quedan protegidos de esta
          limpieza, igual que la revisión activa de cada proyecto, la necesaria para recuperarlo y todo
          lo que usan los despliegues activos o retirados.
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
                {list.length > 1 && (
                  <label className="archive-item select-all">
                    <input
                      type="checkbox"
                      disabled={locked}
                      checked={list
                        .filter((item) => !item.data)
                        .every((item) => chosen.includes(item.id))}
                      onChange={(event) => {
                        setOutcome(undefined);
                        const ids = list.filter((item) => !item.data).map((item) => item.id);
                        setChosen(
                          event.target.checked
                            ? [...new Set([...chosen, ...ids])]
                            : chosen.filter((id) => !list.some((item) => item.id === id)),
                        );
                      }}
                    />
                    <span>
                      <strong>Seleccionar todo el grupo</strong>
                      {list.some((item) => item.data) && (
                        <small>Los volúmenes se seleccionan uno a uno.</small>
                      )}
                    </span>
                  </label>
                )}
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
                        disabled={locked}
                        checked={chosen.includes(item.id)}
                        onChange={(event) => toggle(item, event.target.checked)}
                      />
                      <span>
                        <strong>{item.title}</strong>
                        <small>
                          {item.action.type === "docker" && item.action.kind === "network"
                            ? "Sin espacio en disco"
                            : formatBytes(item.bytes) +
                              (item.exact ? " recuperables" : " estimados")}{" "}
                          · {item.detail}
                        </small>
                        {item.data && <em className="storage-state review">Contiene datos</em>}
                      </span>
                    </label>
                  ))
                ) : (
                  <p className="hint">
                    {group === "revisions" && !residuals
                      ? "No se pudo consultar las revisiones."
                      : group === "docker" && !docker
                        ? "No se pudo consultar Docker."
                        : empty}
                  </p>
                )}
                {group === "docker" && recoveryDocker.length > 0 && (
                  <label className="switch-row">
                    <input
                      type="checkbox"
                      disabled={locked}
                      checked={recovery}
                      onChange={(event) => {
                        setRecovery(event.target.checked);
                        if (!event.target.checked)
                          setChosen(
                            chosen.filter(
                              (id) => !recoveryDocker.some((row) => "docker-" + dockerKey(row) === id),
                            ),
                          );
                      }}
                    />
                    <span>
                      <strong>
                        Incluir puntos de recuperación anteriores ({recoveryDocker.length} ·{" "}
                        {formatBytes(recoveryDocker.reduce((sum, row) => sum + (row.bytes ?? 0), 0))})
                      </strong>
                      <small>
                        Imágenes de versiones anteriores a la última actualización. Sin ellas ya no
                        podrás volver a esas versiones; deshacer la última actualización sigue siendo
                        posible.
                      </small>
                    </span>
                  </label>
                )}
                {group === "docker" && protectedDocker.length > 0 && (
                  <details className="protected-list">
                    <summary>
                      Protegidos ({protectedDocker.length}) ·{" "}
                      {formatBytes(protectedDocker.reduce((sum, row) => sum + (row.bytes ?? 0), 0))}
                    </summary>
                    <ul className="plain-list">
                      {protectedDocker.map((row) => (
                        <li key={dockerKey(row)}>
                          <strong>
                            {kindNames[row.kind]} {row.name}
                          </strong>{" "}
                          · {row.detail}
                        </li>
                      ))}
                    </ul>
                  </details>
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
                otra imagen en uso las necesita. Al terminar verás el espacio realmente liberado.
              </p>
            )}
            {selected.some((item) => item.action.type === "docker" && item.action.recovery) && (
              <p className="op-note warn">
                Incluye puntos de recuperación anteriores: ya no podrás volver a esas versiones.
              </p>
            )}
            {volumes.length > 0 && (
              <div className="volume-confirm">
                <p className="op-note danger">
                  Vas a borrar {volumes.length === 1 ? "1 volumen" : volumes.length + " volúmenes"} de
                  Docker sin contenedores. Pueden contener bases de datos u otros datos que no se podrán
                  recuperar.
                </p>
                <label>
                  Escribe {volumeWord} para confirmar
                  <input
                    {...field("volumes")}
                    value={volumeText}
                    autoComplete="off"
                    onChange={(event) => {
                      setVolumeText(event.target.value);
                      clear("volumes");
                    }}
                  />
                </label>
                <FieldMessage name="volumes" errors={errors} />
              </div>
            )}
            <p className="op-note">
              Se conservan: imágenes, contenedores y volúmenes de despliegues activos o retirados, la
              revisión activa, lo necesario para deshacer la última actualización y los datos de
              TerraMaster.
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
