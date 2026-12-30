import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { runtimeValues, serviceName } from "./contracts.js";

const execute = promisify(execFile);
const serviceSummary = z.record(
  serviceName,
  z.object({
    image: z.string().optional(),
    profiles: z.array(z.string()).default([]),
    build: z.object({ dockerfile: z.string().optional() }).optional(),
    volumes: z
      .array(
        z.object({
          type: z.string(),
          read_only: z.boolean().default(false),
          source: z.string().optional(),
          target: z.string(),
        }),
      )
      .default([]),
    healthcheck: z.unknown().optional(),
    depends_on: z.record(z.string(), z.unknown()).default({}),
  }),
);

/** Resolve a pre-screened project without returning interpolated credentials to the panel. */
export async function inspectNativeCompose(directory: string, file: string, values: unknown) {
  const environment = runtimeValues.parse(values);
  const { stdout } = await execute(
    "/usr/bin/docker",
    [
      "compose",
      "--project-directory",
      directory,
      "--project-name",
      "private-server-review",
      "--env-file",
      "/dev/null",
      "--profile",
      "*",
      "--file",
      file,
      "config",
      "--format",
      "json",
    ],
    {
      cwd: directory,
      env: { ...environment, PATH: "/usr/bin:/bin", BUILDKIT_NO_CLIENT_TOKEN: "1" },
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024,
    },
  ).catch(() => {
    throw new Error(
      "Compose no pudo resolver el proyecto. Comprueba las variables y los archivos requeridos.",
    );
  });
  const { services } = z.object({ services: serviceSummary }).parse(JSON.parse(stdout));
  return Object.entries(services).map(([name, service]) => ({
    name,
    image: service.image,
    profiles: service.profiles,
    build: Boolean(service.build),
    dockerfile: service.build?.dockerfile,
    volumes: service.volumes,
    healthcheck: Boolean(service.healthcheck),
    dependencies: Object.keys(service.depends_on),
  }));
}
