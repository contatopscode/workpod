import { z } from "zod";

const portSchema = z
  .object({
    port: z.number().int().min(1).max(65535).optional(),
    range: z
      .tuple([
        z.number().int().min(1).max(65535),
        z.number().int().min(1).max(65535),
      ])
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      Number(value.port !== undefined) + Number(value.range !== undefined) ===
      1,
    {
      message: "Informe exatamente um entre port e range.",
    },
  );

const healthcheckSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("http"),
      url: z.string().url(),
      interval_ms: z.number().int().positive().default(1000),
      timeout_ms: z.number().int().positive().default(30000),
    })
    .strict(),
  z
    .object({
      type: z.literal("port"),
      port: z.string().min(1),
      interval_ms: z.number().int().positive().default(1000),
      timeout_ms: z.number().int().positive().default(30000),
    })
    .strict(),
]);

const processServiceSchema = z
  .object({
    provider: z.literal("process"),
    command: z.string().min(1),
    cwd: z.string().optional(),
    depends_on: z.array(z.string().min(1)).default([]),
    ports: z.record(z.string(), portSchema).default({}),
    healthcheck: healthcheckSchema.optional(),
    env: z.record(z.string(), z.string()).default({}),
    secret_env: z.array(z.string()).default([]),
  })
  .strict();

const postgresServiceSchema = z
  .object({
    provider: z.literal("postgres"),
    strategy: z.literal("template"),
    template_db: z.string().min(1),
    depends_on: z.array(z.string().min(1)).default([]),
    env_var: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    admin_url_env: z
      .string()
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
      .default("WORKPOD_POSTGRES_ADMIN_URL"),
  })
  .strict();

export const workpodConfigSchema = z
  .object({
    version: z.literal(1),
    project: z
      .string()
      .min(1)
      .max(80)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    services: z
      .record(
        z.string().min(1),
        z.discriminatedUnion("provider", [
          processServiceSchema,
          postgresServiceSchema,
        ]),
      )
      .refine(
        (services) => Object.keys(services).length > 0,
        "Declare ao menos um serviço.",
      ),
    conflict_watch: z.array(z.string().min(1)).optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    for (const [serviceName, service] of Object.entries(config.services)) {
      const dependencies = service.depends_on;
      for (const dependency of dependencies) {
        if (!(dependency in config.services)) {
          ctx.addIssue({
            code: "custom",
            path: ["services", serviceName, "depends_on"],
            message: `Dependência '${dependency}' não existe.`,
          });
        }
      }
      if (service.provider !== "process") continue;
      for (const secretName of service.secret_env) {
        if (!(secretName in service.env)) {
          ctx.addIssue({
            code: "custom",
            path: ["services", serviceName, "secret_env"],
            message: `Secret '${secretName}' não está declarada em env.`,
          });
        }
      }
    }
    for (const [serviceName, service] of Object.entries(config.services)) {
      if (
        service.provider !== "process" ||
        !service.healthcheck ||
        service.healthcheck.type !== "port"
      )
        continue;
      if (!(service.healthcheck.port in service.ports)) {
        ctx.addIssue({
          code: "custom",
          path: ["services", serviceName, "healthcheck", "port"],
          message: "A porta do healthcheck precisa estar declarada em ports.",
        });
      }
    }
  });

export type WorkpodConfig = z.infer<typeof workpodConfigSchema>;

export function formatConfigIssues(issues: z.ZodIssue[]): string[] {
  return issues.map(
    (issue) =>
      `${issue.path.length ? issue.path.join(".") : "<root>"}: ${issue.message}`,
  );
}
