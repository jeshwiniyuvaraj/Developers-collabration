import { z } from "zod";
import {
  characterCount,
  displayName,
  hasControl,
} from "../auth/auth.schema.ts";

const url = z
  .string()
  .trim()
  .max(2048)
  .pipe(z.url({ protocol: /^https$/ }));
const safeUrl = (value: string) => {
  const parsed = new URL(value);
  return !parsed.username && !parsed.password && !parsed.port;
};
const reservedGitHub = new Set([
  "about",
  "account",
  "apps",
  "codespaces",
  "collections",
  "contact",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "login",
  "marketplace",
  "new",
  "notifications",
  "orgs",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "signup",
  "site",
  "sponsors",
  "topics",
  "trending",
  "users",
]);
export const githubUrl = url
  .refine((value) => {
    if (!safeUrl(value)) return false;
    const match =
      /^https:\/\/github\.com\/([a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38})\/?$/i.exec(
        value,
      );
    return Boolean(match?.[1] && !reservedGitHub.has(match[1].toLowerCase()));
  })
  .transform((value) => {
    const parsed = new URL(value);
    return `https://github.com${parsed.pathname.replace(/\/$/, "")}`;
  });

export const avatarUrl = (origins: readonly string[]) =>
  url
    .refine(
      (value) => safeUrl(value) && origins.includes(new URL(value).origin),
    )
    .transform((value) => new URL(value).href);

const bio = z
  .string()
  .refine(
    (value) =>
      characterCount(value) <= 500 &&
      !hasControl(value.replace(/[\r\n\t]/g, "")),
  )
  .transform((value) => (value.trim() ? value : null));
const skill = z
  .string()
  .transform((value) =>
    value.normalize("NFKC").trim().toLowerCase().normalize("NFKC"),
  )
  .refine(
    (value) =>
      characterCount(value) >= 1 &&
      characterCount(value) <= 50 &&
      !hasControl(value),
  );
const skills = z
  .array(skill)
  .max(20)
  .refine((values) => new Set(values).size === values.length);

export const profilePatch = (origins: readonly string[]) =>
  z
    .strictObject({
      display_name: displayName.optional(),
      bio: bio.nullable().optional(),
      avatar_url: avatarUrl(origins).nullable().optional(),
      github_url: githubUrl.nullable().optional(),
      skills: skills.optional(),
    })
    .refine((value) => Object.keys(value).length > 0);

export type ProfilePatch = z.output<ReturnType<typeof profilePatch>>;
export const peerPath = z.strictObject({ id: z.uuid() });
export const peerQuery = z.strictObject({ workspace_id: z.uuid().optional() });
export const activityQuery = z.strictObject({
  workspace_id: z.uuid().optional(),
  limit: z
    .string()
    .regex(/^(?:[1-9][0-9]?|100)$/)
    .transform(Number)
    .optional(),
  cursor: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
