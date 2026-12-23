import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { openDatabase } from "./database.js";

process.umask(0o077);
const state = process.env.PRIVATE_SERVER_STATE;
const origin = process.env.PRIVATE_SERVER_ORIGIN;
if (!state || !origin) throw new Error("Configura el directorio de estado y el origen del panel.");
const parsedOrigin = new URL(origin);
if (
  parsedOrigin.origin !== origin ||
  (parsedOrigin.protocol !== "https:" &&
    !(parsedOrigin.protocol === "http:" && parsedOrigin.hostname === "localhost"))
) {
  throw new Error("El origen del panel debe usar HTTPS.");
}
try {
  const database = openDatabase(state);
  let vaultKey: Buffer | undefined;
  if (process.env.CREDENTIALS_DIRECTORY) {
    try {
      const value = readFileSync(join(process.env.CREDENTIALS_DIRECTORY, "vault.key"));
      if (value.length === 32) vaultKey = value;
    } catch {
      console.error("Credencial de variables no disponible.");
    }
  }
  const server = createApp(database, origin, vaultKey).listen(7400, "127.0.0.1");
  process.on("SIGTERM", () => server.close(() => database.close()));
} catch {
  // A read-only diagnosis is available while existing state is recovered.
  const { createServer } = await import("node:http");
  createServer((_request, response) => {
    response.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(
      JSON.stringify({
        error: "Estado administrativo no disponible. Revisa el almacenamiento y la base mediante SSH.",
      }),
    );
  }).listen(7400, "127.0.0.1");
  console.error("Modo de diagnóstico: base administrativa no disponible.");
}
