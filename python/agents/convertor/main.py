"""Convertor Agent — USIR to target language code generation."""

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
from shared.llm_gateway import llm_complete_text
from shared.rag_retriever import search_similar

logger = structlog.get_logger()
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("convertor_agent_starting", port=8005)
    yield


app = FastAPI(title="Aiwiz Convertor Agent", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
Instrumentator().instrument(app).expose(app)


class ConvertRequest(BaseModel):
    project_id: str
    usir: dict
    analysis: dict
    config: dict


class GeneratedFile(BaseModel):
    path: str
    content: str
    language: str
    type: str  # "source" | "test" | "model" | "config"


class ConvertResponse(BaseModel):
    project_id: str
    generated_files: list[GeneratedFile]
    metrics: dict


CODE_GEN_SYSTEM_PROMPT = """You are an expert {target_language} developer. Generate production-quality
{target_language} code from the provided Unified Semantic IR (USIR).

Target language profile:
- Language: {target_language} {target_version}
- Framework: {target_framework}
- Architecture: {arch_style}

Code generation rules:
1. Preserve ALL business logic from the USIR exactly
2. Use idiomatic {target_language} patterns
3. Generate complete, compilable code — no placeholders
4. Add documentation for all public methods
5. Use appropriate decimal type for all monetary/decimal values (NEVER float/double)
6. Implement proper exception handling
7. Do NOT add logic not present in the USIR

{rag_context}

Generate the complete implementation file."""


@app.get("/health")
async def health():
    return {"status": "healthy", "service": "convertor-agent"}


@app.post("/convert", response_model=ConvertResponse)
async def convert(req: ConvertRequest):
    """Convert USIR to target language code."""
    try:
        target_language = req.config.get("target_language", "JAVA")
        target_version = req.config.get("target_version", "17")
        target_framework = req.config.get("target_framework", "Spring Boot")
        arch_style = req.config.get("arch_style", "monolith")

        generated_files: list[GeneratedFile] = []

        # Process each module in USIR
        modules = req.usir.get("modules", [])
        if not modules and isinstance(req.usir, dict):
            # Single module case
            modules = [req.usir]

        for module in modules:
            module_name = module.get("source_file", "unknown")

            # RAG: fetch similar code for consistency
            rag_context = ""
            try:
                similar = await search_similar(
                    query=f"Module: {module_name}, Functions: {[f.get('name', '') for f in module.get('functions', [])]}",
                    project_id=req.project_id,
                    top_k=3,
                )
                if similar:
                    rag_context = "Similar functions from this project (for naming/style consistency):\n"
                    for s in similar:
                        rag_context += f"- {s['text'][:500]}\n"
            except Exception:
                pass  # RAG is optional

            # Generate code via LLM
            system_prompt = CODE_GEN_SYSTEM_PROMPT.format(
                target_language=target_language,
                target_version=target_version,
                target_framework=target_framework,
                arch_style=arch_style,
                rag_context=rag_context,
            )

            code = await llm_complete_text(
                model=settings.llm_model_code_generation,
                messages=[
                    {"role": "system", "content": system_prompt},
                    {
                        "role": "user",
                        "content": f"Generate {target_language} code for this USIR module:\n\n"
                        + _truncate_json(module),
                    },
                ],
                max_tokens=8192,
            )

            # Extract code from markdown code blocks if present
            code = _extract_code_block(code)

            # Determine output file path
            file_ext = _get_extension(target_language)
            class_name = _derive_class_name(module)
            output_path = f"src/{class_name}{file_ext}"

            generated_files.append(GeneratedFile(
                path=output_path,
                content=code,
                language=target_language,
                type="source",
            ))

            # Generate test file
            test_code = await _generate_test(module, class_name, target_language, target_framework)
            if test_code:
                generated_files.append(GeneratedFile(
                    path=f"test/{class_name}Test{file_ext}",
                    content=test_code,
                    language=target_language,
                    type="test",
                ))

        return ConvertResponse(
            project_id=req.project_id,
            generated_files=generated_files,
            metrics={
                "modules_converted": len(modules),
                "files_generated": len(generated_files),
            },
        )

    except Exception as e:
        logger.error("conversion_failed", project_id=req.project_id, error=str(e))
        raise HTTPException(status_code=500, detail=str(e))


async def _generate_test(module: dict, class_name: str, target_language: str, framework: str) -> str | None:
    """Generate unit tests for a converted module."""
    try:
        test_code = await llm_complete_text(
            model=settings.llm_model_code_generation,
            messages=[
                {
                    "role": "system",
                    "content": f"You are expert at writing {target_language} unit tests. "
                    f"Generate comprehensive tests covering all business rules and edge cases. "
                    f"Framework: {framework}.",
                },
                {
                    "role": "user",
                    "content": f"Generate unit tests for class {class_name} with these functions:\n"
                    + str([f.get("name", "") for f in module.get("functions", [])]),
                },
            ],
            max_tokens=4096,
        )
        return _extract_code_block(test_code)
    except Exception:
        return None


def _get_extension(language: str) -> str:
    ext_map = {
        "JAVA": ".java",
        "PYTHON": ".py",
        "TYPESCRIPT": ".ts",
        "GO": ".go",
        "CSHARP": ".cs",
        "KOTLIN": ".kt",
        "RUST": ".rs",
    }
    return ext_map.get(language.upper(), ".txt")


def _derive_class_name(module: dict) -> str:
    """Derive a PascalCase class name from the module source file."""
    source = module.get("source_file", "Unknown")
    name = os.path.splitext(os.path.basename(source))[0]
    # Convert to PascalCase
    parts = name.replace("-", "_").replace(".", "_").split("_")
    return "".join(p.capitalize() for p in parts if p)


def _extract_code_block(text: str) -> str:
    """Extract code from markdown code blocks."""
    import re
    match = re.search(r"```(?:\w+)?\n(.*?)```", text, re.DOTALL)
    return match.group(1).strip() if match else text.strip()


def _truncate_json(data: dict, max_chars: int = 8000) -> str:
    import json
    text = json.dumps(data, indent=2)
    if len(text) > max_chars:
        return text[:max_chars] + "\n... (truncated)"
    return text
