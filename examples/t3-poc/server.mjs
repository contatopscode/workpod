import { createServer } from "node:http";

const port = Number(process.env.WORKPOD_PORT_HTTP ?? 4310);
const host = "127.0.0.1";
const podId = process.env.WORKPOD_POD_ID ?? "sem-pod";
const greeting = process.env.GREETING ?? "ola";

function page() {
  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Workpod + T3 PoC</title></head>
<body>
  <h1>Workpod + T3 PoC</h1>
  <p>${greeting}</p>
  <ul>
    <li>Pod: <code>${podId}</code></li>
    <li>Porta: <code>${port}</code></li>
    <li>PID: <code>${process.pid}</code></li>
  </ul>
</body>
</html>`;
}

createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, pod: podId, port, pid: process.pid }));
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(page());
}).listen(port, host, () => {
  console.log(
    `[t3-poc] http://localhost:${port} pod=${podId} pid=${process.pid}`,
  );
});
