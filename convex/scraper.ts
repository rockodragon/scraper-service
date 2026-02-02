import { v } from "convex/values";
import {
  query,
  mutation,
  action,
  internalQuery,
  internalMutation,
} from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";

// ============================================
// API Key Management
// ============================================

export const createApiKey = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    rateLimitPerMinute: v.optional(v.number()),
    monthlyQuota: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const key = `sk_${generateRandomString(32)}`;

    const id = await ctx.db.insert("apiKeys", {
      key,
      name: args.name,
      description: args.description,
      rateLimitPerMinute: args.rateLimitPerMinute ?? 60,
      monthlyQuota: args.monthlyQuota,
      usedThisMonth: 0,
      isActive: true,
      createdAt: Date.now(),
    });

    return { id, key };
  },
});

export const listApiKeys = query({
  args: {},
  handler: async (ctx) => {
    const keys = await ctx.db
      .query("apiKeys")
      .withIndex("by_isActive", (q) => q.eq("isActive", true))
      .collect();

    // Don't expose full keys
    return keys.map((k) => ({
      ...k,
      key: `${k.key.substring(0, 7)}...${k.key.substring(k.key.length - 4)}`,
    }));
  },
});

export const validateApiKey = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, args) => {
    const apiKey = await ctx.db
      .query("apiKeys")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .first();

    if (!apiKey || !apiKey.isActive) {
      return null;
    }

    // Check monthly quota
    if (apiKey.monthlyQuota && apiKey.usedThisMonth >= apiKey.monthlyQuota) {
      return null;
    }

    return apiKey;
  },
});

// ============================================
// Job Management
// ============================================

export const submitJob = mutation({
  args: {
    url: v.string(),
    schema: v.any(),
    extractionPrompt: v.optional(v.string()),
    additionalPages: v.optional(v.array(v.string())),
    options: v.optional(
      v.object({
        waitFor: v.optional(v.union(v.string(), v.number())),
        timeout: v.optional(v.number()),
        screenshot: v.optional(v.boolean()),
        proxy: v.optional(v.string()),
        headers: v.optional(v.any()),
      }),
    ),
    webhookUrl: v.optional(v.string()),
    webhookSecret: v.optional(v.string()),
    priority: v.optional(v.number()),
    apiKeyId: v.optional(v.id("apiKeys")),
  },
  handler: async (ctx, args) => {
    const jobId = await ctx.db.insert("scrapeJobs", {
      apiKeyId: args.apiKeyId,
      url: args.url,
      additionalPages: args.additionalPages,
      schema: JSON.stringify(args.schema),
      extractionPrompt: args.extractionPrompt,
      options: args.options ? JSON.stringify(args.options) : undefined,
      webhookUrl: args.webhookUrl,
      webhookSecret: args.webhookSecret,
      status: "queued",
      priority: args.priority ?? 5,
      attempts: 0,
      maxAttempts: 3,
      createdAt: Date.now(),
    });

    return { jobId, status: "queued" };
  },
});

export const getJob = query({
  args: { jobId: v.id("scrapeJobs") },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return null;

    const result = await ctx.db
      .query("scrapeResults")
      .withIndex("by_jobId", (q) => q.eq("jobId", args.jobId))
      .first();

    return {
      ...job,
      schema: JSON.parse(job.schema),
      options: job.options ? JSON.parse(job.options) : undefined,
      result: result
        ? {
            data: JSON.parse(result.data),
            rawMarkdown: result.rawMarkdown,
            pagesFetched: result.pagesFetched,
            tokensUsed: result.tokensUsed,
            durationMs: result.durationMs,
            error: result.error,
          }
        : undefined,
    };
  },
});

export const getJobStatus = query({
  args: { jobId: v.id("scrapeJobs") },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return null;

    return {
      jobId: job._id,
      status: job.status,
      attempts: job.attempts,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      lastError: job.lastError,
    };
  },
});

// ============================================
// Queue Processing (called by worker)
// ============================================

export const getPendingJobs = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, args) => {
    const jobs = await ctx.db
      .query("scrapeJobs")
      .withIndex("by_status", (q) => q.eq("status", "queued"))
      .take(args.limit * 2);

    // Sort by priority (higher first) and return
    return jobs.sort((a, b) => b.priority - a.priority).slice(0, args.limit);
  },
});

export const claimJob = internalMutation({
  args: {
    jobId: v.id("scrapeJobs"),
    workerId: v.string(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job || job.status !== "queued") {
      return { claimed: false };
    }

    await ctx.db.patch(args.jobId, {
      status: "processing",
      workerId: args.workerId,
      startedAt: Date.now(),
      attempts: job.attempts + 1,
    });

    return {
      claimed: true,
      job: {
        ...job,
        schema: JSON.parse(job.schema),
        options: job.options ? JSON.parse(job.options) : undefined,
      },
    };
  },
});

export const saveResult = internalMutation({
  args: {
    jobId: v.id("scrapeJobs"),
    data: v.string(),
    rawMarkdown: v.optional(v.string()),
    pagesFetched: v.number(),
    tokensUsed: v.optional(v.number()),
    durationMs: v.number(),
    llmModel: v.optional(v.string()),
    error: v.optional(v.string()),
    errorStack: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return;

    // Save result
    await ctx.db.insert("scrapeResults", {
      jobId: args.jobId,
      data: args.data,
      rawMarkdown: args.rawMarkdown,
      pagesFetched: args.pagesFetched,
      tokensUsed: args.tokensUsed,
      durationMs: args.durationMs,
      llmModel: args.llmModel,
      error: args.error,
      errorStack: args.errorStack,
      createdAt: Date.now(),
    });

    // Update job status
    const status = args.error ? "failed" : "completed";
    await ctx.db.patch(args.jobId, {
      status,
      completedAt: Date.now(),
      lastError: args.error,
    });

    // Log usage if has API key
    if (job.apiKeyId) {
      await ctx.db.insert("usageLogs", {
        apiKeyId: job.apiKeyId,
        jobId: args.jobId,
        pagesFetched: args.pagesFetched,
        tokensUsed: args.tokensUsed ?? 0,
        durationMs: args.durationMs,
        success: !args.error,
        createdAt: Date.now(),
      });

      // Update usage counter
      const apiKey = await ctx.db.get(job.apiKeyId);
      if (apiKey) {
        await ctx.db.patch(job.apiKeyId, {
          usedThisMonth: apiKey.usedThisMonth + 1,
          lastUsedAt: Date.now(),
        });
      }
    }
  },
});

export const requeueFailedJob = internalMutation({
  args: {
    jobId: v.id("scrapeJobs"),
    error: v.string(),
  },
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.jobId);
    if (!job) return { requeued: false };

    if (job.attempts >= job.maxAttempts) {
      await ctx.db.patch(args.jobId, {
        status: "failed",
        completedAt: Date.now(),
        lastError: args.error,
      });
      return { requeued: false, reason: "max_attempts_reached" };
    }

    await ctx.db.patch(args.jobId, {
      status: "queued",
      workerId: undefined,
      lastError: args.error,
    });

    return { requeued: true };
  },
});

// ============================================
// Stats & Monitoring
// ============================================

export const getQueueStats = query({
  args: {},
  handler: async (ctx) => {
    const allJobs = await ctx.db.query("scrapeJobs").collect();

    const byStatus = allJobs.reduce(
      (acc, job) => {
        acc[job.status] = (acc[job.status] || 0) + 1;
        return acc;
      },
      {} as Record<string, number>,
    );

    const recentCompleted = allJobs
      .filter((j) => j.status === "completed" && j.completedAt)
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0))
      .slice(0, 10);

    const recentFailed = allJobs
      .filter((j) => j.status === "failed")
      .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0))
      .slice(0, 10);

    return {
      total: allJobs.length,
      queued: byStatus["queued"] || 0,
      processing: byStatus["processing"] || 0,
      completed: byStatus["completed"] || 0,
      failed: byStatus["failed"] || 0,
      recentCompleted: recentCompleted.map((j) => ({
        id: j._id,
        url: j.url,
        completedAt: j.completedAt,
      })),
      recentFailed: recentFailed.map((j) => ({
        id: j._id,
        url: j.url,
        error: j.lastError,
      })),
    };
  },
});

export const getUsageStats = query({
  args: { apiKeyId: v.optional(v.id("apiKeys")) },
  handler: async (ctx, args) => {
    let logs;
    if (args.apiKeyId) {
      logs = await ctx.db
        .query("usageLogs")
        .withIndex("by_apiKey", (q) => q.eq("apiKeyId", args.apiKeyId!))
        .collect();
    } else {
      logs = await ctx.db.query("usageLogs").collect();
    }

    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    const weekAgo = now - 7 * 24 * 60 * 60 * 1000;

    const last24h = logs.filter((l) => l.createdAt > dayAgo);
    const lastWeek = logs.filter((l) => l.createdAt > weekAgo);

    return {
      total: {
        jobs: logs.length,
        pages: logs.reduce((sum, l) => sum + l.pagesFetched, 0),
        tokens: logs.reduce((sum, l) => sum + l.tokensUsed, 0),
        successRate:
          logs.length > 0
            ? (logs.filter((l) => l.success).length / logs.length) * 100
            : 0,
      },
      last24h: {
        jobs: last24h.length,
        pages: last24h.reduce((sum, l) => sum + l.pagesFetched, 0),
        tokens: last24h.reduce((sum, l) => sum + l.tokensUsed, 0),
      },
      lastWeek: {
        jobs: lastWeek.length,
        pages: lastWeek.reduce((sum, l) => sum + l.pagesFetched, 0),
        tokens: lastWeek.reduce((sum, l) => sum + l.tokensUsed, 0),
      },
    };
  },
});

// ============================================
// Helpers
// ============================================

function generateRandomString(length: number): string {
  const chars =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let result = "";
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}
