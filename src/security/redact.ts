const secretName =
  /(?:secret|password|passwd|token|api[_-]?key|private[_-]?key|credential)/i;

export function redactText(input: string): string {
  return input
    .replace(
      /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^:\s/@]+:)[^\s/@]+(@)/gi,
      "$1[REDACTED]$2",
    )
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+\/-]+=*/gi, "$1[REDACTED]")
    .replace(
      /((?:token|password|passwd|secret|api[_-]?key|private[_-]?key)\s*[=:]\s*["']?)[^\s"',;]+/gi,
      "$1[REDACTED]",
    );
}

export function redactValues(input: string, values: string[]): string {
  return values
    .filter((value) => value.length > 0)
    .reduce(
      (text, value) => text.split(value).join("[REDACTED]"),
      redactText(input),
    );
}

export function redactEnvironment(
  env: Record<string, string | undefined>,
  explicitSecrets: string[] = [],
): Record<string, string> {
  const marked = new Set(explicitSecrets);
  return Object.fromEntries(
    Object.entries(env)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key,
        secretName.test(key) || marked.has(key)
          ? "[REDACTED]"
          : (value as string),
      ]),
  );
}

export function writeLog(
  message: string,
  stream: NodeJS.WriteStream = process.stderr,
): void {
  stream.write(`${redactText(message)}\n`);
}
