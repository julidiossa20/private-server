import { createServer } from "node:http";

// Sustituye este servidor por tu aplicación y usa DATABASE_URL con tu cliente PostgreSQL.
if (!process.env.DATABASE_URL) {
  console.error("Falta DATABASE_URL.");
  process.exit(1);
}

createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "ok" }));
    return;
  }
  response.writeHead(404).end();
}).listen(3000);
