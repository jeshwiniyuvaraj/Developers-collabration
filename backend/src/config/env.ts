import { isIP } from "node:net";
import { z } from "zod";

const integer = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);
const boolean = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");
const databaseUrl = z.url({ protocol: /^postgres(?:ql)?$/ }).refine((value) => {
  const url = new URL(value);
  return Boolean(
    url.hostname &&
    url.username &&
    url.pathname.length > 1 &&
    !url.search &&
    !url.hash,
  );
}, "Use a PostgreSQL URL without connection options.");
const origin = z.url().refine((value) => {
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && url.origin === value;
}, "Use an exact origin without a trailing slash.");
const list = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  );

const dbConfig = z.object({
  DATABASE_URL: databaseUrl,
  DATABASE_TLS: boolean,
  DATABASE_POOL_MAX: integer(1, 40, 10),
});

const runtime = dbConfig
  .extend({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    HOST: z.string().min(1).default("127.0.0.1"),
    PORT: integer(1, 65535, 5000),
    PUBLIC_ORIGIN: origin,
    SESSION_SECRET: z.base64url().length(43),
    SESSION_IDLE_SECONDS: integer(1, 86400, 1800),
    SESSION_ABSOLUTE_SECONDS: integer(1, 604800, 86400),
    ANONYMOUS_SESSION_SECONDS: integer(1, 3600, 600),
    SESSION_TOUCH_SECONDS: integer(1, 300, 30),
    VERIFICATION_TTL_SECONDS: integer(1, 604800, 86400),
    RESET_TTL_SECONDS: integer(1, 86400, 900),
    MAIL_ISSUE_COOLDOWN_SECONDS: integer(1, 3600, 60),
    MAIL_ISSUE_WINDOW_SECONDS: integer(1, 86400, 900),
    MAIL_ISSUE_QUOTA: integer(1, 100, 5),
    MAIL_PUBLIC_MIN_MS: integer(25, 2000, 150),
    AUTH_TOKEN_RETENTION_SECONDS: integer(900, 604800, 86400),
    WORKSPACE_INVITATION_TTL_SECONDS: integer(1, 604800, 259200),
    WORKSPACE_INVITATION_COOLDOWN_SECONDS: integer(1, 900, 60),
    WORKSPACE_INVITATION_RETENTION_DAYS: integer(1, 365, 30),
    WORKSPACE_ACTIVITY_RETENTION_DAYS: integer(1, 365, 90),
    CLEANUP_INTERVAL_SECONDS: integer(1, 3600, 300),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: integer(1, 65535, 587),
    SMTP_MODE: z.enum(["starttls", "tls", "local"]),
    SMTP_FROM: z.email(),
    SMTP_USER: z.string().default(""),
    SMTP_PASSWORD: z.string().default(""),
    SMTP_CONCURRENCY: integer(1, 20, 4),
    SMTP_TIMEOUT_MS: integer(100, 60000, 10000),
    HASH_CONCURRENCY: integer(1, 16, 4),
    AVATAR_ORIGINS: list.pipe(
      z.array(origin.refine((value) => value.startsWith("https://"))).max(20),
    ),
    TRUSTED_PROXY_CIDRS: list.refine((values) =>
      values.every((value) => {
        const match = /^([^/]+)\/([0-9]+)$/.exec(value);
        const version = match?.[1] ? isIP(match[1]) : 0;
        return Boolean(
          version &&
          Number(match?.[2]) > 0 &&
          Number(match?.[2]) <= (version === 4 ? 32 : 128),
        );
      }),
    ),
    RATE_NETWORK_READS: integer(1, 10000, 180),
    RATE_NETWORK_WRITES: integer(1, 10000, 60),
    RATE_NETWORK_CREDENTIALS: integer(1, 10000, 24),
    RATE_NETWORK_MAIL: integer(1, 10000, 20),
    RATE_NETWORK_TOKEN: integer(1, 10000, 30),
    RATE_SCOPED_READS: integer(1, 10000, 90),
    RATE_SCOPED_WRITES: integer(1, 10000, 30),
    RATE_SCOPED_CREDENTIALS: integer(1, 10000, 8),
    RATE_SCOPED_TOKEN: integer(1, 10000, 15),
    RATE_WINDOW_SECONDS: integer(1, 3600, 60),
    RATE_MAX_KEYS: integer(10, 500000, 10000),
    GITHUB_APP_ID: z
      .string()
      .regex(/^(?:[1-9][0-9]{0,18})?$/)
      .default(""),
    GITHUB_APP_SLUG: z
      .string()
      .regex(/^(?:[a-z0-9][a-z0-9-]{0,79})?$/)
      .default(""),
    GITHUB_CLIENT_ID: z
      .string()
      .regex(/^[A-Za-z0-9]{0,128}$/)
      .default(""),
    GITHUB_CLIENT_SECRET: z.string().max(1024).default(""),
    GITHUB_PRIVATE_KEY_FILE: z.string().max(2048).default(""),
    GITHUB_WEBHOOK_SECRET: z.string().max(1024).default(""),
    GITHUB_REVIEWS_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    GITHUB_REVIEW_CREDENTIAL_KEY: z
      .union([z.literal(""), z.base64url().length(43)])
      .default(""),
  })
  .superRefine((value, ctx) => {
    const reject = (field: keyof typeof value, message: string) =>
      ctx.addIssue({ code: "custom", path: [field], message });
    if (value.SESSION_IDLE_SECONDS > value.SESSION_ABSOLUTE_SECONDS)
      reject(
        "SESSION_IDLE_SECONDS",
        "Idle expiry must fit inside absolute expiry.",
      );
    if (value.SESSION_TOUCH_SECONDS >= value.SESSION_IDLE_SECONDS)
      reject(
        "SESSION_TOUCH_SECONDS",
        "Touch interval must be shorter than idle expiry.",
      );
    if (value.AUTH_TOKEN_RETENTION_SECONDS < value.MAIL_ISSUE_WINDOW_SECONDS)
      reject(
        "AUTH_TOKEN_RETENTION_SECONDS",
        "Retention must cover the issuance window.",
      );
    if (Boolean(value.SMTP_USER) !== Boolean(value.SMTP_PASSWORD))
      reject("SMTP_USER", "Set both SMTP authentication fields together.");
    const github = [
      value.GITHUB_APP_ID,
      value.GITHUB_APP_SLUG,
      value.GITHUB_CLIENT_ID,
      value.GITHUB_CLIENT_SECRET,
      value.GITHUB_PRIVATE_KEY_FILE,
      value.GITHUB_WEBHOOK_SECRET,
    ];
    if (value.GITHUB_REVIEWS_ENABLED && !value.GITHUB_APP_ID)
      reject(
        "GITHUB_REVIEWS_ENABLED",
        "Configure the GitHub App before enabling reviews.",
      );
    if (
      value.GITHUB_REVIEWS_ENABLED &&
      (!value.GITHUB_REVIEW_CREDENTIAL_KEY ||
        value.GITHUB_REVIEW_CREDENTIAL_KEY === value.SESSION_SECRET)
    )
      reject(
        "GITHUB_REVIEW_CREDENTIAL_KEY",
        "Set a dedicated 32-byte credential encryption key.",
      );
    if (
      github.some(Boolean) &&
      (github.some((part) => !part) || value.GITHUB_WEBHOOK_SECRET.length < 32)
    )
      reject(
        "GITHUB_APP_ID",
        "Configure all GitHub App settings and a webhook secret of at least 32 characters.",
      );
    if (
      value.SMTP_MODE === "local" &&
      !["127.0.0.1", "::1"].includes(value.SMTP_HOST)
    )
      reject("SMTP_HOST", "Local mail requires a loopback IP.");
    if (value.NODE_ENV === "production") {
      if (!value.PUBLIC_ORIGIN.startsWith("https://"))
        reject("PUBLIC_ORIGIN", "HTTPS is required.");
      if (!value.DATABASE_TLS)
        reject("DATABASE_TLS", "Verified database TLS is required.");
      if (value.SMTP_MODE === "local")
        reject("SMTP_MODE", "Verified SMTP TLS is required.");
    }
  });

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new Error(
    `Invalid configuration: ${[...new Set(result.error.issues.map((issue) => issue.path.join(".")))].join(", ")}`,
  );
}

export type Config = z.output<typeof runtime>;
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return parse(runtime, env);
}

export function readMigrationConfig(env: NodeJS.ProcessEnv = process.env) {
  const config = parse(dbConfig, {
    ...env,
    DATABASE_URL: env.MIGRATION_DATABASE_URL,
    DATABASE_POOL_MAX: 1,
  });
  if (env.NODE_ENV === "production" && !config.DATABASE_TLS)
    throw new Error("Invalid configuration: DATABASE_TLS");
  if (env.MIGRATION_DATABASE_URL === env.DATABASE_URL)
    throw new Error("Use separate database roles for runtime and migrations.");
  return config;
}
