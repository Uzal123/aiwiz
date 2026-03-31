"""RAG Retriever — semantic search over code embeddings in Qdrant."""

import structlog
from qdrant_client import AsyncQdrantClient
from qdrant_client.models import Distance, VectorParams, PointStruct, Filter, FieldCondition, MatchValue

from .config import get_settings
from .llm_gateway import embed_texts

logger = structlog.get_logger()
settings = get_settings()

COLLECTION_NAME = "aiwiz_code_chunks"
EMBEDDING_DIM = 3072  # text-embedding-3-large

_client: AsyncQdrantClient | None = None


async def get_qdrant() -> AsyncQdrantClient:
    global _client
    if _client is None:
        _client = AsyncQdrantClient(url=settings.qdrant_url)
        # Ensure collection exists
        collections = await _client.get_collections()
        names = [c.name for c in collections.collections]
        if COLLECTION_NAME not in names:
            await _client.create_collection(
                collection_name=COLLECTION_NAME,
                vectors_config=VectorParams(size=EMBEDDING_DIM, distance=Distance.COSINE),
            )
            logger.info("qdrant_collection_created", name=COLLECTION_NAME)
    return _client


async def index_chunks(
    project_id: str,
    chunks: list[dict],
) -> int:
    """Index code chunks with embeddings into Qdrant.

    Each chunk: {"id": str, "text": str, "metadata": {...}}
    """
    if not chunks:
        return 0

    texts = [c["text"] for c in chunks]
    embeddings = await embed_texts(texts)

    points = [
        PointStruct(
            id=chunk["id"],
            vector=emb,
            payload={
                "project_id": project_id,
                "text": chunk["text"],
                **chunk.get("metadata", {}),
            },
        )
        for chunk, emb in zip(chunks, embeddings)
    ]

    client = await get_qdrant()
    await client.upsert(collection_name=COLLECTION_NAME, points=points)

    logger.info("rag_indexed", project_id=project_id, count=len(points))
    return len(points)


async def search_similar(
    query: str,
    project_id: str,
    top_k: int = 5,
) -> list[dict]:
    """Search for similar code chunks within a project."""
    embeddings = await embed_texts([query])
    query_vector = embeddings[0]

    client = await get_qdrant()
    results = await client.search(
        collection_name=COLLECTION_NAME,
        query_vector=query_vector,
        query_filter=Filter(
            must=[FieldCondition(key="project_id", match=MatchValue(value=project_id))]
        ),
        limit=top_k,
    )

    return [
        {
            "id": str(r.id),
            "score": r.score,
            "text": r.payload.get("text", "") if r.payload else "",
            "metadata": {k: v for k, v in (r.payload or {}).items() if k not in ("text", "project_id")},
        }
        for r in results
    ]
