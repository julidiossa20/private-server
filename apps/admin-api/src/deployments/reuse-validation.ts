import type { inspectPersistedSite } from "./recovery-inspection.js";
import { postgresCompatibility } from "./recovery-inspection.js";

type Site = Awaited<ReturnType<typeof inspectPersistedSite>>;
type Attachment = { source: string; service: string; target: string };
export function checkExistingData(
  site: Site,
  mounts: Attachment[],
  dbService: string,
  service: unknown,
  owners: Record<string, number>,
) {
  const keys = [...new Set(mounts.map((m) => m.source))].sort();
  if (
    !keys.length ||
    keys.length !== site.volumes.length ||
    site.volumes.some((v) => !keys.includes(v.key))
  )
    throw Error("Las carpetas no coinciden con la revisión.");
  const refs = mounts.filter((m) => m.service === dbService);
  const db = refs[0];
  const cluster = site.volumes.find((v) => v.key === db?.source);
  if (
    !db ||
    refs.length !== 1 ||
    !cluster?.pg ||
    site.volumes.filter((v) => v.pg).length !== 1 ||
    mounts.filter((m) => m.source === db.source).length !== 1
  )
    throw Error("Falta un clúster PostgreSQL único. No se creará una base vacía.");
  if (cluster.pg.active)
    throw Error("PostgreSQL está en uso o quedó un bloqueo. Revisa el inicio anterior.");
  const definition = service as {
    image?: string;
    entrypoint?: unknown;
    build?: unknown;
    environment?: unknown;
    command?: unknown;
  };
  if (
    !definition ||
    typeof definition.image !== "string" ||
    definition.entrypoint ||
    definition.build ||
    definition.command ||
    JSON.stringify(definition.environment ?? {}).includes("PGDATA")
  )
    throw Error("Comprueba la imagen y la ruta de PostgreSQL.");
  const problem = postgresCompatibility(cluster.pg.major, definition.image);
  if (problem) throw Error(problem);
  const modern = Number(cluster.pg.major) >= 18;
  if (
    db.target !== (modern ? "/var/lib/postgresql" : "/var/lib/postgresql/data") ||
    cluster.pg.relative !== (modern ? cluster.pg.major + "/docker" : "")
  )
    throw Error("PGDATA no coincide con la ruta del clúster existente.");
  for (const volume of site.volumes) {
    const uid = owners[volume.key];
    if (uid && (uid !== volume.uid || uid !== volume.gid))
      throw Error("El propietario del volumen no coincide con el contrato.");
  }
}
