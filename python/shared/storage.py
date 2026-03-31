"""Storage client — S3/MinIO operations for source code and artifacts."""

import io
import structlog
from minio import Minio

from .config import get_settings

logger = structlog.get_logger()
settings = get_settings()


def _get_client() -> Minio:
    from urllib.parse import urlparse
    parsed = urlparse(settings.s3_endpoint)
    return Minio(
        endpoint=f"{parsed.hostname}:{parsed.port}" if parsed.port else parsed.hostname or "localhost:9000",
        access_key=settings.s3_access_key,
        secret_key=settings.s3_secret_key,
        secure=parsed.scheme == "https",
    )


def ensure_bucket() -> None:
    client = _get_client()
    if not client.bucket_exists(settings.s3_bucket):
        client.make_bucket(settings.s3_bucket, settings.s3_region)


def upload_bytes(key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
    client = _get_client()
    ensure_bucket()
    client.put_object(
        settings.s3_bucket,
        key,
        io.BytesIO(data),
        length=len(data),
        content_type=content_type,
    )
    logger.info("s3_uploaded", key=key, size=len(data))
    return key


def download_bytes(key: str) -> bytes:
    client = _get_client()
    response = client.get_object(settings.s3_bucket, key)
    try:
        return response.read()
    finally:
        response.close()
        response.release_conn()


def upload_json(key: str, data: dict) -> str:
    import json
    content = json.dumps(data, indent=2).encode("utf-8")
    return upload_bytes(key, content, "application/json")


def download_json(key: str) -> dict:
    import json
    return json.loads(download_bytes(key))
