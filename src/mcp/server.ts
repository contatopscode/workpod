import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { CONFIG_FILENAME, loadConfig } from "../config/load.js";
import type { WorkpodConfig } from "../config/schema.js";
import { detectWorktree, type WorktreeInfo } from "../git/worktree.js";
import { down, logs, up } from "../lifecycle/runtime.js";
import { redactText } from "../security/redact.js";
import { openState, type PodRecord } from "../state/database.js";

const SERVER_NAME = "workpod";
const SERVER_VERSION = "0.1.0";
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const MAX_LOG_LINES = 200;
const MAX_LOG_CHARS = 12_000;

type RequestId = string | number | null;
type ToolContent = { type: "text"; text: string };
type ToolResult = { content: ToolContent[]; isError?: boolean };
type Context = {
  configPath: string;
  worktree: WorktreeInfo;
  config: WorkpodConfig;
};

type PodStatus = {
  podId: string | null;
  state: string;
  configPath: string;
  worktree: string;
  branch: string | null;
  head: string;
  services: Array<{
    name: string;
    state: string;
    detail: string | null;
    updatedAt: string;
  }>;
  ports: Array<{
    service: string;
    name: string;
    port: number;
    url: string;
    envVar: string;
  }>;
  logDirectory: string;
  next?: string;
};

class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

const tools = [
  {
    name: "workpod_status",
    description:
      "Relata o pod Workpod do worktree atual: estado, serviços, portas alocadas e URLs locais. O pod é derivado do diretório de trabalho do servidor (o worktree da thread).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "workpod_logs",
    description:
      "Lê as últimas linhas de log dos serviços do pod atual, com segredos redigidos. Máximo de 200 linhas e 12 mil caracteres.",
    inputSchema: {
      type: "object",
      properties: {
        lines: { type: "integer", minimum: 1, maximum: MAX_LOG_LINES },
        service: { type: "string" },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "workpod_up",
    description:
      "Sobe ou reconcilia os serviços do pod do worktree atual conforme workpod.yml (exige trust). Retorna estado, serviços e portas.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "workpod_down",
    description:
      "Encerra os processos pertencentes ao pod atual. Ação destrutiva: exige confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        confirm: { type: "boolean" },
      },
      required: ["confirm"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
] as const;

function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function textResult(value: unknown): ToolResult {
  return {
    content: [
      {
        type: "text",
        text:
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

function errorResult(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

async function resolveContext(): Promise<Context> {
  const base = process.env.WORKPOD_WORKTREE
    ? resolve(process.env.WORKPOD_WORKTREE)
    : process.cwd();
  const worktree = await detectWorktree(base);
  const configPath = join(worktree.root, CONFIG_FILENAME);
  const { config } = await loadConfig(configPath);
  return { configPath, worktree, config };
}

async function readStatus(context: Context): Promise<PodStatus> {
  const { configPath, worktree } = context;
  const logDirectory = join(dirname(configPath), ".workpod", "logs");
  const db = await openState();
  try {
    const pod = db
      .prepare("SELECT * FROM pods WHERE git_dir=?")
      .get(worktree.gitDir) as PodRecord | undefined;
    if (!pod)
      return {
        podId: null,
        state: "unregistered",
        configPath,
        worktree: worktree.root,
        branch: worktree.branch,
        head: worktree.head,
        services: [],
        ports: [],
        logDirectory,
        next: "Execute a ação Workpod: Up no projeto ou `workpod up` neste worktree.",
      };
    const services = db
      .prepare(
        "SELECT name,state,detail,updated_at FROM pod_services WHERE pod_id=? ORDER BY name",
      )
      .all(pod.id) as Array<{
      name: string;
      state: string;
      detail: string | null;
      updated_at: string;
    }>;
    const hasLeases = db
      .prepare(
        "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='port_leases'",
      )
      .get();
    const leases = hasLeases
      ? (db
          .prepare(
            "SELECT service,name,port FROM port_leases WHERE pod_id=? ORDER BY service,name",
          )
          .all(pod.id) as Array<{
          service: string;
          name: string;
          port: number;
        }>)
      : [];
    return {
      podId: pod.id,
      state: pod.state,
      configPath,
      worktree: pod.worktree_path,
      branch: pod.branch,
      head: pod.head,
      services: services.map((service) => ({
        name: service.name,
        state: service.state,
        detail: service.detail,
        updatedAt: service.updated_at,
      })),
      ports: leases.map((lease) => ({
        service: lease.service,
        name: lease.name,
        port: lease.port,
        url: `http://localhost:${lease.port}`,
        envVar: `WORKPOD_PORT_${lease.name.toUpperCase()}`,
      })),
      logDirectory,
    };
  } finally {
    db.close();
  }
}

async function readLogs(
  context: Context,
  args: Record<string, unknown>,
): Promise<string> {
  const requestedLines =
    typeof args.lines === "number" && Number.isFinite(args.lines)
      ? Math.trunc(args.lines)
      : 80;
  const lines = Math.min(MAX_LOG_LINES, Math.max(1, requestedLines));
  const service =
    typeof args.service === "string" ? args.service.trim() : undefined;
  if (service !== undefined) {
    if (!(service in context.config.services))
      throw new Error(
        `Serviço '${service}' não existe em ${CONFIG_FILENAME}. Serviços: ${Object.keys(context.config.services).join(", ")}.`,
      );
  }
  let output = await logs(context.configPath, lines);
  if (service !== undefined) {
    const marker = `--- ${service} ---`;
    const start = output.indexOf(marker);
    if (start === -1) return `(sem logs para ${service})`;
    const afterMarker = output.slice(start + marker.length).replace(/^\n/, "");
    const next = afterMarker.search(/^--- .+ ---$/m);
    output = next === -1 ? afterMarker : afterMarker.slice(0, next);
  }
  const selected = output.trimEnd().split("\n").slice(-lines).join("\n");
  if (selected.length <= MAX_LOG_CHARS) return selected;
  return `${selected.slice(0, MAX_LOG_CHARS)}\n[truncado em ${MAX_LOG_CHARS} caracteres]`;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    const context = await resolveContext();
    switch (name) {
      case "workpod_status":
        return textResult(await readStatus(context));
      case "workpod_logs":
        return textResult(await readLogs(context, args));
      case "workpod_up": {
        const started = await up(context.configPath);
        return textResult({
          started: started.services.map((service) => service.name),
          ...(await readStatus(context)),
        });
      }
      case "workpod_down": {
        if (args.confirm !== true)
          return errorResult(
            "workpod_down é destrutivo e exige confirm=true. Revise com workpod_status antes de encerrar os processos do pod.",
          );
        const pod = await down(context.configPath);
        return textResult({
          stopped: pod.state,
          ...(await readStatus(context)),
        });
      }
      default:
        return errorResult(`Ferramenta desconhecida: ${name}`);
    }
  } catch (error) {
    return errorResult(
      redactText(error instanceof Error ? error.message : String(error)),
    );
  }
}

async function dispatch(method: string, params: unknown): Promise<unknown> {
  switch (method) {
    case "initialize": {
      const input =
        typeof params === "object" && params !== null
          ? (params as Record<string, unknown>)
          : {};
      return {
        protocolVersion:
          typeof input.protocolVersion === "string"
            ? input.protocolVersion
            : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          "Ferramentas do Workpod para o ambiente local do worktree atual. O pod é derivado do diretório de trabalho do servidor; não há parâmetro para escolher outro worktree.",
      };
    }
    case "notifications/initialized":
    case "notifications/cancelled":
      return undefined;
    case "ping":
      return {};
    case "tools/list":
      return { tools };
    case "tools/call": {
      const input =
        typeof params === "object" && params !== null
          ? (params as Record<string, unknown>)
          : {};
      if (typeof input.name !== "string" || input.name.length === 0)
        throw new RpcError(-32602, "tools/call exige o campo name.");
      const args =
        typeof input.arguments === "object" &&
        input.arguments !== null &&
        !Array.isArray(input.arguments)
          ? (input.arguments as Record<string, unknown>)
          : {};
      return callTool(input.name, args);
    }
    default:
      throw new RpcError(-32601, `Método não suportado: ${method}`);
  }
}

async function handleMessage(raw: string): Promise<void> {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    write({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "JSON inválido" },
    });
    return;
  }
  if (
    typeof message !== "object" ||
    message === null ||
    Array.isArray(message)
  ) {
    write({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Requisição inválida" },
    });
    return;
  }
  const request = message as {
    id?: RequestId;
    method?: unknown;
    params?: unknown;
  };
  const isNotification = request.id === undefined;
  const id = request.id ?? null;
  if (typeof request.method !== "string") {
    if (!isNotification)
      write({
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Requisição inválida" },
      });
    return;
  }
  try {
    const result = await dispatch(request.method, request.params);
    if (!isNotification)
      write(
        result === undefined
          ? { jsonrpc: "2.0", id, result: null }
          : { jsonrpc: "2.0", id, result },
      );
  } catch (error) {
    if (isNotification) return;
    const code = error instanceof RpcError ? error.code : -32603;
    write({
      jsonrpc: "2.0",
      id,
      error: {
        code,
        message: redactText(
          error instanceof Error ? error.message : String(error),
        ),
      },
    });
  }
}

export async function startMcpServer(): Promise<void> {
  const input = createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  let queue = Promise.resolve();
  input.on("line", (line) => {
    queue = queue.then(async () => {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      await handleMessage(trimmed);
    });
  });
  await new Promise<void>((resolveDone) =>
    input.once("close", () => resolveDone()),
  );
  await queue;
}
