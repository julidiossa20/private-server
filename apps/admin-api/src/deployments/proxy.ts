import { request } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Request, Response } from "express";
import { record } from "../database.js";

export function runnerProxy(
  database: DatabaseSync,
  verifiedRepository = false,
  checkStorage = false,
  native = false,
) {
  return (req: Request, response: Response) => {
    if (
      !verifiedRepository &&
      req.method === "POST" &&
      req.body &&
      (Object.hasOwn(req.body, "source") ||
        Object.hasOwn(req.body, "replaceCommit") ||
        Object.hasOwn(req.body, "runtime") ||
        Object.hasOwn(req.body, "data"))
    ) {
      response.status(400).json({ error: "Primero inspecciona el repositorio en el panel." });
      return;
    }
    const body = req.method === "POST" ? JSON.stringify(req.body ?? {}) : "";
    const call = request({
      socketPath: "/run/private-server-executor/control.sock",
      path: native
        ? "/deployments/compose"
        : checkStorage
          ? "/storage/check"
          : `/deployments${verifiedRepository || req.path === "/" ? "" : req.path}`,
      method: req.method,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      timeout: 5000,
    });
    call.on("response", (reply) => {
      const status = reply.statusCode ?? 502;
      if (req.method === "POST" && status === 202) {
        record(database, "Operación de despliegue aceptada", response.locals.session.username);
      }
      if (checkStorage)
        record(
          database,
          status === 200 ? "Almacenamiento verificado" : "Escritura bloqueada",
          response.locals.session.username,
        );
      response.status(status).type("application/json");
      reply.pipe(response);
    });
    call.on("timeout", () => call.destroy(new Error("timeout")));
    call.on("error", () => {
      if (!response.headersSent)
        response.status(503).json({ error: "El ejecutor de despliegues no está disponible." });
    });
    call.end(body);
  };
}
