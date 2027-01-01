import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Express, Response } from "express";
import { z } from "zod";
import { contract, contractVersion } from "../deployments/compose-review.js";
import { guideFile, guideRoot, tarGzip, templateFiles, templatesArchive } from "./assets.js";
import { serverCapabilities } from "./capabilities.js";

/** Values the panel generates or assigns. Keys must match the `automatic` enum of the contract. */
export const automaticInputs = {
  token: "Clave aleatoria de 48 bytes en hexadecimal. Se genera al instalar y se conserva.",
  uuid: "UUID aleatorio. Se genera al instalar y se conserva.",
  "database-owner": "Contraseña del propietario de PostgreSQL (POSTGRES_PASSWORD).",
  "database-app": "URL de la aplicación con una identidad <base>_app sin privilegios de administración.",
  "database-migrations": "URL de migraciones con la identidad propietaria del esquema.",
  proxy: "Dirección reservada del proxy interno de la aplicación.",
  local: "Reservado para compatibilidad: el panel no pide ni cambia el valor.",
  "external-file": "Reservado para compatibilidad: el panel no pide ni cambia el valor.",
} as const;

export function contractDocument() {
  return {
    extension: "x-private-server",
    version: contractVersion,
    supported: Array.from({ length: contractVersion }, (_, i) => i + 1),
    compatibility:
      "Sin `version` se interpreta como 1. Una versión mayor que la admitida se rechaza. Las instalaciones v1 se actualizan sin reinstalar y conservan variables, secretos y carpetas.",
    automatic: automaticInputs,
    schema: z.toJSONSchema(contract, { io: "input", unrepresentable: "any" }),
    related: {
      "x-private-server-imports":
        "Extensión separada: monta en solo lectura los discos conectados en `target` y asigna la ruta a `key`.",
    },
  };
}

function attachment(response: Response, name: string, type: string, body: Buffer | string) {
  response
    .status(200)
    .type(type)
    .set("Cache-Control", "no-store")
    .set("Content-Disposition", 'attachment; filename="' + name + '"')
    .send(body);
}

export function registerGuideRoutes(app: Express) {
  const unavailable = (response: Response) =>
    response.status(404).json({ error: "La guía no está incluida en esta instalación." });
  app.get("/api/guide", (_request, response) => {
    response.json({
      contractVersion,
      available: Boolean(guideRoot()),
      downloads: ["guide", "templates", "contract", "capabilities"],
    });
  });
  app.get("/api/guide/document", async (_request, response) => {
    const root = guideRoot();
    if (!root) return unavailable(response);
    attachment(
      response,
      guideFile,
      "text/markdown; charset=utf-8",
      await readFile(join(root, guideFile)),
    );
  });
  app.get("/api/guide/templates", async (_request, response) => {
    const root = guideRoot();
    if (!root) return unavailable(response);
    const archive = tarGzip(await templateFiles(root), "plantillas-private-server");
    attachment(response, templatesArchive, "application/gzip", archive);
  });
  app.get("/api/guide/contract", (_request, response) => {
    attachment(
      response,
      "contrato-x-private-server-v" + contractVersion + ".json",
      "application/json; charset=utf-8",
      JSON.stringify(contractDocument(), null, 2) + "\n",
    );
  });
  app.get("/api/guide/capabilities", async (_request, response) => {
    attachment(
      response,
      "capacidades-private-server.json",
      "application/json; charset=utf-8",
      JSON.stringify(await serverCapabilities(), null, 2) + "\n",
    );
  });
}
