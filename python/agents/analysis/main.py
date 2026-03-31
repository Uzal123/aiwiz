"""Analysis Agent — Business rule extraction, domain classification, USIR enrichment."""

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
from shared.llm_gateway import llm_complete_json, llm_complete_text

logger = structlog.get_logger()
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("analysis_agent_starting", port=8003)
    yield


app = FastAPI(title="Aiwiz Analysis Agent", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
Instrumentator().instrument(app).expose(app)


class AnalyzeRequest(BaseModel):
    project_id: str
    usir: dict


class AnalyzeResponse(BaseModel):
    project_id: str
    business_rules: list[dict]
    domain_classification: dict
    enriched_modules: list[dict]
    metrics: dict


ANALYSIS_SYSTEM_PROMPT = """You are a senior software analyst specializing in legacy code reverse engineering.
Your task is to analyze the provided USIR (Unified Semantic Intermediate Representation) and extract:

1. Business rules as plain-English statements with confidence scores
2. Domain classification (e.g., BANKING, INSURANCE, HEALTHCARE)
3. Data flow patterns and dependencies
4. Anti-patterns and code quality observations

Output MUST be valid JSON with this structure:
{
  "business_rules": [{"rule_id": str, "type": str, "description": str, "confidence": float}],
  "domain": {"primary": str, "secondary": str[], "confidence": float},
  "patterns": [{"type": str, "description": str, "severity": str}],
  "complexity_score": float,
  "recommendations": [str]
}"""


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "analysis-agent"}


@app.post("/analyze", response_model=AnalyzeResponse)
async def analyze(req: AnalyzeRequest):
    """Analyze USIR to extract business rules and domain classification."""
    try:
        # Call LLM for analysis
        result = await llm_complete_json(
            model=settings.llm_model_analysis,
            messages=[
                {"role": "system", "content": ANALYSIS_SYSTEM_PROMPT},
                {"role": "user", "content": f"Analyze this USIR:\n\n{_truncate_json(req.usir)}"},
            ],
        )

        return AnalyzeResponse(
            project_id=req.project_id,
            business_rules=result.get("business_rules", []),
            domain_classification=result.get("domain", {}),
            enriched_modules=[],
            metrics={
                "rules_extracted": len(result.get("business_rules", [])),
                "complexity_score": result.get("complexity_score", 0),
            },
        )
    except Exception as e:
        logger.error("analysis_failed", project_id=req.project_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


def _truncate_json(data: dict, max_chars: int = 10000) -> str:
    """Truncate JSON to fit within LLM context window."""
    import json
    text = json.dumps(data, indent=2)
    if len(text) > max_chars:
        return text[:max_chars] + "\n... (truncated)"
    return text
