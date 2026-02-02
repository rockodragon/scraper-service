import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

// Type declaration for Convex environment variables
declare const process: { env: Record<string, string | undefined> };

const http = httpRouter();

// ============================================
// CORS Headers
// ============================================

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders,
    },
  });
}

function errorResponse(message: string, status = 400) {
  return jsonResponse({ error: message }, status);
}

// ============================================
// Authentication Helper
// ============================================

async function authenticateRequest(
  ctx: Pick<ActionCtx, "runQuery">,
  request: Request,
): Promise<{ apiKey: { _id: Id<"apiKeys"> } } | { error: Response }> {
  const authHeader = request.headers.get("Authorization");

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return {
      error: errorResponse("Missing or invalid Authorization header", 401),
    };
  }

  const key = authHeader.substring(7);
  const apiKey = await ctx.runQuery(internal.scraper.validateApiKey, { key });

  if (!apiKey) {
    return { error: errorResponse("Invalid or inactive API key", 401) };
  }

  return { apiKey };
}

// ============================================
// Routes
// ============================================

// OPTIONS handler for CORS preflight
http.route({
  path: "/api/scrape",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: corsHeaders });
  }),
});

http.route({
  path: "/api/job/{jobId}",
  method: "OPTIONS",
  handler: httpAction(async () => {
    return new Response(null, { status: 204, headers: corsHeaders });
  }),
});

// POST /api/scrape - Submit a new scrape job
http.route({
  path: "/api/scrape",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    // Authenticate
    const auth = await authenticateRequest(ctx, request);
    if ("error" in auth) return auth.error;

    // Parse body
    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse("Invalid JSON body");
    }

    // Validate required fields
    if (!body.url || typeof body.url !== "string") {
      return errorResponse("Missing required field: url");
    }

    if (!body.schema) {
      return errorResponse("Missing required field: schema");
    }

    // Submit job
    try {
      const result = await ctx.runMutation(api.scraper.submitJob, {
        url: body.url,
        schema: body.schema,
        extractionPrompt: body.extraction_prompt || body.extractionPrompt,
        additionalPages: body.additional_pages || body.additionalPages,
        options: body.options,
        webhookUrl: body.webhook_url || body.webhookUrl,
        webhookSecret: body.webhook_secret || body.webhookSecret,
        priority: body.priority,
        apiKeyId: auth.apiKey._id,
      });

      return jsonResponse({
        job_id: result.jobId,
        status: result.status,
      });
    } catch (error) {
      console.error("Failed to submit job:", error);
      return errorResponse("Failed to submit job", 500);
    }
  }),
});

// GET /api/job/:jobId - Get job status and results
http.route({
  path: "/api/job/{jobId}",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    // Authenticate
    const auth = await authenticateRequest(ctx, request);
    if ("error" in auth) return auth.error;

    // Extract jobId from URL
    const url = new URL(request.url);
    const pathParts = url.pathname.split("/");
    const jobId = pathParts[pathParts.length - 1];

    if (!jobId) {
      return errorResponse("Missing job ID");
    }

    try {
      const job = await ctx.runQuery(api.scraper.getJob, {
        jobId: jobId as Id<"scrapeJobs">,
      });

      if (!job) {
        return errorResponse("Job not found", 404);
      }

      // Format response
      return jsonResponse({
        job_id: job._id,
        status: job.status,
        url: job.url,
        result: job.result?.data,
        metadata: job.result
          ? {
              pages_fetched: job.result.pagesFetched,
              tokens_used: job.result.tokensUsed,
              duration_ms: job.result.durationMs,
            }
          : undefined,
        raw_markdown: job.result?.rawMarkdown,
        error: job.result?.error || job.lastError,
        created_at: new Date(job.createdAt).toISOString(),
        started_at: job.startedAt
          ? new Date(job.startedAt).toISOString()
          : undefined,
        completed_at: job.completedAt
          ? new Date(job.completedAt).toISOString()
          : undefined,
      });
    } catch (error) {
      console.error("Failed to get job:", error);
      return errorResponse("Failed to get job", 500);
    }
  }),
});

// GET /api/job-status - Get job status via query param (workaround for path params)
http.route({
  path: "/api/job-status",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    // Authenticate
    const auth = await authenticateRequest(ctx, request);
    if ("error" in auth) return auth.error;

    // Extract jobId from query param
    const url = new URL(request.url);
    const jobId = url.searchParams.get("id");

    if (!jobId) {
      return errorResponse("Missing job ID query param");
    }

    try {
      const job = await ctx.runQuery(api.scraper.getJob, {
        jobId: jobId as Id<"scrapeJobs">,
      });

      if (!job) {
        return errorResponse("Job not found", 404);
      }

      // Format response
      return jsonResponse({
        job_id: job._id,
        status: job.status,
        url: job.url,
        result: job.result?.data,
        metadata: job.result
          ? {
              pages_fetched: job.result.pagesFetched,
              tokens_used: job.result.tokensUsed,
              duration_ms: job.result.durationMs,
            }
          : undefined,
        raw_markdown: job.result?.rawMarkdown,
        error: job.result?.error || job.lastError,
        created_at: new Date(job.createdAt).toISOString(),
        started_at: job.startedAt
          ? new Date(job.startedAt).toISOString()
          : undefined,
        completed_at: job.completedAt
          ? new Date(job.completedAt).toISOString()
          : undefined,
      });
    } catch (error) {
      console.error("Failed to get job:", error);
      return errorResponse("Failed to get job", 500);
    }
  }),
});

// GET /api/stats - Get queue statistics
http.route({
  path: "/api/stats",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    // Authenticate
    const auth = await authenticateRequest(ctx, request);
    if ("error" in auth) return auth.error;

    try {
      const stats = await ctx.runQuery(api.scraper.getQueueStats, {});
      return jsonResponse(stats);
    } catch (error) {
      console.error("Failed to get stats:", error);
      return errorResponse("Failed to get stats", 500);
    }
  }),
});

// GET /api/usage - Get usage statistics
http.route({
  path: "/api/usage",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    // Authenticate
    const auth = await authenticateRequest(ctx, request);
    if ("error" in auth) return auth.error;

    try {
      const usage = await ctx.runQuery(api.scraper.getUsageStats, {
        apiKeyId: auth.apiKey._id,
      });
      return jsonResponse(usage);
    } catch (error) {
      console.error("Failed to get usage:", error);
      return errorResponse("Failed to get usage", 500);
    }
  }),
});

// POST /api/worker/poll - Worker endpoint to get pending jobs
http.route({
  path: "/api/worker/poll",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    // Worker authentication via secret
    const workerSecret = request.headers.get("X-Worker-Secret");
    const expectedSecret = process.env.WORKER_SECRET;

    if (!expectedSecret || workerSecret !== expectedSecret) {
      return errorResponse("Unauthorized", 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const limit = body.limit || 5;
    const workerId = body.worker_id || "default";

    try {
      const jobs = await ctx.runQuery(internal.scraper.getPendingJobs, {
        limit,
      });

      if (jobs.length === 0) {
        return jsonResponse({ jobs: [] });
      }

      // Claim jobs
      const claimed = [];
      for (const job of jobs) {
        const result = await ctx.runMutation(internal.scraper.claimJob, {
          jobId: job._id,
          workerId,
        });

        if (result.claimed && result.job) {
          claimed.push({
            job_id: job._id,
            url: result.job.url,
            additional_pages: result.job.additionalPages,
            schema: result.job.schema,
            extraction_prompt: result.job.extractionPrompt,
            options: result.job.options,
          });
        }

        if (claimed.length >= limit) break;
      }

      return jsonResponse({ jobs: claimed });
    } catch (error) {
      console.error("Failed to poll jobs:", error);
      return errorResponse("Failed to poll jobs", 500);
    }
  }),
});

// POST /api/worker/result - Worker endpoint to submit results
http.route({
  path: "/api/worker/result",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    // Worker authentication
    const workerSecret = request.headers.get("X-Worker-Secret");
    const expectedSecret = process.env.WORKER_SECRET;

    if (!expectedSecret || workerSecret !== expectedSecret) {
      return errorResponse("Unauthorized", 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse("Invalid JSON body");
    }

    if (!body.job_id) {
      return errorResponse("Missing job_id");
    }

    try {
      // Build args, filtering out null/undefined for optional fields
      const args: {
        jobId: Id<"scrapeJobs">;
        data: string;
        pagesFetched: number;
        durationMs: number;
        rawMarkdown?: string;
        tokensUsed?: number;
        llmModel?: string;
        error?: string;
        errorStack?: string;
      } = {
        jobId: body.job_id as Id<"scrapeJobs">,
        data: JSON.stringify(body.data || {}),
        pagesFetched: body.pages_fetched || 0,
        durationMs: body.duration_ms || 0,
      };

      // Only include optional fields if they have values
      if (body.raw_markdown) args.rawMarkdown = body.raw_markdown;
      if (body.tokens_used != null) args.tokensUsed = body.tokens_used;
      if (body.llm_model) args.llmModel = body.llm_model;
      if (body.error) args.error = body.error;
      if (body.error_stack) args.errorStack = body.error_stack;

      await ctx.runMutation(internal.scraper.saveResult, args);

      return jsonResponse({ success: true });
    } catch (error) {
      console.error("Failed to save result:", error);
      return errorResponse("Failed to save result", 500);
    }
  }),
});

// POST /api/worker/requeue - Worker endpoint to requeue failed job
http.route({
  path: "/api/worker/requeue",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    // Worker authentication
    const workerSecret = request.headers.get("X-Worker-Secret");
    const expectedSecret = process.env.WORKER_SECRET;

    if (!expectedSecret || workerSecret !== expectedSecret) {
      return errorResponse("Unauthorized", 401);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse("Invalid JSON body");
    }

    if (!body.job_id || !body.error) {
      return errorResponse("Missing job_id or error");
    }

    try {
      const result = await ctx.runMutation(internal.scraper.requeueFailedJob, {
        jobId: body.job_id as Id<"scrapeJobs">,
        error: body.error,
      });

      return jsonResponse(result);
    } catch (error) {
      console.error("Failed to requeue job:", error);
      return errorResponse("Failed to requeue job", 500);
    }
  }),
});

// POST /api/worker/recover - Worker endpoint to recover stale jobs
http.route({
  path: "/api/worker/recover",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    // Worker authentication
    const workerSecret = request.headers.get("X-Worker-Secret");
    const expectedSecret = process.env.WORKER_SECRET;

    if (!expectedSecret || workerSecret !== expectedSecret) {
      return errorResponse("Unauthorized", 401);
    }

    try {
      const result = await ctx.runMutation(internal.scraper.resetStaleJobs, {});
      return jsonResponse(result);
    } catch (error) {
      console.error("Failed to recover stale jobs:", error);
      return errorResponse("Failed to recover stale jobs", 500);
    }
  }),
});

// Health check
http.route({
  path: "/health",
  method: "GET",
  handler: httpAction(async () => {
    return jsonResponse({ status: "ok", timestamp: new Date().toISOString() });
  }),
});

export default http;
