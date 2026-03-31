"""Pipeline — LangGraph-based orchestration for the full transformation lifecycle.

Pipeline stages:
  Parse → Analysis + Compatibility (parallel) → Human Review Gate → Convertor → Modulizer → Reporting
"""

from __future__ import annotations
import json
from dataclasses import dataclass, field
from typing import TypedDict, Annotated, Literal
import httpx
import structlog

from langgraph.graph import StateGraph, END

from shared.config import get_settings
from shared.redis_client import cache_set, publish_status
from shared.kafka_client import publish_event, Topics

logger = structlog.get_logger()
settings = get_settings()


# ============ Pipeline State ============


class PipelineState(TypedDict, total=False):
    project_id: str
    config: dict
    current_step: str
    progress: float
    steps_completed: list[str]
    status: str  # "running" | "awaiting_review" | "completed" | "failed"
    error: str | None

    # Intermediate results
    parse_result: dict | None
    analysis_result: dict | None
    compatibility_result: dict | None
    review_approved: bool
    conversion_result: dict | None
    modulization_result: dict | None
    report_result: dict | None


@dataclass
class PipelineConfig:
    project_id: str
    source_language: str
    target_language: str
    target_version: str = ""
    target_framework: str = ""
    arch_style: str = "monolith"


@dataclass
class PipelineStatus:
    status: str = "running"
    current_step: str = "initialized"
    progress: float = 0.0
    steps_completed: list[str] = field(default_factory=list)
    error: str | None = None


# ============ Pipeline Step Implementations ============


async def _call_agent(url: str, payload: dict) -> dict:
    """Call an agent service via HTTP."""
    async with httpx.AsyncClient(timeout=300.0) as client:
        resp = await client.post(url, json=payload)
        resp.raise_for_status()
        return resp.json()


async def _update_status(state: PipelineState, step: str, progress: float) -> None:
    """Update pipeline status in Redis and publish notification."""
    status_data = {
        "project_id": state["project_id"],
        "status": state.get("status", "running"),
        "current_step": step,
        "progress": progress,
        "steps_completed": state.get("steps_completed", []),
    }
    await cache_set(f"pipeline:status:{state['project_id']}", json.dumps(status_data), ttl=86400)
    await publish_status(state["project_id"], status_data)


# ============ Pipeline Nodes ============


async def parse_node(state: PipelineState) -> PipelineState:
    """Step 1: Parse source files into USIR."""
    logger.info("pipeline_step_parse", project_id=state["project_id"])
    await _update_status(state, "parsing", 0.1)

    try:
        result = await _call_agent(
            f"{settings.backend_url}/api/internal/parse",
            {"project_id": state["project_id"], "config": state.get("config", {})},
        )
        state["parse_result"] = result
        state["steps_completed"] = state.get("steps_completed", []) + ["parse"]
        state["progress"] = 0.2
    except Exception as e:
        logger.error("parse_failed", project_id=state["project_id"], error=str(e))
        state["status"] = "failed"
        state["error"] = f"Parse failed: {str(e)}"

    return state


async def analysis_node(state: PipelineState) -> PipelineState:
    """Step 2a: Run analysis agent (business rules, domain classification)."""
    logger.info("pipeline_step_analysis", project_id=state["project_id"])
    await _update_status(state, "analyzing", 0.3)

    try:
        result = await _call_agent(
            f"{settings.backend_url.replace('3001', '8003')}/analyze",
            {"project_id": state["project_id"], "usir": state.get("parse_result", {})},
        )
        state["analysis_result"] = result
        state["steps_completed"] = state.get("steps_completed", []) + ["analysis"]
    except Exception as e:
        logger.error("analysis_failed", project_id=state["project_id"], error=str(e))
        state["analysis_result"] = {"error": str(e)}

    return state


async def compatibility_node(state: PipelineState) -> PipelineState:
    """Step 2b: Run compatibility agent (parallel with analysis)."""
    logger.info("pipeline_step_compatibility", project_id=state["project_id"])

    try:
        result = await _call_agent(
            f"{settings.backend_url.replace('3001', '8004')}/check",
            {
                "project_id": state["project_id"],
                "source_language": state.get("config", {}).get("source_language", ""),
                "target_language": state.get("config", {}).get("target_language", ""),
            },
        )
        state["compatibility_result"] = result
        state["steps_completed"] = state.get("steps_completed", []) + ["compatibility"]
    except Exception as e:
        logger.error("compatibility_failed", project_id=state["project_id"], error=str(e))
        state["compatibility_result"] = {"error": str(e)}

    state["progress"] = 0.4
    return state


async def review_gate_node(state: PipelineState) -> PipelineState:
    """Step 3: Human review gate — pause pipeline for approval."""
    logger.info("pipeline_step_review_gate", project_id=state["project_id"])
    await _update_status(state, "awaiting_review", 0.45)

    state["status"] = "awaiting_review"
    state["current_step"] = "review_gate"

    # Create review gate record via backend
    try:
        await _call_agent(
            f"{settings.backend_url}/api/internal/review-gate",
            {
                "project_id": state["project_id"],
                "stage": "post_analysis",
                "summary": {
                    "analysis": state.get("analysis_result"),
                    "compatibility": state.get("compatibility_result"),
                },
            },
        )
    except Exception as e:
        logger.warning("review_gate_creation_failed", error=str(e))

    state["steps_completed"] = state.get("steps_completed", []) + ["review_gate"]
    return state


async def convertor_node(state: PipelineState) -> PipelineState:
    """Step 4: Convert USIR to target language code."""
    logger.info("pipeline_step_convertor", project_id=state["project_id"])
    await _update_status(state, "converting", 0.55)

    try:
        result = await _call_agent(
            f"{settings.backend_url.replace('3001', '8005')}/convert",
            {
                "project_id": state["project_id"],
                "usir": state.get("parse_result", {}),
                "analysis": state.get("analysis_result", {}),
                "config": state.get("config", {}),
            },
        )
        state["conversion_result"] = result
        state["steps_completed"] = state.get("steps_completed", []) + ["conversion"]
        state["progress"] = 0.7
    except Exception as e:
        logger.error("conversion_failed", project_id=state["project_id"], error=str(e))
        state["status"] = "failed"
        state["error"] = f"Conversion failed: {str(e)}"

    return state


async def modulizer_node(state: PipelineState) -> PipelineState:
    """Step 5: Modulize/restructure code (microservice boundaries, refactoring)."""
    logger.info("pipeline_step_modulizer", project_id=state["project_id"])
    await _update_status(state, "modulizing", 0.8)

    try:
        result = await _call_agent(
            f"{settings.backend_url.replace('3001', '8006')}/modulize",
            {
                "project_id": state["project_id"],
                "conversion": state.get("conversion_result", {}),
                "arch_style": state.get("config", {}).get("arch_style", "monolith"),
            },
        )
        state["modulization_result"] = result
        state["steps_completed"] = state.get("steps_completed", []) + ["modulization"]
        state["progress"] = 0.9
    except Exception as e:
        logger.error("modulization_failed", project_id=state["project_id"], error=str(e))
        state["modulization_result"] = {"error": str(e)}

    return state


async def reporting_node(state: PipelineState) -> PipelineState:
    """Step 6: Generate documentation and reports."""
    logger.info("pipeline_step_reporting", project_id=state["project_id"])
    await _update_status(state, "reporting", 0.95)

    try:
        result = await _call_agent(
            f"{settings.backend_url.replace('3001', '8007')}/report",
            {
                "project_id": state["project_id"],
                "usir": state.get("parse_result", {}),
                "analysis": state.get("analysis_result", {}),
                "conversion": state.get("conversion_result", {}),
                "modulization": state.get("modulization_result", {}),
            },
        )
        state["report_result"] = result
        state["steps_completed"] = state.get("steps_completed", []) + ["reporting"]
        state["status"] = "completed"
        state["progress"] = 1.0
    except Exception as e:
        logger.error("reporting_failed", project_id=state["project_id"], error=str(e))
        state["report_result"] = {"error": str(e)}
        state["status"] = "completed"  # Don't fail pipeline for reporting errors
        state["progress"] = 1.0

    await _update_status(state, "completed", 1.0)
    return state


# ============ Routing Logic ============


def should_continue_after_review(state: PipelineState) -> Literal["convertor", "end"]:
    """Check if pipeline should continue after review gate."""
    if state.get("status") == "failed":
        return "end"
    # In production, this would wait for external review approval
    # For now, auto-continue
    return "convertor"


def check_failure(state: PipelineState) -> Literal["continue", "end"]:
    if state.get("status") == "failed":
        return "end"
    return "continue"


# ============ Pipeline Graph ============


def build_pipeline_graph() -> StateGraph:
    """Build the LangGraph pipeline."""
    workflow = StateGraph(PipelineState)

    # Add nodes
    workflow.add_node("parse", parse_node)
    workflow.add_node("analysis", analysis_node)
    workflow.add_node("compatibility", compatibility_node)
    workflow.add_node("review_gate", review_gate_node)
    workflow.add_node("convertor", convertor_node)
    workflow.add_node("modulizer", modulizer_node)
    workflow.add_node("reporting", reporting_node)

    # Define edges
    workflow.set_entry_point("parse")

    # After parse → run analysis + compatibility (both go to review_gate)
    workflow.add_conditional_edges("parse", check_failure, {"continue": "analysis", "end": END})
    workflow.add_edge("analysis", "compatibility")
    workflow.add_edge("compatibility", "review_gate")

    # After review gate → decide to continue or stop
    workflow.add_conditional_edges("review_gate", should_continue_after_review, {"convertor": "convertor", "end": END})

    # Sequential pipeline after review
    workflow.add_conditional_edges("convertor", check_failure, {"continue": "modulizer", "end": END})
    workflow.add_edge("modulizer", "reporting")
    workflow.add_edge("reporting", END)

    return workflow


# ============ Pipeline Entry Point ============


async def run_pipeline(config: PipelineConfig) -> PipelineStatus:
    """Execute the full transformation pipeline."""
    logger.info("pipeline_starting", project_id=config.project_id)

    initial_state: PipelineState = {
        "project_id": config.project_id,
        "config": {
            "source_language": config.source_language,
            "target_language": config.target_language,
            "target_version": config.target_version,
            "target_framework": config.target_framework,
            "arch_style": config.arch_style,
        },
        "current_step": "initialized",
        "progress": 0.0,
        "steps_completed": [],
        "status": "running",
        "error": None,
    }

    graph = build_pipeline_graph()
    compiled = graph.compile()

    # Execute pipeline
    final_state = await compiled.ainvoke(initial_state)

    return PipelineStatus(
        status=final_state.get("status", "completed"),
        current_step=final_state.get("current_step", "completed"),
        progress=final_state.get("progress", 1.0),
        steps_completed=final_state.get("steps_completed", []),
        error=final_state.get("error"),
    )
