"""Redis client — shared cache and pub/sub."""

import redis.asyncio as aioredis
import structlog

from .config import get_settings

logger = structlog.get_logger()
settings = get_settings()

_redis: aioredis.Redis | None = None


async def get_redis() -> aioredis.Redis:
    global _redis
    if _redis is None:
        _redis = aioredis.from_url(settings.redis_url, decode_responses=True)
        logger.info("redis_connected", url=settings.redis_url)
    return _redis


async def cache_get(key: str) -> str | None:
    r = await get_redis()
    return await r.get(key)


async def cache_set(key: str, value: str, ttl: int = 3600) -> None:
    r = await get_redis()
    await r.set(key, value, ex=ttl)


async def publish_status(project_id: str, data: dict) -> None:
    """Publish project status update via Redis pub/sub."""
    import json

    r = await get_redis()
    await r.publish(f"project:{project_id}:status", json.dumps(data))
