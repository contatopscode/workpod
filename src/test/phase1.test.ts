import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadConfig } from "../config/load.js";
import { detectWorktree } from "../git/worktree.js";
import { runDoctor } from "../doctor.js";
import { redactEnvironment, redactText } from "../security/redact.js";
import { isTrusted, revokeTrust, trustConfig } from "../security/trust.js";
import { getOrCreatePod, openState, transitionPod } from "../state/database.js";
import { up, down, logs } from "../lifecycle/runtime.js";
import { provisionPostgres, removePostgres } from "../lifecycle/postgres.js";
import { allocatePort } from "../lifecycle/ports.js";
import { topo } from "../lifecycle/runtime.js";

const exec = promisify(execFile);
const validConfig = `version: 1\nproject: sample\nservices:\n  api:\n    provider: process\n    command: npm run dev\n    cwd: .\n    env:\n      APP_MODE: dev\n    secret_env: []\n`;

async function tempDir(t: {
  after(fn: () => Promise<void>): void;
}): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "workpod-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("config validates v1 and rejects unknown fields and dangling dependencies", async (t) => {
  const dir = await tempDir(t);
  const file = join(dir, "workpod.yml");
  await writeFile(file, validConfig);
  assert.equal((await loadConfig(file)).config.project, "sample");
  await writeFile(
    file,
    validConfig.replace(
      "    secret_env: []",
      "    secret_env: []\n  web:\n    provider: process\n    command: npm run dev\n    cwd: ./web\n    depends_on: [api]\n    ports:\n      http: { range: [4200, 4299] }",
    ),
  );
  assert.deepEqual(Object.keys((await loadConfig(file)).config.services), [
    "api",
    "web",
  ]);
  await writeFile(file, `${validConfig}unknown: true\n`);
  await assert.rejects(loadConfig(file), /unknown/);
  await writeFile(
    file,
    validConfig.replace(
      "command: npm run dev",
      "command: npm run dev\n    depends_on: [missing]",
    ),
  );
  await assert.rejects(loadConfig(file), /missing/);
});

test("service dependency cycles are rejected before any process starts", async (t) => {
  const dir = await tempDir(t),
    path = join(dir, "workpod.yml");
  await writeFile(
    path,
    "version: 1\nproject: cycle\nservices:\n  a:\n    provider: process\n    command: echo a\n    depends_on: [b]\n  b:\n    provider: process\n    command: echo b\n    depends_on: [a]\n",
  );
  const { config } = await loadConfig(path);
  assert.throws(() => topo(config), /Ciclo de dependências/);
});

test("detects paths with spaces, nested cwd, linked worktrees and detached HEAD", async (t) => {
  const dir = await tempDir(t);
  const main = join(dir, "main repo");
  const linked = join(dir, "linked worktree");
  await mkdir(main);
  await exec("git", ["init", "-b", "feature/café"], { cwd: main });
  await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-m",
      "initial",
    ],
    { cwd: main },
  );
  await exec("git", ["worktree", "add", "-b", "feature/linked-é", linked], {
    cwd: main,
  });
  const nested = join(linked, "nested dir");
  await mkdir(nested);
  const found = await detectWorktree(nested);
  assert.equal(found.root, await realpath(linked));
  assert.equal(found.branch, "feature/linked-é");
  assert.notEqual(found.gitDir, found.gitCommonDir);
  await exec("git", ["checkout", "--detach"], { cwd: linked });
  assert.equal((await detectWorktree(linked)).detached, true);
});

test("doctor warns about a .env not ignored by Git without reading its contents", async (t) => {
  const dir = await tempDir(t);
  await exec("git", ["init", dir]);
  await writeFile(join(dir, ".env"), "PASSWORD=do-not-print\n");
  const checks = await runDoctor(dir);
  const envCheck = checks.find((check) => check.name === "env-gitignore");
  assert.equal(envCheck?.status, "fail");
  assert.doesNotMatch(JSON.stringify(envCheck), /do-not-print/);
  await writeFile(join(dir, ".gitignore"), ".env\n");
  assert.equal(
    (await runDoctor(dir)).find((check) => check.name === "env-gitignore")
      ?.status,
    "ok",
  );
});

test("trust is bound to content and supports revoke with restricted file mode", async (t) => {
  const dir = await tempDir(t);
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => {
    delete process.env.XDG_CONFIG_HOME;
  });
  await trustConfig("/repo/workpod.yml", "first");
  assert.equal(await isTrusted("/repo/workpod.yml", "first"), true);
  assert.equal(await isTrusted("/repo/workpod.yml", "changed"), false);
  const mode = (await stat(join(dir, "workpod", "trust.json"))).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(await revokeTrust("/repo/workpod.yml"), true);
  assert.equal(await isTrusted("/repo/workpod.yml", "first"), false);
});

test("redacts database URLs, bearer tokens, named and explicitly marked env values", () => {
  const message = redactText(
    "postgres://user:plain-secret@localhost/db Bearer abc.def token=xyz",
  );
  assert.doesNotMatch(message, /plain-secret|abc\.def|xyz/);
  assert.deepEqual(
    redactEnvironment({ APP_MODE: "dev", PASSWORD: "p", CUSTOM: "s" }, [
      "CUSTOM",
    ]),
    { APP_MODE: "dev", PASSWORD: "[REDACTED]", CUSTOM: "[REDACTED]" },
  );
});

test("SQLite persists stable identity and accepts/rejects lifecycle transitions atomically", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "state.sqlite3");
  const db = await openState(path);
  const data = {
    config_path: "/repo/workpod.yml",
    worktree_path: "/repo",
    git_dir: "/repo/.git",
    git_common_dir: "/repo/.git",
    branch: "main",
    head: "abc",
  };
  const pod = getOrCreatePod(db, data);
  assert.equal(getOrCreatePod(db, { ...data, branch: "feature/x" }).id, pod.id);
  transitionPod(db, pod.id, "starting", "requested");
  transitionPod(db, pod.id, "healthy", "ready");
  assert.throws(
    () => transitionPod(db, pod.id, "creating", "invalid"),
    /Transição inválida/,
  );
  db.close();
  const reopened = await openState(path);
  assert.equal(
    (
      reopened.prepare("SELECT state FROM pods WHERE id=?").get(pod.id) as {
        state: string;
      }
    ).state,
    "healthy",
  );
  assert.equal(
    (
      reopened
        .prepare("SELECT count(*) AS count FROM lifecycle_events")
        .get() as { count: number }
    ).count,
    2,
  );
  reopened.close();
});

test("state database rejects a future schema version explicitly", async (t) => {
  const dir = await tempDir(t);
  const path = join(dir, "future.sqlite3");
  const db = await openState(path);
  db.pragma("user_version = 99");
  db.close();
  await assert.rejects(openState(path), /suporta até a versão 1/);
});

test("invalid trust JSON fails closed instead of resetting silently", async (t) => {
  const dir = await tempDir(t);
  process.env.XDG_CONFIG_HOME = dir;
  t.after(() => {
    delete process.env.XDG_CONFIG_HOME;
  });
  await mkdir(join(dir, "workpod"));
  await writeFile(join(dir, "workpod", "trust.json"), "{broken");
  await assert.rejects(
    isTrusted("/repo/workpod.yml", "raw"),
    /Arquivo de trust inválido/,
  );
});

test("lifecycle up waits for TCP health, captures logs and down stops the owned process", async (t) => {
  const dir = await tempDir(t);
  const repo = join(dir, "repo");
  await mkdir(repo);
  await exec("git", ["init", repo]);
  await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "--allow-empty",
      "-m",
      "init",
    ],
    { cwd: repo },
  );
  const originalCwd = process.cwd();
  process.chdir(repo);
  const previousState = process.env.XDG_STATE_HOME,
    previousConfig = process.env.XDG_CONFIG_HOME;
  process.env.XDG_STATE_HOME = join(dir, "state");
  process.env.XDG_CONFIG_HOME = join(dir, "config");
  t.after(() => {
    process.chdir(originalCwd);
    if (previousState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previousState;
    if (previousConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousConfig;
  });
  const configPath = join(repo, "workpod.yml");
  await writeFile(
    configPath,
    `version: 1\nproject: test\nservices:\n  web:\n    provider: process\n    command: node -e "const s=require('net').createServer();s.listen(Number(process.env.WORKPOD_PORT_HTTP),'127.0.0.1',()=>console.log('ready-marker '+process.env.APP_SECRET));setInterval(()=>{},1000)"\n    env: { APP_SECRET: private-value }\n    secret_env: [APP_SECRET]\n    ports:\n      http: { range: [43000, 43100] }\n    healthcheck: { type: port, port: http, interval_ms: 50, timeout_ms: 3000 }\n`,
  );
  await trustConfig(configPath, await readFile(configPath, "utf8"));
  const started = await up(configPath);
  assert.equal(started.pod.state, "healthy");
  assert.equal(started.services.length, 1);
  let output = "";
  for (let i = 0; i < 30 && !output.includes("ready-marker"); i++) {
    await new Promise((r) => setTimeout(r, 50));
    output = await logs(configPath);
  }
  assert.match(output, /ready-marker/);
  assert.doesNotMatch(output, /private-value/);
  const stopped = await down(configPath);
  assert.equal(stopped.state, "stopped");
});

test("Postgres provider provisions isolated role/database and saves app URL with 0600 mode", async (t) => {
  const dir = await tempDir(t),
    bin = join(dir, "bin");
  await mkdir(bin);
  const fake = join(bin, "psql");
  await writeFile(
    fake,
    `#!/bin/sh\nsql=$(cat)\nprintf 'ARGS %s\\nSQL %s\\n' "$*" "$sql" >> '${join(dir, "calls.log")}'\n`,
  );
  await (await import("node:fs/promises")).chmod(fake, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath ?? ""}`;
  t.after(() => {
    if (oldPath === undefined) delete process.env.PATH;
    else process.env.PATH = oldPath;
  });
  const result = await provisionPostgres({
    podId: "12345678-1234-4234-9234-123456789abc",
    project: "demo",
    service: "db",
    template: "template_db",
    adminUrl: "postgres://admin:secret@127.0.0.1:5432/postgres?sslmode=disable",
    stateDirectory: join(dir, "state"),
  });
  assert.match(result.url, /^postgres:\/\//);
  assert.notEqual(result.role, "admin");
  const credentialFile = join(
    dir,
    "state",
    `postgres-12345678-1234-4234-9234-123456789abc-db.json`,
  );
  assert.equal((await stat(credentialFile)).mode & 0o777, 0o600);
  const calls = await readFile(join(dir, "calls.log"), "utf8");
  assert.match(calls, /CREATE ROLE/);
  assert.match(calls, /CREATE DATABASE/);
  assert.doesNotMatch(calls, /secret/);
});

test(
  "Postgres provider creates a real isolated database from template when CI provides PostgreSQL",
  { skip: !process.env.WORKPOD_TEST_POSTGRES_URL },
  async (t) => {
    const dir = await tempDir(t),
      podId = "a1234567-1234-4234-9234-123456789abc";
    const identity = await provisionPostgres({
      podId,
      project: "test",
      service: "integration",
      template: "workpod_template",
      adminUrl: process.env.WORKPOD_TEST_POSTGRES_URL!,
      stateDirectory: dir,
    });
    try {
      assert.match(identity.database, /^wp_a1234567/);
      assert.equal(new URL(identity.url).username, identity.role);
      await removePostgres({
        adminUrl: process.env.WORKPOD_TEST_POSTGRES_URL!,
        identity,
      });
    } finally {
      await rm(join(dir, `postgres-${podId}-integration.json`), {
        force: true,
      });
    }
  },
);

test("global port leases serialize concurrent pods across repositories", async (t) => {
  const dir = await tempDir(t),
    previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
  });
  const leases = await Promise.all(
    Array.from({ length: 5 }, (_, index) =>
      allocatePort(`pod-${index}`, "web", "http", [45000, 45100]),
    ),
  );
  assert.equal(new Set(leases).size, 5);
});

test("port allocator skips an externally occupied port and reports exhausted ranges", async (t) => {
  const dir = await tempDir(t),
    previous = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = previous;
  });
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const held = address.port;
  try {
    await assert.rejects(
      allocatePort("occupied", "web", "http", [held, held]),
      /Nenhuma porta disponível/,
    );
    const selected = await allocatePort("another", "web", "http", [
      held,
      held + 2,
    ]);
    assert.notEqual(selected, held);
    assert.equal(
      await allocatePort("another", "web", "http", [held, held + 2]),
      selected,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
