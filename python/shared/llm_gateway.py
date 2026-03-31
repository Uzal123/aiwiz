"""LLM Gateway — unified interface for calling LLMs via LiteLLM proxy."""

import httpx
import structlog
from tenacity import retry, stop_after_attempt, wait_exponential

from .config import get_settings

logger = structlog.get_logger()

settings = get_settings()


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=30))
async def llm_complete(
    model: str,
    messages: list[dict],
    temperature: float = 0.1,
    max_tokens: int = 4096,
    response_format: dict | None = None,
) -> dict:
    """Call LLM via LiteLLM proxy with retries."""
    payload: dict = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if response_format:
        payload["response_format"] = response_format

    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(
            f"{settings.litellm_url}/v1/chat/completions",
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()

    usage = data.get("usage", {})
    logger.info(
        "llm_complete",
        model=model,
        prompt_tokens=usage.get("prompt_tokens"),
        completion_tokens=usage.get("completion_tokens"),
    )

    return data


async def llm_complete_text(
    model: str,
    messages: list[dict],
    temperature: float = 0.1,
    max_tokens: int = 4096,
) -> str:
    """Convenience: return just the text content from an LLM call."""
    data = await llm_complete(model, messages, temperature, max_tokens)
    return data["choices"][0]["message"]["content"]


async def llm_complete_json(
    model: str,
    messages: list[dict],
    temperature: float = 0.0,
    max_tokens: int = 8192,
) -> dict:
    """Call LLM and parse response as JSON."""
    import json

    data = await llm_complete(
        model,
        messages,
        temperature,
        max_tokens,
        response_format={"type": "json_object"},
    )
    content = data["choices"][0]["message"]["content"]
    return json.loads(content)


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=15))
async def embed_texts(texts: list[str], model: str | None = None) -> list[list[float]]:
    """Generate embeddings via LiteLLM proxy."""
    model = model or settings.embedding_model
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            f"{settings.litellm_url}/v1/embeddings",
            json={"model": model, "input": texts},
        )
        resp.raise_for_status()
        data = resp.json()

    return [item["embedding"] for item in data["data"]]
