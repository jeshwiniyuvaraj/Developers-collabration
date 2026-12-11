import type { Pool, PoolClient } from "pg";
import type { GitHubClient } from "../../integrations/github/github.client.ts";
import { HttpError, unavailable } from "../../middleware/errors.ts";
import { opaqueSecret, sessionKey, tokenDigest } from "../auth/auth.crypto.ts";
import type { RepositoryActor, RepositoryScope } from "./repositories.scope.ts";
import { missingRepository } from "./repositories.scope.ts";
import { RepositoryStore } from "./repositories.store.ts";

type Stage = "install" | "authorize";
type ConnectionState = {
  workspace_id: string;
  project_id: string | null;
  stage: Stage;
  candidate_id: string | null;
  verifier: string | null;
};
type Callback =
  | { state: string; candidate: string; action: string }
  | { state: string; code: string }
  | { state: string; error: string };
const invalidState = () =>
  new HttpError(
    400,
    "CONNECTION_STATE_INVALID",
    "This GitHub connection attempt has expired or is invalid. Start again.",
  );

export class GitHubConnection {
  private readonly pool: Pool;
  private readonly configAppId: string;
  private readonly authorization: RepositoryScope;
  private readonly github: GitHubClient | undefined;
  constructor(
    pool: Pool,
    authorization: RepositoryScope,
    appId: string,
    github?: GitHubClient,
  ) {
    this.pool = pool;
    this.configAppId = appId;
    this.authorization = authorization;
    this.github = github;
  }
  async start(
    actor: RepositoryActor,
    workspace: string,
    project: string | null,
    mode: Stage,
  ) {
    actor.budget(workspace);
    if (!this.github)
      throw unavailable("GitHub App connection is not configured.");
    return this.authorization.transaction(async (client) => {
      const expires = await this.authorization.connection(
        client,
        workspace,
        project,
        actor,
      );
      const existing = await client.query<{ count: number }>(
        `SELECT count(*)::integer AS count
        FROM codesync.github_connection_states WHERE session_key=$1 AND expires_at>statement_timestamp()`,
        [sessionKey(actor.sessionId)],
      );
      if ((existing.rows[0]?.count ?? 0) >= 5)
        throw new HttpError(
          429,
          "RATE_LIMITED",
          "Too many pending GitHub connection attempts. Try again shortly.",
        );
      return this.issue(client, actor, workspace, project, expires, mode, null);
    });
  }
  private async issue(
    client: PoolClient,
    actor: RepositoryActor,
    workspace: string,
    project: string | null,
    expires: Date,
    stage: Stage,
    candidate: string | null,
  ) {
    if (!this.github) throw unavailable();
    const state = opaqueSecret();
    const verifier = stage === "authorize" ? opaqueSecret() : null;
    await client.query(
      `INSERT INTO codesync.github_connection_states
      (state_digest,session_key,user_id,workspace_id,project_id,github_app_id,stage,candidate_id,verifier,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,LEAST($10,statement_timestamp()+interval '10 minutes'))`,
      [
        tokenDigest(state),
        sessionKey(actor.sessionId),
        actor.principal.userId,
        workspace,
        project,
        this.configAppId,
        stage,
        candidate,
        verifier,
        expires,
      ],
    );
    return verifier
      ? this.github.authorizeUrl(
          state,
          tokenDigest(verifier).toString("base64url"),
        )
      : this.github.installUrl(state);
  }
  async callback(actor: RepositoryActor, input: Callback) {
    const github = this.github;
    if (!github) throw unavailable("GitHub App connection is not configured.");
    const stage = "candidate" in input ? "install" : "authorize";
    const consumed = await this.authorization.transaction(async (client) => {
      const values = [
        tokenDigest(input.state),
        sessionKey(actor.sessionId),
        actor.principal.userId,
        this.configAppId,
      ];
      const hint = (
        await client.query<ConnectionState>(
          `SELECT workspace_id, project_id, stage, candidate_id, verifier
        FROM codesync.github_connection_states WHERE state_digest=$1 AND session_key=$2 AND user_id=$3
        AND github_app_id=$4 AND expires_at>statement_timestamp()`,
          values,
        )
      ).rows[0];
      if (!hint || (!("error" in input) && hint.stage !== stage))
        throw invalidState();
      actor.budget(hint.workspace_id);
      const expires = await this.authorization.connection(
        client,
        hint.workspace_id,
        hint.project_id,
        actor,
      );
      const state = (
        await client.query<ConnectionState>(
          `DELETE FROM codesync.github_connection_states
        WHERE state_digest=$1 AND session_key=$2 AND user_id=$3 AND github_app_id=$4
          AND expires_at>statement_timestamp() RETURNING workspace_id, project_id, stage, candidate_id, verifier`,
          values,
        )
      ).rows[0];
      if (!state) throw invalidState();
      if (
        "candidate" in input &&
        ["install", "update"].includes(input.action)
      ) {
        const next = await this.issue(
          client,
          actor,
          state.workspace_id,
          state.project_id,
          expires,
          "authorize",
          input.candidate,
        );
        return { state, next };
      }
      return { state, next: null };
    });
    if (consumed.next) return consumed.next;
    const { state } = consumed;
    const query = new URLSearchParams({ workspace_id: state.workspace_id });
    if (state.project_id) query.set("project_id", state.project_id);
    if ("error" in input || "candidate" in input) {
      query.set("connection", "cancelled");
    } else {
      if (!state.verifier) throw invalidState();
      const install = await github.prove(
        input.code,
        state.verifier,
        state.candidate_id,
      );
      await this.authorization.transaction(async (client) => {
        await this.authorization.connection(
          client,
          state.workspace_id,
          state.project_id,
          actor,
        );
        if (
          !(await new RepositoryStore(client).bind(state.workspace_id, install))
        )
          throw missingRepository();
      });
      github.invalidate(install.id);
      query.set("connection", "connected");
    }
    return "/repositories?" + query.toString();
  }
  async cleanup() {
    await this.pool
      .query(`DELETE FROM codesync.github_connection_states WHERE state_digest IN (
      SELECT state_digest FROM codesync.github_connection_states WHERE expires_at<=statement_timestamp()
      ORDER BY expires_at LIMIT 500
    )`);
  }
}
