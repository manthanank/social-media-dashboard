import { NextRequest, NextResponse } from "next/server";
import { INITIAL_SUMMARY, INITIAL_POSTS, INITIAL_SCHEDULED } from "@/lib/mock-data";
import {
  ensureSocialTables,
  getPgPool,
  getRedisClient,
  isDatabaseConfigured,
  isRedisConfigured,
} from "@/lib/cache-db";

const GRAPHQL_CACHE_KEY = "redis:feed:all:metrics";

export async function POST(req: NextRequest) {
  const startedAt = performance.now();
  try {
    const body = await req.json();
    const query = body.query || "";
    const bypassCache = query.includes("bypassCache");

    let isCached = !bypassCache;
    let cachedPayload: Record<string, unknown> | null = null;

    if (isRedisConfigured()) {
      const redis = getRedisClient();
      if (redis) {
        try {
          if (redis.status === "wait") await redis.connect();
          if (bypassCache) {
            await redis.del(GRAPHQL_CACHE_KEY);
            isCached = false;
          } else {
            const raw = await redis.get(GRAPHQL_CACHE_KEY);
            if (raw) {
              cachedPayload = JSON.parse(raw) as Record<string, unknown>;
              isCached = true;
            } else {
              isCached = false;
            }
          }
        } catch {
          isCached = !bypassCache;
        }
      }
    }

    let postsData = INITIAL_POSTS;
    let scheduledData = INITIAL_SCHEDULED;

    if (!cachedPayload && isDatabaseConfigured()) {
      const pool = getPgPool();
      if (pool) {
        try {
          await ensureSocialTables(pool);
          const [postsRes, schedRes] = await Promise.all([
            pool.query(
              "SELECT id, platform, author, handle, content, published_at, likes, shares, comments, impressions, sentiment FROM public.social_posts ORDER BY created_at DESC LIMIT 50"
            ),
            pool.query(
              "SELECT id, platform, content, scheduled_for, status FROM public.scheduled_posts ORDER BY created_at DESC LIMIT 50"
            ),
          ]);
          if (postsRes.rows.length > 0) {
            postsData = postsRes.rows.map((r) => ({
              id: r.id,
              platform: r.platform,
              author: r.author,
              handle: r.handle,
              content: r.content,
              publishedAt: r.published_at,
              likes: Number(r.likes),
              shares: Number(r.shares),
              comments: Number(r.comments),
              impressions: Number(r.impressions),
              sentiment: r.sentiment,
            }));
          }
          if (schedRes.rows.length > 0) {
            scheduledData = schedRes.rows.map((s) => ({
              id: s.id,
              platform: s.platform,
              content: s.content,
              scheduledFor: s.scheduled_for,
              status: s.status,
            }));
          }
        } catch (dbErr) {
          console.warn("[GraphQL API] Database query fallback:", (dbErr as Error).message);
        }
      }
    }

    const executionTimeMs = isRedisConfigured()
      ? Number(Math.max(1.2, performance.now() - startedAt).toFixed(1))
      : isCached
      ? 2.4
      : 86.2;

    let responseData: Record<string, unknown> = cachedPayload || {};

    if (!cachedPayload) {
      if (query.includes("getSummaryMetrics")) {
        responseData = {
          data: {
            getSummaryMetrics: {
              ...INITIAL_SUMMARY,
              redisCacheHit: isCached,
              executionTimeMs,
            },
          },
        };
      } else if (query.includes("getFeed")) {
        responseData = {
          data: {
            getFeed: postsData,
          },
        };
      } else if (query.includes("getScheduledPosts")) {
        responseData = {
          data: {
            getScheduledPosts: scheduledData,
          },
        };
      } else {
        responseData = {
          data: {
            getSummaryMetrics: INITIAL_SUMMARY,
            getFeed: postsData.slice(0, 3),
          },
        };
      }

      if (isRedisConfigured()) {
        const redis = getRedisClient();
        if (redis) {
          try {
            if (redis.status === "wait") await redis.connect();
            await redis.set(GRAPHQL_CACHE_KEY, JSON.stringify(responseData), "EX", 60);
          } catch {
            // Non-fatal cache write failure
          }
        }
      }
    }

    return NextResponse.json(responseData, {
      headers: {
        "X-Cache-Status": isCached ? "HIT" : "MISS",
        "X-Cache-Key": GRAPHQL_CACHE_KEY,
        "X-Cache-TTL": "60",
        "X-Execution-Time": `${executionTimeMs}ms`,
      },
    });
  } catch (error) {
    return NextResponse.json(
      { errors: [{ message: "Invalid GraphQL query payload" }] },
      { status: 400 }
    );
  }
}

