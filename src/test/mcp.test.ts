import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);
const cli = join(process.cwd(), "src", "cli.ts");
const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");

const serverSource = `import { createServer } from "node:http";
const port = Number(process.env.WORKPOD_PORT_HTTP);
createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true, pod: process.env.WORKPOD_POD_ID, port, pid: process.pid }));
}).listen(port, "127.0.0.1", () => {
  console.log(\`[t3-poc] http://localhost:\${port} pod=\${process.env.WORKPOD_POD_ID}\`);
});
`;

const workpodYml = `version: 1
project: mcp-poc
services:
  api:
    provider: process
    command: node server.mjs
    cwd: .
    ports:
      http:
        range: [4510, 4599]
    healthcheck:
      type: port
      port: http
      interval_ms: 200
      timeout_ms: 10000
`;

async function tempDir(t: {
  after(fn: () => Promise<void>): void;
}): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "workpod-mcp-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function createRepo(dir: string, name: string): Promise<string> {
  const repo = await realpath(
    await mkdir(join(dir, name), { recursive: true }).then(() =>
      join(dir, name),
    ),
  );
  await exec("git", ["init", repo]);
  await writeFile(join(repo, "workpod.yml"), workpodYml);
  await writeFile(join(repo, "server.mjs"), serverSource);
  await exec("git", ["add", "."], { cwd: repo });
  await exec(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "init",
    ],
    { cwd: repo },
  );
  return repo;
}

type JsonRpcResponse = {
  id?: number | null;
  result?: unknown;
  error?: { code?: number; message?: string };
};

class McpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly lines: string[] = [];
  private readonly waiters: Array<(line: string) => void> = [];
  private nextId = 1;

  constructor(cwd: string, env: NodeJS.ProcessEnv) {
    this.child = spawn(tsx, [cli, "mcp"], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffered = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      buffered += chunk;
      let index = buffered.indexOf("\n");
      while (index >= 0) {
        const line = buffered.slice(0, index);
        buffered = buffered.slice(index + 1);
        const waiter = this.waiters.shift();
        if (waiter) waiter(line);
        else this.lines.push(line);
        index = buffered.indexOf("\n");
      }
    });
  }

  async request(
    method: string,
    params: unknown = {},
  ): Promise<JsonRpcResponse> {
    const id = this.nextId++;
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
    );
    return JSON.parse(await this.next()) as JsonRpcResponse;
  }

  notify(method: string, params: unknown = {}): void {
    this.child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`,
    );
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<{ text: string; isError: boolean }> {
    const response = await this.request("tools/call", {
      name,
      arguments: args,
    });
    assert.equal(response.error, undefined);
    const result = response.result as {
      content: Array<{ type: string; text: string }>;
      isError?: boolean;
    };
    return {
      text: result.content.map((item) => item.text).join("\n"),
      isError: result.isError === true,
    };
  }

  async close(): Promise<number | null> {
    this.child.stdin.end();
    if (this.child.exitCode !== null) return this.child.exitCode;
    return await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        this.child.kill("SIGKILL");
        resolve(null);
      }, 10_000);
      this.child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }

  private next(): Promise<string> {
    const queued = this.lines.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("timeout aguardando resposta MCP"));
      }, 20_000);
      this.waiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  }
}

async function approve(
  config: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  await exec(tsx, [cli, "trust", "approve", config, "--yes", "--json"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 15_000,
  });
}

function isolatedEnv(dir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    XDG_STATE_HOME: join(dir, "state"),
    XDG_CONFIG_HOME: join(dir, "config"),
  };
}

test("MCP server exposes status/logs/up/down derived from the worktree cwd", async (t) => {
  const dir = await tempDir(t);
  const repo = await createRepo(dir, "repo");
  const env = isolatedEnv(dir);
  const config = join(repo, "workpod.yml");
  await approve(config, repo, env);

  const mcp = new McpClient(repo, env);
  t.after(async () => {
    await mcp.close();
  });

  const initialized = await mcp.request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  });
  const init = initialized.result as {
    protocolVersion: string;
    serverInfo: { name: string };
    capabilities: { tools?: unknown };
  };
  assert.equal(init.protocolVersion, "2025-06-18");
  assert.equal(init.serverInfo.name, "workpod");
  assert.ok(init.capabilities.tools);
  mcp.notify("notifications/initialized");

  const listed = await mcp.request("tools/list");
  const toolNames = (
    listed.result as { tools: Array<{ name: string }> }
  ).tools.map((tool) => tool.name);
  assert.deepEqual(toolNames.sort(), [
    "workpod_down",
    "workpod_logs",
    "workpod_status",
    "workpod_up",
  ]);

  const before = await mcp.callTool("workpod_status");
  assert.equal(before.isError, false);
  const beforeStatus = JSON.parse(before.text) as {
    state: string;
    podId: string | null;
  };
  assert.equal(beforeStatus.state, "unregistered");
  assert.equal(beforeStatus.podId, null);

  const started = await mcp.callTool("workpod_up");
  assert.equal(started.isError, false);
  const upResult = JSON.parse(started.text) as {
    started: string[];
    state: string;
    podId: string;
    ports: Array<{ url: string; port: number; envVar: string }>;
  };
  assert.deepEqual(upResult.started, ["api"]);
  assert.equal(upResult.state, "healthy");
  assert.equal(upResult.ports.length, 1);
  const port = upResult.ports[0]!.port;
  assert.ok(port >= 4510 && port <= 4599);
  assert.equal(upResult.ports[0]!.url, `http://localhost:${port}`);
  assert.equal(upResult.ports[0]!.envVar, "WORKPOD_PORT_HTTP");

  const health = (await (
    await fetch(`http://127.0.0.1:${port}/health`)
  ).json()) as { ok: boolean; pod: string; port: number };
  assert.equal(health.ok, true);
  assert.equal(health.pod, upResult.podId);
  assert.equal(health.port, port);

  const logResult = await mcp.callTool("workpod_logs", { lines: 20 });
  assert.equal(logResult.isError, false);
  assert.match(logResult.text, /\[t3-poc\] http:\/\/localhost:/);

  const unconfirmed = await mcp.callTool("workpod_down", { confirm: false });
  assert.equal(unconfirmed.isError, true);
  assert.match(unconfirmed.text, /confirm=true/);
  const stillUp = JSON.parse((await mcp.callTool("workpod_status")).text) as {
    state: string;
  };
  assert.equal(stillUp.state, "healthy");

  const stopped = await mcp.callTool("workpod_down", { confirm: true });
  assert.equal(stopped.isError, false);
  const stoppedResult = JSON.parse(stopped.text) as { state: string };
  assert.equal(stoppedResult.state, "stopped");

  const unknown = await mcp.request("tools/nao-existe");
  assert.equal(unknown.error?.code, -32601);

  assert.equal(await mcp.close(), 0);
});

test("two worktrees receive distinct pods and ports and each agent sees only its own", async (t) => {
  const dir = await tempDir(t);
  const main = await createRepo(dir, "main");
  const linked = join(dir, "linked");
  await exec("git", ["worktree", "add", "-b", "feat/outra", linked], {
    cwd: main,
  });
  const linkedReal = await realpath(linked);
  const env = isolatedEnv(dir);
  await approve(join(main, "workpod.yml"), main, env);
  await approve(join(linkedReal, "workpod.yml"), linkedReal, env);

  const mainMcp = new McpClient(main, env);
  const linkedMcp = new McpClient(linkedReal, env);
  t.after(async () => {
    await mainMcp.close();
    await linkedMcp.close();
  });

  for (const client of [mainMcp, linkedMcp]) {
    await client.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    client.notify("notifications/initialized");
  }

  const mainUp = JSON.parse((await mainMcp.callTool("workpod_up")).text) as {
    podId: string;
    state: string;
    ports: Array<{ port: number }>;
  };
  const linkedUp = JSON.parse(
    (await linkedMcp.callTool("workpod_up")).text,
  ) as {
    podId: string;
    state: string;
    ports: Array<{ port: number }>;
  };
  assert.equal(mainUp.state, "healthy");
  assert.equal(linkedUp.state, "healthy");
  assert.notEqual(mainUp.podId, linkedUp.podId);
  assert.notEqual(mainUp.ports[0]!.port, linkedUp.ports[0]!.port);

  const mainStatus = JSON.parse(
    (await mainMcp.callTool("workpod_status")).text,
  ) as {
    podId: string;
    worktree: string;
    ports: Array<{ port: number }>;
  };
  const linkedStatus = JSON.parse(
    (await linkedMcp.callTool("workpod_status")).text,
  ) as { podId: string; worktree: string; ports: Array<{ port: number }> };
  assert.equal(mainStatus.podId, mainUp.podId);
  assert.equal(linkedStatus.podId, linkedUp.podId);
  assert.equal(mainStatus.worktree, main);
  assert.equal(linkedStatus.worktree, linkedReal);

  const mainHealth = (await (
    await fetch(`http://127.0.0.1:${mainUp.ports[0]!.port}/health`)
  ).json()) as { pod: string };
  const linkedHealth = (await (
    await fetch(`http://127.0.0.1:${linkedUp.ports[0]!.port}/health`)
  ).json()) as { pod: string };
  assert.equal(mainHealth.pod, mainUp.podId);
  assert.equal(linkedHealth.pod, linkedUp.podId);

  assert.equal(
    (
      JSON.parse(
        (await linkedMcp.callTool("workpod_down", { confirm: true })).text,
      ) as { state: string }
    ).state,
    "stopped",
  );
  const mainAfterLinkedDown = JSON.parse(
    (await mainMcp.callTool("workpod_status")).text,
  ) as { state: string };
  assert.equal(mainAfterLinkedDown.state, "healthy");

  assert.equal(
    (
      JSON.parse(
        (await mainMcp.callTool("workpod_down", { confirm: true })).text,
      ) as { state: string }
    ).state,
    "stopped",
  );
});
