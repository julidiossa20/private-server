import { randomBytes, randomUUID } from "node:crypto";

type Input = {
  label: string;
  help: string;
  kind: string;
  automatic?: string;
  example?: string;
  default?: string;
  group?: string;
  min?: number;
  max?: number;
  options?: string[];
};
type DeploymentPlan = {
  origins?: string;
  inputs?: Record<string, Input>;
  postgres?: { service: string; connection: string; migrations?: string };
  proxy?: { key: string; gateway?: string };
};
type Service = Record<string, unknown>;
type Field = { name: string; secret: boolean; required: boolean; uses: string[]; input?: Input };
type Model = { services: Record<string, unknown> };

function postgresDefaults(model: Model, service: string) {
  const db = model.services[service] as Service | undefined;
  const env = db?.environment as Record<string, unknown> | undefined;
  const read = (key: string) => {
    const raw = String(env?.[key] ?? "");
    const match = /^\$\{([A-Z_][A-Z_0-9]*)(?::?(?:-([a-z][a-z0-9_]{0,50})|\?[^}]*))?\}$/.exec(raw);
    return { key: match?.[1], fallback: match?.[2] ?? raw };
  };
  return {
    owner: read("POSTGRES_USER"),
    database: read("POSTGRES_DB"),
    secret: read("POSTGRES_PASSWORD"),
  };
}
export function identifyInputs(fields: Field[], plan: DeploymentPlan, model: Model, tasks: string[]) {
  const sql = plan.postgres;
  const db = sql && postgresDefaults(model, sql.service);
  // v2 declares the migration URL. v1 contracts keep the inference they were installed with.
  const migration = sql?.migrations
    ? fields.filter((f) => f.name === sql.migrations)
    : fields.filter(
        (f) =>
          f.required &&
          f.secret &&
          f.name !== sql?.connection &&
          f.uses.some((s) => tasks.includes(s)) &&
          /DATABASE_URL$/.test(f.name),
      );
  for (const field of fields) {
    const n = field.name;
    const hint = plan.inputs?.[n];
    if (hint) {
      field.input = hint;
      continue;
    }
    // Contratos publicados antes de declarar los campos: usar solo el entorno efectivo.
    if (n === plan.origins)
      field.input = { label: "Origen HTTPS", kind: "origins", help: "Se usa el dominio web privado." };
    else if ([plan.proxy?.key, plan.proxy?.gateway].includes(n))
      field.input = {
        label: "Proxy interno",
        help: "Dirección reservada para la red de la aplicación.",
        kind: "text",
        automatic: "proxy",
      };
    else if (
      db &&
      sql &&
      migration.length === 1 &&
      db.secret.key &&
      [db.secret.key, sql.connection, migration[0]?.name].includes(n)
    )
      field.input = {
        kind: "secret",
        label: "PostgreSQL",
        help: "Credenciales internas con permisos separados.",
        automatic:
          n === db.secret.key
            ? "database-owner"
            : n === sql.connection
              ? "database-app"
              : "database-migrations",
      };
    // Names only adjust the presentation. Values are generated only by explicit contract semantics.
    else if (/_ADMIN_EMAIL$/.test(n))
      field.input = {
        kind: "email",
        label: "Correo del administrador",
        help: "Correo de la cuenta inicial. Úsalo al crear la cuenta.",
        example: "admin@example.com",
        group: n.slice(0, -6),
      };
    else if (/_ADMIN_PASSWORD$/.test(n))
      field.input = {
        kind: "password",
        label: "Contraseña inicial",
        help: "Debe acompañar al correo de administración. Usa al menos 12 caracteres.",
        min: 12,
        group: n.slice(0, -9),
      };
    else if (db && [db.owner.key, db.database.key].includes(n))
      field.input = {
        kind: "identifier",
        label: n === db.owner.key ? "Propietario de migraciones" : "Nombre de base de datos",
        help: "Identidad interna de PostgreSQL.",
        automatic: "local",
      };
  }
  return fields;
}
/** Generates only automatic values introduced by an update. Installed values never change. */
export function upgradeInputs(vars: Field[], values: Record<string, string>) {
  const added: string[] = [];
  for (const f of vars) {
    const how = f.input?.automatic;
    if (values[f.name] || (how !== "token" && how !== "uuid")) continue;
    values[f.name] = how === "token" ? randomBytes(48).toString("hex") : randomUUID();
    added.push(f.name);
  }
  return added;
}
export function installInputs(
  vars: Field[],
  model: Model,
  plan: DeploymentPlan,
  values: Record<string, string>,
  host?: string,
) {
  const keys = new Map<string, string>();
  for (const f of vars) {
    const how = f.input?.automatic;
    if (how && values[f.name]) throw Error("El panel gestiona " + f.name);
    if (how?.startsWith("database-")) {
      if (keys.has(how)) throw Error("La identidad PostgreSQL es ambigua.");
      keys.set(how, f.name);
    }
    if (how === "token") values[f.name] = randomBytes(48).toString("hex");
    if (how === "uuid") values[f.name] = randomUUID();
  }
  const sql = plan.postgres;
  if (keys.size) {
    if (!sql || keys.size !== 3 || keys.get("database-app") !== sql.connection)
      throw Error("Falta el contrato PostgreSQL.");
    const pg = postgresDefaults(model, sql.service);
    const primary = keys.get("database-owner"),
      migrations = keys.get("database-migrations");
    const owner = pg.owner.fallback,
      db = pg.database.fallback;
    if (
      !primary ||
      !migrations ||
      primary !== pg.secret.key ||
      !/^[a-z][a-z0-9_]{0,49}$/.test(db) ||
      !/^[a-z][a-z0-9_]{0,61}$/.test(owner) ||
      owner === db + "_app"
    )
      throw Error("Identidad del servicio PostgreSQL incorrecta.");
    const pass = randomBytes(32).toString("hex");
    values[primary] = pass;
    const target = "@" + sql.service + ":5432/" + db;
    values[migrations] = "postgresql://" + owner + ":" + pass + target;
    values[sql.connection] = "postgresql://" + db + "_app:" + randomBytes(32).toString("hex") + target;
  }
  if (host && plan.origins) values[plan.origins] = "https://" + host;
  return values;
}
