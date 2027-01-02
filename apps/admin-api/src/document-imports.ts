import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Express, Response } from "express";
import { z } from "zod";
import { record } from "./database.js";
import { diskPath } from "./local-imports.js";

/**
 * Bridge to the official local import of Documents (Photos repository, ADR 033). The disk is
 * read by Documents itself from its read-only inbox; Private Server only chooses the sources,
 * starts the job and follows it. The password is used once to sign in and is never stored:
 * tokens live in memory until the job ends. Only non-secret details survive a restart.
 */

export type DocumentSource = { id: string; name: string; kind: "folder" | "zip"; disk?: boolean };
export type DocumentJob = {
  id: string;
  batch: string;
  status: "scanning" | "running" | "completed" | "failed" | "cancelled";
  totalFiles: number;
  totalBytes: number;
  processedFiles: number;
  processedBytes: number;
  imported: number;
  alreadyImported: number;
  duplicates: number;
  rejected: number;
  rejections?: { path: string; code: string; message?: string }[];
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string | null;
  error: { code: string; message?: string } | null;
};
type Saved = {
  app: string;
  email: string;
  batch: string;
  sources: string[];
  names: string[];
  job?: string;
  lost?: boolean;
  result?: ReturnType<typeof present>;
  requestedBy: string;
  startedAt: string;
};
type Link = { app: string; base: string; email: string; access: string; refresh: string };
export type DocumentImportOptions = {
  resolveBase?: (app: string) => Promise<string>;
  stateFile?: string;
  pollMs?: number;
};

/** Every code of the contract, in plain language and with the next step. */
export const documentErrors = {
  INVALID_INPUT: "Documents no aceptó la selección. Vuelve a elegir el contenido y reinténtalo.",
  DOCUMENT_LOCAL_IMPORT_DISABLED:
    "La importación desde el servidor está desactivada en Documents. Configura TAKEOUT_INBOX y TAKEOUT_INBOX_OWNER en la aplicación y vuelve a conectar.",
  DOCUMENT_ACCESS_DENIED:
    "Esa cuenta no puede organizar documentos en la bandeja. Conecta con la cuenta propietaria de la importación (TAKEOUT_INBOX_OWNER).",
  DOCUMENT_LOCAL_IMPORT_NOT_FOUND:
    "Documents ya no conserva esta importación, probablemente porque se reinició. Pulsa «Reanudar» para continuar con el mismo lote sin duplicar.",
  DOCUMENT_NOT_FOUND: "La carpeta de destino ya no existe en Documents. Vuelve a elegir el destino.",
  DOCUMENT_LOCAL_IMPORT_BUSY:
    "Documents ya está importando otro lote en esa biblioteca. Espera a que termine o cancélalo y vuelve a intentarlo.",
  DOCUMENT_LOCAL_IMPORT_ACTIVE: "La importación sigue en curso: no hace falta reanudarla.",
  TAKEOUT_SOURCE_CHANGED:
    "El contenido del disco cambió o se desconectó. Comprueba el disco, vuelve a elegir el contenido y reinténtalo.",
  TAKEOUT_SOURCE_OVERLAP:
    "La selección incluye el disco entero y alguna de sus carpetas. Elige solo el disco o solo carpetas.",
  TAKEOUT_INBOX_UNAVAILABLE:
    "Documents no ve la carpeta de importación del servidor. Comprueba que TAKEOUT_INBOX apunta a /srv/private-server/imports y que el disco sigue montado.",
  MEDIA_NOT_CONFIGURED:
    "Documents no tiene configurado su almacenamiento. Revisa el despliegue en Aplicaciones.",
  STORAGE_FULL: "El almacenamiento de TerraMaster está lleno. Libera espacio y pulsa «Reanudar».",
  LIBRARY_QUOTA:
    "La biblioteca alcanzó su cuota. Amplíala en Documents o libera espacio y pulsa «Reanudar».",
  UNAUTHORIZED: "Correo o contraseña incorrectos. Revísalos y vuelve a conectar.",
  FORBIDDEN:
    "La cuenta no tiene permiso para importar. Conecta con la cuenta propietaria de la importación (TAKEOUT_INBOX_OWNER).",
  HTTPS_REQUIRED:
    "Documents rechazó la conexión interna. Comprueba que confía en el proxy local de Private Server (TRUSTED_PROXIES) y vuelve a conectar.",
  RATE_LIMITED: "Demasiados intentos de conexión. Espera unos minutos y vuelve a intentarlo.",
} satisfies Record<string, string>;
export const rejectionReasons: Record<string, string> = {
  UNSUPPORTED_FORMAT: "Formato no admitido",
  EMPTY_FILE: "Archivo vacío",
  MEDIA_TOO_LARGE: "Supera el límite (50 MiB; 8 MiB en TXT y CSV)",
  INVALID_PATH: "Nombre o ruta no válidos",
  INVALID_DOCUMENT: "Contenido dañado o no válido",
  SOURCE_UNREADABLE: "No se pudo leer del disco",
  SOURCE_CHANGED: "El archivo cambió durante la copia",
};

export class DocumentImportError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
    public readonly field?: string,
  ) {
    super(message);
  }
}

export function explain(status: number, code: string | undefined) {
  const known = code ? (documentErrors as Record<string, string | undefined>)[code] : undefined;
  if (known) return known;
  if (status === 429) return documentErrors.RATE_LIMITED;
  if (status >= 500)
    return "Documents no respondió correctamente. Comprueba que la aplicación está en marcha y reinténtalo.";
  return "Documents rechazó la operación. Reinténtalo y, si se repite, revisa el registro de la aplicación.";
}

/**
 * Documents offers the whole disk or its first-level folders and ZIP files as sources. The
 * selection made in the panel is translated to those ids, or explained when it cannot be.
 */
export function mapSelection(folder: string, paths: string[], sources: DocumentSource[]) {
  const names = paths.length ? paths.map((path) => folder + "/" + path) : [folder];
  if (!sources.some((source) => source.name === folder))
    throw new DocumentImportError(
      409,
      "Documents no ve este disco. Comprueba que TAKEOUT_INBOX apunta a /srv/private-server/imports y que el disco sigue montado.",
      "TAKEOUT_INBOX_UNAVAILABLE",
      "selection",
    );
  const ids: string[] = [];
  for (const [index, name] of names.entries()) {
    const source = sources.find((item) => item.name === name);
    if (!source) {
      const path = paths[index] ?? name;
      throw new DocumentImportError(
        409,
        path.includes("/")
          ? "«" +
              path +
              "» está dentro de otra carpeta. Documents importa el disco entero o sus carpetas y ZIP del primer nivel: marca su carpeta principal o el disco entero."
          : "Documents no ofrece «" +
              path +
              "» como origen: solo carpetas y archivos ZIP del primer nivel. Desmárcalo o elige el disco entero.",
        "INVALID_SELECTION",
        "selection",
      );
    }
    ids.push(source.id);
  }
  return { ids, names };
}

export function present(job: DocumentJob) {
  return {
    id: job.id,
    batch: job.batch,
    status: job.status,
    totalFiles: job.totalFiles,
    totalBytes: job.totalBytes,
    processedFiles: job.processedFiles,
    processedBytes: job.processedBytes,
    imported: job.imported,
    alreadyImported: job.alreadyImported,
    duplicates: job.duplicates,
    rejected: job.rejected,
    rejections: (job.rejections ?? []).slice(0, 1000).map((item) => ({
      path: item.path,
      reason: rejectionReasons[item.code] ?? "Rechazado por Documents",
    })),
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt ?? null,
    error: job.error ? { code: job.error.code, message: explain(500, job.error.code) } : null,
  };
}

const terminal = (status: string | undefined) =>
  status === "completed" || status === "failed" || status === "cancelled";

/** Port of a running deployment, asked to the executor that owns the deployments. */
function executorBase(app: string) {
  return new Promise<string>((resolve, reject) => {
    const call = request(
      {
        socketPath: "/run/private-server-executor/control.sock",
        path: "/deployments",
        method: "GET",
        timeout: 30000,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          raw += chunk;
        });
        res.on("end", () => {
          try {
            const list = JSON.parse(raw) as {
              name: string;
              status: string;
              native?: { port?: number };
            }[];
            const item = Array.isArray(list) ? list.find((entry) => entry.name === app) : undefined;
            if (!item)
              return reject(
                new DocumentImportError(
                  409,
                  "Esa aplicación ya no existe. Elige otra.",
                  undefined,
                  "app",
                ),
              );
            if (item.status !== "running" || !item.native?.port)
              return reject(
                new DocumentImportError(
                  409,
                  "La aplicación no está en marcha. Iníciala desde Aplicaciones.",
                  undefined,
                  "app",
                ),
              );
            resolve("http://127.0.0.1:" + item.native.port);
          } catch {
            reject(
              new DocumentImportError(
                503,
                "No se pudo consultar el ejecutor de despliegues. Reinténtalo.",
              ),
            );
          }
        });
      },
    );
    call.on("timeout", () => call.destroy(Error("Tiempo agotado.")));
    call.on("error", () =>
      reject(
        new DocumentImportError(503, "No se pudo consultar el ejecutor de despliegues. Reinténtalo."),
      ),
    );
    call.end();
  });
}

const connectInput = z.strictObject({
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  email: z.email().max(254),
  password: z.string().min(1).max(128),
});
const startInput = z.strictObject({
  app: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  folder: z.string().regex(/^[\w.-]{1,64}$/),
  paths: z
    .array(diskPath.refine((value) => value !== ""))
    .max(128)
    .default([]),
});
const tokens = z.object({
  accessToken: z.string().min(16).max(4096),
  refreshToken: z.string().min(16).max(256),
});

export function registerDocumentImports(
  app: Express,
  database: DatabaseSync,
  options: DocumentImportOptions = {},
) {
  const resolveBase = options.resolveBase ?? executorBase;
  const state = process.env.PRIVATE_SERVER_STATE;
  const stateFile = options.stateFile ?? (state ? join(state, "document-import.json") : undefined);
  const pollMs = options.pollMs ?? 15000;
  let link: Link | undefined;
  let saved: Saved | undefined;
  let loaded = false;
  let watcher: ReturnType<typeof setTimeout> | undefined;
  let busy = false;

  async function load() {
    if (loaded) return;
    loaded = true;
    if (!stateFile) return;
    try {
      saved = JSON.parse(await readFile(stateFile, "utf8")) as Saved;
    } catch {
      saved = undefined;
    }
  }
  async function persist() {
    if (!stateFile) return;
    await mkdir(dirname(stateFile), { recursive: true });
    const temporary = stateFile + ".tmp";
    await writeFile(temporary, JSON.stringify(saved ?? null), { mode: 0o600 });
    await rename(temporary, stateFile);
  }

  async function raw(
    base: string,
    path: string,
    init: { method?: string; body?: unknown; token?: string },
  ) {
    let response: globalThis.Response;
    try {
      response = await fetch(base + "/api/v1" + path, {
        method: init.method ?? "GET",
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        headers: {
          Accept: "application/json",
          // Same hop as the panel's reverse proxy: HTTPS terminated by Private Server.
          "X-Forwarded-Proto": "https",
          ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(init.token ? { Authorization: "Bearer " + init.token } : {}),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch {
      throw new DocumentImportError(
        503,
        "No se pudo contactar con Documents. Comprueba que la aplicación está en marcha y reinténtalo.",
      );
    }
    const body = (await response.json().catch(() => undefined)) as
      | { error?: { code?: string } }
      | Record<string, unknown>
      | undefined;
    return { status: response.status, body };
  }

  function fail(status: number, body: unknown, field?: string): never {
    const code = (body as { error?: { code?: string } } | undefined)?.error?.code;
    throw new DocumentImportError(status >= 500 ? 502 : 409, explain(status, code), code, field);
  }

  async function call<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    if (!link)
      throw new DocumentImportError(
        409,
        "Conecta con Documents para continuar.",
        "NOT_CONNECTED",
        "password",
      );
    let result = await raw(link.base, "/documents" + path, { method, body, token: link.access });
    if (result.status === 401) {
      const renewed = await raw(link.base, "/auth/android/refresh", {
        method: "POST",
        body: { refreshToken: link.refresh },
      });
      const parsed = tokens.safeParse(renewed.body);
      if (renewed.status !== 200 || !parsed.success) {
        link = undefined;
        throw new DocumentImportError(
          409,
          "La sesión con Documents caducó. Escribe de nuevo la contraseña para continuar.",
          "NOT_CONNECTED",
          "password",
        );
      }
      link.access = parsed.data.accessToken;
      link.refresh = parsed.data.refreshToken;
      result = await raw(link.base, "/documents" + path, { method, body, token: link.access });
    }
    return result as { status: number; body: T };
  }

  async function logout() {
    const current = link;
    link = undefined;
    if (current)
      await raw(current.base, "/auth/android/logout", {
        method: "POST",
        body: { refreshToken: current.refresh },
      }).catch(() => undefined);
  }

  async function poll() {
    if (!saved?.job || !link) return undefined;
    const result = await call<DocumentJob>("/local-imports/" + saved.job);
    if (result.status === 404) {
      saved.lost = true;
      await persist();
      return undefined;
    }
    if (result.status !== 200) fail(result.status, result.body);
    const view = present(result.body);
    const finished = terminal(view.status) && !terminal(saved.result?.status);
    saved.lost = false;
    saved.result = { ...view, rejections: view.rejections.slice(0, 200) };
    await persist();
    if (finished) {
      record(
        database,
        "Importación en Documents " +
          (
            {
              completed: "terminada",
              failed: "detenida por un error",
              cancelled: "cancelada",
            } as Record<string, string>
          )[view.status] +
          ": " +
          view.imported +
          " importados, " +
          (view.duplicates + view.alreadyImported) +
          " ya existentes, " +
          view.rejected +
          " rechazados",
        saved.requestedBy,
      );
      // The job re-checks the session on every file: sign out only once it has finished.
      if (view.status === "completed") await logout();
    }
    return view;
  }

  function watch() {
    if (watcher) clearTimeout(watcher);
    watcher = setTimeout(async () => {
      watcher = undefined;
      const view = await poll().catch(() => undefined);
      if (link && saved?.job && !saved.lost && !terminal(view?.status ?? saved.result?.status)) watch();
    }, pollMs);
    watcher.unref?.();
  }

  async function launch(batch: string, ids: string[]) {
    const result = await call<{ id: string; batch: string }>("/local-imports", "POST", {
      sources: ids,
      batch,
    });
    if (result.status !== 202) fail(result.status, result.body, "selection");
    return result.body;
  }

  const reply = (res: Response, error: unknown) => {
    if (error instanceof DocumentImportError)
      return res
        .status(error.status)
        .json({ error: error.message, code: error.code, field: error.field });
    return res
      .status(500)
      .json({ error: "No se pudo completar la operación con Documents. Reinténtalo en unos minutos." });
  };
  const exclusive = async (res: Response, work: () => Promise<unknown>) => {
    if (busy)
      return res
        .status(409)
        .json({ error: "Ya hay una operación con Documents en marcha. Espera unos segundos." });
    busy = true;
    try {
      return res.json(await work());
    } catch (error) {
      return reply(res, error);
    } finally {
      busy = false;
    }
  };
  const overview = async () => {
    await load();
    let job = saved?.result;
    if (link && saved?.job && !saved.lost && !terminal(job?.status))
      job = (await poll().catch(() => undefined)) ?? job;
    return {
      connected: link ? { app: link.app, email: link.email } : null,
      job: saved
        ? {
            app: saved.app,
            email: saved.email,
            names: saved.names,
            batch: saved.batch,
            lost: Boolean(saved.lost),
            view: job ?? null,
          }
        : null,
    };
  };

  app.get("/api/imports/documents", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      res.json(await overview());
    } catch (error) {
      reply(res, error);
    }
  });

  app.post("/api/imports/documents/connect", (req, res) =>
    exclusive(res, async () => {
      const input = connectInput.safeParse(req.body);
      if (!input.success) {
        const field = String(input.error.issues[0]?.path[0] ?? "email");
        throw new DocumentImportError(
          400,
          field === "password"
            ? "Escribe la contraseña de la cuenta de Documents."
            : field === "app"
              ? "Elige la aplicación que recibirá los documentos."
              : "Escribe un correo válido, por ejemplo nombre@dominio.es.",
          "INVALID_INPUT",
          field,
        );
      }
      await load();
      const active = saved?.job && !saved.lost && !terminal(saved.result?.status);
      if (link && active && (link.app !== input.data.app || link.email !== input.data.email))
        throw new DocumentImportError(
          409,
          "Hay una importación en curso con otra cuenta. Espera a que termine o cancélala.",
        );
      const base = await resolveBase(input.data.app);
      const login = await raw(base, "/auth/android/login", {
        method: "POST",
        body: { email: input.data.email, password: input.data.password },
      });
      const parsed = tokens.safeParse(login.body);
      if (login.status !== 200 || !parsed.success) fail(login.status, login.body, "password");
      await logout();
      link = {
        app: input.data.app,
        base,
        email: input.data.email,
        access: parsed.data.accessToken,
        refresh: parsed.data.refreshToken,
      };
      const sources = await call<{ available?: boolean }>("/local-imports");
      if (sources.status !== 200) {
        await logout();
        fail(sources.status, sources.body, "email");
      }
      if (!sources.body.available) {
        await logout();
        throw new DocumentImportError(
          409,
          "Esa cuenta no es la propietaria de la importación desde el servidor. Usa la cuenta configurada en TAKEOUT_INBOX_OWNER.",
          "FORBIDDEN",
          "email",
        );
      }
      record(
        database,
        "Conexión con Documents para importar (" + input.data.app + ")",
        res.locals.session?.username,
      );
      if (saved?.job && !saved.lost && !terminal(saved.result?.status)) watch();
      return overview();
    }),
  );

  app.post("/api/imports/documents/start", (req, res) =>
    exclusive(res, async () => {
      const input = startInput.safeParse(req.body);
      if (!input.success)
        throw new DocumentImportError(
          400,
          "Selección no válida. Vuelve a elegir el contenido.",
          "INVALID_INPUT",
          "selection",
        );
      await load();
      if (!link || link.app !== input.data.app)
        throw new DocumentImportError(
          409,
          "Conecta con Documents para continuar.",
          "NOT_CONNECTED",
          "password",
        );
      if (saved?.job && !saved.lost && !terminal(saved.result?.status))
        throw new DocumentImportError(
          409,
          documentErrors.DOCUMENT_LOCAL_IMPORT_BUSY,
          "DOCUMENT_LOCAL_IMPORT_BUSY",
        );
      const list = await call<{ sources?: DocumentSource[] }>("/local-imports");
      if (list.status !== 200) fail(list.status, list.body, "selection");
      const { ids, names } = mapSelection(input.data.folder, input.data.paths, list.body.sources ?? []);
      // The same selection keeps its batch, so a relaunch never imports a file twice.
      const same =
        saved &&
        saved.app === link.app &&
        saved.sources.length === ids.length &&
        saved.sources.every((id) => ids.includes(id));
      const batch = same && saved ? saved.batch : randomUUID();
      const started = await launch(batch, ids);
      saved = {
        app: link.app,
        email: link.email,
        batch: started.batch,
        sources: ids,
        names,
        job: started.id,
        requestedBy: res.locals.session?.username ?? "",
        startedAt: new Date().toISOString(),
      };
      await persist();
      record(
        database,
        "Importación en Documents iniciada: " + names.join(", "),
        saved.requestedBy || null,
      );
      watch();
      return overview();
    }),
  );

  app.post("/api/imports/documents/cancel", (_req, res) =>
    exclusive(res, async () => {
      await load();
      if (!saved?.job) throw new DocumentImportError(409, "No hay ninguna importación que cancelar.");
      const result = await call("/local-imports/" + saved.job + "/cancel", "POST");
      if (result.status !== 202) fail(result.status, result.body);
      record(database, "Importación en Documents cancelada", res.locals.session?.username);
      await poll().catch(() => undefined);
      return overview();
    }),
  );

  app.post("/api/imports/documents/resume", (_req, res) =>
    exclusive(res, async () => {
      await load();
      if (!saved?.job) throw new DocumentImportError(409, "No hay ninguna importación que reanudar.");
      let started: { id: string; batch: string } | undefined;
      if (!saved.lost) {
        const result = await call<{ id: string; batch: string }>(
          "/local-imports/" + saved.job + "/resume",
          "POST",
        );
        if (result.status === 202) started = result.body;
        else if (result.status !== 404) fail(result.status, result.body);
      }
      // Documents forgot the job (restart): launch again with the same batch and sources.
      started ??= await launch(saved.batch, saved.sources);
      saved.job = started.id;
      saved.batch = started.batch;
      saved.lost = false;
      saved.result = undefined;
      await persist();
      record(database, "Importación en Documents reanudada", res.locals.session?.username);
      watch();
      return overview();
    }),
  );

  app.post("/api/imports/documents/disconnect", (_req, res) =>
    exclusive(res, async () => {
      await load();
      if (saved?.job && !saved.lost && !terminal(saved.result?.status))
        throw new DocumentImportError(
          409,
          "La importación sigue en curso y necesita la conexión. Espera a que termine o cancélala antes de desconectar.",
        );
      await logout();
      saved = undefined;
      await persist();
      return overview();
    }),
  );
  return {
    /** True while a Documents import job is still running; used before a reboot or shutdown. */
    async active() {
      await load();
      return busy || Boolean(saved?.job && !saved.lost && !terminal(saved.result?.status));
    },
  };
}
