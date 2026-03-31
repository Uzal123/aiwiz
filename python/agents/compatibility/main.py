"""Compatibility Agent — Checks source→target language compatibility and risk assessment."""

import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))

from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from prometheus_fastapi_instrumentator import Instrumentator
import structlog

from shared.config import get_settings
from shared.llm_gateway import llm_complete_json

logger = structlog.get_logger()
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("compatibility_agent_starting", port=8004)
    yield


app = FastAPI(title="Aiwiz Compatibility Agent", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
Instrumentator().instrument(app).expose(app)


class CompatibilityRequest(BaseModel):
    project_id: str
    source_language: str
    target_language: str
    usir_summary: dict | None = None


class CompatibilityResponse(BaseModel):
    project_id: str
    overall_score: float
    risk_level: str  # LOW, MEDIUM, HIGH, CRITICAL
    issues: list[dict]
    type_mapping_coverage: float
    unsupported_patterns: list[dict]
    recommendations: list[str]


COMPATIBILITY_PROMPT = """You are an expert in programming language migration and compatibility analysis.
Given a source and target language pair, analyze the compatibility challenges.

Consider:
1. Type system differences (especially decimal/numeric precision)
2. Control flow patterns (GOTO, PERFORM, etc.)
3. Memory model differences
4. Concurrency model differences
5. I/O and file handling differences
6. Database access patterns
7. String handling and encoding

Output JSON:
{
  "overall_score": float (0-1),
  "risk_level": "LOW|MEDIUM|HIGH|CRITICAL",
  "issues": [{"category": str, "description": str, "severity": str, "mitigation": str}],
  "type_mapping_coverage": float (0-1),
  "unsupported_patterns": [{"pattern": str, "workaround": str}],
  "recommendations": [str]
}"""


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "compatibility-agent"}


@app.post("/check", response_model=CompatibilityResponse)
async def check_compatibility(req: CompatibilityRequest):
    """Check compatibility between source and target languages."""
    try:
        result = await llm_complete_json(
            model=settings.llm_model_validation,
            messages=[
                {"role": "system", "content": COMPATIBILITY_PROMPT},
                {
                    "role": "user",
                    "content": f"Source: {req.source_language}\nTarget: {req.target_language}\n"
                    f"USIR Summary: {req.usir_summary or 'N/A'}",
                },
            ],
        )

        return CompatibilityResponse(
            project_id=req.project_id,
            overall_score=result.get("overall_score", 0.5),
            risk_level=result.get("risk_level", "MEDIUM"),
            issues=result.get("issues", []),
            type_mapping_coverage=result.get("type_mapping_coverage", 0.8),
            unsupported_patterns=result.get("unsupported_patterns", []),
            recommendations=result.get("recommendations", []),
        )
    except Exception as e:
        logger.error("compatibility_check_failed", project_id=req.project_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e))
