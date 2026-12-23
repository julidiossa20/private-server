import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import {
  deploymentName,
  lifecycle,
  type NewDeployment,
  newDeployment,
  repositorySource,
  service,
} from "./contracts.js";

const exec = promisify(execFile);
const state = "/srv/private-server/testing/executor";
const socket = "/run/private-server-executor/control.sock";
const imageAllowlist = new Set(
  (
    process.env.PRIVATE_SERVER_TEST_IMAGES ??
    "docker.io/nginxinc/nginx-unprivileged,docker.io/library/busybox"
  )
    .split(",")
    .map((item) => item.trim()),
);
const digest = z.string().regex(/^[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/);
const storedSchema = z.strictObject({
  name: deploymentName,
  created: z.string(),
  status: z.enum(["installing", "running", "stopped", "failed", "interrupted", "retired", "degraded"]),
  sources: z.array(service).optional(),
  source: repositorySource.optional(),
  images: z.record(deploymentName, digest),
  operation: z.string(),
  durationMs: z.number().nullable(),
});
type Deployment = z.infer<typeof storedSchema>;
const working = new Set<string>();
let accepting = false;

function directory(name: string) {
  return join(state, deploymentName.parse(name));
}
function project(name: string) {
  return `private-server-${createHash("sha256").update(name).digest("hex").slice(0, 16)}`;
}

async function docker(args: string[]) {
  const { stdout } = await exec("/usr/bin/docker", args, {
    cwd: state,
    timeout: 125_000,
    maxBuffer: 256 * 1024,
    env: { PATH: "/usr/bin:/bin", HOME: state, DOCKER_HOST: "unix:///var/run/docker.sock" },
  });
  return stdout;
}

async function publish(name: string, file: string, value: unknown) {
  const path = directory(name);
  const temp = join(path, randomUUID());
  await writeFile(temp, JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 });
  await rename(temp, join(path, file));
}

async function load(name: string) {
  return storedSchema.parse(JSON.parse(await readFile(join(directory(name), "state.json"), "utf8")));
}

export function composeDocument(images: Deployment["images"]) {
  return {
    services: Object.fromEntries(
      Object.entries(images).map(([name, reference]) => [
        name,
        {
          image: reference,
          pull_policy: "never",
          restart: "no",
          networks: ["lab"],
          read_only: true,
          tmpfs: ["/tmp:rw,noexec,nosuid,nodev,size=16m"],
          cap_drop: ["ALL"],
          security_opt: ["no-new-privileges:true"],
          mem_limit: "96m",
          cpus: 0.35,
          pids_limit: 48,
          logging: { driver: "local", options: { "max-size": "2m", "max-file": "2" } },
        },
      ]),
    ),
    networks: { lab: { internal: true } },
  };
}

function compose(name: string, args: string[]) {
  return docker([
    "compose",
    "--project-name",
    project(name),
    "-f",
    join(directory(name), "compose.json"),
    ...args,
  ]);
}

async function runOperation(
  item: Deployment,
  action: () => Promise<void>,
  resulting: "running" | "stopped" | "retired",
) {
  const started = Date.now();
  working.add(item.name);
  try {
    await publish(item.name, "state.json", { ...item, status: "installing", durationMs: null });
    await action();
    await publish(item.name, "state.json", {
      ...item,
      status: resulting,
      durationMs: Date.now() - started,
    });
  } catch {
    await publish(item.name, "state.json", {
      ...item,
      status: "failed",
      durationMs: Date.now() - started,
    }).catch(() => undefined);
    console.error("Operación de despliegue fallida", item.name, item.operation);
  } finally {
    working.delete(item.name);
  }
}

async function pullImages(services: NewDeployment["services"]) {
  const images: Deployment["images"] = {};
  for (const service of services) {
    await docker(["image", "pull", service.image]);
    const values: unknown = JSON.parse(
      await docker(["image", "inspect", "--format", "{{json .RepoDigests}}", service.image]),
    );
    const repo = service.image.split(":")[0];
    const records = z.array(digest).parse(values);
    // Docker commonly omits the Docker Hub hostname in RepoDigests.
    const reference = records.find(
      (item) => item.startsWith(`${repo}@`) || item.startsWith(`${repo?.replace(/^docker\.io\//, "")}@`),
    );
    if (!reference) throw new Error("Missing verified digest");
    images[service.name] = reference;
  }
  return images;
}

export function createRunner() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  app.get("/deployments", async (_request, response) => {
    const names = (await readdir(state)).filter((name) => deploymentName.safeParse(name).success);
    const entries = await Promise.all(
      names.map(async (name) => {
        try {
          const item = await load(name);
          if (item.status === "installing" && !working.has(name)) item.status = "interrupted";
          if (item.status === "running" && !working.has(name)) {
            try {
              const ids = await compose(name, ["ps", "--status", "running", "--quiet"]);
              const count = ids.trim().split(/\s+/).filter(Boolean).length;
              if (count === 0) item.status = "stopped";
              else if (count < Object.keys(item.images).length) item.status = "degraded";
            } catch {
              item.status = "interrupted";
            }
          }
          return item;
        } catch {
          return null;
        }
      }),
    );
    response.json(entries.filter((item) => item !== null));
  });
  app.post("/deployments", async (request, response) => {
    const input = newDeployment.safeParse(request.body);
    if (!input.success) {
      const imageIssue = input.error.issues.some((issue) => issue.path.at(-1) === "image");
      response.status(400).json({
        error: imageIssue
          ? "Escribe una imagen Docker con etiqueta. Para una URL de GitHub, elige Repositorio GitHub."
          : "Revisa los nombres de despliegue y servicios, y la confirmación.",
      });
      return;
    }
    const value = input.data;
    if (value.storage === "external") {
      response.status(409).json({ error: "El almacenamiento externo requerido no está disponible." });
      return;
    }
    if (value.services.some(({ image }) => !imageAllowlist.has(image.split(":")[0] ?? ""))) {
      response.status(403).json({ error: "Imagen fuera de la lista de pruebas autorizada." });
      return;
    }
    if (working.size || accepting) {
      response.status(409).json({ error: "Hay una operación en curso." });
      return;
    }
    accepting = true;
    try {
      if ((await readdir(state)).length >= 24) {
        response.status(409).json({ error: "Se alcanzó el límite de proyectos de prueba." });
        return;
      }
      if (
        await lstat(directory(value.name)).then(
          () => true,
          () => false,
        )
      ) {
        response.status(409).json({ error: "El nombre de despliegue ya existe." });
        return;
      }
      await mkdir(directory(value.name), { mode: 0o700 });
      const item: Deployment = {
        name: value.name,
        created: new Date().toISOString(),
        sources: value.services,
        source: value.source,
        status: "installing",
        images: {},
        operation: "install",
        durationMs: null,
      };
      await publish(item.name, "state.json", item);
      void runOperation(
        item,
        async () => {
          item.images = await pullImages(value.services);
          await publish(item.name, "state.json", item);
          await publish(item.name, "compose.json", composeDocument(item.images));
          await compose(item.name, ["up", "--detach", "--pull", "never"]);
        },
        "running",
      );
      response.status(202).json(item);
    } finally {
      accepting = false;
    }
  });
  app.post("/deployments/:name", async (request, response) => {
    const action = lifecycle.safeParse(request.body);
    const name = deploymentName.safeParse(request.params.name);
    if (!action.success || !name.success) {
      response.status(400).json({ error: "Operación no válida." });
      return;
    }
    if (working.size || accepting) {
      response.status(409).json({ error: "Hay una operación en curso." });
      return;
    }
    accepting = true;
    try {
      const item = await load(name.data).catch(() => undefined);
      if (!item || Object.keys(item.images).length === 0) {
        response.status(404).json({ error: "Despliegue sin revisión instalada." });
        return;
      }
      const operation = action.data.operation;
      if (item.status === "retired") {
        response.status(409).json({ error: "El despliegue fue retirado." });
        return;
      }
      const sources = item.sources;
      if (
        operation === "update" &&
        (!sources?.length || sources.some(({ image }) => !imageAllowlist.has(image.split(":")[0] ?? "")))
      ) {
        response
          .status(409)
          .json({ error: "No consta una fuente aprobada para actualizar esta revisión." });
        return;
      }
      const currentIds =
        operation === "update" ? await compose(item.name, ["ps", "--status", "running", "--quiet"]) : "";
      const wasRunning = Boolean(currentIds.trim());
      item.operation = operation;
      const commands = {
        start: ["up", "--detach", "--pull", "never"],
        stop: ["stop", "--timeout", "8"],
        restart: ["restart", "--timeout", "8"],
        retire: ["down", "--timeout", "8"],
      };
      const resulting =
        operation === "retire"
          ? "retired"
          : operation === "stop" || (operation === "update" && !wasRunning)
            ? "stopped"
            : "running";
      void runOperation(
        item,
        async () => {
          if (operation !== "update") {
            await publish(item.name, "compose.json", composeDocument(item.images));
            await compose(item.name, commands[operation]);
            return;
          }
          if (!sources) throw new Error("Missing image sources");
          const proposed = await pullImages(sources);
          const changed = Object.entries(proposed).some(
            ([name, reference]) => item.images[name] !== reference,
          );
          if (!changed) return;
          await publish(item.name, "compose.json", composeDocument(proposed));
          if (wasRunning) {
            try {
              await compose(item.name, [
                "up",
                "--detach",
                "--pull",
                "never",
                "--wait",
                "--wait-timeout",
                "45",
              ]);
            } catch (error) {
              await publish(item.name, "compose.json", composeDocument(item.images));
              await compose(item.name, [
                "up",
                "--detach",
                "--pull",
                "never",
                "--wait",
                "--wait-timeout",
                "45",
              ]);
              throw error;
            }
          }
          item.images = proposed;
        },
        resulting,
      );
      response.status(202).json({ status: "installing" });
    } finally {
      accepting = false;
    }
  });
  const errors: ErrorRequestHandler = (_error, _request, response, _next) => {
    response.status(500).json({ error: "El ejecutor no pudo completar la solicitud." });
  };
  app.use(errors);
  return app;
}

if (process.argv[1]?.endsWith("/deployments/runner.js")) {
  process.umask(0o077);
  const server = createRunner().listen(socket, () => {
    void chmod(socket, 0o660).catch(() => server.close());
  });
  process.on("SIGTERM", () => server.close());
}
