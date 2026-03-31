"""Parser Service — Language detection, AST parsing, USIR emission."""

import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from prometheus_fastapi_instrumentator import Instrumentator
import structlog

from .language_detector import detect_language, DetectionResult
from .ast_builder import build_ast
from .usir_emitter import emit_usir
from shared.config import get_settings
from shared.usir_schema import USIRModule

logger = structlog.get_logger()
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("parser_service_starting", port=8001)
    yield
    logger.info("parser_service_stopping")


app = FastAPI(
    title="Aiwiz Parser Service",
    description="Language detection, AST parsing, and USIR emission",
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


class ParseRequest(BaseModel):
    project_id: str
    file_path: str
    content: str
    filename: str


class ParseResponse(BaseModel):
    file_path: str
    language: str
    detection_confidence: float
    usir_module: dict
    metrics: dict


class DetectRequest(BaseModel):
    filename: str
    content: str


# ============ Endpoints ============


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "parser"}


@app.post("/detect", response_model=DetectionResult)
async def detect(req: DetectRequest):
    """Detect the programming language of a file."""
    result = detect_language(req.content, req.filename)
    return result


@app.post("/parse", response_model=ParseResponse)
async def parse(req: ParseRequest):
    """Parse a source file and emit USIR."""
    try:
        # Step 1: Detect language
        detection = detect_language(req.content, req.filename)
        logger.info("language_detected", file=req.filename, lang=detection.language, confidence=detection.confidence)

        # Step 2: Build AST
        ast_tree = build_ast(req.content, detection.language, req.filename)

        # Step 3: Emit USIR
        usir_module = emit_usir(
            ast_tree=ast_tree,
            source_file=req.file_path,
            source_language=detection.language,
            project_id=req.project_id,
        )

        # Compute metrics
        lines = req.content.count("\n") + 1
        metrics = {
            "lines_of_code": lines,
            "function_count": len(usir_module.functions),
            "data_definition_count": len(usir_module.data_definitions),
            "business_rule_count": len(usir_module.business_rules),
        }

        return ParseResponse(
            file_path=req.file_path,
            language=detection.language,
            detection_confidence=detection.confidence,
            usir_module=usir_module.model_dump(),
            metrics=metrics,
        )

    except Exception as e:
        logger.error("parse_failed", file=req.filename, error=str(e))
        raise HTTPException(status_code=500, detail=f"Parse failed: {str(e)}")


@app.post("/parse-file")
async def parse_file(project_id: str, file: UploadFile = File(...)):
    """Parse an uploaded file directly."""
    content = (await file.read()).decode("utf-8", errors="replace")
    req = ParseRequest(
        project_id=project_id,
        file_path=file.filename or "unknown",
        content=content,
        filename=file.filename or "unknown",
    )
    return await parse(req)
