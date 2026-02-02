/**
 * Scraper Service Client
 *
 * Copy this file into your project to use the scraper microservice.
 *
 * Usage:
 *   const scraper = new ScraperClient(SCRAPER_URL, SCRAPER_API_KEY);
 *   const result = await scraper.scrape({
 *     url: "https://example.com/careers",
 *     schema: jobSchema,
 *     prompt: "Extract all job listings",
 *   });
 */

export interface ScrapeOptions {
  url: string;
  schema: Record<string, unknown>;
  prompt?: string;
  additionalPages?: string[];
  options?: {
    waitFor?: string | number;
    timeout?: number;
    screenshot?: boolean;
  };
  webhookUrl?: string;
  webhookSecret?: string;
  priority?: number;
}

export interface ScrapeResult<T = unknown> {
  jobId: string;
  status: "queued" | "processing" | "completed" | "failed";
  url: string;
  result?: T;
  metadata?: {
    pagesFetched: number;
    tokensUsed?: number;
    durationMs: number;
  };
  rawMarkdown?: string;
  error?: string;
  createdAt: string;
  completedAt?: string;
}

export class ScraperClient {
  private apiUrl: string;
  private apiKey: string;

  constructor(apiUrl: string, apiKey: string) {
    this.apiUrl = apiUrl.replace(/\/$/, "");
    this.apiKey = apiKey;
  }

  private async fetch(
    path: string,
    options: RequestInit = {},
  ): Promise<Response> {
    return fetch(`${this.apiUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
  }

  /**
   * Submit a scrape job and return immediately with job ID
   */
  async submitJob(options: ScrapeOptions): Promise<{ jobId: string }> {
    const response = await this.fetch("/api/scrape", {
      method: "POST",
      body: JSON.stringify({
        url: options.url,
        schema: options.schema,
        extraction_prompt: options.prompt,
        additional_pages: options.additionalPages,
        options: options.options,
        webhook_url: options.webhookUrl,
        webhook_secret: options.webhookSecret,
        priority: options.priority,
      }),
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Failed to submit scrape job");
    }

    const data = await response.json();
    return { jobId: data.job_id };
  }

  /**
   * Get the status and result of a job
   */
  async getJob<T = unknown>(jobId: string): Promise<ScrapeResult<T>> {
    const response = await this.fetch(`/api/job/${jobId}`);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Failed to get job");
    }

    const data = await response.json();
    return {
      jobId: data.job_id,
      status: data.status,
      url: data.url,
      result: data.result,
      metadata: data.metadata
        ? {
            pagesFetched: data.metadata.pages_fetched,
            tokensUsed: data.metadata.tokens_used,
            durationMs: data.metadata.duration_ms,
          }
        : undefined,
      rawMarkdown: data.raw_markdown,
      error: data.error,
      createdAt: data.created_at,
      completedAt: data.completed_at,
    };
  }

  /**
   * Submit a job and poll until it completes
   */
  async scrape<T = unknown>(
    options: ScrapeOptions,
    pollInterval = 2000,
    timeout = 120000,
  ): Promise<ScrapeResult<T>> {
    const { jobId } = await this.submitJob(options);

    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
      const result = await this.getJob<T>(jobId);

      if (result.status === "completed") {
        return result;
      }

      if (result.status === "failed") {
        throw new Error(result.error || "Scrape job failed");
      }

      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    throw new Error(`Scrape job timed out after ${timeout}ms`);
  }

  /**
   * Get queue statistics
   */
  async getStats(): Promise<{
    total: number;
    queued: number;
    processing: number;
    completed: number;
    failed: number;
  }> {
    const response = await this.fetch("/api/stats");

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Failed to get stats");
    }

    return response.json();
  }

  /**
   * Get usage statistics for your API key
   */
  async getUsage(): Promise<{
    total: { jobs: number; pages: number; tokens: number; successRate: number };
    last24h: { jobs: number; pages: number; tokens: number };
    lastWeek: { jobs: number; pages: number; tokens: number };
  }> {
    const response = await this.fetch("/api/usage");

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Failed to get usage");
    }

    return response.json();
  }
}

// ============================================
// Example Schemas
// ============================================

export const jobListingSchema = {
  type: "object",
  properties: {
    jobs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          department: { type: "string" },
          location: { type: "string" },
          type: { type: "string" },
          salary: { type: "string" },
          url: { type: "string" },
          description: { type: "string" },
        },
      },
    },
    total_count: { type: "number" },
  },
};

export const organizationInfoSchema = {
  type: "object",
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    address: {
      type: "object",
      properties: {
        street: { type: "string" },
        city: { type: "string" },
        state: { type: "string" },
        zip: { type: "string" },
        country: { type: "string" },
      },
    },
    contact: {
      type: "object",
      properties: {
        phone: { type: "string" },
        email: { type: "string" },
        contactFormUrl: { type: "string" },
      },
    },
    leadership: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          title: { type: "string" },
          bio: { type: "string" },
        },
      },
    },
    socialMedia: {
      type: "object",
      properties: {
        linkedin: { type: "string" },
        twitter: { type: "string" },
        facebook: { type: "string" },
        instagram: { type: "string" },
      },
    },
  },
};

export const productListingSchema = {
  type: "object",
  properties: {
    products: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          price: { type: "string" },
          description: { type: "string" },
          imageUrl: { type: "string" },
          url: { type: "string" },
          inStock: { type: "boolean" },
        },
      },
    },
  },
};

// ============================================
// Usage Example
// ============================================

/*
import { ScraperClient, jobListingSchema } from "./client";

const scraper = new ScraperClient(
  process.env.SCRAPER_API_URL!,
  process.env.SCRAPER_API_KEY!
);

// Synchronous (poll until done)
const result = await scraper.scrape({
  url: "https://company.com/careers",
  schema: jobListingSchema,
  prompt: "Extract all job listings with title, location, and salary",
  additionalPages: ["/jobs", "/careers/openings"],
});

console.log(result.result.jobs);

// Async with webhook
const { jobId } = await scraper.submitJob({
  url: "https://company.com/careers",
  schema: jobListingSchema,
  webhookUrl: "https://myapp.com/webhooks/scraper",
  webhookSecret: "my-secret",
});

// Check later
const status = await scraper.getJob(jobId);
*/
