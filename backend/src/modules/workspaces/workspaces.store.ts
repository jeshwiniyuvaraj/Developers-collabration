import type { Pool, PoolClient } from "pg";
import { transaction } from "../../database/pool.ts";
import { InvitationRepository } from "./invitations.repository.ts";
import { WorkspaceRepository } from "./workspaces.repository.ts";
import type { Database } from "./workspaces.repository.ts";

export type WorkspaceData = Pick<
  WorkspaceRepository,
  keyof WorkspaceRepository
>;
export type InvitationData = Pick<
  InvitationRepository,
  keyof InvitationRepository
>;
type Work<T> = (
  workspaces: WorkspaceData,
  invitations: InvitationData,
  client: PoolClient,
) => Promise<T>;

export type WorkspaceStore = {
  workspaces: Pick<WorkspaceData, "details" | "list">;
  invitations: Pick<InvitationData, "cleanup" | "current">;
  read<T>(work: Work<T>): Promise<T>;
  write<T>(work: Work<T>): Promise<T>;
};

function repositories(db: Database) {
  return [new WorkspaceRepository(db), new InvitationRepository(db)] as const;
}

export function workspaceStore(pool: Pool): WorkspaceStore {
  const [workspaces, invitations] = repositories(pool);
  return {
    workspaces,
    invitations,
    read(work) {
      return transaction(pool, async (client) => {
        await client.query(
          "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        return work(...repositories(client), client);
      });
    },
    write(work) {
      return transaction(pool, (client) =>
        work(...repositories(client), client),
      );
    },
  };
}
