import { randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { z } from "zod";
import type { createVault } from "../secrets.js";
import { registeredStorage } from "../storage.js";
import { deploymentName, runtimeKey, runtimeValues, serviceName } from "./contracts.js";
import { approvedProject } from "./project.js";
import { runnerProxy, transferSource } from "./proxy.js";
import { inspectRepository, repositoryInput, parseRepository, reviewCompose } from "./repository.js";

const acceptPlan = z.strictObject({
  plan: z.string().regex(/^[a-f\d]{48}$/),
  name: deploymentName,
  replaceCommit: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .optional(),
  folder: deploymentName.optional(),
  expectedUuid: z.string().uuid().optional(),
  drafts: z.enum(["test", "development", "production"]).optional(),
  extra: z
    .array(z.strictObject({ service: serviceName, name: runtimeKey }))
    .max(12)
    .default([]),
  confirmed: z.literal(true),
  values: runtimeValues.default({}),
});

async function inspectApproved(input: z.infer<typeof repositoryInput>) {
  const parsed = parseRepository(input);
  const ref = parsed.revision;
  if (!ref) return;
  const slug = parsed.owner + "/" + parsed.repository;
  const options = { signal: AbortSignal.timeout(20000), redirect: "error" as const };
  const atom = await fetch(
    "https://github.com/" +
      slug +
      "/commits/" +
      ref.split("/").map(encodeURIComponent).join("/") +
      ".atom",
    options,
  );
  if (!atom.ok) return;
  const commit = /<id>tag:github.com,2008:Grit::Commit\/([0-9a-f]{40})<\/id>/.exec(
    await atom.text(),
  )?.[1];
  if (!commit) return;
  const repository = "https://github.com/" + slug;
  const file = input.file ?? "docker-compose.prod.yml";
  const policy = await approvedProject({ repository, reference: ref, commit, file });
  if (!policy?.archive) return;
  const yml = await fetch(
    "https://raw.githubusercontent.com/" + slug + "/" + commit + "/" + file,
    options,
  );
  if (!yml.ok) throw Error("Falta el documento de la revisión aprobada.");
  return {
    repository,
    reference: ref,
    commit,
    files: [file],
    file,
    review: reviewCompose(await yml.text()),
    documentation: [] as string[],
    dockerfiles: [] as string[],
    examples: [] as string[],
  };
}
export function registerRepositoryRoutes(
  app: Express,
  database: DatabaseSync,
  vault?: ReturnType<typeof createVault>,
) {
  const plans = new Map<
    string,
    { expires: number; owner: string; inspection: Awaited<ReturnType<typeof inspectRepository>> }
  >();
  let inspecting = false;
  function collect() {
    const now = Date.now();
    for (const [id, plan] of plans) if (plan.expires < now) plans.delete(id);
  }

  app.post("/api/repositories/inspect", async (request, response) => {
    const input = repositoryInput.safeParse(request.body);
    if (!input.success) {
      const key = input.error.issues[0]?.path[0];
      response
        .status(400)
        .json({
          field: key === "file" ? "file" : key === "revision" ? "revision" : "url",
          error: "Indica el repositorio y una rama válidos.",
        });
      return;
    }
    if (inspecting) {
      response.status(429).json({ error: "Hay una revisión en curso. Inténtalo en unos segundos." });
      return;
    }
    inspecting = true;
    try {
      let inspection =
        (await inspectApproved(input.data).catch(() => undefined)) ??
        (await inspectRepository(input.data));
      if (!input.data.file) {
        const approved = inspection.files.find((f) => /^(?:docker-)?compose\.prod\.ya?ml$/i.test(f));
        if (
          approved &&
          approved !== inspection.file &&
          (await approvedProject({ ...inspection, file: approved }))
        )
          inspection = await inspectRepository({
            ...input.data,
            file: approved,
            revision: inspection.commit,
          }).then((result) => ({ ...result, reference: inspection.reference }));
      }
      collect();
      let plan: string | undefined;
      const native =
        inspection.file && inspection.review
          ? await approvedProject({ ...inspection, file: inspection.file })
          : undefined;
      if (native && inspection.review) {
        inspection.review.blockers = [];
        inspection.review.variables = inspection.review.variables.filter((v) =>
          native.generated.includes(v.name),
        );
        for (const v of inspection.review.variables) {
          if (Object.hasOwn(native.defaults, v.name)) {
            v.required = false;
            if (!v.secret) v.fallback = native.defaults[v.name];
          }
        }
      }
      if (inspection.review && !inspection.review.blockers.length && inspection.file) {
        if (plans.size >= 24) {
          response.status(429).json({ error: "Hay demasiadas revisiones pendientes." });
          return;
        }
        plan = randomBytes(24).toString("hex");
        plans.set(plan, {
          expires: Date.now() + 10 * 60_000,
          owner: response.locals.session.username,
          inspection,
        });
      }
      response.json({
        ...inspection,
        native: native ? { name: native.name, profiles: native.profiles } : undefined,
        review: inspection.review
          ? {
              variables: inspection.review.variables,
              bindings: inspection.review.bindings,
              volumes: inspection.review.volumes,
              services: inspection.review.services,
              blockers: inspection.review.blockers,
              details: inspection.review.details,
            }
          : null,
        plan,
      });
    } catch (error) {
      response.status(422).json({
        error:
          error instanceof Error &&
          !(error instanceof z.ZodError) &&
          !(error instanceof SyntaxError) &&
          !(error instanceof TypeError)
            ? error.message
            : "No se pudo leer la revisión en GitHub.",
      });
    } finally {
      inspecting = false;
    }
  });
  const forward = runnerProxy(database, true);
  const preflight = runnerProxy(database, true, false, false, true);
  app.post(["/api/repositories/deploy", "/api/repositories/validate"], async (request, response) => {
    const validation = request.path.endsWith("/validate");
    const step = validation ? request.body?.step : 3;
    if (![1, 2, 3].includes(step) || (validation && step === 3))
      return response.status(400).json({ error: "Paso incorrecto." });
    const data = { ...request.body };
    if (validation) {
      delete data.step;
      data.confirmed = true;
    }
    const input = acceptPlan.safeParse(data);
    if (!input.success) {
      const field = input.error.issues[0]?.path.join(".") ?? "";
      const message: Record<string, string> = {
        name: "Usa de 3 a 32 caracteres: empieza por letra, usa minúsculas, números o guiones y termina con letra o número.",
        folder: "La carpeta debe tener entre 3 y 32 caracteres, sin barras ni espacios.",
        expectedUuid: "Selecciona de nuevo el disco montado.",
        confirmed: "Confirma la revisión antes de desplegar.",
        plan: "Vuelve a analizar el repositorio.",
      };
      response
        .status(400)
        .json({
          field: field === "plan" ? "revision" : field,
          error: message[field] ?? "Comprueba el formato y la longitud de este valor.",
        });
      return;
    }
    collect();
    const item = plans.get(input.data.plan);
    if (
      !item ||
      item.owner !== response.locals.session.username ||
      !item.inspection.review ||
      !item.inspection.file
    ) {
      response
        .status(409)
        .json({ field: "revision", error: "El análisis caducó. Vuelve a analizar esta rama." });
      return;
    }
    const { inspection } = item;
    if (inspection.review.blockers.length) {
      response.status(409).json({ error: "Esta revisión necesita revisión manual." });
      return;
    }
    const source = {
      repository: inspection.repository,
      reference: inspection.reference,
      commit: inspection.commit,
      file: inspection.file,
    };
    const policy = source.file ? await approvedProject({ ...source, file: source.file }) : undefined;
    const check = () => {
      request.body = {
        name: input.data.name,
        replaceCommit: input.data.replaceCommit,
        folder: step === 2 ? input.data.folder : undefined,
        expectedUuid: step === 2 ? input.data.expectedUuid : undefined,
      };
      return preflight(request, response);
    };
    const invalid = (field: string, error: string) => response.status(400).json({ field, error });
    if (policy) {
      if (policy.name !== input.data.name)
        return invalid("name", "El nombre autorizado es " + policy.name + ".");
      for (const [key, val] of Object.entries(input.data.values)) {
        if (!policy.generated.includes(key))
          return invalid("values." + key, "Esta variable no pertenece al contrato autorizado.");
        if (val.includes("@secret:")) return invalid("values." + key, "Ese marcador está reservado.");
      }
      for (const v of inspection.review.variables) {
        if (v.required && !input.data.replaceCommit && !input.data.values[v.name]?.trim())
          return invalid("values." + v.name, "Completa esta variable obligatoria.");
      }
      if (step === 1) return check();
      if (!input.data.folder && inspection.review.volumes.length === 0) input.data.folder = policy.name;
      if (!input.data.folder) return invalid("folder", "Indica la carpeta persistente.");
      if (!input.data.expectedUuid) return invalid("expectedUuid", "Selecciona un volumen operativo.");
      if (step === 2) return check();
      if (policy.archive && !input.data.replaceCommit) {
        try {
          await transferSource(source.repository, source.commit);
        } catch {
          response
            .status(409)
            .json({
              field: "revision",
              error: "No se pudo verificar el archivo de la revisión en el disco externo.",
            });
          return;
        }
      }
      plans.delete(input.data.plan);
      request.body = {
        replaceCommit: input.data.replaceCommit,
        name: policy.name,
        folder: input.data.folder,
        expectedUuid: input.data.expectedUuid,
        source,
        values: input.data.values,
        confirmed: true,
      };
      return runnerProxy(database, true, false, true)(request, response);
    }
    const values = input.data.values;
    const runtime: Record<string, Record<string, string>> = {};
    if (input.data.drafts && !vault) {
      response.status(409).json({ error: "El almacén de variables no está disponible." });
      return;
    }
    const scope = input.data.drafts ? input.data.drafts + "-" + input.data.name : undefined;
    const read = (key: string) =>
      values[key] ?? (scope ? vault?.readForExecutor(scope, key) : undefined);
    for (const service of inspection.review.deployableServices) {
      const env: Record<string, string> = {};
      for (const key of Object.keys(inspection.review.bindings[service.name] ?? {})) {
        const variable = inspection.review.variables.find((v) => v.name === key);
        const value = read(key) ?? variable?.fallback;
        if (
          (!value?.trim() || (key === "POSTGRES_PASSWORD" && !read(key)?.trim())) &&
          (variable?.required || key === "POSTGRES_PASSWORD")
        ) {
          response.status(400).json({ field: "values." + key, error: "Falta completar " + key });
          return;
        }
        if (value !== undefined) env[key] = value;
      }
      runtime[service.name] = env;
    }
    for (const entry of input.data.extra) {
      const env = runtime[entry.service];
      const value = read(entry.name);
      if (
        !Object.hasOwn(runtime, entry.service) ||
        !env ||
        Object.hasOwn(env, entry.name) ||
        inspection.review.variables.some((v) => v.name === entry.name) ||
        inspection.review.volumes.some((v) => v.service === entry.service && v.target !== "/data") ||
        value === undefined
      ) {
        response.status(400).json({ error: "Revisa la variable adicional y el servicio seleccionado." });
        return;
      }
      env[entry.name] = value;
    }
    if (Object.values(runtime).some((env) => !runtimeValues.safeParse(env).success)) {
      response.status(400).json({ error: "Las variables de ejecución no son válidas." });
      return;
    }
    if (
      Object.keys(values).some((key) => !Object.values(runtime).some((env) => Object.hasOwn(env, key)))
    ) {
      response.status(400).json({ error: "La variable no pertenece al plan." });
      return;
    }
    if (
      Object.values(runtime).some((env) => Object.keys(env).length > 48) ||
      Buffer.byteLength(JSON.stringify(runtime)) > 12000
    ) {
      response.status(400).json({ error: "Las variables superan el límite del ejecutor." });
      return;
    }
    if (step === 1) return check();
    if (inspection.review.volumes.length && !input.data.folder)
      return invalid("folder", "La carpeta es obligatoria.");
    if (step === 2) return check();
    const disk = inspection.review.volumes.length ? await registeredStorage() : undefined;
    if (
      disk &&
      (!disk.uuid ||
        disk.uuid !== input.data.expectedUuid ||
        disk.state !== "operativo" ||
        disk.path !== "/mnt/private-storage")
    ) {
      response.status(409).json({
        field: "expectedUuid",
        error: "Almacenamiento no disponible. El despliegue no se ha iniciado para proteger sus datos.",
      });
      return;
    }
    if (plans.get(input.data.plan) !== item || item.expires < Date.now()) {
      response.status(409).json({ error: "Analiza de nuevo el proyecto." });
      return;
    }
    plans.delete(input.data.plan);
    request.body = {
      name: input.data.name,
      replaceCommit: input.data.replaceCommit,
      services: inspection.review.deployableServices,
      runtime,
      storage: disk ? "external" : "ephemeral",
      ...(disk
        ? {
            data: {
              id: randomUUID(),
              root: disk.path,
              uuid: disk.uuid,
              folder: input.data.folder ?? input.data.name,
              volumes: inspection.review.volumes.map((v) => ({
                service: v.service,
                target: v.target,
                folder: v.source,
              })),
            },
          }
        : {}),
      confirmed: true,
      source: {
        repository: inspection.repository,
        reference: inspection.reference,
        commit: inspection.commit,
        file: inspection.file,
      },
    };
    forward(request, response);
  });
}
