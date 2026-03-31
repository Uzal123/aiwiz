"""AST Builder — constructs abstract syntax trees for detected languages.

Each language uses its appropriate parser. For production, ANTLR4 grammars
and tree-sitter would handle the heavy lifting. This module provides the
framework and a simplified implementation.
"""

from __future__ import annotations
from dataclasses import dataclass, field
import re
import structlog

logger = structlog.get_logger()


@dataclass
class ASTNode:
    """Universal AST node used across all language parsers."""
    type: str
    name: str = ""
    value: str = ""
    children: list[ASTNode] = field(default_factory=list)
    attributes: dict = field(default_factory=dict)
    source_line_start: int = 0
    source_line_end: int = 0
    raw_source: str = ""


def build_ast(content: str, language: str, filename: str) -> ASTNode:
    """Route to the appropriate language parser."""
    parser_map = {
        "COBOL": _parse_cobol,
        "COBOL_COPYBOOK": _parse_cobol_copybook,
        "JAVA": _parse_java,
        "PLSQL": _parse_plsql,
        "PYTHON": _parse_python,
        "PHP": _parse_php,
        "CSHARP": _parse_csharp,
        "VB6": _parse_vb6,
    }

    parser = parser_map.get(language, _parse_generic)
    logger.info("ast_building", language=language, file=filename)

    try:
        return parser(content, filename)
    except Exception as e:
        logger.error("ast_build_failed", language=language, file=filename, error=str(e))
        # Return a minimal AST with raw source preserved
        return ASTNode(
            type="MODULE",
            name=filename,
            raw_source=content,
            attributes={"parse_error": str(e), "language": language},
        )


def _parse_cobol(content: str, filename: str) -> ASTNode:
    """COBOL parser — extracts divisions, sections, paragraphs, and data items.
    
    In production, this would use GnuCOBOL + ANTLR4 grammar.
    This implementation handles the structural parsing.
    """
    root = ASTNode(type="MODULE", name=filename, attributes={"language": "COBOL"})
    lines = content.split("\n")

    current_division = None
    current_section = None
    current_paragraph = None
    paragraph_lines: list[str] = []
    para_start_line = 0

    for i, line in enumerate(lines, 1):
        # Skip line numbers and comment lines
        stripped = line.strip()
        if not stripped or (len(line) > 6 and line[6] == "*"):
            continue

        upper = stripped.upper()

        # Division detection
        if "DIVISION" in upper:
            if current_paragraph and paragraph_lines:
                current_paragraph.raw_source = "\n".join(paragraph_lines)
                current_paragraph.source_line_end = i - 1
            current_paragraph = None
            paragraph_lines = []

            div_name = upper.split("DIVISION")[0].strip().rstrip(".")
            current_division = ASTNode(type="DIVISION", name=div_name, source_line_start=i)
            root.children.append(current_division)
            current_section = None
            continue

        # Section detection
        if "SECTION" in upper and current_division:
            if current_paragraph and paragraph_lines:
                current_paragraph.raw_source = "\n".join(paragraph_lines)
                current_paragraph.source_line_end = i - 1
            current_paragraph = None
            paragraph_lines = []

            sec_name = upper.split("SECTION")[0].strip().rstrip(".")
            current_section = ASTNode(type="SECTION", name=sec_name, source_line_start=i)
            current_division.children.append(current_section)
            continue

        # Data item detection (in DATA DIVISION)
        if current_division and current_division.name in ("DATA", "WORKING-STORAGE"):
            level_match = re.match(r"(\d{2})\s+(\S+)", stripped)
            if level_match:
                level = level_match.group(1)
                item_name = level_match.group(2).rstrip(".")
                data_node = ASTNode(
                    type="DATA_ITEM",
                    name=item_name,
                    source_line_start=i,
                    attributes={"level": level, "raw": stripped},
                )
                # Parse PIC clause
                pic_match = re.search(r"PIC\s+(\S+)", upper)
                if pic_match:
                    data_node.attributes["pic"] = pic_match.group(1).rstrip(".")

                # Detect COMP-3
                if "COMP-3" in upper:
                    data_node.attributes["usage"] = "COMP-3"
                elif "COMP" in upper:
                    data_node.attributes["usage"] = "COMP"

                parent = current_section or current_division
                parent.children.append(data_node)
                continue

        # Paragraph detection (in PROCEDURE DIVISION)
        if current_division and current_division.name == "PROCEDURE":
            # Check if this line is a paragraph name (ends with period, no spaces in name at col 8)
            if re.match(r"^[A-Z0-9][\w-]*\.$", stripped):
                if current_paragraph and paragraph_lines:
                    current_paragraph.raw_source = "\n".join(paragraph_lines)
                    current_paragraph.source_line_end = i - 1

                para_name = stripped.rstrip(".")
                current_paragraph = ASTNode(
                    type="PARAGRAPH",
                    name=para_name,
                    source_line_start=i,
                )
                paragraph_lines = []
                para_start_line = i
                parent = current_section or current_division
                parent.children.append(current_paragraph)
            elif current_paragraph:
                paragraph_lines.append(stripped)

    # Close last paragraph
    if current_paragraph and paragraph_lines:
        current_paragraph.raw_source = "\n".join(paragraph_lines)
        current_paragraph.source_line_end = len(lines)

    return root


def _parse_cobol_copybook(content: str, filename: str) -> ASTNode:
    """Parse COBOL copybook — similar to data division parsing."""
    root = ASTNode(type="COPYBOOK", name=filename, attributes={"language": "COBOL_COPYBOOK"})
    for i, line in enumerate(content.split("\n"), 1):
        stripped = line.strip()
        if not stripped or (len(line) > 6 and line[6] == "*"):
            continue
        level_match = re.match(r"(\d{2})\s+(\S+)", stripped)
        if level_match:
            data_node = ASTNode(
                type="DATA_ITEM",
                name=level_match.group(2).rstrip("."),
                source_line_start=i,
                attributes={"level": level_match.group(1), "raw": stripped},
            )
            root.children.append(data_node)
    return root


def _parse_java(content: str, filename: str) -> ASTNode:
    """Java parser — extracts classes, methods, imports.
    
    Production: JavaParser or Eclipse JDT via gRPC.
    """
    root = ASTNode(type="MODULE", name=filename, attributes={"language": "JAVA"})

    # Extract package
    pkg_match = re.search(r"package\s+([\w.]+)\s*;", content)
    if pkg_match:
        root.attributes["package"] = pkg_match.group(1)

    # Extract imports
    for m in re.finditer(r"import\s+([\w.*]+)\s*;", content):
        root.children.append(ASTNode(type="IMPORT", name=m.group(1)))

    # Extract classes
    for m in re.finditer(r"(public|private|protected)?\s*(abstract\s+|static\s+)*class\s+(\w+)", content):
        class_name = m.group(3)
        class_node = ASTNode(type="CLASS", name=class_name, source_line_start=content[:m.start()].count("\n") + 1)

        # Extract methods within class context (simplified)
        class_body = _extract_brace_block(content, m.end())
        if class_body:
            for method_m in re.finditer(
                r"(public|private|protected)\s+(?:static\s+)?(\w[\w<>,\s]*?)\s+(\w+)\s*\(([^)]*)\)",
                class_body,
            ):
                method_node = ASTNode(
                    type="METHOD",
                    name=method_m.group(3),
                    attributes={
                        "return_type": method_m.group(2).strip(),
                        "parameters": method_m.group(4).strip(),
                        "visibility": method_m.group(1),
                    },
                )
                class_node.children.append(method_node)

        root.children.append(class_node)

    return root


def _parse_plsql(content: str, filename: str) -> ASTNode:
    """PL/SQL parser — extracts packages, procedures, functions."""
    root = ASTNode(type="MODULE", name=filename, attributes={"language": "PLSQL"})

    # Extract procedures
    for m in re.finditer(r"(?:CREATE\s+(?:OR\s+REPLACE\s+)?)?PROCEDURE\s+(\w+)", content, re.IGNORECASE):
        root.children.append(ASTNode(
            type="PROCEDURE",
            name=m.group(1),
            source_line_start=content[:m.start()].count("\n") + 1,
        ))

    # Extract functions
    for m in re.finditer(r"(?:CREATE\s+(?:OR\s+REPLACE\s+)?)?FUNCTION\s+(\w+)", content, re.IGNORECASE):
        root.children.append(ASTNode(
            type="FUNCTION",
            name=m.group(1),
            source_line_start=content[:m.start()].count("\n") + 1,
        ))

    return root


def _parse_python(content: str, filename: str) -> ASTNode:
    """Python parser — uses builtin ast module."""
    import ast as py_ast

    root = ASTNode(type="MODULE", name=filename, attributes={"language": "PYTHON"})

    try:
        tree = py_ast.parse(content)
        for node in py_ast.walk(tree):
            if isinstance(node, py_ast.ClassDef):
                root.children.append(ASTNode(
                    type="CLASS",
                    name=node.name,
                    source_line_start=node.lineno,
                    source_line_end=node.end_lineno or node.lineno,
                ))
            elif isinstance(node, py_ast.FunctionDef):
                root.children.append(ASTNode(
                    type="FUNCTION",
                    name=node.name,
                    source_line_start=node.lineno,
                    source_line_end=node.end_lineno or node.lineno,
                    attributes={"args": [a.arg for a in node.args.args]},
                ))
    except SyntaxError as e:
        root.attributes["parse_error"] = str(e)

    return root


def _parse_php(content: str, filename: str) -> ASTNode:
    """PHP parser — regex-based extraction."""
    root = ASTNode(type="MODULE", name=filename, attributes={"language": "PHP"})

    for m in re.finditer(r"class\s+(\w+)", content):
        root.children.append(ASTNode(type="CLASS", name=m.group(1)))

    for m in re.finditer(r"function\s+(\w+)\s*\(([^)]*)\)", content):
        root.children.append(ASTNode(
            type="FUNCTION",
            name=m.group(1),
            attributes={"parameters": m.group(2).strip()},
        ))

    return root


def _parse_csharp(content: str, filename: str) -> ASTNode:
    """C# parser — regex-based extraction."""
    root = ASTNode(type="MODULE", name=filename, attributes={"language": "CSHARP"})

    for m in re.finditer(r"namespace\s+([\w.]+)", content):
        root.attributes["namespace"] = m.group(1)

    for m in re.finditer(r"class\s+(\w+)", content):
        root.children.append(ASTNode(type="CLASS", name=m.group(1)))

    for m in re.finditer(
        r"(public|private|protected|internal)\s+(?:static\s+|async\s+)*(\w+)\s+(\w+)\s*\(", content
    ):
        root.children.append(ASTNode(
            type="METHOD",
            name=m.group(3),
            attributes={"return_type": m.group(2), "visibility": m.group(1)},
        ))

    return root


def _parse_vb6(content: str, filename: str) -> ASTNode:
    """VB6 parser — regex-based extraction."""
    root = ASTNode(type="MODULE", name=filename, attributes={"language": "VB6"})

    for m in re.finditer(r"(Private|Public)\s+(Sub|Function)\s+(\w+)\s*\(([^)]*)\)", content, re.IGNORECASE):
        root.children.append(ASTNode(
            type=m.group(2).upper(),
            name=m.group(3),
            attributes={"visibility": m.group(1), "parameters": m.group(4).strip()},
        ))

    return root


def _parse_generic(content: str, filename: str) -> ASTNode:
    """Fallback generic parser — preserves raw source for LLM processing."""
    return ASTNode(
        type="MODULE",
        name=filename,
        raw_source=content,
        attributes={"language": "UNKNOWN", "needs_llm_parse": True},
    )


def _extract_brace_block(content: str, start: int) -> str | None:
    """Extract the content of a brace-delimited block."""
    idx = content.find("{", start)
    if idx == -1:
        return None
    depth = 0
    for i in range(idx, len(content)):
        if content[i] == "{":
            depth += 1
        elif content[i] == "}":
            depth -= 1
            if depth == 0:
                return content[idx + 1 : i]
    return None
