import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  FolderSearch,
  HardDrive,
  LayoutGrid,
  List,
  LockKeyhole,
  MoreVertical,
  PanelLeft,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatSize } from "./Dashboard";
import "./disk-explorer.css";
import { OperationProgress } from "./OperationProgress";
export type DiskEntry = {
  name: string;
  folder: boolean;
  mode: string;
  modified: string;
  bytes?: number;
  locked: boolean;
};
type Listing = { items: DiskEntry[]; limited: boolean; bytes?: number };
type Props = {
  trashOnly?: boolean;
  showTrash?: () => void;
  uuid: string;
  csrf: string;
  root: string;
  model: string;
  path: string[];
  data?: Listing;
  busy: boolean;
  owner?: string;
  scan: (path: string[], measure?: boolean) => Promise<boolean>;
};
const locationKey = (parts: string[]) => JSON.stringify(parts);
const date = new Intl.DateTimeFormat("es", { dateStyle: "short", timeStyle: "short" });
const compare = new Intl.Collator("es", { numeric: true, sensitivity: "base" });
function FileIcon({ entry, open = false }: { entry: DiskEntry; open?: boolean }) {
  if (entry.locked) return <LockKeyhole className="locked-icon" />;
  if (!entry.folder) return <FileText />;
  const Icon = open ? FolderOpen : Folder;
  return <Icon className="folder-icon" />;
}

import { useLiveOperation } from "../hooks/useLiveOperation";
import { api } from "../services/api";

type TrashReason =
  "reserved" | "in-use" | "permissions" | "special" | "mount" | "changed" | "unverifiable";
export type TrashEntry = {
  id: string;
  segments: string[];
  at: string;
  bytes?: number;
  locked: boolean;
  reason?: TrashReason;
  residue?: boolean;
};
const reasons: Record<TrashReason, { label: string; hint: string }> = {
  reserved: {
    label: "Datos reservados",
    hint: "Contiene una base de datos, configuración o secreto. Revísalo desde la aplicación propietaria.",
  },
  "in-use": {
    label: "En uso por una aplicación",
    hint: "Lo usa un despliegue o un contenedor. Detén o elimina primero la aplicación vinculada.",
  },
  permissions: {
    label: "Permisos de aplicación",
    hint: "Pertenece a una aplicación o admite escritura de otros usuarios. Usa «Asegurar permisos» si ya no lo necesita ninguna aplicación.",
  },
  special: {
    label: "Enlaces o archivos especiales",
    hint: "Contiene accesos directos, dispositivos o archivos enlazados. Revísalo manualmente en el servidor.",
  },
  mount: {
    label: "Disco no verificable",
    hint: "El montaje cambió o no se pudo confirmar. Comprueba la conexión del disco y actualiza.",
  },
  changed: {
    label: "Contenido modificado",
    hint: "Cambió durante la lectura. Actualiza la papelera.",
  },
  unverifiable: {
    label: "No verificable",
    hint: "No se pudo leer de forma segura. Actualiza y, si persiste, revísalo en el servidor.",
  },
};
const reasonOf = (reason?: string) => reasons[reason as TrashReason] ?? reasons.unverifiable;
const badgeOf = (entry: TrashEntry) =>
  !entry.locked
    ? { label: "Eliminable", tone: "ok" }
    : entry.reason === "in-use"
      ? { label: "En uso", tone: "danger" }
      : { label: "Requiere revisión", tone: "review" };
type TrashJob = {
  phase: "idle" | "running" | "complete" | "blocked" | "interrupted";
  done: number;
  files: number;
  total: number;
  started: string;
  updated?: string;
  reason?: string;
  id?: string;
};
function EmptyTrash({
  uuid,
  csrf,
  disabled,
  selected,
  allowed,
  refresh,
}: {
  uuid: string;
  csrf: string;
  disabled: boolean;
  selected: TrashEntry[];
  allowed: TrashEntry[];
  refresh: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [review, setReview] = useState<TrashEntry[]>([]);
  const [confirmation, setConfirmation] = useState("");
  const [job, setJob] = useState<TrashJob>();
  const [problem, setProblem] = useState("");
  const [locking, setLocking] = useState(false);
  const updated = useRef(refresh);
  useEffect(() => {
    updated.current = refresh;
  }, [refresh]);
  const check = useCallback(
    async (action: "status" | "purge", items: TrashEntry[] = []) => {
      return api<TrashJob>("/deployments/storage/trash", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(
          action === "purge"
            ? { action, uuid, confirm: "ELIMINAR", ids: items.map((item) => item.id) }
            : { action, uuid },
        ),
      });
    },
    [uuid, csrf],
  );
  const active = job?.phase === "running";
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const update = async () => {
      try {
        const result = await check("status");
        if (cancelled) return;
        setJob(result);
        setProblem("");
        if (result.phase === "running") timer = window.setTimeout(update, 1600);
        else if (active) await updated.current();
      } catch {
        if (!cancelled) {
          setProblem("No se pudo consultar la operación. Se volverá a intentar.");
          timer = window.setTimeout(update, 4000);
        }
      }
    };
    void update();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, check]);
  function reviewItems(items: TrashEntry[]) {
    if (!items.length || items.length > 500 || disabled || active || locking) return;
    setConfirmation("");
    setReview(items);
    dialog.current?.showModal();
  }
  async function start() {
    if (!review.length || locked || confirmation !== "ELIMINAR") return;
    setLocking(true);
    try {
      const result = await check("purge", review);
      setJob({ ...result, phase: "running" });
      dialog.current?.close();
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : "Operación bloqueada. Revisa la unidad y las aplicaciones vinculadas.",
      );
      dialog.current?.close();
    } finally {
      setLocking(false);
    }
  }
  const locked = Boolean(disabled || active || locking || !job);
  return (
    <>
      <div className="bin-actions">
        <button
          type="button"
          className="danger"
          disabled={locked || !selected.length || selected.length > 500}
          onClick={() => reviewItems(selected)}
        >
          Eliminar definitivamente ({selected.length})
        </button>
        <button
          type="button"
          disabled={locked || !allowed.length || allowed.length > 500}
          onClick={() => reviewItems(allowed)}
        >
          Vaciar elementos eliminables ({allowed.length})
        </button>
      </div>
      {allowed.length > 500 && (
        <p>Selecciona grupos de hasta 500 elementos. Los protegidos permanecen en la papelera.</p>
      )}
      {job && job.phase !== "idle" && (
        <OperationProgress
          icon={Trash2}
          title="Vaciado de la papelera"
          state={
            (
              {
                running: "running",
                blocked: "interrupted",
                interrupted: "interrupted",
                complete: "done",
              } as const
            )[job.phase]
          }
          done={job.done}
          total={job.total}
          detail={
            job.files +
            " entradas procesadas" +
            (job.phase === "interrupted" ? " · Interrumpida. Vuelve a revisar la selección." : "")
          }
          error={
            job.phase === "blocked"
              ? "Operación detenida; los elementos restantes siguen en la papelera. " +
                (job.id
                  ? "/" +
                    (allowed.find((item) => item.id === job.id)?.segments.join("/") ??
                      "elemento " + job.id.slice(0, 8)) +
                    " · "
                  : "") +
                reasonOf(job.reason).label +
                ": " +
                reasonOf(job.reason).hint
              : undefined
          }
          result={job.phase === "complete" ? "Eliminación finalizada." : undefined}
          startedAt={job.started}
          updatedAt={job.updated}
        />
      )}
      {problem && <p role="alert">{problem}</p>}
      <dialog ref={dialog} className="bin-dialog" aria-label="Confirmar eliminación definitiva">
        <h3>Eliminar definitivamente</h3>
        <p>
          Esta operación es irreversible. Si el disco se desconecta, la eliminación podría quedar
          incompleta.
        </p>
        <code>Disco {uuid}</code>
        <ul>
          {review.map((item) => (
            <li key={item.id}>
              /{item.segments.join("/")} · {formatSize(item.bytes)}
            </li>
          ))}
        </ul>
        <strong>
          {review.length} elementos · {formatSize(review.reduce((n, row) => n + (row.bytes ?? 0), 0))}{" "}
          ocupados
        </strong>
        <label>
          Escribe ELIMINAR para confirmar
          <input
            value={confirmation}
            autoComplete="off"
            onChange={(event) => setConfirmation(event.target.value)}
          />
        </label>
        <div className="bin-actions">
          <button type="button" disabled={locking} onClick={() => dialog.current?.close()}>
            Volver
          </button>
          <button
            type="button"
            className="danger"
            disabled={locked || confirmation !== "ELIMINAR"}
            onClick={() => void start()}
          >
            Eliminar definitivamente
          </button>
        </div>
      </dialog>
    </>
  );
}

function TrashContents({
  csrf,
  refresh,
  entries,
  uuid,
  disabled,
  restore,
  claim,
}: {
  csrf: string;
  refresh: () => Promise<void>;
  entries: TrashEntry[];
  uuid: string;
  disabled: boolean;
  restore: (ids: string[], title: string) => Promise<void>;
  claim: (id: string, title: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const allowed = entries.filter((item) => !item.locked).map((item) => item.id);
  const chosen = allowed.filter((key) => selected.includes(key));
  const restorable = entries
    .filter((item) => chosen.includes(item.id) && !item.residue)
    .map((item) => item.id);
  const total = entries.reduce((sum, row) => sum + (row.bytes ?? 0), 0);
  const free = entries.filter((row) => !row.locked).reduce((sum, row) => sum + (row.bytes ?? 0), 0);
  const blocked = entries.filter((row) => row.locked).length;
  return (
    <section aria-label="Papelera" className="trash-panel">
      <header>
        <strong>Unidad registrada</strong>
        <code>{uuid}</code>
      </header>
      <div className="trash-summary">
        <div>
          <span>Espacio recuperable</span>
          <strong>{formatSize(free)}</strong>
        </div>
        <div>
          <span>Elementos protegidos</span>
          <strong>{blocked}</strong>
        </div>
      </div>
      <p>
        {entries.length} elementos · {entries.some((row) => row.bytes === undefined) ? "Al menos " : ""}
        {formatSize(total)} ocupados
      </p>
      {!entries.length ? (
        <p>Sin elementos.</p>
      ) : (
        <>
          <div className="bin-actions">
            <label>
              <input
                type="checkbox"
                disabled={disabled || !allowed.length}
                checked={Boolean(allowed.length) && chosen.length === allowed.length}
                onChange={(e) => setSelected(e.target.checked ? allowed : [])}
              />{" "}
              Todos los disponibles
            </label>
            <button
              type="button"
              disabled={disabled || !restorable.length}
              onClick={() => void restore(restorable, restorable.length + " elementos")}
            >
              <Undo2 /> Restaurar selección ({restorable.length})
            </button>
          </div>
          <EmptyTrash
            uuid={uuid}
            csrf={csrf}
            disabled={disabled}
            refresh={refresh}
            selected={entries.filter((e) => chosen.includes(e.id))}
            allowed={entries.filter((e) => !e.locked)}
          />
          <div className="bin-head" aria-hidden="true">
            <b>Nombre</b>
            <b>Ruta y fecha de origen</b>
            <b>Tamaño</b>
            <b>Acción</b>
          </div>
          {entries.map((t) => (
            <div key={t.id} className="bin-entry">
              <label>
                <input
                  type="checkbox"
                  disabled={disabled || t.locked}
                  checked={chosen.includes(t.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...chosen, t.id] : chosen.filter((id) => id !== t.id),
                    )
                  }
                />
                <b title={t.segments.at(-1)}>{t.segments.at(-1)}</b>
                <span className={"trash-badge " + badgeOf(t).tone}>{badgeOf(t).label}</span>
              </label>
              <div>
                <code>/{t.segments.join("/")}</code>
                <br />
                <small>
                  {t.segments[0] === "deployments" ? "Proyecto retirado" : "Sin aplicaciones asociadas"}{" "}
                  · <time dateTime={t.at}>{new Date(t.at).toLocaleString("es")}</time>
                </small>
              </div>
              <span>{t.bytes === undefined ? "Sin medir" : formatSize(t.bytes)}</span>
              {t.residue ? (
                <span title="El contenido ya se eliminó; solo queda el registro. Elimínalo definitivamente para cerrarlo.">
                  Resto de una eliminación interrumpida
                </span>
              ) : t.locked ? (
                <span className="trash-reason" title={reasonOf(t.reason).hint}>
                  <LockKeyhole />
                  {reasonOf(t.reason).label}
                  <small>{reasonOf(t.reason).hint}</small>
                  {t.reason === "permissions" && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => void claim(t.id, t.segments.join("/"))}
                    >
                      Asegurar permisos
                    </button>
                  )}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void restore([t.id], t.segments.join("/"))}
                >
                  <Undo2 /> Restaurar
                </button>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}

export function DiskExplorer({
  trashOnly,
  showTrash,
  uuid,
  csrf,
  root,
  model,
  path,
  data,
  busy,
  owner,
  scan,
}: Props) {
  const [trash, setTrash] = useState<TrashEntry[]>();
  const [mutating, setMutating] = useState(false);
  const [issue, setIssue] = useState("");
  const [measuring, setMeasuring] = useState(false);
  const measured = useLiveOperation(["measure"], measuring);
  async function move(
    action: "trash" | "list" | "restore" | "claim",
    selected?: string,
    ids?: string[],
  ) {
    if (mutating || busy) return;
    const confirm =
      action === "trash"
        ? window.prompt(
            "Mover a la papelera: " +
              root +
              "/" +
              [...path, selected].join("/") +
              "\\nSe conservará en el disco. Escribe el nombre exacto: " +
              selected,
          )
        : action === "claim"
          ? window.prompt(
              "Asegurar permisos de /" +
                selected +
                "\nLas carpetas pasarán a ser del administrador y ninguna aplicación podrá volver a escribir en ellas. Úsalo solo si ya no las necesita ninguna aplicación. Escribe ASEGURAR para continuar.",
            )
          : undefined;
    if (action === "trash" && confirm !== selected) return;
    if (action === "claim" && confirm !== "ASEGURAR") return;
    if (action === "restore" && !window.confirm("¿Restaurar " + selected + " sin reemplazar archivos?"))
      return;
    setMutating(true);
    setIssue("");
    try {
      const call = (value: unknown) =>
        api<TrashEntry[]>("/deployments/storage/trash", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify(value),
        });
      try {
        if (action === "trash") await call({ action, uuid, segments: [...path, selected], confirm });
        if (action === "restore") for (const id of ids ?? []) await call({ action, uuid, id });
        if (action === "claim")
          for (const id of ids ?? []) await call({ action, uuid, id, confirm: "ASEGURAR" });
      } finally {
        if (action !== "list") await scan(path);
        if (trashOnly) setTrash(await call({ action: "list", uuid }));
      }
    } catch (err) {
      setIssue(err instanceof Error ? err.message : "Operación bloqueada.");
    } finally {
      setMutating(false);
    }
  }
  const refreshBin = useRef(move);
  refreshBin.current = move;
  useEffect(() => {
    setTrash(undefined);
    setIssue("");
    if (trashOnly && !busy) void refreshBin.current("list");
  }, [trashOnly, uuid, busy]);
  const [back, setBack] = useState<string[][]>([]);
  const [ahead, setAhead] = useState<string[][]>([]);
  const [query, setQuery] = useState("");
  const [selected, select] = useState<string>();
  const [tiles, setTiles] = useState(false);
  const [side, toggle] = useState(() => window.innerWidth > 740);
  const [order, setOrder] = useState({ key: "name", direction: 1 });
  const [tree, setTree] = useState<Record<string, DiskEntry[]>>({});
  const [folded, setFolded] = useState<string[]>([]);
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!data) return;
    setTree((t) => ({ ...t, [locationKey(path)]: data.items.filter((f) => f.folder) }));
  }, [path, data]);
  const entries = useMemo(
    () =>
      data?.items
        .filter((f) => f.name.toLocaleLowerCase("es").includes(query.trim().toLocaleLowerCase("es")))
        .sort((a, b) => {
          const by =
            order.key === "size"
              ? (a.bytes ?? -1) - (b.bytes ?? -1)
              : order.key === "modified"
                ? a.modified.localeCompare(b.modified)
                : order.key === "type"
                  ? Number(b.folder) - Number(a.folder)
                  : 0;
          return (
            Number(b.folder) - Number(a.folder) ||
            order.direction * (by || compare.compare(a.name, b.name))
          );
        }) ?? [],
    [data, order, query],
  );
  const item = entries.find((x) => x.name === selected);
  async function go(to: string[], how: "back" | "forward" | "visit" | "refresh" = "visit") {
    if (busy) return;
    if (locationKey(to) === locationKey(path) && how !== "refresh") return;
    if (!(await scan(to))) return;
    if (how === "back") {
      setBack((b) => b.slice(0, -1));
      setAhead((a) => [...a, path]);
    }
    if (how === "forward") {
      setAhead((a) => a.slice(0, -1));
      setBack((b) => [...b, path]);
    }
    if (how === "visit") {
      setAhead([]);
      setBack((b) => [...b.slice(-59), path]);
    }
    setFolded((old) =>
      old.filter((key) => !to.some((_, i) => locationKey(to.slice(0, i + 1)) === key) && key !== "[]"),
    );
    setQuery("");
    select(undefined);
    surface.current?.scrollTo(0, 0);
  }
  function branch(parts: string[], title: string, locked = false): React.ReactNode {
    const key = locationKey(parts);
    const visible = parts.every((s, i) => s === path[i]);
    const opened = Boolean(tree[key]) && !folded.includes(key);
    const child = tree[key];
    return (
      <div key={key} className="tree-group">
        <div
          style={{ paddingLeft: parts.length * 14 }}
          data-current={visible && parts.length === path.length}
        >
          <button
            type="button"
            disabled={busy || locked || child?.length === 0}
            aria-expanded={opened}
            aria-label={(opened ? "Contraer " : "Expandir ") + title}
            onClick={() =>
              child
                ? setFolded((list) => (opened ? [...list, key] : list.filter((k) => k !== key)))
                : void go(parts)
            }
          >
            <ChevronRight size={14} />
          </button>
          <button type="button" disabled={busy || locked} title={title} onClick={() => void go(parts)}>
            {!parts.length ? (
              <HardDrive />
            ) : locked ? (
              <LockKeyhole />
            ) : (
              <Folder className="folder-icon" />
            )}
            <span>{title}</span>
          </button>
        </div>
        {opened && child?.map((f) => branch([...parts, f.name], f.name, f.locked))}
      </div>
    );
  }
  function sort(key: string) {
    setOrder({ key, direction: order.key === key ? -order.direction : 1 });
  }
  if (trashOnly)
    return (
      <div className="disk-bin-view">
        <div className="bin-heading">
          <h3>
            <Trash2 /> Papelera de {model}
          </h3>
          <button
            type="button"
            className="secondary"
            disabled={busy || mutating}
            onClick={() => void move("list")}
          >
            <RefreshCw size={17} /> Actualizar
          </button>
        </div>
        <p>
          Restaura elementos en su ubicación original sin sobrescribir archivos. La eliminación
          definitiva requiere confirmación.
        </p>
        {issue && <p role="alert">{issue}</p>}
        {trash ? (
          <TrashContents
            key={uuid}
            csrf={csrf}
            refresh={() => move("list")}
            entries={trash}
            uuid={uuid}
            disabled={mutating || busy}
            restore={(ids, title) => move("restore", title, ids)}
            claim={(id, title) => move("claim", title, [id])}
          />
        ) : (
          <p role="status">{mutating ? "Leyendo la papelera…" : "Actualiza para consultar el disco."}</p>
        )}
      </div>
    );
  const full = root + "/" + path.join("/");
  return (
    <section
      className="file-browser"
      aria-label="Explorador de carpetas"
      onKeyDown={(event) => {
        if (!event.altKey || busy) return;
        if (event.key === "ArrowLeft" && back.length) {
          event.preventDefault();
          void go(back.at(-1) ?? [], "back");
        }
        if (event.key === "ArrowRight" && ahead.length) {
          event.preventDefault();
          void go(ahead.at(-1) ?? [], "forward");
        }
        if (event.key === "ArrowUp" && path.length) {
          event.preventDefault();
          void go(path.slice(0, -1));
        }
      }}
    >
      <div className="file-nav">
        <div className="file-tools">
          <button
            type="button"
            aria-label="Mostrar árbol"
            aria-pressed={side}
            title="Mostrar u ocultar árbol"
            onClick={() => toggle(!side)}
          >
            <PanelLeft />
          </button>
          <button
            type="button"
            title="Atrás"
            aria-keyshortcuts="Alt+ArrowLeft"
            aria-label="Atrás"
            disabled={busy || !back.length}
            onClick={() => void go(back.at(-1) ?? [], "back")}
          >
            <ArrowLeft />
          </button>
          <button
            type="button"
            title="Adelante"
            aria-keyshortcuts="Alt+ArrowRight"
            aria-label="Adelante"
            disabled={busy || !ahead.length}
            onClick={() => void go(ahead.at(-1) ?? [], "forward")}
          >
            <ArrowRight />
          </button>
          <button
            type="button"
            title="Subir una carpeta"
            aria-keyshortcuts="Alt+ArrowUp"
            aria-label="Subir"
            disabled={busy || !path.length}
            onClick={() => void go(path.slice(0, -1))}
          >
            <ArrowUp />
          </button>
          <button
            type="button"
            title="Volver a leer esta carpeta"
            aria-label="Actualizar carpeta"
            disabled={busy}
            onClick={() => void go(path, "refresh")}
          >
            <RefreshCw />
          </button>
        </div>
        <nav className="file-crumbs" aria-label="Ruta de la carpeta" title={full}>
          <button type="button" disabled={busy} onClick={() => void go([])}>
            <HardDrive />
            TerraMaster
          </button>
          {path.map((part, index) => (
            <span key={index + part}>
              <ChevronRight size={14} />
              <button
                type="button"
                disabled={busy}
                aria-current={index === path.length - 1 ? "location" : undefined}
                onClick={() => void go(path.slice(0, index + 1))}
              >
                {part}
              </button>
            </span>
          ))}
        </nav>
        <label className="file-find">
          <Search />
          <input
            aria-label="Buscar en la carpeta actual"
            type="search"
            value={query}
            placeholder="Buscar aquí"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className={"file-split" + (side ? " with-side" : "")}>
        {side && (
          <section className="file-tree" aria-label="Directorios">
            <small>Esta unidad</small>
            {branch([], model)}
          </section>
        )}
        <div className="file-list" aria-busy={busy}>
          <div className="file-actions">
            <span>
              <LockKeyhole />
              Lectura protegida
            </span>
            {[false, true].map((compact) => {
              const buttons = (
                <>
                  <button
                    type="button"
                    disabled={mutating || busy}
                    title="Ir a la papelera del disco"
                    onClick={showTrash}
                  >
                    <Trash2 /> Papelera
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    title="Tamaño de la carpeta actual"
                    onClick={() => {
                      setMeasuring(true);
                      void scan(path, true).finally(() => setMeasuring(false));
                    }}
                  >
                    {busy
                      ? "Leyendo…"
                      : data?.bytes !== undefined
                        ? formatSize(data.bytes)
                        : "Calcular tamaño"}
                  </button>
                </>
              );
              return compact ? (
                <details className="row-menu file-more" key="menu">
                  <summary aria-label="Más acciones" title="Más acciones">
                    <MoreVertical size={18} />
                  </summary>
                  <div>{buttons}</div>
                </details>
              ) : (
                <div className="file-inline" key="inline">
                  {buttons}
                </div>
              );
            })}
            <button
              type="button"
              title="Detalles"
              aria-label="Detalles"
              aria-pressed={!tiles}
              onClick={() => setTiles(false)}
            >
              <List />
            </button>
            <button
              type="button"
              title="Iconos"
              aria-label="Iconos"
              aria-pressed={tiles}
              onClick={() => setTiles(true)}
            >
              <LayoutGrid />
            </button>
          </div>
          {measuring && (
            <OperationProgress
              compact
              icon={HardDrive}
              title="Cálculo del tamaño de la carpeta"
              state="running"
              detail={
                "/" +
                path.join("/") +
                " · Se recorren todos sus archivos; en carpetas grandes puede tardar unos minutos."
              }
              startedAt={measured?.startedAt}
              updatedAt={measured?.updatedAt}
              staleAfterMs={Number.POSITIVE_INFINITY}
            />
          )}
          {issue && <p role="alert">{issue}</p>}
          <div className="file-scroll" ref={surface}>
            {!tiles && (
              <div className="file-cols file-titles">
                {Object.entries({
                  name: "Nombre",
                  modified: "Modificación",
                  type: "Tipo",
                  size: "Tamaño",
                }).map(([k, v]) => (
                  <button type="button" key={k} onClick={() => sort(k)}>
                    {v}
                    {order.key === k ? (order.direction === 1 ? " ↑" : " ↓") : ""}
                  </button>
                ))}
              </div>
            )}
            <div className={tiles ? "file-tiles" : "file-rows"}>
              {entries.map((f) => (
                <div key={f.name} data-selected={selected === f.name} className="file-cols file-row">
                  <button
                    type="button"
                    className="file-name"
                    title={f.locked ? "Carpeta protegida" : f.name}
                    onClick={() => {
                      if (f.folder && !f.locked) void go([...path, f.name]);
                      else select(f.name);
                    }}
                  >
                    <FileIcon entry={f} />
                    <span>{f.name}</span>
                  </button>
                  {!tiles && (
                    <>
                      <span>{date.format(new Date(f.modified))}</span>
                      <span>{f.locked ? "Protegida" : f.folder ? "Carpeta" : "Archivo"}</span>
                      <span>{f.bytes !== undefined ? formatSize(f.bytes) : "—"}</span>
                    </>
                  )}
                  {!f.locked && (path.length > 0 || !f.folder) && (
                    <button
                      type="button"
                      className="file-remove"
                      aria-label={"Eliminar " + f.name}
                      disabled={busy || mutating}
                      title="Eliminar · Mover a papelera"
                      onClick={() => void move("trash", f.name)}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {!entries.length && !busy && (
              <div className="no-files">
                <FolderSearch />
                {query ? "Sin coincidencias en esta carpeta" : "No hay entradas visibles"}
              </div>
            )}
          </div>
          <footer>
            <span>
              {entries.length} elementos{data?.limited ? " · Vista parcial" : ""}
              {owner ? " · " + owner : ""}
            </span>
            <code>
              {full}
              {item ? "/" + item.name + " · " + item.mode : ""}
            </code>
          </footer>
        </div>
      </div>
    </section>
  );
}
