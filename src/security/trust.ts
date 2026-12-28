import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

type TrustEntry = { fingerprint: string; trusted_at: string };
type TrustFile = { version: 1; configs: Record<string, TrustEntry> };

function trustPath(): string {
  const base =
    process.env.XDG_CONFIG_HOME || join(process.env.HOME || ".", ".config");
  return join(base, "workpod", "trust.json");
}

function fingerprint(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

async function readTrust(path = trustPath()): Promise<TrustFile> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "version" in parsed &&
      parsed.version === 1 &&
      "configs" in parsed &&
      typeof parsed.configs === "object" &&
      parsed.configs !== null
    )
      return parsed as TrustFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error(`Arquivo de trust inválido: ${path}`, { cause: error });
  }
  return { version: 1, configs: {} };
}

async function writeTrust(data: TrustFile, path = trustPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function isTrusted(
  configPath: string,
  raw: string,
): Promise<boolean> {
  const entry = (await readTrust()).configs[configPath];
  return entry?.fingerprint === fingerprint(raw);
}

export async function trustConfig(
  configPath: string,
  raw: string,
): Promise<void> {
  const data = await readTrust();
  data.configs[configPath] = {
    fingerprint: fingerprint(raw),
    trusted_at: new Date().toISOString(),
  };
  await writeTrust(data);
}

export async function revokeTrust(configPath: string): Promise<boolean> {
  const data = await readTrust();
  const existed = configPath in data.configs;
  delete data.configs[configPath];
  await writeTrust(data);
  return existed;
}

export async function listTrust(): Promise<
  Array<{ config_path: string; fingerprint: string; trusted_at: string }>
> {
  const data = await readTrust();
  return Object.entries(data.configs).map(([config_path, entry]) => ({
    config_path,
    ...entry,
  }));
}

export function trustFingerprint(raw: string): string {
  return fingerprint(raw);
}
