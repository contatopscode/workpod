import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { dirname } from "node:path";

type PgIdentity = {
  database: string;
  role: string;
  password: string;
  url: string;
};
const quoteIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;
const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

function connection(urlText: string) {
  const url = new URL(urlText);
  if (!/^postgres(?:ql)?:$/.test(url.protocol))
    throw new Error("URL administrativa precisa usar PostgreSQL.");
  return {
    host: url.hostname || "127.0.0.1",
    port: url.port || "5432",
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1) || "postgres"),
    sslmode: url.searchParams.get("sslmode") ?? undefined,
  };
}

async function psql(
  admin: ReturnType<typeof connection>,
  database: string,
  sql: string,
): Promise<string> {
  const env = {
    ...process.env,
    PGPASSWORD: admin.password,
    PGSSLMODE: admin.sslmode,
  };
  return new Promise((resolve, reject) => {
    const child = spawn(
      "psql",
      [
        "-X",
        "-w",
        "-A",
        "-t",
        "-v",
        "ON_ERROR_STOP=1",
        "-h",
        admin.host,
        "-p",
        admin.port,
        "-U",
        admin.user,
        "-d",
        database,
      ],
      { env, stdio: ["pipe", "pipe", "pipe"] },
    );
    let stdout = "",
      stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.stdout
      .setEncoding("utf8")
      .on("data", (chunk: string) => (stdout += chunk));
    child.stderr
      .setEncoding("utf8")
      .on("data", (chunk: string) => (stderr += chunk));
    child.once("error", (cause) => {
      clearTimeout(timer);
      reject(
        new Error(`Não foi possível executar psql: ${cause.message}`, {
          cause,
        }),
      );
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else
        reject(
          new Error(
            `PostgreSQL falhou em ${database}: ${stderr.replaceAll(admin.password, "[REDACTED]").slice(0, 1000)}`,
          ),
        );
    });
    child.stdin.end(`${sql};\n`);
  });
}

export async function provisionPostgres(input: {
  podId: string;
  project: string;
  service: string;
  template: string;
  adminUrl: string;
  stateDirectory: string;
}): Promise<PgIdentity> {
  const admin = connection(input.adminUrl);
  if (!admin.user || !admin.password)
    throw new Error(
      "URL administrativa PostgreSQL precisa de usuário e senha.",
    );
  const prefix =
    `wp_${input.podId.replaceAll("-", "").slice(0, 12)}_${input.service.replace(/[^a-z0-9_]/gi, "_").toLowerCase()}`.slice(
      0,
      55,
    );
  const database = `${prefix}_db`.slice(0, 63),
    role = `${prefix}_app`.slice(0, 63);
  const path = `${input.stateDirectory}/postgres-${input.podId}-${input.service}.json`;
  let identity: PgIdentity;
  try {
    identity = JSON.parse(await readFile(path, "utf8")) as PgIdentity;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`Credencial local inválida: ${path}`, { cause: error });
    const password = randomBytes(32).toString("base64url");
    const url = new URL(input.adminUrl);
    url.username = role;
    url.password = password;
    url.pathname = `/${database}`;
    identity = { database, role, password, url: url.toString() };
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, `${JSON.stringify(identity)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await chmod(path, 0o600);
  }
  const exists = await psql(
    admin,
    "postgres",
    `SELECT 1 FROM pg_roles WHERE rolname=${quoteLiteral(identity.role)}`,
  );
  const roleCreated = !exists;
  if (!exists)
    await psql(
      admin,
      "postgres",
      `CREATE ROLE ${quoteIdentifier(identity.role)} LOGIN PASSWORD ${quoteLiteral(identity.password)}`,
    );
  else
    await psql(
      admin,
      "postgres",
      `ALTER ROLE ${quoteIdentifier(identity.role)} WITH LOGIN PASSWORD ${quoteLiteral(identity.password)}`,
    );
  const dbExists = await psql(
    admin,
    "postgres",
    `SELECT 1 FROM pg_database WHERE datname=${quoteLiteral(identity.database)}`,
  );
  if (!dbExists) {
    try {
      await psql(
        admin,
        "postgres",
        `CREATE DATABASE ${quoteIdentifier(identity.database)} TEMPLATE ${quoteIdentifier(input.template)} OWNER ${quoteIdentifier(identity.role)}`,
      );
    } catch (error) {
      if (roleCreated) {
        try {
          await psql(
            admin,
            "postgres",
            `DROP ROLE IF EXISTS ${quoteIdentifier(identity.role)}`,
          );
        } catch {
          /* keep provider error */
        }
      }
      throw error;
    }
  } else {
    const owner = await psql(
      admin,
      "postgres",
      `SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=${quoteLiteral(identity.database)}`,
    );
    if (owner !== identity.role)
      throw new Error(
        `Database ${identity.database} existe sem ownership Workpod esperado; recusando adoção.`,
      );
  }
  await psql(
    admin,
    identity.database,
    `REVOKE ALL ON DATABASE ${quoteIdentifier(identity.database)} FROM PUBLIC`,
  );
  return identity;
}

export async function removePostgres(input: {
  adminUrl: string;
  identity: PgIdentity;
}): Promise<void> {
  const admin = connection(input.adminUrl);
  const owner = await psql(
    admin,
    "postgres",
    `SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=${quoteLiteral(input.identity.database)}`,
  );
  if (owner && owner !== input.identity.role)
    throw new Error("Ownership PostgreSQL mudou; destroy foi bloqueado.");
  if (owner)
    await psql(
      admin,
      "postgres",
      `DROP DATABASE ${quoteIdentifier(input.identity.database)}`,
    );
  await psql(
    admin,
    "postgres",
    `DROP ROLE IF EXISTS ${quoteIdentifier(input.identity.role)}`,
  );
}
