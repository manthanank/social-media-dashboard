import Redis from "ioredis";
import { Pool } from "pg";

const globalForInfra = globalThis as unknown as {
  redisClient: Redis | undefined;
  pgPool: Pool | undefined;
  socialTablesReady: boolean | undefined;
};

export const isRedisConfigured = (): boolean => {
  return Boolean(process.env.REDIS_URL && process.env.REDIS_URL.trim().length > 0);
};

export const isDatabaseConfigured = (): boolean => {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
};

export function getRedisClient(): Redis | null {
  if (!isRedisConfigured()) return null;
  if (!globalForInfra.redisClient) {
    globalForInfra.redisClient = new Redis(process.env.REDIS_URL as string, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      retryStrategy: () => null,
    });
    globalForInfra.redisClient.on("error", () => {
      // Handled gracefully by callers falling back to origin/in-memory
    });
  }
  return globalForInfra.redisClient;
}

export function getPgPool(): Pool | null {
  if (!isDatabaseConfigured()) return null;
  if (!globalForInfra.pgPool) {
    globalForInfra.pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 10,
    });
  }
  return globalForInfra.pgPool;
}

export async function ensureSocialTables(pool: Pool): Promise<void> {
  if (globalForInfra.socialTablesReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.social_posts (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      author TEXT NOT NULL,
      handle TEXT NOT NULL,
      content TEXT NOT NULL,
      published_at TEXT NOT NULL,
      likes INT DEFAULT 0,
      shares INT DEFAULT 0,
      comments INT DEFAULT 0,
      impressions INT DEFAULT 1,
      sentiment TEXT DEFAULT 'positive',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS public.scheduled_posts (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      content TEXT NOT NULL,
      scheduled_for TEXT NOT NULL,
      status TEXT DEFAULT 'queued',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  globalForInfra.socialTablesReady = true;
}
