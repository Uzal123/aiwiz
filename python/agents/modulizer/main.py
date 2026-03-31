"""Modulizer Agent — Architecture transformation: monolith→microservices, service boundary detection."""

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
    logger.info("modulizer_agent_starting", port=8006)
    yield


app = FastAPI(title="Aiwiz Modulizer Agent", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
Instrumentator().instrument(app).expose(app)


class ModulizeRequest(BaseModel):
    project_id: str
    conversion: dict
    arch_style: str = "monolith"


class ServiceBoundary(BaseModel):
    name: str
    description: str
    modules: list[str]
    cohesion_score: float
    coupling_score: float


class ModulizeResponse(BaseModel):
    project_id: str
    arch_style: str
    service_boundaries: list[ServiceBoundary]
    dependency_graph: dict
    anti_patterns_detected: list[dict]
    refactoring_suggestions: list[dict]
    scaffolding: dict  # Dockerfile, K8s manifests, CI/CD


MODULIZER_PROMPT = """You are a software architect specializing in monolith-to-microservice migration.
Analyze the provided code modules and their dependencies to determine optimal service boundaries.

Consider:
1. Cohesion within each proposed service
2. Coupling between services
3. Domain-Driven Design bounded contexts
4. Data ownership and entity grouping
5. Independent deployability

Output JSON:
{
  "service_boundaries": [
    {"name": str, "description": str, "modules": [str], "cohesion_score": float, "coupling_score": float}
  ],
  "dependency_graph": {"nodes": [str], "edges": [{"from": str, "to": str, "type": str}]},
  "anti_patterns": [{"type": str, "description": str, "location": str, "severity": str}],
  "refactoring": [{"type": str, "description": str, "priority": str}]
}"""


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "modulizer-agent"}


@app.post("/modulize", response_model=ModulizeResponse)
async def modulize(req: ModulizeRequest):
    """Analyze and propose service boundaries / architecture improvements."""
    try:
        if req.arch_style == "monolith":
            # For monolith, just detect anti-patterns and suggest improvements
            return ModulizeResponse(
                project_id=req.project_id,
                arch_style=req.arch_style,
                service_boundaries=[
                    ServiceBoundary(
                        name="monolith",
                        description="Single deployment unit",
                        modules=_extract_module_names(req.conversion),
                        cohesion_score=1.0,
                        coupling_score=0.0,
                    )
                ],
                dependency_graph={"nodes": [], "edges": []},
                anti_patterns_detected=[],
                refactoring_suggestions=[],
                scaffolding=_generate_monolith_scaffolding(req.project_id),
            )

        # Microservices analysis
        result = await llm_complete_json(
            model=settings.llm_model_analysis,
            messages=[
                {"role": "system", "content": MODULIZER_PROMPT},
                {
                    "role": "user",
                    "content": f"Architecture style: {req.arch_style}\n"
                    f"Modules:\n{_summarize_conversion(req.conversion)}",
                },
            ],
        )

        boundaries = [
            ServiceBoundary(**b) for b in result.get("service_boundaries", [])
        ]

        return ModulizeResponse(
            project_id=req.project_id,
            arch_style=req.arch_style,
            service_boundaries=boundaries,
            dependency_graph=result.get("dependency_graph", {}),
            anti_patterns_detected=result.get("anti_patterns", []),
            refactoring_suggestions=result.get("refactoring", []),
            scaffolding=_generate_microservice_scaffolding(req.project_id, boundaries),
        )

    except Exception as e:
        logger.error("modulization_failed", project_id=req.project_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


def _extract_module_names(conversion: dict) -> list[str]:
    files = conversion.get("generated_files", [])
    return [f.get("path", "") for f in files if f.get("type") == "source"]


def _summarize_conversion(conversion: dict) -> str:
    files = conversion.get("generated_files", [])
    return "\n".join(f"- {f.get('path', '')}: {f.get('type', '')}" for f in files[:50])


def _generate_monolith_scaffolding(project_id: str) -> dict:
    return {
        "dockerfile": "FROM eclipse-temurin:17-jre-alpine\nCOPY target/*.jar app.jar\nENTRYPOINT [\"java\", \"-jar\", \"app.jar\"]",
        "docker_compose": "version: '3.9'\nservices:\n  app:\n    build: .\n    ports:\n      - '8080:8080'",
        "ci_cd": "# GitHub Actions CI/CD pipeline\nname: CI\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-java@v4",
    }


def _generate_microservice_scaffolding(project_id: str, boundaries: list[ServiceBoundary]) -> dict:
    services = {}
    for b in boundaries:
        services[b.name] = {
            "dockerfile": f"FROM eclipse-temurin:17-jre-alpine\nCOPY {b.name}/target/*.jar app.jar\nENTRYPOINT [\"java\", \"-jar\", \"app.jar\"]",
            "k8s_deployment": f"apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {b.name}",
            "k8s_service": f"apiVersion: v1\nkind: Service\nmetadata:\n  name: {b.name}",
        }
    return services
