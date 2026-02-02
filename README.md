# Scraper Service

A generalized web scraping microservice powered by [Crawl4AI](https://github.com/unclecode/crawl4ai) and [Convex](https://convex.dev).

## Features

- **Schema-based extraction**: Define JSON schemas, get structured data
- **JavaScript rendering**: Full Playwright browser for dynamic content
- **Multi-page crawling**: Scrape homepage + additional pages in one request
- **LLM-powered extraction**: Uses Cloudflare Workers AI or OpenAI
- **Queue-based processing**: Async job queue with retries
- **Webhook notifications**: Get notified when jobs complete
- **Multi-tenant**: API key authentication with usage tracking
- **Cost-effective**: Self-hosted, no per-page fees (except LLM tokens)

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Client Applications                     │
│              (Wonderwall, Other Projects)                    │
└─────────────────────────────────┬───────────────────────────┘
                                  │ HTTP API
                                  ▼
┌─────────────────────────────────────────────────────────────┐
│                    Convex (API + Storage)                    │
│  • HTTP endpoints (/api/scrape, /api/job/:id)               │
│  • Job queue (scrapeJobs table)                             │
│  • Results storage (scrapeResults table)                    │
│  • API key management                                       │
└─────────────────────────────────┬───────────────────────────┘
                                  │ Worker API
                                  ▼
┌─────────────────────────────────────────────────────────────┐
│                 Crawl4AI Worker (Fly.io)                    │
│  • Polls job queue                                          │
│  • Playwright browser automation                            │
│  • LLM extraction (Cloudflare AI / OpenAI)                  │
│  • Submits results back to Convex                           │
└─────────────────────────────────────────────────────────────┘
```

## Quick Start

### 1. Deploy Convex Backend

```bash
cd scraper-service
bun install
bun convex dev  # or `bun convex deploy` for production
```

### 2. Create an API Key

```bash
bun convex run scraper:createApiKey '{"name": "wonderwall"}'
# Returns: { id: "...", key: "sk_abc123..." }
```

### 3. Set Environment Variables

Create `.env` in the worker directory:

```bash
CONVEX_HTTP_URL=https://successful-mandrill-388.convex.site
WORKER_SECRET=your-secret-here

# Cloudflare AI (recommended)
LLM_PROVIDER=cloudflare
CLOUDFLARE_ACCOUNT_ID=your-account-id
CLOUDFLARE_API_TOKEN=your-api-token

# OR OpenAI
# LLM_PROVIDER=openai
# OPENAI_API_KEY=sk-...
```

Also set `WORKER_SECRET` in Convex:

```bash
bun convex env set WORKER_SECRET your-secret-here
```

### 4. Deploy Worker to Fly.io

```bash
cd worker
fly launch  # First time only
fly secrets set CONVEX_HTTP_URL=https://successful-mandrill-388.convex.site
fly secrets set WORKER_SECRET=your-secret-here
fly secrets set CLOUDFLARE_ACCOUNT_ID=your-account-id
fly secrets set CLOUDFLARE_API_TOKEN=your-api-token
fly deploy
```

### 5. Test It

```bash
# Submit a job
curl -X POST https://successful-mandrill-388.convex.site/api/scrape \
  -H "Authorization: Bearer sk_abc123..." \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://example.com/careers",
    "schema": {
      "type": "object",
      "properties": {
        "jobs": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "title": {"type": "string"},
              "location": {"type": "string"}
            }
          }
        }
      }
    },
    "extraction_prompt": "Extract all job listings"
  }'

# Response: { "job_id": "abc123", "status": "queued" }

# Check status
curl https://successful-mandrill-388.convex.site/api/job/abc123 \
  -H "Authorization: Bearer sk_abc123..."
```

## API Reference

### POST /api/scrape

Submit a new scrape job.

**Request:**

```json
{
  "url": "https://example.com",
  "schema": { ... },                    // JSON Schema for extraction
  "extraction_prompt": "...",           // Natural language instruction
  "additional_pages": ["/about", ...],  // Optional: extra pages to crawl
  "options": {
    "waitFor": "networkidle",           // Wait condition
    "timeout": 30000,                   // Page timeout (ms)
    "screenshot": false                 // Capture screenshot
  },
  "webhook_url": "https://...",         // Optional: callback URL
  "webhook_secret": "...",              // Optional: HMAC signing key
  "priority": 5                         // 1-10, higher = more urgent
}
```

**Response:**

```json
{
  "job_id": "abc123",
  "status": "queued"
}
```

### GET /api/job/:jobId

Get job status and results.

**Response:**

```json
{
  "job_id": "abc123",
  "status": "completed",
  "url": "https://example.com",
  "result": { ... },                    // Extracted data matching schema
  "metadata": {
    "pages_fetched": 3,
    "tokens_used": 1250,
    "duration_ms": 8500
  },
  "raw_markdown": "...",                // Optional: raw page content
  "created_at": "2026-02-01T10:00:00Z",
  "completed_at": "2026-02-01T10:00:08Z"
}
```

### GET /api/stats

Get queue statistics.

### GET /api/usage

Get usage statistics for your API key.

## Bot Protection Detection

The scraper automatically detects when a page has bot protection (CAPTCHA, Cloudflare, access denied, etc.) and includes detection info in the response:

```json
{
  "result": {
    "your_extracted_data": "...",
    "_botProtection": {
      "detected": true,
      "type": "cloudflare",
      "confidence": "high",
      "indicators": [
        "pattern:cloudflare",
        "pattern:checking your browser",
        "navigation_timeout"
      ]
    }
  }
}
```

**Detection Types:**
- `cloudflare` - Cloudflare protection
- `captcha` - CAPTCHA challenge
- `access_denied` - Access denied/blocked
- `bot_detection` - Generic bot detection
- `unknown` - Unknown protection type

**Confidence Levels:**
- `high` - Multiple strong indicators detected
- `medium` - Some indicators detected
- `low` - Weak indicators
- `none` - No protection detected

**Common Indicators:**
- `navigation_timeout` - Page navigation timed out
- `navigation_blocked` - Navigation was blocked
- `empty_or_minimal_content` - Page returned little/no content
- `pattern:captcha` - CAPTCHA text detected
- `pattern:cloudflare` - Cloudflare markers detected
- `pattern:access denied` - Access denied text

When bot protection is detected, you may need to:
1. Use a residential proxy service
2. Use a commercial scraping API (ScrapingBee, Bright Data)
3. Check if the site has a public API

## Schema Examples

### Job Listings

```json
{
  "type": "object",
  "properties": {
    "jobs": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "title": { "type": "string" },
          "department": { "type": "string" },
          "location": { "type": "string" },
          "type": { "type": "string" },
          "url": { "type": "string" }
        }
      }
    }
  }
}
```

### Contact Information

```json
{
  "type": "object",
  "properties": {
    "company_name": { "type": "string" },
    "address": {
      "type": "object",
      "properties": {
        "street": { "type": "string" },
        "city": { "type": "string" },
        "state": { "type": "string" },
        "zip": { "type": "string" }
      }
    },
    "phone": { "type": "string" },
    "email": { "type": "string" },
    "leadership": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "name": { "type": "string" },
          "title": { "type": "string" }
        }
      }
    }
  }
}
```

## Webhooks

When a job completes, the service can POST to your webhook URL:

```json
{
  "job_id": "abc123",
  "status": "completed",
  "data": { ... },
  "timestamp": 1706788800
}
```

If you provide a `webhook_secret`, the payload is signed:

```
X-Webhook-Signature: sha256=abc123...
```

Verify with:

```python
import hmac
import hashlib

expected = hmac.new(
    secret.encode(),
    json.dumps(payload, sort_keys=True).encode(),
    hashlib.sha256
).hexdigest()

assert signature == expected
```

## Usage from Other Projects

### TypeScript/Convex

```typescript
const SCRAPER_URL = process.env.SCRAPER_API_URL;
const SCRAPER_KEY = process.env.SCRAPER_API_KEY;

async function scrapeWithSchema(url: string, schema: object, prompt?: string) {
  // Submit job
  const submitRes = await fetch(`${SCRAPER_URL}/api/scrape`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${SCRAPER_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ url, schema, extraction_prompt: prompt }),
  });
  const { job_id } = await submitRes.json();

  // Poll for result
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 2000));

    const resultRes = await fetch(`${SCRAPER_URL}/api/job/${job_id}`, {
      headers: { "Authorization": `Bearer ${SCRAPER_KEY}` },
    });
    const result = await resultRes.json();

    if (result.status === "completed") return result;
    if (result.status === "failed") throw new Error(result.error);
  }

  throw new Error("Timeout waiting for scrape result");
}
```

### Python

```python
import httpx
import time

class ScraperClient:
    def __init__(self, api_url: str, api_key: str):
        self.api_url = api_url
        self.headers = {"Authorization": f"Bearer {api_key}"}

    def scrape(self, url: str, schema: dict, prompt: str = None, timeout: int = 60):
        # Submit job
        res = httpx.post(
            f"{self.api_url}/api/scrape",
            headers=self.headers,
            json={"url": url, "schema": schema, "extraction_prompt": prompt},
        )
        job_id = res.json()["job_id"]

        # Poll for result
        start = time.time()
        while time.time() - start < timeout:
            res = httpx.get(
                f"{self.api_url}/api/job/{job_id}",
                headers=self.headers,
            )
            result = res.json()

            if result["status"] == "completed":
                return result["result"]
            if result["status"] == "failed":
                raise Exception(result.get("error", "Unknown error"))

            time.sleep(2)

        raise TimeoutError("Scrape job timed out")
```

## Cost Estimation

| Component | Cost | Notes |
|-----------|------|-------|
| Convex | Free tier | 100GB storage, 1M function calls |
| Fly.io Worker | ~$5-10/mo | 1 shared CPU, 1GB RAM |
| Cloudflare AI | ~$0.01/1k tokens | Llama 3.3 70B |
| **Total** | **~$5-15/mo** | For moderate usage |

## Extending

### Add Firecrawl as Fallback

```python
# In worker/main.py, add fallback provider
async def scrape_with_fallback(job):
    try:
        return await scrape_with_crawl4ai(job)
    except Exception as e:
        if FIRECRAWL_API_KEY:
            return await scrape_with_firecrawl(job)
        raise
```

### Add More LLM Providers

The worker uses [LiteLLM](https://github.com/BerriAI/litellm), supporting 100+ providers:

```python
# Anthropic Claude
llm_config = LLMConfig(
    provider="anthropic",
    model="claude-3-sonnet-20240229",
    api_token=os.environ["ANTHROPIC_API_KEY"],
)

# Local Ollama
llm_config = LLMConfig(
    provider="ollama",
    model="llama2",
    base_url="http://localhost:11434",
)
```

## Performance Tips

1. **Use `domcontentloaded`** instead of `networkidle` for faster scrapes:
   ```json
   { "options": { "waitFor": "domcontentloaded" } }
   ```

2. **Reduce delay** for mostly-static pages (default is 1000ms):
   ```json
   { "options": { "delay": 500 } }
   ```

3. **Increase timeout** for slow sites (default is 60s):
   ```json
   { "options": { "timeout": 90000 } }
   ```

## Troubleshooting

### Jobs stuck in "processing"

Jobs may get stuck if the worker crashes or restarts mid-job. Reset them:
```bash
npx convex run --prod scraper:resetStaleJobs
```

### Empty results

1. Check if `_botProtection.detected` is true - the site is blocking bots
2. Increase timeout - the page may need longer to load
3. Check the `raw_markdown` field - maybe the content structure changed

### Worker not picking up jobs

1. Check worker logs: `fly logs -a scraper-service-worker`
2. Verify WORKER_SECRET matches in both Convex and Fly.io
3. Restart the worker: `fly machines restart -a scraper-service-worker`

### High token usage

1. Use a more focused extraction prompt
2. Reduce pages scraped (`additional_pages`)
3. Consider using a smaller/faster model

## Wonderwall Integration

The scraper service is integrated with Wonderwall for job crawling:

```typescript
// In wonderwall/convex/scraperService.ts
import { internal } from "./_generated/api";

// The scrapeCareerPage action handles everything:
// 1. Submits job to scraper service
// 2. Polls for completion
// 3. Returns structured job data with bot protection info

const result = await ctx.runAction(
  internal.scraperService.scrapeCareerPage,
  { url: "https://example.com/careers" }
);

// result.jobs - array of extracted jobs
// result.botProtection - bot protection detection info
// result.success - whether scrape succeeded
```

Environment setup:
```bash
# In wonderwall
npx convex env set SCRAPER_SERVICE_API_KEY "sk_your_api_key"
```

## License

MIT
