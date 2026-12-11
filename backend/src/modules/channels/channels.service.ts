import type { Pool, PoolClient } from "pg";
import type { z } from "zod";
import { transaction } from "../../database/pool.ts";
import {
  HttpError,
  invalid,
  unauthenticated,
  unavailable,
} from "../../middleware/errors.ts";
import { sessionKey } from "../auth/auth.crypto.ts";
import { authTransaction } from "../auth/auth.repository.ts";
import type { Sessions } from "../auth/session.service.ts";
import type {
  ProjectActor,
  ProjectsService,
} from "../projects/projects.service.ts";
import { WorkspaceRepository } from "../workspaces/workspaces.repository.ts";
import { ChatCursors } from "./channels.cursor.ts";
import { ChannelsRepository } from "./channels.repository.ts";
import type { ChannelRow, MessageRow } from "./channels.repository.ts";
import type {
  catalogQuery,
  changesQuery,
  createChannel,
  editMessage,
  pagination,
  sendMessage,
} from "./channels.schema.ts";

export type ChatActor = ProjectActor & { budget?: (workspace: string) => void };
type Scope = { workspace_id: string; project_id: string | null };
type Managed = {
  workspaceManager: boolean;
  projectManager: boolean;
  user: string;
};
type WriteState =
  "active" | "channel_archived" | "project_archived" | "peer_unavailable";
export const chatMissing = () =>
  new HttpError(
    404,
    "CHAT_RESOURCE_NOT_FOUND",
    "This conversation or item is unavailable.",
  );
const workspaceMissing = () =>
  new HttpError(
    404,
    "WORKSPACE_RESOURCE_NOT_FOUND",
    "This workspace is unavailable.",
  );
const denied = () =>
  new HttpError(
    403,
    "CHAT_ACTION_DENIED",
    "You cannot perform this chat action.",
  );
const conflict = (code: string, message: string) =>
  new HttpError(409, code, message);
const messages = {
  channel_archived: ["CHANNEL_ARCHIVED", "This channel is archived."],
  project_archived: ["PROJECT_ARCHIVED", "This project is archived."],
  peer_unavailable: [
    "DM_PEER_UNAVAILABLE",
    "This direct message is read-only.",
  ],
} as const;

function state(row: ChannelRow): WriteState {
  if (row.project_archived_at) return "project_archived";
  if (row.archived_at) return "channel_archived";
  return row.type === "dm" && !row.peer_granted ? "peer_unavailable" : "active";
}
const canManage = (row: ChannelRow, context: Managed) =>
  row.type === "workspace"
    ? context.workspaceManager
    : row.type === "project" && context.projectManager;
function channelDto(row: ChannelRow, context: Managed) {
  const write_state = state(row);
  const peerId =
    row.dm_user_low_id === context.user
      ? row.dm_user_high_id
      : row.dm_user_low_id;
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    type: row.type,
    name: row.name,
    peer: peerId ? { user_id: peerId, display_name: row.peer_name } : null,
    created_at: row.created_at,
    archived_at: row.archived_at,
    write_state,
    actions: {
      can_send: write_state === "active",
      can_archive: write_state === "active" && canManage(row, context),
    },
  };
}
function messageDto(row: MessageRow, user: string) {
  return {
    ...row,
    client_message_id: row.author_id === user ? row.client_message_id : null,
  };
}
function ensureWritable(row: ChannelRow) {
  const status = state(row);
  if (status !== "active") {
    const [code, message] = messages[status];
    throw conflict(code, message);
  }
}
export type ChatChannel = ReturnType<typeof channelDto>;
export type ChatSignal = { channel_id: string; change_seq?: string };

export class Channels {
  private readonly pool: Pool;
  private readonly sessions: Sessions;
  private readonly projects: ProjectsService;
  private readonly cursors: ChatCursors;
  private publish: (hint: ChatSignal) => void = () => undefined;
  private accessChanged: (workspace: string, user?: string) => void = () =>
    undefined;

  constructor(
    pool: Pool,
    sessions: Sessions,
    projects: ProjectsService,
    secret: string,
  ) {
    this.pool = pool;
    this.sessions = sessions;
    this.projects = projects;
    this.cursors = new ChatCursors(secret);
  }
  connectSignals(
    publish: (hint: ChatSignal) => void,
    accessChanged: (workspace: string, user?: string) => void,
  ) {
    this.publish = publish;
    this.accessChanged = accessChanged;
  }
  signalWorkspace(workspace: string, user?: string) {
    this.accessChanged(workspace, user);
  }

  private run<T>(work: (client: PoolClient) => Promise<T>) {
    return transaction(this.pool, async (client) => {
      await client.query(
        "SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='3s'",
      );
      return work(client);
    });
  }

  async verify(actor: ChatActor, client?: PoolClient) {
    if (client)
      await client.query(
        "SELECT sid FROM codesync.sessions WHERE sid=$1 FOR SHARE",
        [sessionKey(actor.sessionId)],
      );
    const session = await this.sessions.find(
      actor.sessionId,
      client ? authTransaction(client) : undefined,
    );
    if (
      !session?.principal?.verified ||
      session.principal.userId !== actor.principal.userId
    )
      throw unauthenticated();
    return session;
  }

  private async context(
    client: PoolClient,
    scope: Scope,
    actor: ChatActor,
    write: boolean,
    collection = false,
  ): Promise<Managed> {
    const lock = write ? "FOR UPDATE" : "FOR SHARE";
    const workspace = await client.query(
      "SELECT id FROM codesync.workspaces WHERE id=$1 " + lock,
      [scope.workspace_id],
    );
    const missing = collection ? workspaceMissing : chatMissing;
    if (!workspace.rowCount) throw missing();
    if (scope.project_id) {
      const parent = await client.query(
        "SELECT id FROM codesync.projects WHERE (workspace_id,id)=($1,$2) " +
          lock,
        [scope.workspace_id, scope.project_id],
      );
      if (!parent.rowCount) throw chatMissing();
    }
    await this.verify(actor, client);
    const user = actor.principal.userId;
    const member = await new WorkspaceRepository(client).details(
      scope.workspace_id,
      user,
    );
    if (!member) throw missing();
    actor.budget?.(scope.workspace_id);
    const workspaceManager = member.role === "admin" || member.role === "owner";
    let projectManager = false;
    if (scope.project_id) {
      try {
        const { access } = await this.projects.checkVisibility(
          client,
          { workspace_id: scope.workspace_id, id: scope.project_id },
          actor,
        );
        projectManager = access.manager;
      } catch (error) {
        if (error instanceof HttpError && error.status === 404)
          throw chatMissing();
        throw error;
      }
    }
    return { workspaceManager, projectManager, user };
  }

  private async visible(
    client: PoolClient,
    actor: ChatActor,
    id: string,
    write = false,
    byMessage = false,
    expectedChannel?: string,
  ) {
    const store = new ChannelsRepository(client);
    const hint = await store.hint(id, byMessage);
    if (!hint || (expectedChannel && hint.id !== expectedChannel))
      throw chatMissing();
    const context = await this.context(client, hint, actor, write);
    const row = await store.channel(hint.id, context.user, write);
    if (
      !row ||
      (row.type === "dm" &&
        (!row.caller_granted ||
          ![row.dm_user_low_id, row.dm_user_high_id].includes(context.user)))
    )
      throw chatMissing();
    return { store, row, context };
  }

  async list(actor: ChatActor, input: z.infer<typeof catalogQuery>) {
    return this.run(async (client) => {
      const context = await this.context(
        client,
        {
          workspace_id: input.workspace_id,
          project_id: input.project_id ?? null,
        },
        actor,
        false,
        true,
      );
      const binding = [
        "catalog",
        context.user,
        input.workspace_id,
        input.project_id ?? "",
        input.type ?? "",
      ];
      const after = input.cursor
        ? this.cursors.read(binding, input.cursor)
        : undefined;
      if (after && after.mode !== "catalog") throw invalid();
      const limit = input.limit ?? 25;
      const rows = await new ChannelsRepository(client).list(
        context.user,
        input,
        context.workspaceManager,
        after ?? null,
        limit + 1,
      );
      const items = rows.slice(0, limit);
      const last = rows.length > limit ? items.at(-1) : undefined;
      // Workspace managers inherit project management. Project leads need a row-specific permission.
      const leads =
        items.some((row) => row.type === "project") && !context.workspaceManager
          ? await client.query<{ project_id: string }>(
              `SELECT project_id FROM codesync.project_members
          WHERE workspace_id=$1 AND user_id=$2 AND role='lead' AND project_id=ANY($3::uuid[])`,
              [
                input.workspace_id,
                context.user,
                items.flatMap((row) =>
                  row.project_id ? [row.project_id] : [],
                ),
              ],
            )
          : undefined;
      const leadIds = new Set(leads?.rows.map((row) => row.project_id));
      return {
        items: items.map((row) =>
          channelDto(row, {
            ...context,
            projectManager:
              context.workspaceManager ||
              Boolean(row.project_id && leadIds.has(row.project_id)),
          }),
        ),
        next_cursor: last
          ? this.cursors.make(binding, {
              mode: "catalog",
              at: last.catalog_at,
              id: last.id,
            })
          : null,
      };
    });
  }
  async create(actor: ChatActor, input: z.infer<typeof createChannel>) {
    try {
      return await this.run(async (client) => {
        const project = input.type === "project" ? input.project_id : null;
        const context = await this.context(
          client,
          { workspace_id: input.workspace_id, project_id: project },
          actor,
          true,
          true,
        );
        if (project ? !context.projectManager : !context.workspaceManager)
          throw denied();
        if (project)
          await this.projects.requireWriteEligibility(
            client,
            { workspace_id: input.workspace_id, id: project },
            actor,
          );
        const store = new ChannelsRepository(client);
        const id = await store.create(
          input.workspace_id,
          project,
          input.type,
          input.name,
          context.user,
        );
        const row = await store.channel(id, context.user);
        if (!row) throw unavailable();
        return channelDto(row, context);
      });
    } catch (error) {
      if (
        typeof error === "object" &&
        error &&
        "code" in error &&
        error.code === "23505"
      )
        throw conflict(
          "CHANNEL_NAME_TAKEN",
          "This channel name is already in use.",
        );
      throw error;
    }
  }
  async open(actor: ChatActor, workspace: string, recipient: string) {
    const result = await this.run(async (client) => {
      const context = await this.context(
        client,
        { workspace_id: workspace, project_id: null },
        actor,
        true,
        true,
      );
      if (recipient === context.user)
        throw invalid("Choose another workspace member.");
      const store = new ChannelsRepository(client);
      if (!(await store.peer(workspace, recipient))) throw chatMissing();
      const { id, created } = await store.dm(
        workspace,
        context.user,
        recipient,
      );
      const row = await store.channel(id, context.user);
      if (!row) throw unavailable();
      return { channel: channelDto(row, context), created };
    });
    if (!result.created) this.publish({ channel_id: result.channel.id });
    return result;
  }
  detail(actor: ChatActor, id: string) {
    return this.gate(actor, id, (channel) => channel);
  }
  gate<T>(actor: ChatActor, id: string, enqueue: (channel: ChatChannel) => T) {
    return this.run(async (client) => {
      const { row, context } = await this.visible(client, actor, id);
      return enqueue(channelDto(row, context));
    });
  }
  async archive(actor: ChatActor, id: string) {
    const result = await this.run(async (client) => {
      const { store, row, context } = await this.visible(
        client,
        actor,
        id,
        true,
      );
      if (!canManage(row, context)) throw denied();
      if (row.project_archived_at) throw conflict(...messages.project_archived);
      if (row.archived_at)
        return { channel: channelDto(row, context), changed: false };
      await store.archive(id, context.user);
      const updated = await store.channel(id, context.user);
      if (!updated) throw unavailable();
      return { channel: channelDto(updated, context), changed: true };
    });
    if (result.changed) this.publish({ channel_id: id });
    return result.channel;
  }

  history(actor: ChatActor, id: string, input: z.infer<typeof pagination>) {
    return this.run(async (client) => {
      const { store, row, context } = await this.visible(client, actor, id);
      const binding = ["history", context.user, row.workspace_id, id];
      const after = input.cursor
        ? this.cursors.read(binding, input.cursor)
        : undefined;
      if (after && after.mode !== "history") throw invalid();
      const upper = after?.upper ?? row.last_change_seq;
      const limit = input.limit ?? 25;
      const rows = await store.history(
        id,
        upper,
        after?.before ?? null,
        limit + 1,
      );
      const items = rows.slice(0, limit);
      const last = rows.length > limit ? items.at(-1) : undefined;
      return {
        items: items.map((item) => messageDto(item, context.user)),
        next_cursor: last
          ? this.cursors.make(binding, {
              mode: "history",
              upper,
              before: last.created_seq,
            })
          : null,
        sync_cursor: after
          ? null
          : this.cursors.make(["changes", context.user, row.workspace_id, id], {
              mode: "sync",
              lower: upper,
            }),
      };
    });
  }
  changes(actor: ChatActor, id: string, input: z.infer<typeof changesQuery>) {
    return this.run(async (client) => {
      const { store, row, context } = await this.visible(client, actor, id);
      const binding = ["changes", context.user, row.workspace_id, id];
      const after = this.cursors.read(binding, input.cursor);
      if (after.mode !== "sync" && after.mode !== "changes") throw invalid();
      const upper = after.mode === "sync" ? row.last_change_seq : after.upper;
      if (
        BigInt(after.lower) > BigInt(upper) ||
        BigInt(upper) > BigInt(row.last_change_seq)
      )
        throw invalid();
      const limit = input.limit ?? 25;
      const rows = await store.changes(id, after.lower, upper, limit + 1);
      const items = rows.slice(0, limit);
      const last = rows.length > limit ? items.at(-1) : undefined;
      const channel = channelDto(row, context);
      return {
        items: items.map((item) => messageDto(item, context.user)),
        next_cursor: last
          ? this.cursors.make(binding, {
              mode: "changes",
              lower: last.change_seq,
              upper,
            })
          : null,
        sync_cursor: last
          ? null
          : this.cursors.make(binding, { mode: "sync", lower: upper }),
        write_state: channel.write_state,
        actions: channel.actions,
      };
    });
  }
  async send(actor: ChatActor, id: string, input: z.infer<typeof sendMessage>) {
    const result = await this.run(async (client) => {
      const { store, row, context } = await this.visible(
        client,
        actor,
        id,
        true,
      );
      const prior = await store.prior(
        id,
        context.user,
        input.client_message_id,
      );
      if (prior)
        return { message: messageDto(prior, context.user), created: false };
      ensureWritable(row);
      return {
        message: messageDto(
          await store.send(id, context.user, input),
          context.user,
        ),
        created: true,
      };
    });
    if (result.created)
      this.publish({ channel_id: id, change_seq: result.message.change_seq });
    return result;
  }
  async mutate(
    actor: ChatActor,
    id: string,
    value: number | z.infer<typeof editMessage>,
    expectedChannel?: string,
  ) {
    const result = await this.run(async (client) => {
      const { store, row, context } = await this.visible(
        client,
        actor,
        id,
        true,
        true,
        expectedChannel,
      );
      const message = await store.message(id, row.id);
      if (!message) throw chatMissing();
      if (message.author_id !== context.user) throw denied();
      ensureWritable(row);
      if (message.deleted_at) {
        if (typeof value !== "number")
          throw conflict("MESSAGE_DELETED", "This message was deleted.");
        return { message: messageDto(message, context.user), changed: false };
      }
      if (
        message.version !== (typeof value === "number" ? value : value.version)
      )
        throw conflict(
          "MESSAGE_VERSION_CONFLICT",
          "This message changed. Refresh and try again.",
        );
      if (
        typeof value !== "number" &&
        message.body === value.body &&
        message.snippet_language === value.snippet_language
      )
        return { message: messageDto(message, context.user), changed: false };
      if (message.version === 2147483647) throw unavailable();
      return {
        message: messageDto(
          await store.update(message, typeof value === "number" ? null : value),
          context.user,
        ),
        changed: true,
      };
    });
    if (result.changed)
      this.publish({
        channel_id: result.message.channel_id,
        change_seq: result.message.change_seq,
      });
    return result.message;
  }
}
