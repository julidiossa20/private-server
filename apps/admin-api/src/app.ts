import { resolve4, resolve6 } from "node:dns/promises";
import type { DatabaseSync } from "node:sqlite";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import {
  checkPassword,
  findSession,
  issueSession,
  loginGuard,
  loginSchema,
  sessionCookie,
  sessionLifetime,
} from "./auth.js";
import { record } from "./database.js";
import { publishDomain } from "./deployments/domains.js";
import { runnerProxy } from "./deployments/proxy.js";
import { registerRepositoryRoutes } from "./deployments/repository-routes.js";
import { registerDocumentImports } from "./document-imports.js";
import { registerGuideRoutes } from "./guide/index.js";
import { getMetrics } from "./metrics.js";
import { registerPowerRoutes } from "./power-routes.js";
import { createVault } from "./secrets.js";
import { registeredStorage } from "./storage.js";
import { registerUpdateRoutes, updateOverview } from "./updates/routes.js";
import { registerVariableRoutes } from "./variables.js";

const cookieOptions = { httpOnly: true, secure: true, sameSite: "strict", path: "/" } as const;

export function createApp(
  database: DatabaseSync,
  origin: string,
  vaultKey?: Buffer,
  _dnsAddress?: string,
) {
  const app = express();
  const guard = loginGuard();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use(helmet());
  app.use(express.json({ limit: "16kb" }));
  app.use("/api", (_request, response, next) => {
    response.set("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", (_request, response) => {
    database.prepare("SELECT 1").get();
    response.json({ status: "operativo" });
  });

  app.post("/api/login", async (request, response) => {
    if (request.get("origin") !== origin || !request.is("application/json")) {
      response.status(403).json({ error: "Origen no autorizado." });
      return;
    }
    const input = loginSchema.safeParse(request.body);
    if (!input.success) {
      response.status(400).json({ error: "Revisa los datos de acceso." });
      return;
    }
    if (!guard.allow(request.ip ?? "local")) {
      response
        .set("Retry-After", "900")
        .status(429)
        .json({ error: "Demasiados intentos. Prueba más tarde." });
      return;
    }
    try {
      const { username, password } = input.data;
      const row = database.prepare("SELECT password FROM users WHERE username = ?").get(username);
      if (
        !(await checkPassword(password, typeof row?.password === "string" ? row.password : undefined))
      ) {
        record(database, "Acceso rechazado");
        response.status(401).json({ error: "Credenciales incorrectas." });
        return;
      }
      const previous = findSession(database, request);
      if (previous) database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(previous.key);
      const session = issueSession(database, username);
      record(database, "Sesión iniciada", username);
      response.cookie(sessionCookie, session.token, { ...cookieOptions, maxAge: sessionLifetime });
      response.json({ username, csrf: session.csrf });
    } finally {
      guard.finish();
    }
  });

  app.use("/api", (request, response, next) => {
    const session = findSession(database, request);
    if (!session) {
      response.status(401).json({ error: "Inicia sesión." });
      return;
    }
    if (
      request.method !== "GET" &&
      request.method !== "HEAD" &&
      (request.get("origin") !== origin || request.get("x-csrf-token") !== session.csrf)
    ) {
      response.status(403).json({ error: "Solicitud no autorizada." });
      return;
    }
    response.locals.session = session;
    next();
  });

  app.get("/api/session", (_request, response) => {
    const { username, csrf } = response.locals.session;
    response.json({ username, csrf });
  });
  app.post("/api/logout", (_request, response) => {
    const { key, username } = response.locals.session;
    database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(key);
    record(database, "Sesión cerrada", username);
    response.clearCookie(sessionCookie, cookieOptions).sendStatus(204);
  });
  app.get("/api/host", async (_request, response) => {
    response.json(await getMetrics());
  });
  app.get("/api/activity", (_request, response) => {
    response.json(
      database.prepare("SELECT id, at, event, actor FROM activity ORDER BY id DESC LIMIT 50").all(),
    );
  });
  app.post("/api/storage/check", runnerProxy(database, false, true));
  app.get("/api/storage", async (_request, response) => {
    response.json(await registeredStorage());
  });
  const vault = vaultKey ? createVault(database, vaultKey) : undefined;
  registerVariableRoutes(app, database, vault);
  registerRepositoryRoutes(app, database, vault);
  registerUpdateRoutes(app, database);
  const documents = registerDocumentImports(app, database);
  registerPowerRoutes(app, database, {
    updates: () => updateOverview(),
    documentImport: () => documents.active(),
  });
  registerGuideRoutes(app);
  app.get("/api/domains/dns/:host", async (req, res) => {
    const host = publishDomain.shape.host.safeParse(req.params.host);
    if (!host.success) return res.sendStatus(400);
    const addresses = await Promise.race([
      Promise.all(
        [resolve4(host.data), resolve6(host.data)].map((req) =>
          req.catch((error: NodeJS.ErrnoException) => {
            if (["ENODATA", "ENOTFOUND"].includes(error.code ?? "")) return [];
            throw error;
          }),
        ),
      )
        .then(([a, aaaa]) => [...(a ?? []), ...(aaaa ?? [])])
        .catch(() => []),
      new Promise<string[]>((done) => setTimeout(() => done([]), 2500)),
    ]);
    res.json({ addresses });
  });
  app.use("/api/deployments", runnerProxy(database));
  app.use("/api", (_request, response) => {
    response.status(404).json({ error: "Operación no disponible." });
  });
  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error.type === "entity.parse.failed" || error.type === "entity.too.large") {
      response.status(400).json({ error: "Solicitud no válida." });
      return;
    }
    console.error("Error interno de la API");
    response.status(500).json({ error: "No se pudo completar la operación." });
  };
  app.use(handleError);
  return app;
}
