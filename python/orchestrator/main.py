"""Orchestrator Service — LangGraph-based pipeline for transformation workflow."""

import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from prometheus_fastapi_instrumentator import Instrumentator
import structlog

from .pipeline import run_pipeline, PipelineConfig, PipelineStatus
from shared.config import get_settings

logger = structlog.get_logger()
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("orchestrator_service_starting", port=8002)
    yield
    logger.info("orchestrator_service_stopping")


app = FastAPI(
    title="Aiwiz Orchestrator Service",
    description="LangGraph pipeline orchestration for code transformation",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

Instrumentator().instrument(app).expose(app)


# ============ Request/Response Models ============


class StartPipelineRequest(BaseModel):
    project_id: str
    source_language: str
    target_language: str
    target_version: str | None = None
    target_framework: str | None = None
    arch_style: str = "monolith"


class PipelineStatusResponse(BaseModel):
    project_id: str
    status: str
    current_step: str
    progress: float
    steps_completed: list[str]
    error: str | None = None


# ============ Endpoints ============


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "orchestrator"}


@app.post("/pipeline/start", response_model=PipelineStatusResponse)
async def start_pipeline(req: StartPipelineRequest):
    """Launch the full transformation pipeline for a project."""
    try:
        config = PipelineConfig(
            project_id=req.project_id,
            source_language=req.source_language,
            target_language=req.target_language,
            target_version=req.target_version or "",
            target_framework=req.target_framework or "",
            arch_style=req.arch_style,
        )

        status = await run_pipeline(config)

        return PipelineStatusResponse(
            project_id=req.project_id,
            status=status.status,
            current_step=status.current_step,
            progress=status.progress,
            steps_completed=status.steps_completed,
            error=status.error,
        )

    except Exception as e:
        logger.error("pipeline_start_failed", project_id=req.project_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/pipeline/{project_id}/status", response_model=PipelineStatusResponse)
async def get_pipeline_status(project_id: str):
    """Get current pipeline status for a project."""
    from shared.redis_client import cache_get
    import json

    cached = await cache_get(f"pipeline:status:{project_id}")
    if not cached:
        raise HTTPException(status_code=404, detail="Pipeline not found")

    data = json.loads(cached)
    return PipelineStatusResponse(**data)
