import { z } from "zod";
import { api } from "../../services/api";

const https = z.url({ protocol: /^https$/ }).refine((url) => {
  const site = new URL(url);
  return !site.username && !site.password && !site.port;
});
const profile = z.object({
  user_id: z.uuid(),
  display_name: z.string(),
  bio: z.string().nullable(),
  avatar_url: https.nullable(),
  github_url: https
    .refine((url) => new URL(url).origin === "https://github.com")
    .nullable(),
  skills: z.array(z.string()).max(20),
});
const activityPage = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      occurred_at: z.iso.datetime(),
      summary: z.string(),
    }),
  ),
  next_cursor: z.string().nullable(),
});
export type Profile = z.output<typeof profile>;
export type ProfileInput = Omit<Profile, "user_id">;
export const ownProfile = (signal: AbortSignal) =>
  api("/profile/me", profile, { signal });
export const updateProfile = (body: ProfileInput, signal: AbortSignal) =>
  api("/profile/me", profile, { method: "PATCH", body, signal });
export const ownActivity = (signal: AbortSignal) =>
  api("/profile/me/activity", activityPage, { signal });
export const peerProfile = (id: string, signal: AbortSignal) =>
  api(`/profile/${encodeURIComponent(id)}`, z.never(), { signal });
