"""Language Detection Engine — multi-signal approach for identifying source languages."""

import re
from pathlib import Path
from pydantic import BaseModel
import structlog

logger = structlog.get_logger()


class DetectionResult(BaseModel):
    language: str
    confidence: float
    method: str  # "extension" | "shebang" | "lexical" | "ast_probe" | "fallback"
    family: str


# Extension → (language, family) mapping
EXTENSION_MAP: dict[str, tuple[str, str]] = {
    # Mainframe
    ".cbl": ("COBOL", "MAINFRAME"),
    ".cob": ("COBOL", "MAINFRAME"),
    ".cpy": ("COBOL_COPYBOOK", "MAINFRAME"),
    ".jcl": ("JCL", "MAINFRAME"),
    ".rpg": ("RPG", "MAINFRAME"),
    ".rpgle": ("RPG", "MAINFRAME"),
    ".pli": ("PLI", "MAINFRAME"),
    # Legacy OOP
    ".vb": ("VB6", "LEGACY_OOP"),
    ".frm": ("VB6", "LEGACY_OOP"),
    ".cls": ("VB6", "LEGACY_OOP"),
    ".bas": ("VB6", "LEGACY_OOP"),
    ".pas": ("DELPHI", "LEGACY_OOP"),
    ".dfm": ("DELPHI", "LEGACY_OOP"),
    ".pbl": ("POWERBUILDER", "LEGACY_OOP"),
    # Legacy Web
    ".php": ("PHP", "LEGACY_WEB"),
    ".asp": ("CLASSIC_ASP", "LEGACY_WEB"),
    ".cfm": ("COLDFUSION", "LEGACY_WEB"),
    ".cfml": ("COLDFUSION", "LEGACY_WEB"),
    # Enterprise
    ".java": ("JAVA", "ENTERPRISE"),
    ".cs": ("CSHARP", "ENTERPRISE"),
    # Database
    ".sql": ("SQL", "DATABASE"),
    ".pks": ("PLSQL", "DATABASE"),
    ".pkb": ("PLSQL", "DATABASE"),
    ".prc": ("PLSQL", "DATABASE"),
    # Systems
    ".c": ("C", "SYSTEMS"),
    ".h": ("C", "SYSTEMS"),
    ".cpp": ("CPP", "SYSTEMS"),
    ".cc": ("CPP", "SYSTEMS"),
    ".asm": ("ASSEMBLY", "SYSTEMS"),
    # Scripting
    ".pl": ("PERL", "SCRIPTING"),
    ".pm": ("PERL", "SCRIPTING"),
    ".tcl": ("TCL", "SCRIPTING"),
    ".m": ("MUMPS", "SCRIPTING"),
    # Modern targets
    ".py": ("PYTHON", "MODERN"),
    ".ts": ("TYPESCRIPT", "MODERN"),
    ".tsx": ("TYPESCRIPT", "MODERN"),
    ".js": ("JAVASCRIPT", "MODERN"),
    ".jsx": ("JAVASCRIPT", "MODERN"),
    ".go": ("GO", "MODERN"),
    ".rs": ("RUST", "MODERN"),
    ".kt": ("KOTLIN", "MODERN"),
}

# Shebang patterns
SHEBANG_MAP = {
    "perl": ("PERL", "SCRIPTING"),
    "python": ("PYTHON", "MODERN"),
    "ruby": ("RUBY", "SCRIPTING"),
    "node": ("JAVASCRIPT", "MODERN"),
    "bash": ("BASH", "SCRIPTING"),
    "sh": ("BASH", "SCRIPTING"),
}

# Lexical fingerprints — top-N unique tokens
LEXICAL_FINGERPRINTS: dict[str, tuple[list[str], str]] = {
    "COBOL": (
        ["IDENTIFICATION", "DIVISION", "PROCEDURE", "WORKING-STORAGE", "PERFORM", "MOVE", "COMPUTE", "EVALUATE", "PIC"],
        "MAINFRAME",
    ),
    "JCL": (
        ["//JOB", "//EXEC", "//DD", "DISP=", "DSN=", "SYSOUT="],
        "MAINFRAME",
    ),
    "PLSQL": (
        ["CREATE OR REPLACE", "PACKAGE BODY", "CURSOR", "EXCEPTION", "PRAGMA", "DBMS_OUTPUT"],
        "DATABASE",
    ),
    "VB6": (
        ["Private Sub", "Public Function", "End Sub", "Dim", "MsgBox", "Set", "Nothing"],
        "LEGACY_OOP",
    ),
    "DELPHI": (
        ["program", "uses", "begin", "end.", "procedure", "TForm", "implementation"],
        "LEGACY_OOP",
    ),
}


def detect_language(content: str, filename: str) -> DetectionResult:
    """Multi-signal language detection pipeline."""

    # Signal 1: File extension (fast path)
    ext = Path(filename).suffix.lower()
    if ext in EXTENSION_MAP:
        lang, family = EXTENSION_MAP[ext]
        return DetectionResult(language=lang, confidence=0.85, method="extension", family=family)

    # Signal 2: Shebang line
    first_line = content.split("\n", 1)[0].strip()
    if first_line.startswith("#!"):
        for key, (lang, family) in SHEBANG_MAP.items():
            if key in first_line.lower():
                return DetectionResult(language=lang, confidence=0.90, method="shebang", family=family)

    # Signal 3: Lexical fingerprinting
    content_upper = content.upper()
    best_match = None
    best_score = 0

    for lang, (tokens, family) in LEXICAL_FINGERPRINTS.items():
        matches = sum(1 for t in tokens if t.upper() in content_upper)
        score = matches / len(tokens)
        if score > best_score and score >= 0.4:
            best_score = score
            best_match = (lang, family, score)

    if best_match:
        lang, family, score = best_match
        return DetectionResult(
            language=lang,
            confidence=min(0.95, 0.5 + score * 0.5),
            method="lexical",
            family=family,
        )

    # Signal 4: Basic heuristics for common patterns
    if re.search(r"class\s+\w+.*\{", content):
        if "System.out" in content or "import java" in content:
            return DetectionResult(language="JAVA", confidence=0.70, method="ast_probe", family="ENTERPRISE")
        if "using System" in content or "namespace" in content:
            return DetectionResult(language="CSHARP", confidence=0.70, method="ast_probe", family="ENTERPRISE")

    # Fallback
    return DetectionResult(language="UNKNOWN", confidence=0.0, method="fallback", family="UNKNOWN")
