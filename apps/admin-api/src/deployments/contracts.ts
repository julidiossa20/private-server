import { z } from "zod";

export const deploymentName = z.string().regex(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/);
const image = z
  .string()
  .max(180)
  .regex(/^docker\.io\/[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const serviceName = z
  .string()
  .regex(/^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/)
  .refine((k) => !["constructor", "prototype"].includes(k));
export const service = z.strictObject({ name: serviceName, image });
export const composePath = z
  .string()
  .max(128)
  .regex(/^(?:[a-z0-9_][a-z0-9_.-]*\/){0,8}(?:docker-)?compose(?:[.-][\da-z_-]+)*\.ya?ml$/i);
export const runtimeKey = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]{0,95}$/)
  .refine(
    (name) =>
      !/^(?:LD_|BASH_FUNC_|DOCKER_|COMPOSE_|BUILDX_|BUILDKIT_|HTTP_PROXY$|HTTPS_PROXY$|ALL_PROXY$|NODE_OPTIONS|BASH_ENV|ENV$|PATH$|PGDATA|POSTGRES_HOST_AUTH_METHOD|DOCKER_|COMPOSE_|GIT_|HOME$|SHELLOPTS|PYTHONPATH|PERL5OPT|RUBYOPT)/.test(
        name,
      ),
  );
export const runtimeValues = z
  .record(
    runtimeKey,
    z
      .string()
      .max(2048)
      .regex(/^[^\0\r\n]*$/),
  )
  .refine((v) => Object.keys(v).length <= 48);
export const repositorySource = z.strictObject({
  repository: z
    .string()
    .regex(/^https:\/\/github\.com\/[a-z\d-]+\/[a-z\d_.-]+$/i)
    .max(240),
  reference: z.string().max(128),
  commit: z.string().regex(/^[a-f\d]{40}$/i),
  file: composePath,
});
export const dataPlan = z.strictObject({
  root: z.literal("/mnt/private-storage"),
  uuid: z.string().uuid(),
  id: z.string().uuid(),
  folder: deploymentName,
  volumes: z
    .array(
      z.strictObject({
        service: serviceName,
        folder: serviceName,
        target: z.enum(["/data", "/var/lib/postgresql/data", "/var/lib/postgresql"]),
      }),
    )
    .min(1)
    .refine(
      (rows) =>
        new Set(rows.map((v) => v.service)).size === rows.length &&
        new Set(rows.map((v) => v.folder)).size === rows.length,
    ),
});
export type DataPlan = z.infer<typeof dataPlan>;
export const newDeployment = z.strictObject({
  name: deploymentName,
  services: z
    .array(service)
    .min(1)
    .refine(
      (items) => new Set(items.map((item) => item.name)).size === items.length,
      "Los servicios deben tener nombres distintos.",
    ),
  data: dataPlan.optional(),
  storage: z.enum(["ephemeral", "external"]),
  confirmed: z.literal(true),
  source: repositorySource.optional(),
  replaceCommit: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .optional(),
  runtime: z.record(serviceName, runtimeValues).optional(),
});
export const lifecycle = z.strictObject({
  operation: z.enum(["start", "stop", "restart", "update", "retire"]),
  confirmed: z.literal(true),
});
export type NewDeployment = z.infer<typeof newDeployment>;
export type Lifecycle = z.infer<typeof lifecycle>;
export const privateHostname = z
  .string()
  .trim()
  .toLowerCase()
  .max(180)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:lan|home\.arpa|internal)$/);

