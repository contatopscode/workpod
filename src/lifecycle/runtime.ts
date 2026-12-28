import { spawn, type ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { request } from "node:http";
import { open, mkdir, readFile, stat, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadConfig } from "../config/load.js";
import type { WorkpodConfig } from "../config/schema.js";
import { detectWorktree } from "../git/worktree.js";
import { isTrusted } from "../security/trust.js";
import { redactValues } from "../security/redact.js";
import { allocatePort } from "./ports.js";
import { provisionPostgres } from "./postgres.js";
import { removePostgres } from "./postgres.js";
import {
  getOrCreatePod,
  openState,
  transitionPod,
  transitionPodIfNeeded,
  type PodRecord,
} from "../state/database.js";

type ServiceRun = {
  name: string;
  pid: number;
  command: string;
  cwd: string;
  log: string;
  owner: string;
};
const children = new Map<string, ChildProcess>();
const execFileAsync = promisify(execFile);
const supervisorSource = String.raw`
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const config = JSON.parse(process.env.WORKPOD_SUPERVISOR_CONFIG);
delete process.env.WORKPOD_SUPERVISOR_CONFIG;
const notify = message => { try { if (process.connected) process.send(message); } catch {} };
const redact = input => config.secrets.reduce((value, secret) => secret ? value.split(secret).join('[REDACTED]') : value, input)
  .replace(/(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s/@]+:)[^\s/@]+(@)/gi, '$1[REDACTED]$2')
  .replace(/(\bBearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, '$1[REDACTED]');
const writeLog = chunk => {
  fs.mkdirSync(require('node:path').dirname(config.log), { recursive: true, mode: 0o700 });
  const safe = Buffer.from(redact(chunk.toString('utf8')));
  try {
    if (fs.statSync(config.log).size + safe.length > 1048576) {
      const old = fs.readFileSync(config.log);
      fs.writeFileSync(config.log, old.subarray(Math.max(0, old.length - 524288)), { mode: 0o600 });
    }
  } catch {}
  fs.appendFileSync(config.log, safe, { mode: 0o600 });
  fs.chmodSync(config.log, 0o600);
};
const child = spawn(config.command, { cwd: config.cwd, env: config.env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
let stderr = '';
child.stdout.on('data', writeLog);
child.stderr.on('data', chunk => { stderr += chunk.toString('utf8').slice(0, 16384); writeLog(chunk); });
child.once('spawn', () => notify({ type: 'started' }));
child.once('error', error => { stderr += error.message; notify({ type: 'exit', code: 1, signal: null, stderr }); });
child.once('close', (code, signal) => { notify({ type: 'exit', code, signal, stderr }); process.exitCode = code || (signal ? 1 : 0); });
`;

async function processIdentity(pid: number): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-o", "lstart=", "-p", String(pid)],
      { encoding: "utf8", timeout: 2000 },
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export function topo(config: WorkpodConfig): string[] {
  const result: string[] = [],
    visiting = new Set<string>(),
    done = new Set<string>();
  const visit = (name: string) => {
    if (visiting.has(name))
      throw new Error(`Ciclo de dependências envolvendo '${name}'.`);
    if (done.has(name)) return;
    visiting.add(name);
    const service = config.services[name]!;
    for (const dependency of service.depends_on) visit(dependency);
    visiting.delete(name);
    done.add(name);
    result.push(name);
  };
  Object.keys(config.services).forEach(visit);
  return result;
}

async function podFor(configPath: string): Promise<{
  db: Awaited<ReturnType<typeof openState>>;
  pod: PodRecord;
  config: WorkpodConfig;
  raw: string;
}> {
  const absolute = resolve(configPath),
    loaded = await loadConfig(absolute),
    git = await detectWorktree();
  const db = await openState();
  const pod = getOrCreatePod(db, {
    config_path: absolute,
    worktree_path: git.root,
    git_dir: git.gitDir,
    git_common_dir: git.gitCommonDir,
    branch: git.branch,
    head: git.head,
  });
  return { db, pod, config: loaded.config, raw: loaded.raw };
}

async function appendRotated(
  path: string,
  chunk: Buffer,
  secrets: string[] = [],
): Promise<void> {
  const safeChunk = Buffer.from(redactValues(chunk.toString("utf8"), secrets));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    if ((await stat(path)).size + safeChunk.length > 1_048_576) {
      const old = await readFile(path);
      const handle = await open(path, "w", 0o600);
      await handle.write(old.subarray(Math.max(0, old.length - 524288)));
      await handle.close();
    }
  } catch {
    /* first write */
  }
  const handle = await open(path, "a", 0o600);
  await handle.write(safeChunk);
  await handle.close();
}

function health(
  service: WorkpodConfig["services"][string],
  ports: Record<string, number>,
  cwd: string,
): Promise<boolean> {
  if (service.provider !== "process" || !service.healthcheck)
    return Promise.resolve(true);
  const hc = service.healthcheck;
  if (hc.type === "port")
    return new Promise((resolve) => {
      const socket = connect(ports[hc.port] ?? 0, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("error", () => resolve(false));
    });
  return new Promise((resolve) => {
    const url = new URL(hc.url);
    const req = request(
      url,
      { timeout: Math.min(hc.timeout_ms, 5000) },
      (res) => {
        res.resume();
        resolve((res.statusCode ?? 500) < 400);
      },
    );
    req.once("error", () => resolve(false));
    req.end();
  });
}

export async function up(
  configPath: string,
): Promise<{ pod: PodRecord; services: ServiceRun[] }> {
  const context = await podFor(configPath);
  const { db, pod, config, raw } = context;
  if (!(await isTrusted(resolve(configPath), raw))) {
    db.close();
    throw new Error(
      "Configuração sem trust. Execute `workpod trust approve` antes de iniciar serviços.",
    );
  }
  const runs: ServiceRun[] = [];
  const generatedEnv: Record<string, string> = {};
  try {
    const recorded = db
      .prepare(
        "SELECT resource_key,metadata_json FROM pod_resources WHERE pod_id=? AND kind='process'",
      )
      .all(pod.id) as Array<{ resource_key: string; metadata_json: string }>;
    let recoveredProcess = false;
    const activeProcesses = new Set<string>();
    for (const item of recorded) {
      const metadata = JSON.parse(item.metadata_json) as {
        pid: number;
        started: string;
      };
      if ((await processIdentity(metadata.pid)) === metadata.started) {
        activeProcesses.add(item.resource_key);
        continue;
      }
      recoveredProcess = true;
      db.prepare(
        "DELETE FROM pod_resources WHERE pod_id=? AND kind='process' AND resource_key=?",
      ).run(pod.id, item.resource_key);
      db.prepare(
        "UPDATE pod_services SET state='stopped',detail='processo anterior não encontrado',updated_at=? WHERE pod_id=? AND name=?",
      ).run(new Date().toISOString(), pod.id, item.resource_key);
      const hasPortLeases = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='port_leases'",
        )
        .get();
      if (hasPortLeases)
        db.prepare("DELETE FROM port_leases WHERE pod_id=? AND service=?").run(
          pod.id,
          item.resource_key,
        );
    }
    if (pod.state === "healthy" && !recoveredProcess)
      return { pod, services: [] };
    if (pod.state === "healthy" && recoveredProcess)
      transitionPod(
        db,
        pod.id,
        "failed",
        "processo registrado não está mais ativo; reconciliando",
      );
    const current = db
      .prepare("SELECT state FROM pods WHERE id=?")
      .get(pod.id) as { state: PodRecord["state"] };
    if (current.state !== "starting")
      transitionPod(db, pod.id, "starting", "workpod up solicitado");
    const order = topo(config);
    for (const name of order) {
      const service = config.services[name]!;
      if (service.provider === "postgres") {
        const adminUrl = process.env[service.admin_url_env];
        if (!adminUrl)
          throw new Error(
            `Variável ${service.admin_url_env} não definida para provider postgres (${name}).`,
          );
        const stateDirectory = process.env.XDG_STATE_HOME
          ? join(process.env.XDG_STATE_HOME, "workpod")
          : join(process.env.HOME ?? ".", ".local", "state", "workpod");
        const identity = await provisionPostgres({
          podId: pod.id,
          project: config.project,
          service: name,
          template: service.template_db,
          adminUrl,
          stateDirectory,
        });
        generatedEnv[service.env_var] = identity.url;
        db.prepare(
          "INSERT OR REPLACE INTO pod_services(pod_id,name,state,detail,updated_at) VALUES(?,?,?,?,?)",
        ).run(
          pod.id,
          name,
          "healthy",
          `database=${identity.database}`,
          new Date().toISOString(),
        );
        db.prepare(
          "INSERT OR REPLACE INTO pod_resources(pod_id,kind,resource_key,owner_token,metadata_json,created_at) VALUES(?,?,?,?,?,?)",
        ).run(
          pod.id,
          "postgres",
          name,
          randomUUID(),
          JSON.stringify({
            database: identity.database,
            role: identity.role,
            credentialPath: `${stateDirectory}/postgres-${pod.id}-${name}.json`,
          }),
          new Date().toISOString(),
        );
        continue;
      }
      if (activeProcesses.has(name)) continue;
      const cwd = resolve(dirname(resolve(configPath)), service.cwd ?? ".");
      let allocated: Record<string, number> = {};
      for (const [portName, spec] of Object.entries(
        service.ports as Record<
          string,
          { port?: number; range?: [number, number] }
        >,
      ))
        allocated[portName] = await allocatePort(
          pod.id,
          name,
          portName,
          spec.port ? [spec.port, spec.port] : spec.range!,
        );
      const makeEnv = (): NodeJS.ProcessEnv => ({
        ...process.env,
        ...service.env,
        ...generatedEnv,
        WORKPOD_POD_ID: pod.id,
        ...Object.fromEntries(
          Object.entries(allocated).map(([key, value]) => [
            `WORKPOD_PORT_${key.toUpperCase()}`,
            String(value),
          ]),
        ),
      });
      const log = join(
          dirname(resolve(configPath)),
          ".workpod",
          "logs",
          `${pod.id}-${name}.log`,
        ),
        owner = randomUUID();
      const secretEnv = makeEnv();
      const secretValues = service.secret_env
        .map((key) => secretEnv[key])
        .filter((value): value is string => typeof value === "string");
      let child: ChildProcess | undefined,
        run: ServiceRun | undefined,
        ready = false,
        supervisorExited = false;
      for (let attempt = 0; attempt < 4 && !ready; attempt++) {
        const env = makeEnv();
        let childStderr = "";
        const supervisorEnv = {
          ...process.env,
          WORKPOD_SUPERVISOR_CONFIG: JSON.stringify({
            command: service.command,
            cwd,
            env,
            log,
            secrets: secretValues,
          }),
        };
        child = spawn(process.execPath, ["-e", supervisorSource], {
          cwd,
          env: supervisorEnv,
          detached: process.platform !== "win32",
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
        if (!child.pid) throw new Error(`Falha ao iniciar serviço ${name}.`);
        let resolveStarted!: () => void, rejectStarted!: (error: Error) => void;
        const managerStarted = new Promise<void>((resolve, reject) => {
          resolveStarted = resolve;
          rejectStarted = reject;
        });
        child.on("message", (message: unknown) => {
          if (!message || typeof message !== "object") return;
          const event = message as {
            type?: string;
            stderr?: string;
            code?: number | null;
            signal?: string | null;
          };
          if (event.type === "started") resolveStarted();
          if (event.type === "exit") {
            supervisorExited = true;
            childStderr = event.stderr ?? "";
            rejectStarted(
              new Error(
                `Serviço ${name} encerrou durante a inicialização (code=${event.code ?? "null"}, signal=${event.signal ?? "null"}).`,
              ),
            );
          }
        });
        child.once("error", (error) => {
          supervisorExited = true;
          rejectStarted(error);
        });
        let startTimer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            managerStarted,
            new Promise<never>(
              (_, reject) =>
                (startTimer = setTimeout(
                  () =>
                    reject(
                      new Error(`Supervisor do serviço ${name} não iniciou.`),
                    ),
                  5000,
                )),
            ),
          ]);
        } catch (error) {
          if (child.pid)
            await stopPid(child.pid, await processIdentity(child.pid));
          if (
            !/EADDRINUSE|address already in use/i.test(childStderr) ||
            attempt === 3
          )
            throw error;
          for (const [portName, spec] of Object.entries(
            service.ports as Record<
              string,
              { port?: number; range?: [number, number] }
            >,
          ))
            allocated[portName] = await allocatePort(
              pod.id,
              name,
              portName,
              spec.port ? [spec.port, spec.port] : spec.range!,
            );
          continue;
        } finally {
          if (startTimer) clearTimeout(startTimer);
        }
        const started = await processIdentity(child.pid);
        if (!started)
          throw new Error(
            `Não foi possível identificar o processo ${name} após iniciar.`,
          );
        children.set(`${pod.id}:${name}`, child);
        run = {
          name,
          pid: child.pid,
          command: service.command,
          cwd,
          log,
          owner,
        };
        runs.push(run);
        db.prepare(
          "INSERT OR REPLACE INTO pod_services(pod_id,name,state,detail,updated_at) VALUES(?,?,?,?,?)",
        ).run(pod.id, name, "starting", null, new Date().toISOString());
        db.prepare(
          "INSERT OR REPLACE INTO pod_resources(pod_id,kind,resource_key,owner_token,metadata_json,created_at) VALUES(?,?,?,?,?,?)",
        ).run(
          pod.id,
          "process",
          name,
          owner,
          JSON.stringify({
            pid: child.pid,
            started,
            command: service.command,
            cwd,
            log,
          }),
          new Date().toISOString(),
        );
        if (service.healthcheck) {
          const deadline = Date.now() + service.healthcheck.timeout_ms;
          while (Date.now() < deadline && !supervisorExited) {
            if (await health(service, allocated, cwd)) {
              await new Promise((resolve) => setTimeout(resolve, 100));
              ready = !supervisorExited;
              break;
            }
            await new Promise((resolve) =>
              setTimeout(resolve, service.healthcheck!.interval_ms),
            );
          }
        } else {
          await new Promise((resolve) => setTimeout(resolve, 250));
          ready = !supervisorExited;
        }
        if (ready) break;
        const eaddrinuse = /EADDRINUSE|address already in use/i.test(
          childStderr,
        );
        await stopPid(child.pid, started);
        runs.pop();
        db.prepare(
          "DELETE FROM pod_resources WHERE pod_id=? AND kind='process' AND resource_key=? AND owner_token=?",
        ).run(pod.id, name, owner);
        if (!eaddrinuse || attempt === 3) {
          const reason = service.healthcheck
            ? `Healthcheck expirou para ${name}; consulte workpod logs.`
            : `Serviço ${name} encerrou antes de ficar saudável.`;
          throw new Error(reason);
        }
        for (const [portName, spec] of Object.entries(
          service.ports as Record<
            string,
            { port?: number; range?: [number, number] }
          >,
        ))
          allocated[portName] = await allocatePort(
            pod.id,
            name,
            portName,
            spec.port ? [spec.port, spec.port] : spec.range!,
          );
      }
      if (!ready || !child || !run)
        throw new Error(`Serviço ${name} não ficou saudável após tentativas.`);
      db.prepare(
        "UPDATE pod_services SET state='healthy',updated_at=? WHERE pod_id=? AND name=?",
      ).run(new Date().toISOString(), pod.id, name);
      child.disconnect();
      child.unref();
    }
    const refreshed = db
      .prepare("SELECT state FROM pods WHERE id=?")
      .get(pod.id) as { state: PodRecord["state"] };
    if (refreshed.state !== "healthy")
      transitionPod(
        db,
        pod.id,
        "healthy",
        "todos os serviços passaram healthcheck",
      );
    return {
      pod: db.prepare("SELECT * FROM pods WHERE id=?").get(pod.id) as PodRecord,
      services: runs,
    };
  } catch (error) {
    for (const run of runs.reverse()) {
      const registered = db
        .prepare(
          "SELECT metadata_json FROM pod_resources WHERE pod_id=? AND kind='process' AND resource_key=?",
        )
        .get(pod.id, run.name) as { metadata_json: string } | undefined;
      const expectedStart = registered
        ? (JSON.parse(registered.metadata_json) as { started: string }).started
        : null;
      await stopPid(run.pid, expectedStart);
      db.prepare(
        "DELETE FROM pod_resources WHERE pod_id=? AND kind='process' AND resource_key=?",
      ).run(pod.id, run.name);
      db.prepare(
        "UPDATE pod_services SET state='failed',detail=?,updated_at=? WHERE pod_id=? AND name=?",
      ).run(String(error), new Date().toISOString(), pod.id, run.name);
    }
    const hasPortLeases = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='port_leases'",
      )
      .get();
    if (hasPortLeases)
      db.prepare("DELETE FROM port_leases WHERE pod_id=?").run(pod.id);
    const state = db
      .prepare("SELECT state FROM pods WHERE id=?")
      .get(pod.id) as { state: PodRecord["state"] };
    if (state.state !== "failed")
      transitionPod(
        db,
        pod.id,
        "failed",
        error instanceof Error ? error.message : "falha desconhecida",
      );
    throw error;
  } finally {
    db.close();
  }
}

async function stopPid(
  pid: number,
  expectedStart: string | null,
): Promise<void> {
  if (!expectedStart || (await processIdentity(pid)) !== expectedStart) return;
  try {
    process.kill(process.platform === "win32" ? pid : -pid, "SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 5000;
  while (
    Date.now() < deadline &&
    (await processIdentity(pid)) === expectedStart
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  if ((await processIdentity(pid)) !== expectedStart) return;
  try {
    process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
  } catch {
    /* process exited */
  }
}

export async function down(configPath: string): Promise<PodRecord> {
  const { db, pod } = await podFor(configPath);
  try {
    const resources = db
      .prepare(
        "SELECT resource_key,owner_token,metadata_json FROM pod_resources WHERE pod_id=? AND kind='process'",
      )
      .all(pod.id) as Array<{
      resource_key: string;
      owner_token: string;
      metadata_json: string;
    }>;
    transitionPodIfNeeded(db, pod.id, "stopping", "workpod down solicitado");
    for (const item of resources.reverse()) {
      const metadata = JSON.parse(item.metadata_json) as {
        pid: number;
        started: string;
      };
      const own = db
        .prepare(
          "SELECT owner_token FROM pod_resources WHERE pod_id=? AND kind='process' AND resource_key=?",
        )
        .get(pod.id, item.resource_key) as { owner_token: string } | undefined;
      if (own?.owner_token !== item.owner_token) continue;
      await stopPid(metadata.pid, metadata.started);
      db.prepare(
        "DELETE FROM pod_resources WHERE pod_id=? AND kind='process' AND resource_key=? AND owner_token=?",
      ).run(pod.id, item.resource_key, item.owner_token);
      db.prepare(
        "UPDATE pod_services SET state='stopped',updated_at=? WHERE pod_id=? AND name=?",
      ).run(new Date().toISOString(), pod.id, item.resource_key);
    }
    const hasPortLeases = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='port_leases'",
      )
      .get();
    if (hasPortLeases)
      db.prepare("DELETE FROM port_leases WHERE pod_id=?").run(pod.id);
    transitionPodIfNeeded(db, pod.id, "stopped", "processos encerrados");
    return db.prepare("SELECT * FROM pods WHERE id=?").get(pod.id) as PodRecord;
  } finally {
    db.close();
  }
}

export async function logs(configPath: string, lines = 100): Promise<string> {
  const { db, pod, config } = await podFor(configPath);
  try {
    const parts: string[] = [];
    for (const name of Object.keys(config.services)) {
      const path = join(
        dirname(resolve(configPath)),
        ".workpod",
        "logs",
        `${pod.id}-${name}.log`,
      );
      try {
        const contents = await readFile(path, "utf8");
        parts.push(
          `--- ${name} ---\n${contents.split("\n").slice(-lines).join("\n")}`,
        );
      } catch {
        /* no output yet */
      }
    }
    return parts.join("\n");
  } finally {
    db.close();
  }
}

export async function destroy(
  configPath: string,
): Promise<{ podId: string; removed: string[] }> {
  const { db, pod, config } = await podFor(configPath);
  db.close();
  await down(configPath);
  const state = await openState();
  const removed: string[] = [];
  try {
    const resources = state
      .prepare(
        "SELECT resource_key,metadata_json FROM pod_resources WHERE pod_id=? AND kind='postgres'",
      )
      .all(pod.id) as Array<{ resource_key: string; metadata_json: string }>;
    for (const resource of resources) {
      const svc = config.services[resource.resource_key];
      if (!svc || svc.provider !== "postgres")
        throw new Error(
          `Provider PostgreSQL do recurso ${resource.resource_key} não existe na configuração atual; remoção bloqueada.`,
        );
      const metadata = JSON.parse(resource.metadata_json) as {
        database: string;
        role: string;
        credentialPath: string;
      };
      const identity = JSON.parse(
        await readFile(metadata.credentialPath, "utf8"),
      ) as { database: string; role: string; password: string; url: string };
      if (
        identity.database !== metadata.database ||
        identity.role !== metadata.role
      )
        throw new Error(
          "Identidade da credencial PostgreSQL não corresponde ao registro; remoção bloqueada.",
        );
      const adminUrl = process.env[svc.admin_url_env];
      if (!adminUrl)
        throw new Error(
          `Defina ${svc.admin_url_env} para remover o banco deste pod.`,
        );
      await removePostgres({ adminUrl, identity });
      await unlink(metadata.credentialPath);
      removed.push(`postgres:${resource.resource_key}`);
    }
    state.prepare("DELETE FROM pods WHERE id=?").run(pod.id);
    removed.push(`pod:${pod.id}`);
    return { podId: pod.id, removed };
  } finally {
    state.close();
  }
}

export async function gcDryRun(): Promise<
  Array<{ podId: string; state: string; resources: number; reason: string }>
> {
  const db = await openState();
  try {
    return db
      .prepare(
        "SELECT p.id AS podId,p.state,count(r.resource_key) AS resources,CASE WHEN p.state IN ('stopped','failed') THEN 'estado terminal; revisar recursos registrados antes de remover' ELSE 'pod ativo; nenhuma remoção automática' END AS reason FROM pods p LEFT JOIN pod_resources r ON r.pod_id=p.id GROUP BY p.id ORDER BY p.updated_at",
      )
      .all() as Array<{
      podId: string;
      state: string;
      resources: number;
      reason: string;
    }>;
  } finally {
    db.close();
  }
}
