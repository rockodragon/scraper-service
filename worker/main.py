"""
Crawl4AI Worker Service

Polls the Convex queue for scrape jobs, processes them with Crawl4AI,
and submits results back to Convex.
"""

import asyncio
import json
import os
import time
import hashlib
import hmac
from typing import Optional
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, BackgroundTasks, HTTPException
from pydantic import BaseModel
from dotenv import load_dotenv

# Crawl4AI imports
from crawl4ai import AsyncWebCrawler, CrawlerRunConfig, BrowserConfig
from crawl4ai.extraction_strategy import LLMExtractionStrategy
from crawl4ai.async_configs import LLMConfig

load_dotenv()

# ============================================
# Configuration
# ============================================

CONVEX_URL = os.environ.get("CONVEX_URL", "")
CONVEX_HTTP_URL = os.environ.get("CONVEX_HTTP_URL", "")  # e.g., https://your-app.convex.site
WORKER_SECRET = os.environ.get("WORKER_SECRET", "")
WORKER_ID = os.environ.get("WORKER_ID", f"worker-{os.getpid()}")

# LLM Configuration (Cloudflare AI or OpenAI)
LLM_PROVIDER = os.environ.get("LLM_PROVIDER", "cloudflare")  # cloudflare | openai
CF_ACCOUNT_ID = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
CF_API_TOKEN = os.environ.get("CLOUDFLARE_API_TOKEN", "")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")

# Polling configuration
POLL_INTERVAL = int(os.environ.get("POLL_INTERVAL", "5"))
BATCH_SIZE = int(os.environ.get("BATCH_SIZE", "3"))

# ============================================
# Models
# ============================================

class ScrapeJob(BaseModel):
    job_id: str
    url: str
    additional_pages: Optional[list[str]] = None
    schema: dict
    extraction_prompt: Optional[str] = None
    options: Optional[dict] = None

class ProcessRequest(BaseModel):
    """Direct HTTP trigger for a job"""
    job_id: str
    url: str
    additional_pages: Optional[list[str]] = None
    schema: dict
    extraction_prompt: Optional[str] = None
    options: Optional[dict] = None

# ============================================
# Convex Client
# ============================================

class ConvexClient:
    def __init__(self, http_url: str, worker_secret: str):
        self.http_url = http_url.rstrip("/")
        self.worker_secret = worker_secret
        self.client = httpx.AsyncClient(timeout=60.0)

    async def poll_jobs(self, limit: int = 5) -> list[dict]:
        """Poll for pending jobs"""
        response = await self.client.post(
            f"{self.http_url}/api/worker/poll",
            headers={"X-Worker-Secret": self.worker_secret},
            json={"limit": limit, "worker_id": WORKER_ID},
        )
        response.raise_for_status()
        return response.json().get("jobs", [])

    async def submit_result(
        self,
        job_id: str,
        data: dict,
        raw_markdown: Optional[str] = None,
        pages_fetched: int = 0,
        tokens_used: Optional[int] = None,
        duration_ms: int = 0,
        llm_model: Optional[str] = None,
        error: Optional[str] = None,
        error_stack: Optional[str] = None,
    ):
        """Submit job results"""
        response = await self.client.post(
            f"{self.http_url}/api/worker/result",
            headers={"X-Worker-Secret": self.worker_secret},
            json={
                "job_id": job_id,
                "data": data,
                "raw_markdown": raw_markdown,
                "pages_fetched": pages_fetched,
                "tokens_used": tokens_used,
                "duration_ms": duration_ms,
                "llm_model": llm_model,
                "error": error,
                "error_stack": error_stack,
            },
        )
        response.raise_for_status()

    async def requeue_job(self, job_id: str, error: str):
        """Requeue a failed job"""
        response = await self.client.post(
            f"{self.http_url}/api/worker/requeue",
            headers={"X-Worker-Secret": self.worker_secret},
            json={"job_id": job_id, "error": error},
        )
        response.raise_for_status()
        return response.json()

    async def close(self):
        await self.client.aclose()

# ============================================
# Webhook Sender
# ============================================

async def send_webhook(
    url: str,
    secret: Optional[str],
    job_id: str,
    status: str,
    data: dict,
):
    """Send webhook notification"""
    payload = {
        "job_id": job_id,
        "status": status,
        "data": data,
        "timestamp": time.time(),
    }

    headers = {"Content-Type": "application/json"}

    if secret:
        # Sign the payload
        payload_bytes = json.dumps(payload, sort_keys=True).encode()
        signature = hmac.new(
            secret.encode(), payload_bytes, hashlib.sha256
        ).hexdigest()
        headers["X-Webhook-Signature"] = signature

    async with httpx.AsyncClient() as client:
        try:
            await client.post(url, json=payload, headers=headers, timeout=10.0)
        except Exception as e:
            print(f"Webhook failed: {e}")

# ============================================
# LLM Configuration
# ============================================

def get_llm_config() -> LLMConfig:
    """Get LLM configuration based on environment"""
    if LLM_PROVIDER == "cloudflare" and CF_ACCOUNT_ID and CF_API_TOKEN:
        return LLMConfig(
            provider="cloudflare/workers-ai",
            model="@cf/meta/llama-3.3-70b-instruct-fp8-fast",
            api_token=CF_API_TOKEN,
            extra_args={"account_id": CF_ACCOUNT_ID},
        )
    elif OPENAI_API_KEY:
        return LLMConfig(
            provider="openai",
            model="gpt-4o-mini",
            api_token=OPENAI_API_KEY,
        )
    else:
        raise ValueError("No LLM provider configured")

# ============================================
# Scraper
# ============================================

async def process_scrape_job(job: ScrapeJob, convex: ConvexClient) -> dict:
    """Process a single scrape job"""
    start_time = time.time()
    pages_fetched = 0
    tokens_used = 0
    llm_model = None

    try:
        # Get LLM config
        llm_config = get_llm_config()
        llm_model = llm_config.model

        # Configure extraction strategy
        extraction_strategy = LLMExtractionStrategy(
            llm_config=llm_config,
            schema=job.schema,
            extraction_type="schema",
            instruction=job.extraction_prompt or "Extract data according to the provided schema",
        )

        # Parse options
        options = job.options or {}
        wait_for = options.get("waitFor", options.get("wait_for", "networkidle"))
        timeout = options.get("timeout", 30000)

        # Configure crawler
        browser_config = BrowserConfig(
            headless=True,
            verbose=False,
        )

        crawler_config = CrawlerRunConfig(
            extraction_strategy=extraction_strategy,
            wait_until=wait_for if isinstance(wait_for, str) else "networkidle",
            page_timeout=timeout,
        )

        # Crawl pages
        all_results = []
        all_markdown = []

        async with AsyncWebCrawler(config=browser_config) as crawler:
            # Main URL
            print(f"[{job.job_id}] Crawling: {job.url}")
            result = await crawler.arun(url=job.url, config=crawler_config)
            all_results.append(result)
            pages_fetched += 1

            if result.markdown:
                all_markdown.append(f"=== {job.url} ===\n{result.markdown}")

            # Additional pages
            if job.additional_pages:
                base_url = job.url.rstrip("/").rsplit("/", 1)[0]
                for page in job.additional_pages:
                    page_url = f"{base_url}{page}" if page.startswith("/") else page
                    try:
                        print(f"[{job.job_id}] Crawling additional: {page_url}")
                        page_result = await crawler.arun(url=page_url, config=crawler_config)
                        all_results.append(page_result)
                        pages_fetched += 1

                        if page_result.markdown:
                            all_markdown.append(f"=== {page_url} ===\n{page_result.markdown}")
                    except Exception as e:
                        print(f"[{job.job_id}] Failed to crawl {page_url}: {e}")

        # Merge extracted data
        combined_data = {}
        for result in all_results:
            if result.extracted_content:
                try:
                    extracted = (
                        json.loads(result.extracted_content)
                        if isinstance(result.extracted_content, str)
                        else result.extracted_content
                    )
                    # Merge arrays, update objects
                    for key, value in extracted.items():
                        if key in combined_data:
                            if isinstance(value, list) and isinstance(combined_data[key], list):
                                combined_data[key].extend(value)
                            elif isinstance(value, dict) and isinstance(combined_data[key], dict):
                                combined_data[key].update(value)
                            else:
                                combined_data[key] = value
                        else:
                            combined_data[key] = value
                except (json.JSONDecodeError, TypeError):
                    pass

        duration_ms = int((time.time() - start_time) * 1000)
        combined_markdown = "\n\n---\n\n".join(all_markdown)

        # Submit result
        await convex.submit_result(
            job_id=job.job_id,
            data=combined_data,
            raw_markdown=combined_markdown[:50000] if combined_markdown else None,
            pages_fetched=pages_fetched,
            tokens_used=tokens_used,
            duration_ms=duration_ms,
            llm_model=llm_model,
        )

        print(f"[{job.job_id}] Completed in {duration_ms}ms, {pages_fetched} pages")
        return {"success": True, "data": combined_data}

    except Exception as e:
        duration_ms = int((time.time() - start_time) * 1000)
        error_msg = str(e)
        print(f"[{job.job_id}] Failed: {error_msg}")

        # Try to requeue
        requeue_result = await convex.requeue_job(job.job_id, error_msg)

        if not requeue_result.get("requeued"):
            # Max attempts reached, save as failed
            await convex.submit_result(
                job_id=job.job_id,
                data={},
                pages_fetched=pages_fetched,
                duration_ms=duration_ms,
                error=error_msg,
            )

        return {"success": False, "error": error_msg}

# ============================================
# Queue Processor
# ============================================

async def queue_processor(convex: ConvexClient):
    """Continuously poll and process jobs"""
    print(f"Starting queue processor (worker_id={WORKER_ID})")

    while True:
        try:
            jobs = await convex.poll_jobs(limit=BATCH_SIZE)

            if jobs:
                print(f"Processing {len(jobs)} jobs...")

                for job_data in jobs:
                    job = ScrapeJob(
                        job_id=job_data["job_id"],
                        url=job_data["url"],
                        additional_pages=job_data.get("additional_pages"),
                        schema=job_data["schema"],
                        extraction_prompt=job_data.get("extraction_prompt"),
                        options=job_data.get("options"),
                    )

                    await process_scrape_job(job, convex)

            await asyncio.sleep(POLL_INTERVAL)

        except Exception as e:
            print(f"Queue processor error: {e}")
            await asyncio.sleep(POLL_INTERVAL * 2)

# ============================================
# FastAPI App
# ============================================

convex_client: Optional[ConvexClient] = None

@asynccontextmanager
async def lifespan(app: FastAPI):
    global convex_client

    if not CONVEX_HTTP_URL:
        raise ValueError("CONVEX_HTTP_URL environment variable required")
    if not WORKER_SECRET:
        raise ValueError("WORKER_SECRET environment variable required")

    convex_client = ConvexClient(CONVEX_HTTP_URL, WORKER_SECRET)

    # Start queue processor in background
    processor_task = asyncio.create_task(queue_processor(convex_client))

    yield

    # Cleanup
    processor_task.cancel()
    await convex_client.close()

app = FastAPI(
    title="Scraper Worker",
    description="Crawl4AI worker for the scraper microservice",
    lifespan=lifespan,
)

@app.get("/health")
async def health():
    return {"status": "ok", "worker_id": WORKER_ID}

@app.post("/process")
async def process_job(request: ProcessRequest, background_tasks: BackgroundTasks):
    """Direct HTTP trigger to process a job (alternative to queue polling)"""
    if not convex_client:
        raise HTTPException(status_code=503, detail="Worker not initialized")

    job = ScrapeJob(
        job_id=request.job_id,
        url=request.url,
        additional_pages=request.additional_pages,
        schema=request.schema,
        extraction_prompt=request.extraction_prompt,
        options=request.options,
    )

    background_tasks.add_task(process_scrape_job, job, convex_client)
    return {"status": "processing", "job_id": request.job_id}

if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", "8080"))
    uvicorn.run(app, host="0.0.0.0", port=port)
