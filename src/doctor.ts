import { access, constants, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defaultStatePath } from "./state/database.js";

const execFileAsync = promisify(execFile);
export type DoctorCheck = {
  name: string;
  status: "ok" | "warn" | "fail";
  detail: string;
  next_step: string;
};

export async function runDoctor(cwd = process.cwd()): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const major = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "node",
    status: major >= 24 ? "ok" : "fail",
    detail: `Node.js ${process.versions.node}; requerido >=24`,
    next_step:
      major >= 24
        ? "Nenhuma ação necessária."
        : "Instale Node.js 24 ou superior.",
  });
  try {
    const { stdout } = await execFileAsync("git", ["--version"], {
      encoding: "utf8",
      timeout: 3000,
    });
    checks.push({
      name: "git",
      status: "ok",
      detail: stdout.trim(),
      next_step: "Nenhuma ação necessária.",
    });
  } catch {
    checks.push({
      name: "git",
      status: "fail",
      detail: "Git não encontrado no PATH.",
      next_step: "Instale Git e adicione-o ao PATH.",
    });
  }
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--show-toplevel"],
      { cwd, encoding: "utf8", timeout: 3000 },
    );
    checks.push({
      name: "worktree",
      status: "ok",
      detail: stdout.trim(),
      next_step: "Nenhuma ação necessária.",
    });
  } catch {
    checks.push({
      name: "worktree",
      status: "warn",
      detail: "Diretório atual não está dentro de um repositório Git.",
      next_step: "Entre em um checkout Git para usar comandos por worktree.",
    });
  }
  try {
    const { stdout } = await execFileAsync("psql", ["--version"], {
      encoding: "utf8",
      timeout: 3000,
    });
    const adminUrl = process.env.WORKPOD_POSTGRES_ADMIN_URL;
    if (adminUrl) {
      try {
        await execFileAsync(
          "psql",
          ["-X", "-w", adminUrl, "-v", "ON_ERROR_STOP=1", "-c", "SELECT 1"],
          { encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024 },
        );
        checks.push({
          name: "postgres-client",
          status: "ok",
          detail: `${stdout.trim()}; conexão e consulta somente leitura bem-sucedidas.`,
          next_step: "Nenhuma ação necessária.",
        });
      } catch {
        checks.push({
          name: "postgres-client",
          status: "fail",
          detail: `${stdout.trim()}; conexão PostgreSQL falhou usando WORKPOD_POSTGRES_ADMIN_URL.`,
          next_step:
            "Verifique host, disponibilidade, credenciais e permissões da conta administradora.",
        });
      }
    } else {
      checks.push({
        name: "postgres-client",
        status: "warn",
        detail: `${stdout.trim()}; conexão não verificada porque WORKPOD_POSTGRES_ADMIN_URL não está definida.`,
        next_step:
          "Defina WORKPOD_POSTGRES_ADMIN_URL para habilitar uma verificação read-only.",
      });
    }
  } catch {
    checks.push({
      name: "postgres-client",
      status: "warn",
      detail: "psql não encontrado; necessário para operações PostgreSQL.",
      next_step:
        "Instale um cliente PostgreSQL compatível para usar o provider postgres.",
    });
  }
  try {
    await access(join(cwd, ".env"));
    try {
      await execFileAsync("git", ["check-ignore", "-q", "--", ".env"], {
        cwd,
        encoding: "utf8",
        timeout: 3000,
      });
      checks.push({
        name: "env-gitignore",
        status: "ok",
        detail: "Existe .env e o Git o ignora.",
        next_step: "Nenhuma ação necessária.",
      });
    } catch {
      checks.push({
        name: "env-gitignore",
        status: "fail",
        detail:
          "Existe .env e o Git não confirma que ele está ignorado; valores não foram lidos.",
        next_step:
          "Adicione .env ao .gitignore e verifique se ele já foi versionado.",
      });
    }
  } catch {
    checks.push({
      name: "env-gitignore",
      status: "ok",
      detail: "Nenhum .env na raiz do worktree atual.",
      next_step: "Nenhuma ação necessária.",
    });
  }
  try {
    const info = await statfs(tmpdir());
    const free = info.bavail * info.bsize;
    checks.push({
      name: "disk",
      status: free > 256 * 1024 * 1024 ? "ok" : "warn",
      detail: `${Math.round(free / 1024 / 1024)} MiB disponíveis em ${tmpdir()}`,
      next_step:
        free > 256 * 1024 * 1024
          ? "Nenhuma ação necessária."
          : "Libere espaço antes de iniciar serviços e bancos.",
    });
  } catch {
    checks.push({
      name: "disk",
      status: "warn",
      detail: "Não foi possível consultar espaço em disco.",
      next_step: "Verifique manualmente o espaço disponível.",
    });
  }
  const stateDirectory = dirname(defaultStatePath());
  let writableParent = stateDirectory;
  while (true) {
    try {
      await access(writableParent, constants.W_OK);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") break;
      const parent = dirname(writableParent);
      if (parent === writableParent) break;
      writableParent = parent;
    }
  }
  try {
    await access(writableParent, constants.W_OK);
    checks.push({
      name: "state-directory",
      status: "ok",
      detail: `${stateDirectory} será criado quando o banco for aberto; ancestral gravável: ${writableParent}.`,
      next_step: "Nenhuma ação necessária.",
    });
  } catch {
    checks.push({
      name: "state-directory",
      status: "fail",
      detail: `Sem permissão de escrita para criar ${stateDirectory}.`,
      next_step:
        "Corrija as permissões ou configure XDG_STATE_HOME para um diretório gravável.",
    });
  }
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const assigned =
          address && typeof address !== "string" ? address.port : 0;
        server.close((error) => (error ? reject(error) : resolve(assigned)));
      });
    });
    checks.push({
      name: "port-allocation",
      status: port > 0 ? "ok" : "fail",
      detail:
        port > 0
          ? "Sistema operacional reservou e liberou uma porta TCP local."
          : "Não foi possível reservar uma porta TCP local.",
      next_step:
        port > 0
          ? "Nenhuma ação necessária."
          : "Verifique políticas locais de rede e disponibilidade de sockets.",
    });
  } catch {
    checks.push({
      name: "port-allocation",
      status: "fail",
      detail:
        "Falha ao reservar uma porta TCP em 127.0.0.1; verifique políticas locais de rede.",
      next_step:
        "Verifique políticas locais de rede e disponibilidade de sockets.",
    });
  }
  return checks;
}
