import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { posix } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { z } from "zod";
import { record } from "../database.js";
import type { createVault } from "../secrets.js";
import { deploymentName } from "./contracts.js";
import { parseRepository } from "./repository.js";

const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:home\.arpa|lan)$/;
const dbName = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,62}$/);
const password = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !value.includes("\0"));
const allowedPaths = ["/srv/private-server/testing/projects", "/mnt/private-storage"];
const allowedPath = z
  .string()
  .max(200)
  .refine(
    (value) =>
      /^[a-zA-Z0-9_./-]+$/.test(value) &&
      posix.normalize(value) === value &&
      allowedPaths.some((base) => value.startsWith(`${base}/`)) &&
      !value.endsWith("/"),
  );
const dbHost = z
  .string()
  .max(253)
  .refine(
    (host) =>
      isIP(host) !== 0 ||
      /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)*[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(host),
  );

const database = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("managed"), path: allowedPath }),
  z.strictObject({
    mode: z.literal("external"),
    host: dbHost,
    port: z.number().int().min(1).max(65535),
    name: dbName,
    user: dbName,
    password,
    migration: z.strictObject({ user: dbName, password }).optional(),
  }),
]);

export const photosSetup = z.strictObject({
  name: deploymentName,
  url: z.string().max(512),
  revision: z.string().max(128).optional(),
  domain: z.string().trim().toLowerCase().max(253).regex(hostname),
  files: allowedPath,
  database,
  adminEmail: z.email().max(254).optional(),
  jwtSecret: z.string().min(32).max(512).optional(),
});
export type PhotosSetup = z.infer<typeof photosSetup>;

export function dnsRecord(domain: string, address: string) {
  if (!hostname.test(domain) || isIP(address) !== 4)
    throw new Error("Falta una dirección IPv4 para el DNS privado.");
  return { type: "A", name: domain, value: address, ttl: 300 };
}

function pgUrl(host: string, port: number, user: string, secret: string, name: string) {
  const address = isIP(host) === 6 ? `[${host}]` : host;
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(secret)}@${address}:${port}/${encodeURIComponent(name)}`;
}

function sharedPath(left: string, right: string) {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

export function preparePhotos(input: PhotosSetup, address: string, panelHost: string) {
  if (input.domain === panelHost || input.domain === "private-server.lan") {
    throw new Error("Elige un dominio diferente al del panel.");
  }
  const repo = parseRepository({ url: input.url, revision: input.revision });
  if (!repo.revision) throw new Error("Indica la rama o el commit de Photos.");
  const managed = input.database.mode === "managed";
  if (input.database.mode === "managed" && sharedPath(input.files, input.database.path)) {
    throw new Error("Usa carpetas separadas para PostgreSQL y archivos.");
  }
  const record = dnsRecord(input.domain, address);
  const externalStorage =
    input.files.startsWith("/mnt/private-storage/") ||
    (input.database.mode === "managed" && input.database.path.startsWith("/mnt/private-storage/"));
  const origin = `https://${record.name}`;
  const jwtSecret = input.jwtSecret ?? randomBytes(32).toString("base64url");
  const variables: { name: string; value: string; secret: boolean }[] = [
    { name: "WEB_ORIGINS", value: origin, secret: false },
    { name: "JWT_SECRET", value: jwtSecret, secret: true },
  ];
  if (input.adminEmail)
    variables.push({ name: "PHOTOS_ADMIN_EMAIL", value: input.adminEmail, secret: false });
  if (input.database.mode === "managed") {
    const ownerSecret = randomBytes(24).toString("base64url");
    const appSecret = randomBytes(24).toString("base64url");
    variables.push(
      { name: "POSTGRES_DB", value: "photos", secret: false },
      { name: "POSTGRES_USER", value: "photos_owner", secret: false },
      { name: "POSTGRES_PASSWORD", value: ownerSecret, secret: true },
      {
        name: "PROD_DATABASE_URL",
        value: pgUrl("db", 5432, "photos_app", appSecret, "photos"),
        secret: true,
      },
      {
        name: "PROD_MIGRATION_DATABASE_URL",
        value: pgUrl("db", 5432, "photos_owner", ownerSecret, "photos"),
        secret: true,
      },
    );
  } else {
    const db = input.database;
    variables.push({
      name: "PROD_DATABASE_URL",
      value: pgUrl(db.host, db.port, db.user, db.password, db.name),
      secret: true,
    });
    if (db.migration)
      variables.push({
        name: "PROD_MIGRATION_DATABASE_URL",
        value: pgUrl(db.host, db.port, db.migration.user, db.migration.password, db.name),
        secret: true,
      });
  }

  return {
    entry: {
      name: input.name,
      repository: `https://github.com/${repo.owner}/${repo.repository}`,
      revision: repo.revision,
      files: input.files,
      database:
        input.database.mode === "managed"
          ? { mode: input.database.mode, path: input.database.path }
          : {
              mode: input.database.mode,
              host: input.database.host,
              port: input.database.port,
              name: input.database.name,
            },
      domain: record,
      url: origin,
      state: "prepared" as const,
      dependencies: [
        "Imágenes de Photos verificadas para el Samsung.",
        "Migraciones, base de datos y almacenamiento comprobados.",
        ...(externalStorage ? ["Montaje externo verificado."] : []),
        ...(!managed && input.database.mode === "external" && !input.database.migration
          ? ["Credenciales con permisos de migración, si el esquema aún no se ha creado."]
          : []),
        "Certificado HTTPS y proxy con el servicio activo.",
      ],
    },
    variables,
  };
}

export function registerPhotosPlans(
  app: Express,
  db: DatabaseSync,
  origin: string,
  vault?: ReturnType<typeof createVault>,
  address = process.env.PRIVATE_SERVER_DNS_ADDRESS,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS photos_plan (
    name TEXT PRIMARY KEY, domain TEXT UNIQUE NOT NULL, configuration TEXT NOT NULL
  );`);
  const panelHost = new URL(origin).hostname;
  app.get("/api/photos-plans", (_request, response) => {
    response.json(
      db
        .prepare("SELECT configuration FROM photos_plan ORDER BY name")
        .all()
        .map((row) => JSON.parse(String(row.configuration))),
    );
  });
  app.post("/api/photos-plans", (request, response) => {
    if (!vault || !address || isIP(address) !== 4) {
      response.status(503).json({ error: "Falta el almacén de variables o la IPv4 privada del panel." });
      return;
    }
    const input = photosSetup.safeParse(request.body);
    if (!input.success) {
      response.status(400).json({ error: "Revisa las rutas, el dominio y los datos de PostgreSQL." });
      return;
    }
    let prepared: ReturnType<typeof preparePhotos>;
    try {
      prepared = preparePhotos(input.data, address, panelHost);
    } catch (error) {
      response
        .status(422)
        .json({ error: error instanceof Error ? error.message : "No se pudo preparar Photos." });
      return;
    }
    const { entry, variables } = prepared;
    const scope = `development-${entry.name}`;
    if (
      db
        .prepare("SELECT 1 FROM photos_plan WHERE name = ? OR domain = ?")
        .get(entry.name, entry.domain.name)
    ) {
      response.status(409).json({ error: "Ese nombre o dominio ya está reservado." });
      return;
    }
    const candidates =
      entry.database.mode === "managed" ? [entry.files, entry.database.path] : [entry.files];
    const previous = db.prepare("SELECT configuration FROM photos_plan LIMIT 64").all();
    const conflict = previous.some((row) => {
      const current = JSON.parse(String(row.configuration)) as typeof entry;
      const used =
        current.database.mode === "managed" ? [current.files, current.database.path] : [current.files];
      return used.some((path) => candidates.some((candidate) => sharedPath(path, candidate)));
    });
    if (previous.length >= 64 || conflict) {
      response.status(409).json({ error: "Usa carpetas que no estén reservadas por otro despliegue." });
      return;
    }
    if (vault.list(scope).length) {
      response
        .status(409)
        .json({ error: "Hay un borrador de variables con ese nombre. Elige otro para conservarlo." });
      return;
    }
    if (
      !vault.canStage(
        scope,
        variables.map(({ name }) => name),
      )
    ) {
      response.status(409).json({ error: "Límite de variables alcanzado." });
      return;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO photos_plan VALUES (?, ?, ?)").run(
        entry.name,
        entry.domain.name,
        JSON.stringify(entry),
      );
      for (const variable of variables)
        vault.stage(scope, variable.name, variable.value, variable.secret);
      record(db, "Configuración Photos Dev guardada", response.locals.session.username);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    response.status(201).json(entry);
  });
}
