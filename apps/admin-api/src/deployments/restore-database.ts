import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, statfs } from "node:fs/promises";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import { deploymentName, serviceName } from "./contracts.js";

const sqlName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const metadata = z.strictObject({
  site: deploymentName,
  service: serviceName,
  database: sqlName,
  owner: sqlName,
  roles: z
    .array(
      z.object({
        name: sqlName,
        login: z.boolean(),
        inherit: z.boolean(),
        createdb: z.boolean(),
        createrole: z.boolean(),
        superuser: z.boolean(),
      }),
    )
    .length(2),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  created: z.iso.datetime(),
});
type Details = z.infer<typeof metadata>;
export type RecoveryTarget = Pick<Details, "site" | "database" | "service" | "owner"> & {
  id: string;
  user: string;
  external: string;
};
type RestoreTools = {
  sql: (database: string, statement: string) => Promise<string>;
  load: (database: string, payload: Readable) => Promise<void>;
};
export function databaseNames(id: string) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw Error("Identificador de recuperación inválido.");
  return { staging: "ps_verify_" + id, retained: "ps_hold_" + id };
}
export function promotionSql(id: string, live: string) {
  sqlName.parse(live);
  const { staging, retained } = databaseNames(id);
  if ([staging, retained, "postgres", "template0", "template1"].includes(live)) throw Error();
  return (
    "BEGIN; ALTER DATABASE " +
    live +
    " WITH ALLOW_CONNECTIONS false; ALTER DATABASE " +
    live +
    " RENAME TO " +
    retained +
    "; ALTER DATABASE " +
    staging +
    " RENAME TO " +
    live +
    "; COMMIT;"
  );
}
export async function restorePoint(target: RecoveryTarget, tools: RestoreTools) {
  const { id, database, service, site, owner, user } = target;
  const promotion = promotionSql(id, database);
  const { staging, retained } = databaseNames(id);
  deploymentName.parse(site);
  serviceName.parse(service);
  for (const key of [owner, user, database]) sqlName.parse(key);
  const system = await lstat("/");
  const outside = await lstat(target.external);
  if (!outside.isDirectory() || outside.dev === system.dev) throw Error();
  let dir = "/";
  for (const piece of ["var", "lib", "private-server-recovery", site, id]) {
    dir = join(dir, piece);
    const item = await lstat(dir);
    if (!item.isDirectory() || item.dev !== system.dev || item.uid !== 0 || item.mode & 0o022)
      throw Error();
  }
  const protectedFile = async (name: string) => {
    const h = await open(
      join(dir, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const info = await h.stat();
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.dev !== system.dev ||
      info.uid !== 0 ||
      info.mode & 0o077
    ) {
      await h.close();
      throw Error();
    }
    return h;
  };
  const info = await protectedFile("details.json");
  let point: Details;
  try {
    if ((await info.stat()).size > 16000) throw Error();
    point = metadata.parse(JSON.parse(await info.readFile("utf8")));
  } finally {
    await info.close();
  }
  if (
    point.site !== site ||
    point.database !== database ||
    point.service !== service ||
    point.owner !== owner ||
    !point.roles.some(
      (r) => r.name === user && r.login && !r.superuser && !r.createdb && !r.createrole,
    ) ||
    !point.roles.some((r) => r.name === owner && r.login)
  )
    throw Error("El punto no coincide con la instalación.");
  const query = (statement: string) => tools.sql("postgres", statement);
  const databases = await query(
    "SELECT string_agg(datname,',' ORDER BY datname) FROM pg_database WHERE datname IN ('" +
      staging +
      "','" +
      retained +
      "')",
  );
  if (databases === retained) {
    if (
      (await query(
        "SELECT count(*) FROM pg_database WHERE datname='" + database + "' AND datallowconn",
      )) !== "1"
    )
      throw Error();
    return;
  }
  if (databases) throw Error("Hay una comprobación anterior incompleta. Revisa las bases protegidas.");
  for (const role of point.roles) {
    const expected = [role.login, role.inherit, role.createdb, role.createrole, role.superuser]
      .map((v) => (v ? "1" : "0"))
      .join("");
    const current = await query(
      "SELECT concat(rolcanlogin::int,rolinherit::int,rolcreatedb::int,rolcreaterole::int,rolsuper::int) FROM pg_roles WHERE rolname='" +
        role.name +
        "'",
    );
    if (current !== expected)
      throw Error("La identidad PostgreSQL ha cambiado. Revisa los permisos antes de recuperar.");
  }
  const active = await query(
    "SELECT count(*) FROM pg_stat_activity WHERE datname='" +
      database +
      "' AND backend_type='client backend'",
  );
  if (active !== "0") throw Error("Quedan conexiones activas. No se cambiará el esquema.");
  const size = BigInt(await query("SELECT pg_database_size('" + database + "')"));
  const fs = await statfs(target.external, { bigint: true });
  if (size < 1n || fs.bavail * fs.bsize < size * 2n + 536870912n)
    throw Error("Falta espacio en el volumen PostgreSQL para comprobar la copia.");
  const archive = await protectedFile("database.dump");
  try {
    const stat = await archive.stat();
    if (stat.size !== point.bytes) throw Error("El punto está incompleto.");
    const sum = createHash("sha256");
    for await (const data of archive.createReadStream({ start: 0, autoClose: false })) sum.update(data);
    if (sum.digest("hex") !== point.sha256) throw Error("La huella de la copia no coincide.");
    await query("CREATE DATABASE " + staging + " OWNER " + owner + " TEMPLATE template0");
    await tools.load(staging, archive.createReadStream({ start: 0, autoClose: false }));
    const integrity = await tools.sql(
      staging,
      "SELECT current_database()='" +
        staging +
        "' AND EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')) AND has_database_privilege('" +
        user +
        "',current_database(),'CONNECT') AND has_schema_privilege('" +
        user +
        "','public','USAGE') AND EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r' AND has_table_privilege('" +
        user +
        "',oid,'SELECT'))",
    );
    if (integrity !== "t")
      throw Error("No se pudieron comprobar las tablas y los accesos del proyecto recuperado.");
    if ((await archive.stat()).ctimeMs !== stat.ctimeMs) throw Error();
    await query(promotion);
  } finally {
    await archive.close();
  }
}
