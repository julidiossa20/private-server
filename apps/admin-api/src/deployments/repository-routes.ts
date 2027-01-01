import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { parseDocument } from "yaml";
import { z } from "zod";
import type { createVault } from "../secrets.js";
import { registeredStorage } from "../storage.js";
import { contract, selection } from "./compose-review.js";
import { deploymentName, privateHostname, runtimeKey, runtimeValues, serviceName } from "./contracts.js";
import { inputIssues } from "./input-validation.js";
import { runnerProxy, transferSource } from "./proxy.js";
import { inspectRepository, repositoryInput } from "./repository.js";
import { deploymentSummary, parseEnvText } from "./summary.js";

const inspectInput = repositoryInput.extend({
  /** Keys already configured in the installation being updated. Values are never sent. */
  configured: z.array(runtimeKey).max(96).optional(),
});

const acceptPlan = z.strictObject({
  plan: z.string().regex(/^[a-f\d]{48}$/),
  name: deploymentName,
  replaceCommit: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .optional(),
  folder: deploymentName.optional(),
  expectedUuid: z.string().uuid().optional(),
  hostname: privateHostname.optional(),
  drafts: z.enum(["test", "development", "production"]).optional(),
  compose: selection.optional(),
  extra: z
    .array(z.strictObject({ service: serviceName, name: runtimeKey }))
    .max(12)
    .default([]),
  confirmed: z.literal(true),
  values: runtimeValues.default({}),
});

export function registerRepositoryRoutes(
  app: Express,
  database: DatabaseSync,
  _vault?: ReturnType<typeof createVault>,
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

  app.post("/api/repositories/contract", (req, res) => {
    const text = z.string().max(16384).safeParse(req.body?.contract);
    if (!text.success) return res.status(422).json({ error: "Contrato no válido." });
    try {
      const doc = parseDocument(text.data, { strict: true, merge: true, uniqueKeys: true });
      if (doc.errors.length || doc.warnings.length) throw Error();
      const plan = contract.parse(doc.toJS({ maxAliasCount: 15 }));
      return res.json(plan);
    } catch {
      return res.status(422).json({
        error: "El contrato de infraestructura contiene una clave, ruta o servicio no permitido.",
      });
    }
  });
  app.post("/api/repositories/env", (request, response) => {
    const input = z
      .strictObject({
        text: z.string().max(12000),
        plan: z
          .string()
          .regex(/^[a-f\d]{48}$/)
          .optional(),
      })
      .safeParse(request.body);
    if (!input.success)
      return response
        .status(400)
        .json({ error: "Pega un texto CLAVE=VALOR de hasta 12 000 caracteres." });
    try {
      const { values, skipped } = parseEnvText(input.data.text);
      collect();
      const item = input.data.plan ? plans.get(input.data.plan) : undefined;
      if (input.data.plan && (!item || item.owner !== response.locals.session.username))
        return response
          .status(409)
          .json({ field: "revision", error: "El análisis caducó. Vuelve a analizar esta rama." });
      const known = item?.inspection.review?.variables;
      const unknown: string[] = [];
      if (known)
        for (const key of Object.keys(values)) {
          const variable = known.find((v) => v.name === key);
          if (!variable) {
            unknown.push(key);
            delete values[key];
          } else if (variable.input?.automatic) {
            skipped.push({ line: 0, key, reason: "El panel gestiona esta variable." });
            delete values[key];
          }
        }
      return response.json({ values, skipped, unknown });
    } catch (error) {
      return response.status(422).json({
        error: error instanceof Error ? error.message : "No se pudo leer el texto.",
      });
    }
  });
  app.post("/api/repositories/inspect", async (request, response) => {
    const parsed = inspectInput.safeParse(request.body);
    const { configured, ...fields } = parsed.success ? parsed.data : { configured: undefined };
    const input = parsed.success
      ? repositoryInput.safeParse(fields)
      : repositoryInput.safeParse(request.body);
    if (!input.success) {
      const key = input.error.issues[0]?.path[0];
      response.status(400).json({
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
      const inspection = await inspectRepository(input.data);
      collect();
      let plan: string | undefined;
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
      const storage =
        inspection.review?.volumes.length && !inspection.review.blockers.length
          ? await registeredStorage()
          : undefined;
      response.json({
        ...inspection,
        native: "compose" in inspection ? inspection.compose : undefined,
        summary: deploymentSummary(inspection, { configured, storage }),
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

  app.post("/api/repositories/recover-source", async (request, response) => {
    const input = z
      .strictObject({
        repository: z.string().regex(/^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9_.-]+$/i),
        commit: z.string().regex(/^[a-f0-9]{40}$/i),
        file: z.string().max(255),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        uuid: z.string().uuid(),
      })
      .safeParse(request.body);
    if (!input.success || inspecting)
      return response.status(409).json({ error: "Falta una revisión de origen verificable." });
    inspecting = true;
    try {
      const { repository, commit, file, digest, uuid } = input.data;
      const inspection = await inspectRepository(
        repositoryInput.parse({ url: repository, revision: commit, file }),
      );
      if (
        inspection.repository !== repository ||
        inspection.commit !== commit ||
        inspection.file !== file ||
        !("compose" in inspection) ||
        inspection.compose?.digest !== digest ||
        !inspection.review ||
        inspection.review.blockers.length
      )
        throw Error();
      await transferSource(repository, commit, file, digest, uuid);
      response.json({ approved: commit });
    } catch {
      response.status(409).json({
        error: "La revisión exacta no está disponible o ha cambiado el contrato de ejecución.",
      });
    } finally {
      inspecting = false;
    }
  });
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
      response.status(400).json({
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
    if (!inspection.file)
      return response.status(409).json({ field: "file", error: "Selecciona un documento." });
    const source = {
      repository: inspection.repository,
      reference: inspection.reference,
      commit: inspection.commit,
      file: inspection.file,
    };
    const persistent = inspection.review.volumes.length > 0;
    const check = () => {
      request.body = {
        name: input.data.name,

        replaceCommit: input.data.replaceCommit,
        folder: step === 2 && persistent ? input.data.folder : undefined,
        expectedUuid: step === 2 && persistent ? input.data.expectedUuid : undefined,
      };
      return preflight(request, response);
    };
    const invalid = (field: string, error: string) => response.status(400).json({ field, error });
    if ("compose" in inspection && inspection.compose) {
      const choices = input.data.compose ?? {};
      if (choices.tasks && JSON.stringify(choices.tasks) !== JSON.stringify(inspection.compose.tasks))
        return invalid("file", "Conserva las tareas declaradas por el proyecto.");
      const host = input.data.hostname;
      if (
        host &&
        (!choices.web ||
          input.data.replaceCommit ||
          ["private-server.lan", "private-server.home.arpa", "private-server.internal"].includes(host))
      )
        return invalid("hostname", "Elige un nombre web privado disponible para la nueva instalación.");
      const origin = choices.origins ?? inspection.compose.plan.origins;
      const errors = inputIssues(
        inspection.review.variables,
        input.data.values,
        !!input.data.replaceCommit,
      );
      const key = Object.keys(errors)[0];
      if (key) return invalid(key, errors[key] ?? "Comprueba el valor.");
      if (
        choices.web &&
        !inspection.compose.entries.some(
          (e) => e.service === choices.web?.service && e.target === choices.web.target,
        )
      )
        return invalid("file", "La entrada web no pertenece al proyecto.");
      if (choices.profiles?.some((p) => !inspection.compose.profiles.includes(p)))
        return invalid("file", "Selecciona perfiles declarados.");
      if (choices.tasks?.some((t) => !inspection.compose?.tasks.includes(t)))
        return invalid("file", "Tarea no declarada.");
      for (const [key, val] of Object.entries(input.data.values)) {
        if (!inspection.review.variables.some((v) => v.name === key))
          return invalid("values." + key, "Esta variable no pertenece al contrato autorizado.");
        if (val.includes("@secret:")) return invalid("values." + key, "Ese marcador está reservado.");
      }
      for (const v of inspection.review.variables) {
        if (
          v.required &&
          !v.input?.automatic &&
          !(origin === v.name && host) &&
          !input.data.replaceCommit &&
          !input.data.values[v.name]?.trim()
        )
          return invalid("values." + v.name, "Completa esta variable obligatoria.");
      }
      if (step === 1) return check();
      if (!input.data.folder && inspection.review.volumes.length === 0)
        input.data.folder = input.data.name;
      if (!input.data.folder) return invalid("folder", "Indica la carpeta persistente.");
      if (!persistent && !input.data.expectedUuid) input.data.expectedUuid = "internal";
      if (!input.data.expectedUuid) return invalid("expectedUuid", "Selecciona un volumen operativo.");
      if (step === 2) return check();
      try {
        await transferSource(
          source.repository,
          source.commit,
          inspection.file,
          inspection.compose.digest,
          input.data.expectedUuid,
        );
      } catch {
        response.status(409).json({
          field: "revision",
          error: "No se pudo verificar el archivo de la revisión en el disco externo.",
        });
        return;
      }
      plans.delete(input.data.plan);
      request.body = {
        replaceCommit: input.data.replaceCommit,
        name: input.data.name,
        folder: input.data.folder,
        expectedUuid: input.data.expectedUuid,
        source,
        values: input.data.values,
        compose: input.data.compose ?? {},
        digest: inspection.compose.digest,
        hostname: input.data.hostname,
        confirmed: true,
      };
      return runnerProxy(database, true, false, true)(request, response);
    }
    return invalid("file", "Falta una revisión de Compose válida.");
  });
}
