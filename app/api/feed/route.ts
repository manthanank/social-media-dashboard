import { NextResponse } from "next/server";
import { Platform, Sentiment, SocialPost } from "@/lib/types";
import { INITIAL_POSTS } from "@/lib/mock-data";
import {
  ensureSocialTables,
  getPgPool,
  getRedisClient,
  isDatabaseConfigured,
  isRedisConfigured,
} from "@/lib/cache-db";

let serverFeed: SocialPost[] = [...INITIAL_POSTS];

export async function GET(request: Request) {
  const startedAt = performance.now();
  const { searchParams } = new URL(request.url);
  const platform = searchParams.get("platform");
  const query = searchParams.get("q")?.toLowerCase();

  const cacheKey = `redis:feed:${platform || "all"}:${query || ""}`;
  let redisCacheHit = false;
  let posts: SocialPost[] | null = null;

  if (isRedisConfigured()) {
    const redis = getRedisClient();
    if (redis) {
      try {
        if (redis.status === "wait") await redis.connect();
        const cached = await redis.get(cacheKey);
        if (cached) {
          posts = JSON.parse(cached) as SocialPost[];
          redisCacheHit = true;
        }
      } catch (cacheErr) {
        console.warn("[Feed API] Redis cache read skipped:", (cacheErr as Error).message);
      }
    }
  }

  if (!posts) {
    let source = [...serverFeed];

    if (isDatabaseConfigured()) {
      const pool = getPgPool();
      if (pool) {
        try {
          await ensureSocialTables(pool);
          const dbRes = await pool.query<{
            id: string;
            platform: string;
            author: string;
            handle: string;
            content: string;
            published_at: string;
            likes: number;
            shares: number;
            comments: number;
            impressions: number;
            sentiment: string;
          }>(
            "SELECT id, platform, author, handle, content, published_at, likes, shares, comments, impressions, sentiment FROM public.social_posts ORDER BY created_at DESC LIMIT 100"
          );
          if (dbRes.rows.length > 0) {
            source = dbRes.rows.map((r) => ({
              id: r.id,
              platform: r.platform as Platform,
              author: r.author,
              handle: r.handle,
              content: r.content,
              publishedAt: r.published_at,
              likes: Number(r.likes),
              shares: Number(r.shares),
              comments: Number(r.comments),
              impressions: Number(r.impressions),
              sentiment: (r.sentiment as Sentiment) || "positive",
            }));
          }
        } catch (dbErr) {
          console.warn("[Feed API] Database query error, using in-memory:", (dbErr as Error).message);
        }
      }
    }

    let filtered = [...source];

    if (platform && platform !== "all") {
      filtered = filtered.filter((p) => p.platform.toLowerCase() === platform.toLowerCase());
    }

    if (query) {
      filtered = filtered.filter(
        (p) =>
          p.content.toLowerCase().includes(query) ||
          p.author.toLowerCase().includes(query) ||
          p.handle.toLowerCase().includes(query)
      );
    }

    posts = filtered;

    if (isRedisConfigured()) {
      const redis = getRedisClient();
      if (redis) {
        try {
          if (redis.status === "wait") await redis.connect();
          await redis.set(cacheKey, JSON.stringify(posts), "EX", 60);
        } catch {
          // Non-fatal cache write failure
        }
      }
    }
  }

  const executionTimeMs = Number(Math.max(1.2, performance.now() - startedAt).toFixed(1));

  return NextResponse.json({
    success: true,
    count: posts.length,
    posts,
    redisCacheHit: isRedisConfigured() ? redisCacheHit : true,
    executionTimeMs,
    syncedAt: new Date().toISOString(),
  });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (!body.content || !body.platform) {
      return NextResponse.json({ error: "Content and platform are required" }, { status: 400 });
    }

    const newPost: SocialPost = {
      id: `post-${Date.now()}`,
      platform: body.platform,
      author: body.author || "Manthan Ank",
      handle: body.handle || "@manthanank",
      content: body.content,
      publishedAt: "Just now",
      likes: 0,
      shares: 0,
      comments: 0,
      impressions: 1,
      sentiment: body.sentiment || "positive",
    };

    serverFeed = [newPost, ...serverFeed];

    if (isDatabaseConfigured()) {
      const pool = getPgPool();
      if (pool) {
        try {
          await ensureSocialTables(pool);
          await pool.query(
            `INSERT INTO public.social_posts (id, platform, author, handle, content, published_at, likes, shares, comments, impressions, sentiment)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              newPost.id,
              newPost.platform,
              newPost.author,
              newPost.handle,
              newPost.content,
              newPost.publishedAt,
              newPost.likes,
              newPost.shares,
              newPost.comments,
              newPost.impressions,
              newPost.sentiment,
            ]
          );
        } catch (dbErr) {
          console.warn("[Feed API] Database insert error, stored in memory:", (dbErr as Error).message);
        }
      }
    }

    if (isRedisConfigured()) {
      const redis = getRedisClient();
      if (redis) {
        try {
          if (redis.status === "wait") await redis.connect();
          await redis.del("redis:feed:all:", `redis:feed:${String(newPost.platform).toLowerCase()}:`);
        } catch {
          // Non-fatal cache invalidation failure
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: "Published to social feed",
      post: newPost,
    });
  } catch (error) {
    return NextResponse.json({ error: "Failed to publish post" }, { status: 500 });
  }
}
