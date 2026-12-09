import pg from "pg";
import type { Pool, PoolClient } from "pg";

type DatabaseConfig = {
  DATABASE_URL: string;
  DATABASE_TLS: boolean;
  DATABASE_POOL_MAX: number;
};
export function createPool(config: DatabaseConfig) {
  return new pg.Pool({
    connectionString: config.DATABASE_URL,
    ssl: config.DATABASE_TLS ? { rejectUnauthorized: true } : false,
    max: config.DATABASE_POOL_MAX,
    connectionTimeoutMillis: 2000,
    statement_timeout: 3000,
    idle_in_transaction_session_timeout: 6000,
    idleTimeoutMillis: 10000,
    options: "-c timezone=UTC",
  });
}

export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
