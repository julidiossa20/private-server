import { statSync } from "node:fs";
import { hashPassword, usernameSchema } from "./auth.js";
import { openDatabase, record } from "./database.js";

process.umask(0o077);
const state = process.env.PRIVATE_SERVER_STATE;
const username = usernameSchema.parse(process.argv[2]);
if (!state || !statSync(state).isDirectory())
  throw new Error("Indica el directorio de estado preparado.");

let input = "";
for await (const chunk of process.stdin.setEncoding("utf8")) {
  input += chunk;
  if (input.length > 258) throw new Error("Contraseña demasiado larga.");
}
const password = input.replace(/\r?\n$/, "");
if (password.length < 14 || password.length > 256)
  throw new Error("La contraseña debe tener entre 14 y 256 caracteres.");
const digest = await hashPassword(password);
const database = openDatabase(state, true);
try {
  if (database.prepare("SELECT username FROM users LIMIT 1").get()) {
    throw new Error("Ya existe una cuenta administrativa.");
  }
  database.prepare("INSERT INTO users VALUES (?, ?)").run(username, digest);
  record(database, "Cuenta administrativa inicializada", username);
} finally {
  database.close();
}
