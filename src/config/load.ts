import { readFile } from "node:fs/promises";
import { parseDocument } from "yaml";
import {
  formatConfigIssues,
  workpodConfigSchema,
  type WorkpodConfig,
} from "./schema.js";

export const CONFIG_FILENAME = "workpod.yml";

export class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigError";
  }
}

export async function loadConfig(
  path: string,
): Promise<{ config: WorkpodConfig; raw: string }> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (cause) {
    throw new ConfigError(`Não foi possível ler ${path}.`, { cause });
  }

  const document = parseDocument(raw, { uniqueKeys: true, prettyErrors: true });
  if (document.errors.length > 0) {
    throw new ConfigError(
      `YAML inválido em ${path}:\n${document.errors.map((error) => error.message).join("\n")}`,
    );
  }

  const result = workpodConfigSchema.safeParse(document.toJS());
  if (!result.success) {
    throw new ConfigError(
      `Configuração inválida em ${path}:\n${formatConfigIssues(
        result.error.issues,
      )
        .map((line) => `- ${line}`)
        .join("\n")}`,
    );
  }
  return { config: result.data, raw };
}
