#!/usr/bin/env node
import { Command } from "commander";
import { resolve, dirname } from "node:path";
import { loadConfig, CONFIG_FILENAME } from "./config/load.js";
import { detectWorktree } from "./git/worktree.js";
import {
  isTrusted,
  listTrust,
  revokeTrust,
  trustConfig,
} from "./security/trust.js";
import { redactText } from "./security/redact.js";
import { getOrCreatePod, openState, listPods } from "./state/database.js";
import { runDoctor } from "./doctor.js";
import { redactEnvironment } from "./security/redact.js";
import { destroy, down, gcDryRun, logs, up } from "./lifecycle/runtime.js";
import { startMcpServer } from "./mcp/server.js";

const program = new Command();
program
  .name("workpod")
  .description("Ambientes de desenvolvimento isolados por worktree")
  .version("0.1.0");

function output(value: unknown, json: boolean): void {
  process.stdout.write(
    json ? `${JSON.stringify(value, null, 2)}\n` : `${String(value)}\n`,
  );
}

class CommandError extends Error {}

function fail(message: unknown): never {
  if (!(message instanceof CommandError))
    process.stderr.write(
      `${redactText(message instanceof Error ? message.message : String(message))}\n`,
    );
  process.exitCode = 1;
  throw new CommandError("workpod command failed");
}

program
  .command("doctor")
  .description("Verifica os pré-requisitos locais")
  .option("--json", "Imprime JSON em stdout")
  .action(async ({ json }: { json?: boolean }) => {
    const checks = await runDoctor();
    output(
      json
        ? { checks, ok: checks.every((item) => item.status !== "fail") }
        : checks
            .map(
              (item) =>
                `${item.status.toUpperCase().padEnd(4)} ${item.name}: ${item.detail}\n     Próximo passo: ${item.next_step}`,
            )
            .join("\n"),
      Boolean(json),
    );
    if (checks.some((item) => item.status === "fail")) process.exitCode = 1;
  });

const config = program.command("config").description("Validar configuração");
config
  .command("validate [path]")
  .description("Valida workpod.yml")
  .option("--json", "Imprime JSON em stdout")
  .action(async (path = CONFIG_FILENAME, options: { json?: boolean }) => {
    const absolute = resolve(path);
    try {
      const { config: parsed } = await loadConfig(absolute);
      output(
        options.json
          ? {
              valid: true,
              path: absolute,
              project: parsed.project,
              version: parsed.version,
              services: Object.keys(parsed.services),
            }
          : `Configuração válida: ${absolute}`,
        Boolean(options.json),
      );
    } catch (error) {
      fail(error);
    }
  });

const worktree = program
  .command("worktree")
  .description("Informações do worktree Git");
worktree
  .command("info")
  .option("--json", "Imprime JSON em stdout")
  .action(async ({ json }: { json?: boolean }) => {
    try {
      const info = await detectWorktree();
      output(
        json
          ? info
          : `Root: ${info.root}\nGit dir: ${info.gitDir}\nCommon dir: ${info.gitCommonDir}\nBranch: ${info.branch ?? "(detached)"}\nHEAD: ${info.head}`,
        Boolean(json),
      );
    } catch (error) {
      fail(error);
    }
  });
worktree
  .command("identify [path]")
  .description("Registra ou atualiza a identidade local deste worktree")
  .option("--json", "Imprime JSON em stdout")
  .action(async (path = CONFIG_FILENAME, { json }: { json?: boolean }) => {
    let db: Awaited<ReturnType<typeof openState>> | undefined;
    try {
      const absolute = resolve(path);
      await loadConfig(absolute);
      const info = await detectWorktree();
      db = await openState();
      const pod = getOrCreatePod(db, {
        config_path: absolute,
        worktree_path: info.root,
        git_dir: info.gitDir,
        git_common_dir: info.gitCommonDir,
        branch: info.branch,
        head: info.head,
      });
      output(
        json
          ? pod
          : `Pod ${pod.id}\nWorktree: ${pod.worktree_path}\nBranch: ${pod.branch ?? "(detached)"}\nEstado: ${pod.state}`,
        Boolean(json),
      );
    } catch (error) {
      fail(error);
    } finally {
      db?.close();
    }
  });

const trust = program
  .command("trust")
  .description("Gerenciar confiança da configuração");
trust
  .command("status [path]")
  .option("--json", "Imprime JSON em stdout")
  .action(async (path = CONFIG_FILENAME, { json }: { json?: boolean }) => {
    try {
      const absolute = resolve(path);
      const { raw } = await loadConfig(absolute);
      const trusted = await isTrusted(absolute, raw);
      output(
        json
          ? { path: absolute, trusted }
          : `${trusted ? "Confiável" : "Não confiável"}: ${absolute}`,
        Boolean(json),
      );
      if (!trusted) process.exitCode = 1;
    } catch (error) {
      fail(error);
    }
  });
trust
  .command("approve [path]")
  .description("Aprova a configuração atual após confirmação explícita")
  .option("--yes", "Confirma sem prompt")
  .option("--json", "Imprime JSON em stdout")
  .action(
    async (
      path = CONFIG_FILENAME,
      options: { yes?: boolean; json?: boolean },
    ) => {
      try {
        if (!options.yes) {
          if (!process.stdin.isTTY)
            fail("Trust requer terminal interativo ou a opção --yes.");
          const absolute = resolve(path);
          const { config: parsed } = await loadConfig(absolute);
          process.stderr.write(`Configuração: ${absolute}\n`);
          for (const [name, service] of Object.entries(parsed.services)) {
            if (service.provider !== "process") continue;
            const cwd = resolve(dirname(absolute), service.cwd ?? ".");
            process.stderr.write(
              `Serviço ${name}\n  cwd: ${cwd}\n  comando: ${redactText(service.command)}\n`,
            );
          }
          const { createInterface } = await import("node:readline/promises");
          const input = createInterface({
            input: process.stdin,
            output: process.stderr,
          });
          const answer = await input.question(
            "Aprovar esta configuração para execução futura? [y/N] ",
          );
          input.close();
          if (!/^y(es)?$/i.test(answer.trim())) fail("Trust não concedido.");
        }
        const absolute = resolve(path);
        const { raw } = await loadConfig(absolute);
        await trustConfig(absolute, raw);
        output(
          options.json
            ? { path: absolute, trusted: true }
            : `Trust concedido: ${absolute}`,
          Boolean(options.json),
        );
      } catch (error) {
        fail(error);
      }
    },
  );
trust
  .command("revoke [path]")
  .option("--json", "Imprime JSON em stdout")
  .action(async (path = CONFIG_FILENAME, { json }: { json?: boolean }) => {
    try {
      const absolute = resolve(path);
      const revoked = await revokeTrust(absolute);
      output(
        json
          ? { path: absolute, revoked }
          : `${revoked ? "Trust revogado" : "Nenhum trust encontrado"}: ${absolute}`,
        Boolean(json),
      );
    } catch (error) {
      fail(error);
    }
  });
trust
  .command("list")
  .option("--json", "Imprime JSON em stdout")
  .action(async ({ json }: { json?: boolean }) => {
    const entries = await listTrust();
    output(
      json
        ? entries
        : entries.length
          ? entries
              .map((entry) => `${entry.config_path} (${entry.trusted_at})`)
              .join("\n")
          : "Nenhuma configuração confiável.",
      Boolean(json),
    );
  });

program
  .command("status")
  .description("Lista pods registrados localmente")
  .option("--json", "Imprime JSON em stdout")
  .action(async ({ json }: { json?: boolean }) => {
    const db = await openState();
    try {
      const pods = listPods(db);
      output(
        json
          ? pods
          : pods.length
            ? pods
                .map(
                  (pod) =>
                    `${pod.id} ${pod.state} ${pod.worktree_path} [${pod.branch ?? "detached"}]`,
                )
                .join("\n")
            : "Nenhum pod registrado. Use `workpod worktree identify` para registrar este worktree.",
        Boolean(json),
      );
    } finally {
      db.close();
    }
  });

program
  .command("up [path]")
  .description("Inicia os serviços do worktree após validar trust")
  .option("--json")
  .action(async (path = CONFIG_FILENAME, { json }: { json?: boolean }) => {
    try {
      const result = await up(path);
      output(
        json
          ? result
          : `Pod ${result.pod.id}: ${result.pod.state}\n${result.services.map((service) => `${service.name} pid=${service.pid} logs=${service.log}`).join("\n")}`,
        Boolean(json),
      );
    } catch (error) {
      fail(error);
    }
  });
program
  .command("down [path]")
  .description("Encerra processos pertencentes ao pod atual")
  .option("--json")
  .action(async (path = CONFIG_FILENAME, { json }: { json?: boolean }) => {
    try {
      const pod = await down(path);
      output(json ? pod : `Pod ${pod.id}: ${pod.state}`, Boolean(json));
    } catch (error) {
      fail(error);
    }
  });
program
  .command("logs [path]")
  .description("Exibe logs locais dos serviços")
  .option("-n, --lines <count>", "Número de linhas", "100")
  .action(async (path = CONFIG_FILENAME, { lines }: { lines: string }) => {
    try {
      process.stdout.write(
        `${await logs(path, Math.max(1, Number(lines) || 100))}\n`,
      );
    } catch (error) {
      fail(error);
    }
  });
program
  .command("ls")
  .description("Alias de status")
  .option("--json")
  .action(async ({ json }: { json?: boolean }) => {
    const db = await openState();
    try {
      const pods = listPods(db);
      output(
        json
          ? pods
          : pods.length
            ? pods
                .map(
                  (pod) =>
                    `${pod.id} ${pod.state} ${pod.worktree_path} [${pod.branch ?? "detached"}]`,
                )
                .join("\n")
            : "Nenhum pod registrado.",
        Boolean(json),
      );
    } finally {
      db.close();
    }
  });
program
  .command("destroy [path]")
  .description("Remove pod e recursos registrados; requer confirmação")
  .option("--yes", "Confirma a remoção")
  .option("--json")
  .action(
    async (
      path = CONFIG_FILENAME,
      { yes, json }: { yes?: boolean; json?: boolean },
    ) => {
      if (!yes)
        fail(
          "destroy é destrutivo; revise os recursos e execute novamente com --yes.",
        );
      try {
        const result = await destroy(path);
        output(
          json
            ? result
            : `Pod ${result.podId} removido: ${result.removed.join(", ")}`,
          Boolean(json),
        );
      } catch (error) {
        fail(error);
      }
    },
  );
program
  .command("gc")
  .description("Lista recursos que precisam de reconciliação")
  .option("--dry-run", "Somente lista recursos")
  .option("--json")
  .action(
    async ({ dryRun: dryRun, json }: { dryRun?: boolean; json?: boolean }) => {
      if (!dryRun)
        fail("GC efetivo está bloqueado nesta versão; use --dry-run.");
      output(await gcDryRun(), Boolean(json));
    },
  );

program
  .command("mcp")
  .description(
    "Inicia servidor MCP (stdio) com ferramentas do pod do worktree atual",
  )
  .action(async () => {
    await startMcpServer();
  });

program.showHelpAfterError();
program.parseAsync(process.argv).catch((error: unknown) => {
  if (!(error instanceof CommandError))
    process.stderr.write(
      `${redactText(error instanceof Error ? error.message : String(error))}\n`,
    );
  process.exitCode = 1;
});
