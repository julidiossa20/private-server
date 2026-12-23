import { z } from "zod";

export const deploymentName = z.string().regex(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/);
const image = z
  .string()
  .max(180)
  .regex(/^docker\.io\/[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*:[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const service = z.strictObject({ name: deploymentName, image });
export const repositorySource = z.strictObject({
  repository: z
    .string()
    .regex(/^https:\/\/github\.com\/[a-z\d-]+\/[a-z\d_.-]+$/i)
    .max(240),
  reference: z.string().max(128),
  commit: z.string().regex(/^[a-f\d]{40}$/i),
  file: z
    .string()
    .regex(/^(?:docker-)?compose(?:[.-][\da-z_-]+)*\.ya?ml$/i)
    .max(128),
});
export const newDeployment = z.strictObject({
  name: deploymentName,
  services: z
    .array(service)
    .min(1)
    .max(4)
    .refine(
      (items) => new Set(items.map((item) => item.name)).size === items.length,
      "Los servicios deben tener nombres distintos.",
    ),
  storage: z.enum(["ephemeral", "external"]),
  confirmed: z.literal(true),
  source: repositorySource.optional(),
});
export const lifecycle = z.strictObject({
  operation: z.enum(["start", "stop", "restart", "update", "retire"]),
  confirmed: z.literal(true),
});
export type NewDeployment = z.infer<typeof newDeployment>;
export type Lifecycle = z.infer<typeof lifecycle>;
