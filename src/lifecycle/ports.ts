import { createServer } from "node:net";
import { openState } from "../state/database.js";

export async function allocatePort(
  podId: string,
  service: string,
  name: string,
  range: [number, number],
): Promise<number> {
  const db = await openState();
  try {
    db.exec(
      `CREATE TABLE IF NOT EXISTS port_leases (port INTEGER PRIMARY KEY, pod_id TEXT NOT NULL, service TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(pod_id, service, name))`,
    );
    const existing = db
      .prepare(
        "SELECT port FROM port_leases WHERE pod_id=? AND service=? AND name=?",
      )
      .get(podId, service, name) as { port: number } | undefined;
    if (existing && (await isFree(existing.port))) return existing.port;
    if (existing)
      db.prepare(
        "DELETE FROM port_leases WHERE pod_id=? AND service=? AND name=?",
      ).run(podId, service, name);
    const [start, end] = range;
    if (start < 1 || end > 65535 || start > end)
      throw new Error("Faixa de portas inválida.");
    for (let port = start; port <= end; port++) {
      if (!(await isFree(port))) continue;
      try {
        db.transaction(() =>
          db
            .prepare(
              "INSERT INTO port_leases(port,pod_id,service,name,created_at) VALUES(?,?,?,?,?)",
            )
            .run(port, podId, service, name, new Date().toISOString()),
        ).immediate();
        return port;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.includes("UNIQUE constraint failed")
        )
          throw error;
      }
    }
    throw new Error(`Nenhuma porta disponível na faixa ${start}-${end}.`);
  } finally {
    db.close();
  }
}

function isFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}
