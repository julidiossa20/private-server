import { createServer } from "node:http";

if (!process.env.SESSION_SECRET || !process.env.PUBLIC_ORIGIN) {
  console.error("Faltan SESSION_SECRET o PUBLIC_ORIGIN.");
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
