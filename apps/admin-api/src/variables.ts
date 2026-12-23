import type { DatabaseSync } from "node:sqlite";
import { parseEnv } from "node:util";
import type { Express, Request } from "express";
import { z } from "zod";
import { record } from "./database.js";
import { deploymentName } from "./deployments/contracts.js";
import { type createVault, variableName } from "./secrets.js";

const environment = z.enum(["test", "development", "production"]);
const write = z.strictObject({
  name: variableName,
  value: z
    .string()
    .max(8192)
    .refine((value) => !value.includes("\0")),
  secret: z.boolean(),
});
const fileInput = z.strictObject({
  text: z.string().min(1).max(8192),
  mode: z.enum(["import", "example"]),
});
const path = "/api/deployments/:deployment/variables/:environment";
function readScope(request: Request) {
  const instance = deploymentName.safeParse(request.params.deployment);
  const target = environment.safeParse(request.params.environment);
  return instance.success && target.success ? `${target.data}-${instance.data}` : null;
}

export function registerVariableRoutes(
  app: Express,
  database: DatabaseSync,
  vault?: ReturnType<typeof createVault>,
) {
  app.use(path, (request, response, next) => {
    if (!vault) {
      response.status(503).json({ error: "El almacén de variables no está disponible." });
      return;
    }
    const scope = readScope(request);
    if (!scope) {
      response.status(400).json({ error: "Entorno o despliegue no válido." });
      return;
    }
    response.locals.scope = scope;
    next();
  });
  app.get(path, (_request, response) => {
    response.json(vault?.list(response.locals.scope));
  });
  app.post(path, (request, response) => {
    if (!vault) {
      response.sendStatus(503);
      return;
    }
    const value = write.safeParse(request.body);
    if (!value.success) {
      response.status(400).json({ error: "Revisa el nombre y valor de la variable." });
      return;
    }
    const { name, value: draft, secret } = value.data;
    const scope = response.locals.scope;
    if (!vault.canStage(scope, [name])) {
      response.status(409).json({ error: "Límite de variables alcanzado." });
      return;
    }
    vault.stage(scope, name, draft, secret);
    record(database, "Borrador de variable guardado", response.locals.session.username);
    response.sendStatus(204);
  });
  app.delete(`${path}/:name`, (request, response) => {
    const name = variableName.safeParse(request.params.name);
    if (!name.success) {
      response.status(400).json({ error: "Nombre de variable no válido." });
      return;
    }
    vault?.remove(response.locals.scope, name.data);
    record(database, "Borrador de variable retirado", response.locals.session.username);
    response.sendStatus(204);
  });
  app.post(`${path}/file`, (request, response) => {
    if (!vault) {
      response.sendStatus(503);
      return;
    }
    const value = fileInput.safeParse(request.body);
    if (!value.success || value.data.text.includes("\0")) {
      response.status(400).json({ error: "Archivo .env no válido." });
      return;
    }
    let variables: [string, string][];
    try {
      variables = Object.entries(parseEnv(value.data.text)).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      );
    } catch {
      response.status(400).json({ error: "No se pudo interpretar el archivo .env." });
      return;
    }
    const names = variables.map(([name]) => name);
    if (
      !names.length ||
      names.length > 50 ||
      names.some((name) => !variableName.safeParse(name).success)
    ) {
      response
        .status(400)
        .json({ error: "El archivo debe tener entre 1 y 50 nombres de variables válidos." });
      return;
    }
    if (value.data.mode === "example") {
      response.json({ names });
      return;
    }
    const scope = response.locals.scope;
    if (!vault.canStage(scope, names)) {
      response.status(409).json({ error: "Límite de variables alcanzado." });
      return;
    }
    database.exec("BEGIN IMMEDIATE");
    try {
      for (const [name, draft] of variables) vault.stage(scope, name, draft, true);
      record(database, "Archivo de variables guardado como borrador", response.locals.session.username);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    response.json({ names });
  });
}
