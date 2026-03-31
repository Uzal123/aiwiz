"""USIR Schema — Pydantic models for the Unified Semantic IR."""

from __future__ import annotations
from enum import Enum
from pydantic import BaseModel, Field


# ============ Enums ============

class IRTypeKind(str, Enum):
    INTEGER = "INTEGER"
    DECIMAL = "DECIMAL"
    FLOAT = "FLOAT"
    BOOLEAN = "BOOLEAN"
    STRING = "STRING"
    BINARY = "BINARY"
    ARRAY = "ARRAY"
    DYNAMIC_ARRAY = "DYNAMIC_ARRAY"
    MAP = "MAP"
    RECORD = "RECORD"
    VOID = "VOID"
    OPAQUE = "OPAQUE"


class ControlFlowNodeType(str, Enum):
    SEQUENCE = "SEQUENCE"
    CONDITIONAL = "CONDITIONAL"
    LOOP_FOR = "LOOP_FOR"
    LOOP_WHILE = "LOOP_WHILE"
    LOOP_FOREACH = "LOOP_FOREACH"
    CALL = "CALL"
    GOTO = "GOTO"
    EXCEPTION = "EXCEPTION"
    RETURN = "RETURN"
    SWITCH = "SWITCH"


class DataFlowNodeType(str, Enum):
    READ_VAR = "READ_VAR"
    WRITE_VAR = "WRITE_VAR"
    READ_FILE = "READ_FILE"
    WRITE_FILE = "WRITE_FILE"
    DB_QUERY = "DB_QUERY"
    DB_MUTATION = "DB_MUTATION"
    STREAM_CONSUME = "STREAM_CONSUME"
    STREAM_PRODUCE = "STREAM_PRODUCE"
    EXTERNAL_CALL = "EXTERNAL_CALL"


class ModuleType(str, Enum):
    BATCH_PROGRAM = "BATCH_PROGRAM"
    ONLINE_PROGRAM = "ONLINE_PROGRAM"
    SUBROUTINE = "SUBROUTINE"
    STORED_PROCEDURE = "STORED_PROCEDURE"
    CLASS = "CLASS"
    MODULE = "MODULE"
    SCRIPT = "SCRIPT"


class SymbolKind(str, Enum):
    VARIABLE = "VARIABLE"
    FUNCTION = "FUNCTION"
    TYPE = "TYPE"
    CONSTANT = "CONSTANT"
    LABEL = "LABEL"
    MODULE = "MODULE"


class DependencyKind(str, Enum):
    CALLS = "CALLS"
    READS_DATA = "READS_DATA"
    WRITES_DATA = "WRITES_DATA"
    COPIES = "COPIES"
    INCLUDES = "INCLUDES"


# ============ IR Types ============

class IRType(BaseModel):
    kind: IRTypeKind
    precision: int | None = None
    scale: int | None = None
    length: int | None = None
    element_type: IRType | None = None
    key_type: IRType | None = None
    value_type: IRType | None = None
    fields: list[DataDefinition] | None = None
    raw_source: str | None = None  # For OPAQUE types


# ============ Data Definitions ============

class DataDefinition(BaseModel):
    id: str
    name: str
    ir_type: IRType
    source_type: str | None = None  # Original type (e.g., "COMP-3")
    scope: str = "MODULE"
    redefines: str | None = None
    occurs: int | None = None
    occurs_depending_on: str | None = None
    initial_value: str | None = None


# ============ Business Rules ============

class BusinessRule(BaseModel):
    rule_id: str
    type: str  # VALIDATION, CALCULATION, ROUTING, TRANSFORMATION
    description: str
    expression: str | None = None
    action_on_fail: str | None = None
    origin_lines: list[int] = Field(default_factory=list)
    confidence: float = 0.0


# ============ Control Flow ============

class ControlFlowNode(BaseModel):
    type: ControlFlowNodeType
    id: str | None = None
    condition: dict | None = None
    body: list[ControlFlowNode] | None = None
    else_body: list[ControlFlowNode] | None = None
    cases: list[dict] | None = None
    target: str | None = None
    args: list[str] | None = None
    return_value: str | None = None
    handlers: list[dict] | None = None
    needs_human_review: bool = False
    source_lines: list[int] = Field(default_factory=list)


# ============ Functions ============

class USIRFunction(BaseModel):
    id: str
    name: str
    kind: str = "PROCEDURE"
    parameters: list[str] = Field(default_factory=list)
    return_type: IRType | None = None
    control_flow: list[ControlFlowNode] = Field(default_factory=list)
    data_flow: list[dict] = Field(default_factory=list)
    business_rules: list[BusinessRule] = Field(default_factory=list)
    side_effects: list[str] = Field(default_factory=list)
    error_handling: list[dict] = Field(default_factory=list)
    source_lines: tuple[int, int] | None = None


# ============ IO Operations ============

class IOOperation(BaseModel):
    type: str  # FILE_READ, FILE_WRITE, DB_READ, DB_WRITE, API_CALL
    target: str
    schema: dict | None = None
    mode: str | None = None


# ============ Module ============

class USIRModule(BaseModel):
    module_id: str
    source_file: str
    source_language: str
    module_type: ModuleType = ModuleType.MODULE
    metadata: dict = Field(default_factory=dict)
    data_definitions: list[DataDefinition] = Field(default_factory=list)
    functions: list[USIRFunction] = Field(default_factory=list)
    business_rules: list[BusinessRule] = Field(default_factory=list)
    io_operations: list[IOOperation] = Field(default_factory=list)


# ============ Symbol Table ============

class SymbolEntry(BaseModel):
    id: str
    qualified_name: str
    kind: SymbolKind
    type: IRType | None = None
    defined_in: str
    referenced_in: list[str] = Field(default_factory=list)
    mutated_in: list[str] = Field(default_factory=list)


# ============ Dependency Graph ============

class DependencyEdge(BaseModel):
    from_module: str
    to_module: str
    kind: DependencyKind
    weight: float = 1.0


class DependencyGraph(BaseModel):
    nodes: list[str] = Field(default_factory=list)
    edges: list[DependencyEdge] = Field(default_factory=list)


# ============ Project-Level USIR ============

class USIRProject(BaseModel):
    project_id: str
    modules: list[USIRModule] = Field(default_factory=list)
    symbol_table: list[SymbolEntry] = Field(default_factory=list)
    dependency_graph: DependencyGraph = Field(default_factory=DependencyGraph)


# Forward ref resolution
IRType.model_rebuild()
DataDefinition.model_rebuild()
ControlFlowNode.model_rebuild()
