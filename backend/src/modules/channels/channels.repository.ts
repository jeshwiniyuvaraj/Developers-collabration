import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { z } from "zod";
import type {
  catalogQuery,
  conversationType,
  sendMessage,
} from "./channels.schema.ts";

type Kind = z.infer<typeof conversationType>;
type Content = Pick<z.infer<typeof sendMessage>, "body" | "snippet_language">;
export type ChannelRow = {
  id: string;
  workspace_id: string;
  project_id: string | null;
  type: Kind;
  name: string | null;
  created_at: Date;
  archived_at: Date | null;
  project_archived_at: Date | null;
  last_change_seq: string;
  dm_user_low_id: string | null;
  dm_user_high_id: string | null;
  caller_granted: boolean;
  peer_granted: boolean;
  peer_name: string | null;
  catalog_at: string;
};
export type MessageRow = {
  id: string;
  channel_id: string;
  author_id: string;
  client_message_id: string;
  body: string | null;
  snippet_language: string | null;
  created_at: Date;
  edited_at: Date | null;
  deleted_at: Date | null;
  version: number;
  created_seq: string;
  change_seq: string;
};
const channelProjection = `SELECT c.*,p.archived_at AS project_archived_at,
  to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS catalog_at,
  grant_self.user_id IS NOT NULL AS caller_granted,peer.id IS NOT NULL AS peer_granted,profile.display_name AS peer_name
  FROM codesync.channels c
  LEFT JOIN codesync.projects p ON (p.workspace_id,p.id)=(c.workspace_id,c.project_id)
  LEFT JOIN codesync.channel_members grant_self ON (grant_self.channel_id,grant_self.user_id)=(c.id,$1)
  LEFT JOIN codesync.channel_members grant_peer ON grant_peer.channel_id=c.id AND grant_peer.user_id=
    CASE WHEN c.dm_user_low_id=$1 THEN c.dm_user_high_id ELSE c.dm_user_low_id END
  LEFT JOIN codesync.workspace_members peer_membership ON (peer_membership.workspace_id,peer_membership.user_id)=(c.workspace_id,grant_peer.user_id)
  LEFT JOIN codesync.users peer ON peer.id=peer_membership.user_id AND peer.verified_at IS NOT NULL
  LEFT JOIN codesync.profiles profile ON profile.user_id=peer.id`;

export class ChannelsRepository {
  private readonly db: PoolClient;
  constructor(db: PoolClient) {
    this.db = db;
  }
  async hint(id: string, byMessage = false) {
    const sql = byMessage
      ? "SELECT c.id,c.workspace_id,c.project_id FROM codesync.messages m JOIN codesync.channels c ON c.id=m.channel_id WHERE m.id=$1"
      : "SELECT id,workspace_id,project_id FROM codesync.channels WHERE id=$1";
    return (
      await this.db.query<
        Pick<ChannelRow, "id" | "workspace_id" | "project_id">
      >(sql, [id])
    ).rows[0];
  }
  async channel(id: string, user: string, write = false) {
    return (
      await this.db.query<ChannelRow>(
        channelProjection +
          " WHERE c.id=$2" +
          (write ? " FOR UPDATE OF c" : ""),
        [user, id],
      )
    ).rows[0];
  }
  async list(
    user: string,
    input: z.infer<typeof catalogQuery>,
    manager: boolean,
    after: { at: string; id: string } | null,
    limit: number,
  ) {
    return (
      await this.db.query<ChannelRow>(
        channelProjection +
          `
      WHERE c.workspace_id=$2 AND ($3::text IS NULL OR c.type=$3) AND ($4::uuid IS NULL OR c.project_id=$4)
        AND (c.type='workspace' OR (c.type='project' AND ($5::boolean OR EXISTS (
          SELECT 1 FROM codesync.project_members q WHERE (q.workspace_id,q.project_id,q.user_id)=(c.workspace_id,c.project_id,$1)
        ))) OR (c.type='dm' AND grant_self.user_id IS NOT NULL AND $1 IN (c.dm_user_low_id,c.dm_user_high_id)))
        AND ($6::timestamptz IS NULL OR (c.created_at,c.id)<($6::timestamptz,$7::uuid))
      ORDER BY c.created_at DESC,c.id DESC LIMIT $8`,
        [
          user,
          input.workspace_id,
          input.type ?? null,
          input.project_id ?? null,
          manager,
          after?.at ?? null,
          after?.id ?? null,
          limit,
        ],
      )
    ).rows;
  }
  async create(
    workspace: string,
    project: string | null,
    type: "workspace" | "project",
    name: string,
    user: string,
  ) {
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO codesync.channels(id,workspace_id,project_id,type,name,name_key,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        id,
        workspace,
        project,
        type,
        name,
        name.toLowerCase().normalize("NFC"),
        user,
      ],
    );
    return id;
  }
  async dm(workspace: string, user: string, peer: string) {
    const pair = [user, peer].sort();
    const existing = (
      await this.db.query<{ id: string }>(
        `SELECT id FROM codesync.channels
      WHERE workspace_id=$1 AND type='dm' AND dm_user_low_id=$2 AND dm_user_high_id=$3`,
        [workspace, ...pair],
      )
    ).rows[0];
    if (existing) {
      await this.db.query(
        "INSERT INTO codesync.channel_members(workspace_id,channel_id,user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [workspace, existing.id, user],
      );
      return { id: existing.id, created: false };
    }
    const id = randomUUID();
    await this.db.query(
      `INSERT INTO codesync.channels(id,workspace_id,type,dm_user_low_id,dm_user_high_id,created_by)
      VALUES ($1,$2,'dm',$3,$4,$5)`,
      [id, workspace, ...pair, user],
    );
    await this.db.query(
      "INSERT INTO codesync.channel_members(workspace_id,channel_id,user_id) VALUES ($1,$2,$3),($1,$2,$4)",
      [workspace, id, user, peer],
    );
    return { id, created: true };
  }
  async peer(workspace: string, user: string) {
    return Boolean(
      (
        await this.db.query(
          `SELECT 1 FROM codesync.workspace_members m JOIN codesync.users u ON u.id=m.user_id
      WHERE m.workspace_id=$1 AND m.user_id=$2 AND u.verified_at IS NOT NULL`,
          [workspace, user],
        )
      ).rowCount,
    );
  }
  async archive(id: string, user: string) {
    await this.db.query(
      "UPDATE codesync.channels SET archived_at=greatest(clock_timestamp(),created_at),archived_by=$2 WHERE id=$1 AND archived_at IS NULL",
      [id, user],
    );
  }
  async message(id: string, channel: string) {
    return (
      await this.db.query<MessageRow>(
        "SELECT * FROM codesync.messages WHERE id=$1 AND channel_id=$2",
        [id, channel],
      )
    ).rows[0];
  }
  async prior(channel: string, user: string, key: string) {
    return (
      await this.db.query<MessageRow>(
        "SELECT * FROM codesync.messages WHERE channel_id=$1 AND author_id=$2 AND client_message_id=$3",
        [channel, user, key],
      )
    ).rows[0];
  }
  async history(
    channel: string,
    upper: string,
    before: string | null,
    limit: number,
  ) {
    return (
      await this.db.query<MessageRow>(
        `SELECT * FROM codesync.messages WHERE channel_id=$1 AND created_seq<=$2
      AND ($3::bigint IS NULL OR created_seq<$3) ORDER BY created_seq DESC LIMIT $4`,
        [channel, upper, before, limit],
      )
    ).rows;
  }
  async changes(channel: string, lower: string, upper: string, limit: number) {
    return (
      await this.db.query<MessageRow>(
        `SELECT * FROM codesync.messages WHERE channel_id=$1 AND change_seq>$2
      AND change_seq<=$3 ORDER BY change_seq LIMIT $4`,
        [channel, lower, upper, limit],
      )
    ).rows;
  }
  private async next(channel: string) {
    const {
      rows: [row],
    } = await this.db.query<{ last_change_seq: string }>(
      "UPDATE codesync.channels SET last_change_seq=last_change_seq+1 WHERE id=$1 RETURNING last_change_seq",
      [channel],
    );
    if (!row) throw new Error("Channel sequence is unavailable");
    return row.last_change_seq;
  }
  async send(
    channel: string,
    user: string,
    value: z.infer<typeof sendMessage>,
  ) {
    const seq = await this.next(channel);
    const {
      rows: [row],
    } = await this.db.query<MessageRow>(
      `INSERT INTO codesync.messages
      (id,channel_id,author_id,client_message_id,body,snippet_language,created_seq,change_seq)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
      [
        randomUUID(),
        channel,
        user,
        value.client_message_id,
        value.body,
        value.snippet_language,
        seq,
      ],
    );
    if (!row) throw new Error("Message insert returned no row");
    return row;
  }
  async update(message: MessageRow, content: Content | null) {
    const seq = await this.next(message.channel_id);
    const {
      rows: [row],
    } = await this.db.query<MessageRow>(
      `UPDATE codesync.messages SET body=$2,snippet_language=$3,
      version=version+1,change_seq=$4,
      edited_at=CASE WHEN $2::text IS NOT NULL THEN greatest(clock_timestamp(),created_at,edited_at) ELSE edited_at END,
      deleted_at=CASE WHEN $2::text IS NULL THEN greatest(clock_timestamp(),created_at,edited_at) ELSE NULL END
      WHERE id=$1 RETURNING *`,
      [
        message.id,
        content?.body ?? null,
        content?.snippet_language ?? null,
        seq,
      ],
    );
    if (!row) throw new Error("Message update returned no row");
    return row;
  }
}
