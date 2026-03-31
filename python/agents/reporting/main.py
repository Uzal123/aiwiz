"""Reporting Agent — Documentation generation: API specs, architecture diagrams, business logic docs."""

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
from shared.llm_gateway import llm_complete_text, llm_complete_json

logger = structlog.get_logger()
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("reporting_agent_starting", port=8007)
    yield


app = FastAPI(title="Aiwiz Reporting Agent", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
Instrumentator().instrument(app).expose(app)


class ReportRequest(BaseModel):
    project_id: str
    usir: dict
    analysis: dict
    conversion: dict
    modulization: dict


class ReportArtifact(BaseModel):
    type: str  # "api_spec" | "architecture" | "business_logic" | "data_dictionary" | "transformation_audit"
    title: str
    content: str
    format: str  # "yaml" | "markdown" | "json" | "mermaid"


class ReportResponse(BaseModel):
    project_id: str
    artifacts: list[ReportArtifact]


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "reporting-agent"}


@app.post("/report", response_model=ReportResponse)
async def generate_reports(req: ReportRequest):
    """Generate all documentation artifacts for a transformed project."""
    try:
        artifacts: list[ReportArtifact] = []

        # 1. Architecture Diagram (Mermaid)
        arch_diagram = await _generate_architecture_diagram(req)
        artifacts.append(arch_diagram)

        # 2. Business Logic Document
        biz_doc = await _generate_business_logic_doc(req)
        artifacts.append(biz_doc)

        # 3. Data Dictionary
        data_dict = _generate_data_dictionary(req)
        artifacts.append(data_dict)

        # 4. Transformation Audit Trail
        audit = _generate_audit_trail(req)
        artifacts.append(audit)

        # 5. API Specification (if applicable)
        api_spec = await _generate_api_spec(req)
        if api_spec:
            artifacts.append(api_spec)

        return ReportResponse(project_id=req.project_id, artifacts=artifacts)

    except Exception as e:
        logger.error("reporting_failed", project_id=req.project_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


async def _generate_architecture_diagram(req: ReportRequest) -> ReportArtifact:
    """Generate Mermaid architecture diagram."""
    modules = req.usir.get("modules", [])
    module_names = [m.get("source_file", "Unknown") for m in modules[:20]]

    diagram = await llm_complete_text(
        model=settings.llm_model_documentation,
        messages=[
            {
                "role": "system",
                "content": "Generate a Mermaid.js diagram showing the architecture. "
                "Use graph TD format. Keep it clean and readable.",
            },
            {
                "role": "user",
                "content": f"Modules: {module_names}\n"
                f"Architecture: {req.modulization.get('arch_style', 'monolith')}\n"
                f"Services: {[s.get('name', '') for s in req.modulization.get('service_boundaries', [])]}",
            },
        ],
        max_tokens=2048,
    )

    return ReportArtifact(
        type="architecture",
        title="Architecture Diagram",
        content=diagram,
        format="mermaid",
    )


async def _generate_business_logic_doc(req: ReportRequest) -> ReportArtifact:
    """Generate business logic document in Markdown."""
    rules = req.analysis.get("business_rules", [])

    doc = await llm_complete_text(
        model=settings.llm_model_documentation,
        messages=[
            {
                "role": "system",
                "content": "Generate a comprehensive business logic document in Markdown format. "
                "Organize rules by domain area. Include descriptions, conditions, and actions.",
            },
            {
                "role": "user",
                "content": f"Business rules extracted:\n{rules}\n\n"
                f"Domain: {req.analysis.get('domain_classification', {})}\n",
            },
        ],
        max_tokens=4096,
    )

    return ReportArtifact(
        type="business_logic",
        title="Business Logic Documentation",
        content=doc,
        format="markdown",
    )


def _generate_data_dictionary(req: ReportRequest) -> ReportArtifact:
    """Generate data dictionary from USIR data definitions."""
    modules = req.usir.get("modules", [])
    rows = ["| Field Name | IR Type | Source Type | Scope | Notes |", "|---|---|---|---|---|"]

    for module in modules:
        for dd in module.get("data_definitions", []):
            ir_type = dd.get("ir_type", {})
            type_str = ir_type.get("kind", "UNKNOWN")
            if ir_type.get("precision"):
                type_str += f"({ir_type['precision']}"
                if ir_type.get("scale"):
                    type_str += f",{ir_type['scale']}"
                type_str += ")"

            rows.append(
                f"| {dd.get('name', '')} | {type_str} | {dd.get('source_type', '')} | "
                f"{dd.get('scope', '')} | {module.get('source_file', '')} |"
            )

    return ReportArtifact(
        type="data_dictionary",
        title="Data Dictionary",
        content="\n".join(rows),
        format="markdown",
    )


def _generate_audit_trail(req: ReportRequest) -> ReportArtifact:
    """Generate transformation audit trail."""
    import json
    from datetime import datetime

    audit = {
        "project_id": req.project_id,
        "generated_at": datetime.utcnow().isoformat(),
        "pipeline_stages": {
            "parsing": {"status": "completed", "modules_parsed": len(req.usir.get("modules", []))},
            "analysis": {
                "status": "completed",
                "rules_extracted": len(req.analysis.get("business_rules", [])),
                "domain": req.analysis.get("domain_classification", {}),
            },
            "conversion": {
                "status": "completed",
                "files_generated": len(req.conversion.get("generated_files", [])),
            },
            "modulization": {
                "status": "completed",
                "arch_style": req.modulization.get("arch_style", ""),
                "services": len(req.modulization.get("service_boundaries", [])),
            },
        },
    }

    return ReportArtifact(
        type="transformation_audit",
        title="Transformation Audit Trail",
        content=json.dumps(audit, indent=2),
        format="json",
    )


async def _generate_api_spec(req: ReportRequest) -> ReportArtifact | None:
    """Generate OpenAPI 3.1 spec if the target is a web service."""
    arch_style = req.modulization.get("arch_style", "")
    if arch_style not in ("microservices", "monolith"):
        return None

    spec = await llm_complete_text(
        model=settings.llm_model_documentation,
        messages=[
            {
                "role": "system",
                "content": "Generate an OpenAPI 3.1 specification in YAML format for the transformed service. "
                "Include all endpoints, request/response schemas, and descriptions.",
            },
            {
                "role": "user",
                "content": f"Generated files:\n"
                + "\n".join(
                    f"- {f.get('path', '')}" for f in req.conversion.get("generated_files", [])[:20]
                ),
            },
        ],
        max_tokens=4096,
    )

    return ReportArtifact(
        type="api_spec",
        title="API Specification (OpenAPI 3.1)",
        content=spec,
        format="yaml",
    )
