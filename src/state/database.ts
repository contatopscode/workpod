import { chmod, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";

export type PodRecord = {
  id: string;
  config_path: string;
  worktree_path: string;
  git_dir: string;
  git_common_dir: string;
  branch: string | null;
  head: string;
  state: PodState;
  created_at: string;
  updated_at: string;
};

export type PodState =
  | "creating"
  | "starting"
  | "healthy"
  | "degraded"
  | "stopping"
  | "stopped"
  | "failed";
const transitions: Record<PodState, PodState[]> = {
  creating: ["starting", "failed", "stopping"],
  starting: ["healthy", "degraded", "stopping", "failed"],
  healthy: ["degraded", "stopping", "failed"],
  degraded: ["starting", "healthy", "stopping", "failed"],
  stopping: ["stopped", "failed"],
  stopped: ["creating", "starting"],
  failed: ["creating", "starting", "stopping"],
};

export function defaultStatePath(): string {
  const base =
    process.env.XDG_STATE_HOME ||
    join(process.env.HOME || ".", ".local", "state");
  return join(base, "workpod", "state.sqlite3");
}

export async function openState(
  path = defaultStatePath(),
): Promise<Database.Database> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  const currentVersion = Number(db.pragma("user_version", { simple: true }));
  if (currentVersion > 1) {
    db.close();
    throw new Error(
      `Banco Workpod na versão ${currentVersion}; esta versão do CLI suporta até a versão 1.`,
    );
  }
  if (currentVersion === 0)
    db.transaction(() =>
      db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pods (
      id TEXT PRIMARY KEY,
      config_path TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      git_dir TEXT NOT NULL UNIQUE,
      git_common_dir TEXT NOT NULL,
      branch TEXT,
      head TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'creating' CHECK (state IN ('creating','starting','healthy','degraded','stopping','stopped','failed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pod_services (
      pod_id TEXT NOT NULL REFERENCES pods(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'stopped' CHECK (state IN ('creating','starting','healthy','degraded','stopping','stopped','failed')),
      detail TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(pod_id, name)
    );
    CREATE TABLE IF NOT EXISTS pod_resources (
      pod_id TEXT NOT NULL REFERENCES pods(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      resource_key TEXT NOT NULL,
      owner_token TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      PRIMARY KEY(pod_id, kind, resource_key)
    );
    CREATE TABLE IF NOT EXISTS lifecycle_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pod_id TEXT NOT NULL REFERENCES pods(id) ON DELETE CASCADE,
      from_state TEXT,
      to_state TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT OR IGNORE INTO schema_migrations(version, applied_at)
      VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    PRAGMA user_version = 1;
  `),
    ).immediate();
  await chmod(path, 0o600);
  return db;
}

export function transitionPod(
  db: Database.Database,
  podId: string,
  next: PodState,
  reason: string,
): void {
  const update = db.transaction(() => {
    const current = db
      .prepare("SELECT state FROM pods WHERE id=?")
      .get(podId) as { state: PodState } | undefined;
    if (!current) throw new Error(`Pod não encontrado: ${podId}`);
    if (!transitions[current.state].includes(next))
      throw new Error(`Transição inválida: ${current.state} -> ${next}`);
    const now = new Date().toISOString();
    db.prepare("UPDATE pods SET state=?, updated_at=? WHERE id=?").run(
      next,
      now,
      podId,
    );
    db.prepare(
      "INSERT INTO lifecycle_events(pod_id, from_state, to_state, reason, created_at) VALUES (?,?,?,?,?)",
    ).run(podId, current.state, next, reason, now);
  });
  update.immediate();
}

export function transitionPodIfNeeded(
  db: Database.Database,
  podId: string,
  next: PodState,
  reason: string,
): boolean {
  const update = db.transaction(() => {
    const current = db
      .prepare("SELECT state FROM pods WHERE id=?")
      .get(podId) as { state: PodState } | undefined;
    if (!current) throw new Error(`Pod não encontrado: ${podId}`);
    if (current.state === next) return false;
    if (!transitions[current.state].includes(next))
      throw new Error(`Transição inválida: ${current.state} -> ${next}`);
    const now = new Date().toISOString();
    db.prepare("UPDATE pods SET state=?, updated_at=? WHERE id=?").run(
      next,
      now,
      podId,
    );
    db.prepare(
      "INSERT INTO lifecycle_events(pod_id, from_state, to_state, reason, created_at) VALUES (?,?,?,?,?)",
    ).run(podId, current.state, next, reason, now);
    return true;
  });
  return update.immediate();
}

export function getOrCreatePod(
  db: Database.Database,
  input: Omit<PodRecord, "id" | "created_at" | "updated_at" | "state">,
): PodRecord {
  const now = new Date().toISOString();
  const existing = db
    .prepare("SELECT * FROM pods WHERE git_dir = ?")
    .get(input.git_dir) as PodRecord | undefined;
  if (existing) {
    db.prepare(
      "UPDATE pods SET config_path=?, worktree_path=?, git_common_dir=?, branch=?, head=?, updated_at=? WHERE id=?",
    ).run(
      input.config_path,
      input.worktree_path,
      input.git_common_dir,
      input.branch,
      input.head,
      now,
      existing.id,
    );
    return db
      .prepare("SELECT * FROM pods WHERE id=?")
      .get(existing.id) as PodRecord;
  }
  const record: PodRecord = {
    ...input,
    state: "creating",
    id: randomUUID(),
    created_at: now,
    updated_at: now,
  };
  db.prepare(
    "INSERT INTO pods(id, config_path, worktree_path, git_dir, git_common_dir, branch, head, created_at, updated_at) VALUES (@id, @config_path, @worktree_path, @git_dir, @git_common_dir, @branch, @head, @created_at, @updated_at)",
  ).run(record);
  return record;
}

export function listPods(db: Database.Database): PodRecord[] {
  return db
    .prepare("SELECT * FROM pods ORDER BY updated_at DESC")
    .all() as PodRecord[];
}
