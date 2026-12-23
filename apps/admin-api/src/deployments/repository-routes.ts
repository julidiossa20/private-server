import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { z } from "zod";
import { deploymentName } from "./contracts.js";
import { runnerProxy } from "./proxy.js";
import { inspectRepository, repositoryInput } from "./repository.js";

const acceptPlan = z.strictObject({
  plan: z.string().regex(/^[a-f\d]{48}$/),
  name: deploymentName,
  confirmed: z.literal(true),
});

export function registerRepositoryRoutes(app: Express, database: DatabaseSync) {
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
      response.status(400).json({ error: "Indica el repositorio y una rama válidos." });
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
      response.json({ ...inspection, plan });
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
  app.post("/api/repositories/deploy", (request, response) => {
    const input = acceptPlan.safeParse(request.body);
    if (!input.success) {
      response.status(400).json({ error: "Confirma una revisión válida del repositorio." });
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
      response.status(409).json({ error: "Vuelve a inspeccionar la rama antes de desplegar." });
      return;
    }
    const { inspection } = item;
    plans.delete(input.data.plan);
    request.body = {
      name: input.data.name,
      services: inspection.review.deployableServices,
      storage: "ephemeral",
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
