import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import express from "express";
import type { RequestHandler } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { transaction } from "../../database/pool.ts";
import {
  providerNumber,
  readProviderJson,
} from "../../integrations/github/github.schema.ts";
import { HttpError, invalid, unavailable } from "../../middleware/errors.ts";
import type { Audit } from "../../middleware/request.ts";
import { success } from "../../middleware/request.ts";
import { bodyless, route } from "../../middleware/route.ts";

const eventName = z.string().regex(/^[a-z_]{1,64}$/);
const subject = z.object({ id: providerNumber });
const hook = z.object({
  action: eventName.optional(),
  installation: subject.optional(),
  repository: subject.optional(),
});
const push = z.object({
  ref: z.string().min(1).max(300),
  deleted: z.boolean(),
  forced: z.boolean(),
});
const pull = z.object({ number: providerNumber });
const reviewHook = z.object({
  pull_request: z.object({ id: providerNumber, number: providerNumber }),
  review: subject,
});
const authorizationHook = z.object({ sender: subject });
const supportedActions = new Map([
  [
    "pull_request",
    new Set([
      "opened",
      "edited",
      "closed",
      "reopened",
      "synchronize",
      "ready_for_review",
      "converted_to_draft",
    ]),
  ],
  [
    "repository",
    new Set([
      "renamed",
      "transferred",
      "deleted",
      "archived",
      "unarchived",
      "publicized",
      "privatized",
      "edited",
    ]),
  ],
  [
    "installation",
    new Set([
      "created",
      "deleted",
      "suspend",
      "unsuspend",
      "new_permissions_accepted",
    ]),
  ],
  ["installation_repositories", new Set(["added", "removed"])],
]);
export const webhookLimit = 2 * 1024 * 1024;
const badSignature = () =>
  new HttpError(
    401,
    "WEBHOOK_SIGNATURE_INVALID",
    "This GitHub delivery could not be verified.",
  );

export function verifySignature(
  body: Buffer,
  supplied: unknown,
  secret: string,
) {
  if (typeof supplied !== "string" || !/^sha256=[0-9a-f]{64}$/i.test(supplied))
    throw badSignature();
  const expected = createHmac("sha256", secret).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(supplied.slice(7), "hex")))
    throw badSignature();
}

export function normalizeDelivery(
  event: string,
  body: Buffer,
  reviews = false,
) {
  let data: unknown;
  try {
    data = readProviderJson(
      new TextDecoder("utf-8", { fatal: true }).decode(body),
    );
  } catch {
    throw invalid();
  }
  const envelope = hook.safeParse(data);
  if (!envelope.success) throw invalid();
  const action = envelope.data.action ?? null;
  const install = envelope.data.installation?.id ?? null;
  const repo = envelope.data.repository?.id ?? null;
  const reviewDelivery =
    reviews &&
    event === "pull_request_review" &&
    ["submitted", "edited", "dismissed"].includes(action ?? "");
  const revokedActor =
    reviews && event === "github_app_authorization" && action === "revoked"
      ? authorizationHook.safeParse(data)
      : undefined;
  if (revokedActor && !revokedActor.success) throw invalid();
  const allowed =
    reviewDelivery ||
    event === "push" ||
    Boolean(action && supportedActions.get(event)?.has(action));
  const lifecycle = [
    "installation",
    "installation_repositories",
    "repository",
  ].includes(event);
  let payload: object | null = null;
  if (allowed) {
    if (!install || (!event.startsWith("installation") && !repo))
      throw invalid();
    if (event === "push") {
      const result = push.safeParse(data);
      if (!result.success) throw invalid();
      if (result.data.ref.startsWith("refs/heads/")) payload = result.data;
    } else if (event === "pull_request") {
      const result = pull.safeParse(data);
      if (!result.success) throw invalid();
      payload = result.data;
    } else if (reviewDelivery) {
      const result = reviewHook.safeParse(data);
      if (!result.success) throw invalid();
      payload = {
        number: result.data.pull_request.number,
        pr: result.data.pull_request.id,
        review: result.data.review.id,
      };
    } else payload = {};
  }
  const gate =
    lifecycle &&
    Boolean(payload) &&
    ((event === "installation" &&
      ["suspend", "deleted"].includes(action ?? "")) ||
      (event === "installation_repositories" && action === "removed") ||
      (event === "repository" &&
        ["deleted", "transferred", "privatized"].includes(action ?? "")));
  return {
    action,
    install,
    repo: event.startsWith("installation") ? null : repo,
    payload,
    gate,
    lifecycle,
    ...(revokedActor?.success
      ? { revokedActor: revokedActor.data.sender.id }
      : {}),
  };
}

export function githubWebhook(
  pool: Pool,
  secret: string,
  audit: Audit,
  reviews = false,
) {
  const router = express.Router({ strict: true, caseSensitive: true });
  const raw = express.raw({
    type: "application/json",
    limit: webhookLimit,
    inflate: false,
  });
  const parser: RequestHandler = (request, response, next) => {
    if (
      !request.is("application/json") ||
      (request.get("Content-Encoding") ?? "identity") !== "identity"
    )
      throw new HttpError(
        415,
        "WEBHOOK_MEDIA_UNSUPPORTED",
        "Send the original JSON body.",
      );
    raw(request, response, (error?: unknown) => {
      const status =
        error && typeof error === "object" && "status" in error
          ? error.status
          : null;
      next(
        status === 413
          ? new HttpError(
              413,
              "WEBHOOK_PAYLOAD_TOO_LARGE",
              "This delivery exceeds the request limit.",
            )
          : error,
      );
    });
  };
  router.post(
    "/github/webhooks",
    route("/github/webhooks"),
    ...bodyless.slice(0, 1),
    parser,
    async (request, response) => {
      if (!secret) throw unavailable("GitHub App webhooks are not configured.");
      const body: unknown = request.body;
      if (!Buffer.isBuffer(body)) throw invalid();
      verifySignature(body, request.get("X-Hub-Signature-256"), secret);
      const id = z.uuid().safeParse(request.get("X-GitHub-Delivery"));
      const event = eventName.safeParse(request.get("X-GitHub-Event"));
      if (!id.success || !event.success) throw invalid();
      const normalized = normalizeDelivery(event.data, body, reviews);
      const digest = createHash("sha256").update(body).digest();
      let queued: boolean;
      try {
        queued = await transaction(pool, async (client) => {
          await client.query(
            "SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s'",
          );
          if (normalized.gate)
            await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
              normalized.install,
            ]);
          let payload = normalized.payload;
          const scope =
            payload && normalized.install
              ? (
                  await client.query<{ workspace_id: string; id: string }>(
                    "SELECT workspace_id,id FROM codesync.github_installations WHERE github_installation_id=$1",
                    [normalized.install],
                  )
                ).rows[0]
              : undefined;
          if (payload && !normalized.lifecycle) {
            const known = await client.query(
              `SELECT 1 FROM codesync.repositories r
            JOIN codesync.github_installations i ON i.id=r.installation_id AND i.workspace_id=r.workspace_id
            WHERE r.github_repo_id=$1 AND i.github_installation_id=$2`,
              [normalized.repo, normalized.install],
            );
            if (!known.rowCount) payload = null;
          }
          const status =
            event.data === "ping" || normalized.revokedActor
              ? "processed"
              : payload
                ? "pending"
                : "ignored";
          const inserted = await client.query(
            `INSERT INTO codesync.webhook_deliveries
          (delivery_id,event,action,github_installation_id,github_repo_id,payload,payload_digest,status,access_gate_pending,workspace_id,installation_id,completed_at,next_attempt_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,
            CASE WHEN $8='pending' THEN NULL ELSE statement_timestamp() END,
            CASE WHEN $8='pending' THEN statement_timestamp() ELSE NULL END)
          ON CONFLICT (delivery_id) DO NOTHING RETURNING delivery_id`,
            [
              id.data,
              event.data,
              normalized.action,
              normalized.install,
              normalized.repo,
              payload,
              digest,
              status,
              normalized.gate,
              scope?.workspace_id ?? null,
              scope?.id ?? null,
            ],
          );
          if (!inserted.rowCount) {
            const original = (
              await client.query<{ payload_digest: Buffer; event: string }>(
                "SELECT payload_digest,event FROM codesync.webhook_deliveries WHERE delivery_id=$1",
                [id.data],
              )
            ).rows[0];
            if (
              original &&
              (!original.payload_digest.equals(digest) ||
                original.event !== event.data)
            )
              audit("github_delivery_conflict", { delivery_id: id.data });
            return false;
          }
          if (normalized.revokedActor)
            await client.query(
              "DELETE FROM codesync.github_user_links WHERE github_user_id=$1",
              [normalized.revokedActor],
            );
          if (normalized.gate)
            await client.query(
              `UPDATE codesync.github_installations
          SET access_epoch=access_epoch+1,updated_at=statement_timestamp() WHERE github_installation_id=$1`,
              [normalized.install],
            );
          return status === "pending";
        });
      } catch {
        throw unavailable("GitHub delivery could not be registered.");
      }
      response.status(queued ? 202 : 200);
      success(response, { received: true });
    },
  );
  return router;
}
