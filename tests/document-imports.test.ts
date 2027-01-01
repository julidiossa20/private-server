import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { expect, test } from "vitest";
import { openDatabase } from "../apps/admin-api/src/database";
import {
  DocumentImportError,
  explain,
  mapSelection,
  present,
  registerDocumentImports,
} from "../apps/admin-api/src/document-imports";

const disk = { id: "a".repeat(64), name: "DISCO-1234abcd", kind: "folder" as const, disk: true };
const bills = { id: "b".repeat(64), name: "DISCO-1234abcd/Facturas", kind: "folder" as const };
const archive = { id: "c".repeat(64), name: "DISCO-1234abcd/2019.zip", kind: "zip" as const };

test("traduce la selección del panel a los orígenes que ofrece Documents", () => {
  expect(mapSelection(disk.name, [], [disk, bills])).toEqual({ ids: [disk.id], names: [disk.name] });
  expect(mapSelection(disk.name, ["Facturas", "2019.zip"], [disk, bills, archive]).ids).toEqual([
    bills.id,
    archive.id,
  ]);
  const nested = () => mapSelection(disk.name, ["Facturas/2020"], [disk, bills]);
  expect(nested).toThrow(DocumentImportError);
  expect(nested).toThrow(/carpeta principal/);
  expect(() => mapSelection(disk.name, ["suelto.pdf"], [disk, bills])).toThrow(/primer nivel/);
  expect(() => mapSelection(disk.name, [], [bills])).toThrow(/TAKEOUT_INBOX/);
});

test("explica cada código y cada rechazo con la acción a seguir", () => {
  expect(explain(409, "TAKEOUT_SOURCE_OVERLAP")).toMatch(/solo el disco o solo carpetas/);
  expect(explain(500, "STORAGE_FULL")).toMatch(/Reanudar/);
  expect(explain(429, "OTHER")).toMatch(/Espera/);
  const view = present({
    id: "j",
    batch: "b",
    status: "completed",
    totalFiles: 2,
    totalBytes: 10,
    processedFiles: 2,
    processedBytes: 10,
    imported: 1,
    alreadyImported: 0,
    duplicates: 0,
    rejected: 1,
    rejections: [{ path: "x.doc", code: "UNSUPPORTED_FORMAT", message: "Unsupported" }],
    error: null,
  });
  expect(view.rejections).toEqual([{ path: "x.doc", reason: "Formato no admitido" }]);
});

async function json(request: IncomingMessage) {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

test("conecta sin guardar la contraseña, sigue el trabajo y lo relanza con el mismo lote", async () => {
  const state = await mkdtemp(join(tmpdir(), "private-server-documents-"));
  const calls: { path: string; body: Record<string, unknown>; auth?: string; proto?: string }[] = [];
  let issued = 0;
  let valid = "";
  let job = { status: "running", error: null as null | { code: string }, processedFiles: 1 };
  let forget = "";
  const photos = createServer(async (req, res) => {
    const body = await json(req);
    const path = req.url ?? "";
    calls.push({
      path,
      body,
      auth: req.headers.authorization,
      proto: req.headers["x-forwarded-proto"] as string,
    });
    const send = (status: number, value?: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(value === undefined ? "" : JSON.stringify(value));
    };
    const tokens = () => {
      issued++;
      valid = "access-token-" + String(issued).padStart(8, "0");
      return { accessToken: valid, refreshToken: "r".repeat(42) + String(issued % 10) };
    };
    if (path === "/api/v1/auth/android/login")
      return body.password === "correcta"
        ? send(200, tokens())
        : send(401, { error: { code: "UNAUTHORIZED", message: "Credenciales o sesión inválidas." } });
    if (path === "/api/v1/auth/android/refresh") return send(200, tokens());
    if (path === "/api/v1/auth/android/logout") return send(204);
    if (req.headers.authorization !== "Bearer " + valid)
      return send(401, { error: { code: "UNAUTHORIZED" } });
    if (path === "/api/v1/documents/local-imports" && req.method === "GET")
      return send(200, { available: true, sources: [disk, bills], jobs: [] });
    if (path === "/api/v1/documents/local-imports" && req.method === "POST")
      return send(202, { id: "job-" + calls.length, batch: body.batch });
    if (/\/resume$/.test(path)) return send(404, { error: { code: "DOCUMENT_LOCAL_IMPORT_NOT_FOUND" } });
    if (path.startsWith("/api/v1/documents/local-imports/job-")) {
      if (forget && path.endsWith("/" + forget))
        return send(404, { error: { code: "DOCUMENT_LOCAL_IMPORT_NOT_FOUND" } });
      return send(200, {
        id: path.split("/").pop(),
        batch: "x",
        totalFiles: 3,
        totalBytes: 30,
        processedBytes: 10,
        imported: job.processedFiles,
        alreadyImported: 0,
        duplicates: 0,
        rejected: 0,
        rejections: [],
        ...job,
      });
    }
    return send(404, { error: { code: "NOT_FOUND" } });
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => photos.once("listening", resolve));
  const photosBase = "http://127.0.0.1:" + (photos.address() as AddressInfo).port;
  const database = openDatabase(state, true);
  const stateFile = join(state, "document-import.json");
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.session = { username: "admin" };
    next();
  });
  registerDocumentImports(app, database, {
    resolveBase: async () => photosBase,
    stateFile,
    pollMs: 60_000,
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/imports/documents";
  const post = (action: string, body: object = {}) =>
    fetch(base + "/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const wrong = await post("connect", {
      app: "photos",
      email: "duena@example.test",
      password: "mala",
    });
    expect(wrong.status).toBe(409);
    expect(await wrong.json()).toMatchObject({
      field: "password",
      error: expect.stringMatching(/Correo o contraseña/),
    });

    const connected = await post("connect", {
      app: "photos",
      email: "duena@example.test",
      password: "correcta",
    });
    expect(connected.status).toBe(200);
    expect((await connected.json()).connected).toEqual({ app: "photos", email: "duena@example.test" });
    expect(calls.every((call) => call.proto === "https")).toBe(true);

    const nested = await post("start", { app: "photos", folder: disk.name, paths: ["Facturas/2020"] });
    expect(nested.status).toBe(409);
    expect((await nested.json()).field).toBe("selection");

    valid = "expired";
    const started = await post("start", { app: "photos", folder: disk.name, paths: ["Facturas"] });
    expect(started.status).toBe(200);
    const launch = calls.find(
      (call) => call.path === "/api/v1/documents/local-imports" && call.body.sources,
    );
    expect(launch?.body.sources).toEqual([bills.id]);
    const batch = launch?.body.batch as string;
    expect(batch).toMatch(/^[0-9a-f-]{36}$/);
    const saved = await readFile(stateFile, "utf8");
    expect(saved).not.toMatch(/correcta|access-token|rrrr/);

    job = { status: "failed", error: { code: "STORAGE_FULL" }, processedFiles: 1 };
    const failed = await (await fetch(base)).json();
    expect(failed.job.view.error.message).toMatch(/lleno/);

    forget = JSON.parse(await readFile(stateFile, "utf8")).job;
    job = { status: "running", error: null, processedFiles: 1 };
    const resumed = await post("resume");
    expect(resumed.status).toBe(200);
    const relaunch = calls
      .filter((call) => call.path === "/api/v1/documents/local-imports" && call.body.sources)
      .at(-1);
    expect(relaunch?.body.batch).toBe(batch);

    job = { status: "completed", error: null, processedFiles: 3 };
    const done = await (await fetch(base)).json();
    expect(done.job.view.status).toBe("completed");
    expect(done.connected).toBeNull();
    expect(calls.some((call) => call.path === "/api/v1/auth/android/logout")).toBe(true);
    const events = database.prepare("SELECT event FROM activity").all() as { event: string }[];
    expect(events.some((row) => /terminada: 3 importados/.test(row.event))).toBe(true);

    expect((await post("disconnect")).status).toBe(200);
    expect(JSON.parse(await readFile(stateFile, "utf8"))).toBeNull();
  } finally {
    server.close();
    photos.close();
    database.close();
    await rm(state, { recursive: true, force: true });
  }
});
