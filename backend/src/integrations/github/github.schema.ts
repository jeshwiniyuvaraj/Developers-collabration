import { z } from "zod";

const bigintMax = "9223372036854775807";
export const providerId = z
  .string()
  .refine(
    (value) =>
      /^[1-9][0-9]{0,18}$/.test(value) &&
      (value.length < bigintMax.length || value <= bigintMax),
  );
export const providerNumber = z.preprocess(
  (value) =>
    typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : value,
  providerId,
);
export const sha = z.string().regex(/^[0-9a-f]{40}$/);
export const safeName = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/);
export const repositoryName = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}$/)
  .refine((value) => value !== "." && value !== "..");
export const branch = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      Buffer.byteLength(value) <= 255 &&
      ![...value].some(
        (char) =>
          char.charCodeAt(0) <= 32 ||
          char.charCodeAt(0) === 127 ||
          "~^:?*[\\".includes(char),
      ) &&
      !value.includes("..") &&
      !value.includes("@{") &&
      !value.startsWith("-") &&
      value !== "@" &&
      !value.endsWith(".") &&
      value
        .split("/")
        .every(
          (part) => part && !part.startsWith(".") && !part.endsWith(".lock"),
        ),
  );
const timestamp = z.iso.datetime({ offset: true });
const boundedText = (limit: number) =>
  z
    .string()
    .transform((value) => value.replaceAll("\u0000", "").slice(0, limit));
const user = z.object({ id: providerNumber, login: safeName });
export const installation = z.object({
  id: providerNumber,
  app_id: providerNumber,
  account: user.extend({ type: z.literal("User") }),
  repository_selection: z.literal("selected"),
  suspended_at: timestamp.nullable(),
  permissions: z.object({
    metadata: z.literal("read"),
    contents: z.literal("read"),
    pull_requests: z.enum(["read", "write"]),
  }),
});
export const repository = z.object({
  id: providerNumber,
  owner: user,
  name: repositoryName,
  visibility: z.enum(["public", "private", "internal"]),
  default_branch: branch.nullable(),
});
export const repositoryPage = z.object({
  repositories: z.array(repository).max(100),
});
export const branches = z
  .array(z.object({ name: branch, commit: z.object({ sha }) }))
  .max(100);
export const commits = z
  .array(
    z.object({
      sha,
      author: z.object({ id: providerNumber }).nullish(),
      commit: z.object({
        message: boundedText(16384),
        author: z.object({ date: timestamp }).nullish(),
        committer: z.object({ date: timestamp }),
      }),
    }),
  )
  .max(100);
export const pull = z.object({
  id: providerNumber,
  number: providerNumber,
  title: boundedText(1024),
  state: z.enum(["open", "closed"]),
  head: z.object({ ref: branch, sha }),
  base: z.object({ ref: branch, sha }),
  user: z.object({ id: providerNumber }).nullish(),
  created_at: timestamp,
  updated_at: timestamp,
  closed_at: timestamp.nullable(),
  merged_at: timestamp.nullable(),
});
export const tree = z.object({
  tree: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        sha,
        mode: z.enum(["100644", "100755", "040000", "160000", "120000"]),
        size: z.number().int().nonnegative().optional(),
      }),
    )
    .max(20000),
  truncated: z.boolean(),
});

// Node supplies the original source of primitive values to the reviver.
export function readProviderJson(source: string): unknown {
  const root: unknown = JSON.parse(
    source,
    (_key: string, value: unknown, context?: { source?: string }) => {
      if (typeof value !== "number" || !context?.source) return value;
      if (/^-?(?:0|[1-9][0-9]*)$/.test(context.source))
        return Number.isSafeInteger(value) ? value : context.source;
      // An exponent or fractional literal cannot masquerade as a provider ID.
      if (Number.isInteger(value) || !Number.isFinite(value))
        return context.source;
      return value;
    },
  );
  const pending = [{ value: root, depth: 0 }];
  let fields = 0;
  while (pending.length) {
    const entry = pending.pop();
    if (!entry || typeof entry.value !== "object" || entry.value === null)
      continue;
    const children: unknown[] = Object.values(entry.value);
    fields += children.length;
    if (entry.depth >= 32 || children.length > 20_000 || fields > 150_000)
      throw new SyntaxError("Provider JSON exceeds structural limits.");
    for (const value of children)
      pending.push({ value, depth: entry.depth + 1 });
  }
  return root;
}
