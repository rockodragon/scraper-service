import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  // API keys for multi-tenant access
  apiKeys: defineTable({
    key: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    rateLimitPerMinute: v.number(),
    monthlyQuota: v.optional(v.number()),
    usedThisMonth: v.number(),
    isActive: v.boolean(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
  })
    .index("by_key", ["key"])
    .index("by_isActive", ["isActive"]),

  // Scrape job queue
  scrapeJobs: defineTable({
    // Authentication
    apiKeyId: v.optional(v.id("apiKeys")),

    // Request
    url: v.string(),
    additionalPages: v.optional(v.array(v.string())),
    schema: v.string(), // JSON stringified schema
    extractionPrompt: v.optional(v.string()),
    options: v.optional(v.string()), // JSON stringified options

    // Callbacks
    webhookUrl: v.optional(v.string()),
    webhookSecret: v.optional(v.string()),

    // Status
    status: v.string(), // queued | processing | completed | failed
    priority: v.number(), // Higher = more urgent

    // Processing metadata
    workerId: v.optional(v.string()),
    attempts: v.number(),
    maxAttempts: v.number(),
    lastError: v.optional(v.string()),

    // Timing
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
  })
    .index("by_status", ["status"])
    .index("by_status_priority", ["status", "priority"])
    .index("by_apiKey", ["apiKeyId"])
    .index("by_createdAt", ["createdAt"]),

  // Scrape results
  scrapeResults: defineTable({
    jobId: v.id("scrapeJobs"),

    // Extracted data
    data: v.string(), // JSON stringified result matching schema

    // Raw content (for debugging/reprocessing)
    rawMarkdown: v.optional(v.string()),
    screenshotId: v.optional(v.id("_storage")),

    // Metadata
    pagesFetched: v.number(),
    tokensUsed: v.optional(v.number()),
    durationMs: v.number(),
    llmModel: v.optional(v.string()),

    // Error info (for failed jobs)
    error: v.optional(v.string()),
    errorStack: v.optional(v.string()),

    createdAt: v.number(),
  }).index("by_jobId", ["jobId"]),

  // Usage tracking
  usageLogs: defineTable({
    apiKeyId: v.id("apiKeys"),
    jobId: v.id("scrapeJobs"),
    pagesFetched: v.number(),
    tokensUsed: v.number(),
    durationMs: v.number(),
    success: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_apiKey", ["apiKeyId"])
    .index("by_apiKey_createdAt", ["apiKeyId", "createdAt"]),
});
