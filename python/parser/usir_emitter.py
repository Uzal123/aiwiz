"""USIR Emitter — converts language-specific ASTs into the Unified Semantic IR."""

from __future__ import annotations
import re
import uuid
import structlog

from .ast_builder import ASTNode
from shared.usir_schema import (
    USIRModule,
    USIRFunction,
    DataDefinition,
    BusinessRule,
    IOOperation,
    IRType,
    IRTypeKind,
    ControlFlowNode,
    ControlFlowNodeType,
    ModuleType,
)

logger = structlog.get_logger()


def emit_usir(
    ast_tree: ASTNode,
    source_file: str,
    source_language: str,
    project_id: str,
) -> USIRModule:
    """Convert AST to USIR module."""
    emitter_map = {
        "COBOL": _emit_cobol,
        "JAVA": _emit_java,
        "PLSQL": _emit_plsql,
        "PYTHON": _emit_python,
    }

    emitter = emitter_map.get(source_language, _emit_generic)
    return emitter(ast_tree, source_file, source_language, project_id)


def _gen_id(prefix: str = "id") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


# ============ COBOL Emitter ============


def _emit_cobol(ast_tree: ASTNode, source_file: str, source_language: str, project_id: str) -> USIRModule:
    module = USIRModule(
        module_id=_gen_id("mod"),
        source_file=source_file,
        source_language=source_language,
        module_type=ModuleType.BATCH_PROGRAM,
        metadata={"project_id": project_id},
    )

    for division in ast_tree.children:
        if division.type == "DIVISION":
            if division.name in ("DATA", "WORKING-STORAGE"):
                _extract_cobol_data(division, module)
            elif division.name == "PROCEDURE":
                _extract_cobol_procedures(division, module)

    return module


def _extract_cobol_data(division: ASTNode, module: USIRModule) -> None:
    """Extract data definitions from COBOL DATA DIVISION."""
    for node in _walk(division):
        if node.type == "DATA_ITEM":
            pic = node.attributes.get("pic", "")
            usage = node.attributes.get("usage", "")
            ir_type = _cobol_pic_to_ir_type(pic, usage)

            dd = DataDefinition(
                id=_gen_id("dd"),
                name=node.name,
                ir_type=ir_type,
                source_type=f"{pic} {usage}".strip() if pic else usage,
                scope="MODULE",
            )
            module.data_definitions.append(dd)


def _cobol_pic_to_ir_type(pic: str, usage: str) -> IRType:
    """Map COBOL PIC clause to IR type."""
    pic = pic.upper().rstrip(".")

    # COMP-3 / packed decimal → ALWAYS DECIMAL (never float!)
    if usage == "COMP-3" or "V" in pic:
        # Count digits for precision/scale
        integer_part = pic.split("V")[0] if "V" in pic else pic
        decimal_part = pic.split("V")[1] if "V" in pic else ""
        precision = len(re.sub(r"[^9]", "", integer_part)) + len(re.sub(r"[^9]", "", decimal_part))
        scale = len(re.sub(r"[^9]", "", decimal_part))
        return IRType(kind=IRTypeKind.DECIMAL, precision=precision, scale=scale)

    # Numeric without decimal
    if re.match(r"^[S9()\d]+$", pic):
        digits = len(re.sub(r"[^9]", "", pic))
        if digits <= 4:
            return IRType(kind=IRTypeKind.INTEGER, precision=16)
        elif digits <= 9:
            return IRType(kind=IRTypeKind.INTEGER, precision=32)
        else:
            return IRType(kind=IRTypeKind.INTEGER, precision=64)

    # Alphanumeric
    if "X" in pic:
        length = len(re.sub(r"[^X]", "", pic))
        match = re.search(r"X\((\d+)\)", pic)
        if match:
            length = int(match.group(1))
        return IRType(kind=IRTypeKind.STRING, length=length)

    # Default
    return IRType(kind=IRTypeKind.OPAQUE, raw_source=f"PIC {pic} {usage}")


def _extract_cobol_procedures(division: ASTNode, module: USIRModule) -> None:
    """Extract procedures/paragraphs from PROCEDURE DIVISION."""
    for node in _walk(division):
        if node.type == "PARAGRAPH":
            func = USIRFunction(
                id=_gen_id("fn"),
                name=node.name,
                kind="PROCEDURE",
                source_lines=(node.source_line_start, node.source_line_end) if node.source_line_end else None,
            )

            # Analyze paragraph body for control flow and business rules
            if node.raw_source:
                _analyze_cobol_paragraph(node.raw_source, func)

            module.functions.append(func)


def _analyze_cobol_paragraph(source: str, func: USIRFunction) -> None:
    """Analyze COBOL paragraph for control flow, data flow, and business rules."""
    upper = source.upper()

    # Detect control flow
    if "PERFORM" in upper:
        for m in re.finditer(r"PERFORM\s+([\w-]+)", upper):
            func.control_flow.append(ControlFlowNode(
                type=ControlFlowNodeType.CALL,
                target=m.group(1),
            ))
        if "UNTIL" in upper:
            func.control_flow.append(ControlFlowNode(type=ControlFlowNodeType.LOOP_WHILE))

    if "IF" in upper:
        func.control_flow.append(ControlFlowNode(type=ControlFlowNodeType.CONDITIONAL))

    if "EVALUATE" in upper:
        func.control_flow.append(ControlFlowNode(type=ControlFlowNodeType.SWITCH))

    if "GO TO" in upper:
        func.control_flow.append(ControlFlowNode(
            type=ControlFlowNodeType.GOTO,
            needs_human_review=True,
        ))

    # Detect side effects
    if "WRITE" in upper:
        func.side_effects.append("WRITES_FILE")
    if "READ" in upper:
        func.side_effects.append("READS_FILE")
    if "EXEC SQL" in upper:
        func.side_effects.append("DATABASE_ACCESS")
    if "CALL" in upper:
        for m in re.finditer(r"CALL\s+'([\w-]+)'", upper):
            func.side_effects.append(f"CALLS:{m.group(1)}")

    # Detect business rules (validation patterns)
    if re.search(r"IF\s+\w+\s*(=|<|>|NOT)\s*", upper):
        func.business_rules.append(BusinessRule(
            rule_id=_gen_id("br"),
            type="VALIDATION",
            description=f"Validation in {func.name}",
            confidence=0.6,
        ))


# ============ Java Emitter ============


def _emit_java(ast_tree: ASTNode, source_file: str, source_language: str, project_id: str) -> USIRModule:
    module = USIRModule(
        module_id=_gen_id("mod"),
        source_file=source_file,
        source_language=source_language,
        module_type=ModuleType.CLASS,
        metadata={"project_id": project_id, "package": ast_tree.attributes.get("package", "")},
    )

    for node in ast_tree.children:
        if node.type == "CLASS":
            for method in node.children:
                if method.type == "METHOD":
                    func = USIRFunction(
                        id=_gen_id("fn"),
                        name=method.name,
                        kind="METHOD",
                        return_type=_java_type_to_ir(method.attributes.get("return_type", "void")),
                    )
                    module.functions.append(func)
        elif node.type == "IMPORT":
            module.metadata.setdefault("imports", []).append(node.name)

    return module


def _java_type_to_ir(java_type: str) -> IRType:
    type_map = {
        "int": IRType(kind=IRTypeKind.INTEGER, precision=32),
        "long": IRType(kind=IRTypeKind.INTEGER, precision=64),
        "short": IRType(kind=IRTypeKind.INTEGER, precision=16),
        "byte": IRType(kind=IRTypeKind.INTEGER, precision=8),
        "float": IRType(kind=IRTypeKind.FLOAT, precision=32),
        "double": IRType(kind=IRTypeKind.FLOAT, precision=64),
        "boolean": IRType(kind=IRTypeKind.BOOLEAN),
        "String": IRType(kind=IRTypeKind.STRING),
        "void": IRType(kind=IRTypeKind.VOID),
        "BigDecimal": IRType(kind=IRTypeKind.DECIMAL),
    }
    return type_map.get(java_type, IRType(kind=IRTypeKind.OPAQUE, raw_source=java_type))


# ============ PL/SQL Emitter ============


def _emit_plsql(ast_tree: ASTNode, source_file: str, source_language: str, project_id: str) -> USIRModule:
    module = USIRModule(
        module_id=_gen_id("mod"),
        source_file=source_file,
        source_language=source_language,
        module_type=ModuleType.STORED_PROCEDURE,
        metadata={"project_id": project_id},
    )

    for node in ast_tree.children:
        func = USIRFunction(
            id=_gen_id("fn"),
            name=node.name,
            kind=node.type,
        )
        module.functions.append(func)

    return module


# ============ Python Emitter ============


def _emit_python(ast_tree: ASTNode, source_file: str, source_language: str, project_id: str) -> USIRModule:
    module = USIRModule(
        module_id=_gen_id("mod"),
        source_file=source_file,
        source_language=source_language,
        module_type=ModuleType.MODULE,
        metadata={"project_id": project_id},
    )

    for node in ast_tree.children:
        if node.type in ("FUNCTION", "METHOD"):
            func = USIRFunction(
                id=_gen_id("fn"),
                name=node.name,
                kind=node.type,
                parameters=node.attributes.get("args", []),
                source_lines=(node.source_line_start, node.source_line_end),
            )
            module.functions.append(func)

    return module


# ============ Generic Emitter ============


def _emit_generic(ast_tree: ASTNode, source_file: str, source_language: str, project_id: str) -> USIRModule:
    """Generic emitter — creates a minimal USIR module for unhandled languages."""
    module = USIRModule(
        module_id=_gen_id("mod"),
        source_file=source_file,
        source_language=source_language,
        module_type=ModuleType.MODULE,
        metadata={"project_id": project_id, "needs_llm_parse": True},
    )

    for node in ast_tree.children:
        if node.type in ("FUNCTION", "METHOD", "PROCEDURE", "SUB"):
            func = USIRFunction(
                id=_gen_id("fn"),
                name=node.name,
                kind=node.type,
            )
            module.functions.append(func)

    return module


# ============ Helpers ============


def _walk(node: ASTNode):
    """Walk AST tree depth-first."""
    yield node
    for child in node.children:
        yield from _walk(child)
