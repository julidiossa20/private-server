import { request } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { z } from "zod";
import { record } from "./database.js";
import { evaluatePower, type PowerBlocker, powerBlockers, powerDelayMs, powerRequest } from "./power.js";

type ExecutorCall = (
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: unknown }>;

export const executorCall: ExecutorCall = (method, path, body) =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const call = request(
      {
        socketPath: "/run/private-server-executor/control.sock",
        path,
        method,
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
        timeout: 8000,
      },
      (res) => {
        let content = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          content += chunk;
          if (content.length > 65536) res.destroy(Error("power reply"));
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 502, body: content ? JSON.parse(content) : null });
          } catch {
            reject(Error("power reply"));
          }
        });
      },
    );
    call.on("timeout", () => call.destroy(Error("power timeout")));
    call.on("error", reject);
    call.end(payload);
  });

const executorBlockers = z.object({
  blockers: z.array(z.object({ label: z.string().max(300), hard: z.boolean() })).max(100),
});

export function registerPowerRoutes(
  app: Express,
  database: DatabaseSync,
  deps: {
    updates: () => Promise<{ running: boolean; pending: boolean }>;
    documentImport: () => Promise<boolean>;
    executor?: ExecutorCall;
  },
) {
  const executor = deps.executor ?? executorCall;
  async function blockers() {
    const [updates, documents, remote] = await Promise.all([
      deps.updates().catch(() => ({ running: true, pending: false })),
      deps.documentImport().catch(() => false),
      executor("GET", "/system/power").catch(() => undefined),
    ]);
    const parsed = executorBlockers.safeParse(remote?.body);
    const local: PowerBlocker[] = [];
    if (updates.running || updates.pending)
      local.push({ label: "Actualización de Private Server", hard: true });
    if (documents) local.push({ label: "Importación de Documentos", hard: false });
    return {
      executor: remote?.status === 200 && parsed.success,
      blockers: powerBlockers([], [...local, ...(parsed.success ? parsed.data.blockers : [])]),
    };
  }
  app.get("/api/system/power", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    response.json(await blockers());
  });
  app.post("/api/system/power", async (request, response) => {
    const username: string | null = response.locals.session?.username ?? null;
    const state = await blockers();
    const decision = evaluatePower(request.body, state.blockers);
    const action = powerRequest.shape.action.safeParse(request.body?.action);
    const title = action.data === "poweroff" ? "Apagado del servidor" : "Reinicio del servidor";
    if (!decision.ok) {
      if (decision.status === 409)
        record(database, title + " bloqueado por operaciones en curso", username);
      return response
        .status(decision.status)
        .json({ error: decision.error, blockers: decision.blockers });
    }
    if (!state.executor)
      return response
        .status(503)
        .json({ error: "El ejecutor no responde. Reinicia el equipo desde su botón físico o por SSH." });
    const reply = await executor("POST", "/system/power", request.body).catch(() => undefined);
    if (reply?.status !== 202) {
      record(database, title + " rechazado por el ejecutor · " + (reply?.status ?? 503), username);
      const body = z.object({ error: z.string() }).safeParse(reply?.body);
      return response.status(reply?.status && reply.status >= 400 ? reply.status : 503).json({
        error: body.success ? body.data.error : "El ejecutor no aceptó la orden.",
      });
    }
    record(
      database,
      title +
        " solicitado" +
        (decision.acknowledged.length
          ? " · interrumpe: " + decision.acknowledged.join(", ").slice(0, 300)
          : ""),
      username,
    );
    return response.status(202).json({ action: decision.action, delaySeconds: powerDelayMs / 1000 });
  });
}
