Universal Code Transformation Platform (UCTP)
Enterprise-Grade Technical Specification — v2.0

> **All infrastructure components are open-source and free for enterprise use.** No proprietary SaaS dependencies required. Self-hosted, air-gappable.

---

# 1. Product Overview

## Vision

The Universal Code Transformation Platform (UCTP) is an AI-powered, self-hosted platform that converts, modernizes, and documents any legacy codebase into any target technology stack. Unlike simple transpilers or syntax-level converters, UCTP performs **semantic-preserving transformation** — retaining business intent, domain rules, and data flow through LLM-powered multi-agent analysis, before emitting fully production-ready code in any target language.

## Target Users

| Segment | Use Case | Legacy Stack |
|---------|----------|--------------|
| Commercial Banks | Core banking modernization | COBOL / PL/SQL |
| Insurance Firms | Policy engine migration | VB6 / COBOL |
| Government Agencies | Mission-critical system rewrites | Mainframe ALC / MUMPS |
| Large Enterprises | Monolith decomposition / version upgrades | Java EE / PHP / C# |
| ISVs | Product stack upgrades | Delphi / PowerBuilder |

## Key Value Propositions

- **Speed**: Replace 3–7 year manual rewrites with AI-automated transformation cycles measured in weeks
- **Fidelity**: Semantic preservation through LLM multi-agent analysis — not syntax copy-paste — ensures zero business-logic regression
- **Coverage**: Support for 14+ source and 9 target languages out of the box
- **Auditability**: Every transformation decision is logged, traceable, and human-reviewable before code is emitted
- **Open-Source Stack**: 100% open-source infrastructure — no vendor lock-in, no proprietary SaaS dependencies

## Core Differentiators

- LLM-powered multi-agent transformation pipeline (Analysis → Compatibility → Review → Convert → Restructure → Report)
- Human-in-the-loop review gate — pipeline pauses for approval before code generation
- Both **language conversion** (COBOL → Java) and **version upgrade** (Java 8 → Java 21) modes
- One-click DevOps scaffolding: Dockerfiles, build configs, READMEs emitted alongside converted code
- Real-time progress tracking via WebSocket
- Fully self-hosted — runs on Docker Compose with 5 open-source containers

---

# 2. Core Features

## 2.1 Input Layer

### 2.1.1 Source Upload (Implemented)

```
ZIP file upload (up to 2 GB per project)
  ├── Recursive directory scanning via AdmZip
  ├── Binary / build artifact exclusion (node_modules, .git, __pycache__, dist, build, target, .gradle, .idea, .vscode)
  ├── Automatic language detection from file extensions
  ├── LOC counting per file
  └── Files stored in MinIO (S3-compatible) with DB records
```

### 2.1.2 Repository Integrations (Roadmap)

```
GitHub (OAuth App)
  ├── Public & private repos
  ├── Branch/tag selection
  └── Webhook for continuous sync

GitLab (OAuth2)
  ├── Self-hosted & cloud
  └── CI artifact ingestion

Bitbucket (OAuth2)
  └── Workspace/project scoping

Azure DevOps (PAT / OAuth)
  └── TFVC + Git support
```

### 2.1.3 Language Detection Engine

The detection pipeline uses **file extension mapping** for fast, reliable detection:

```
Extension Mapping (implemented):
  .cbl, .cob, .cpy     → COBOL
  .java                  → Java
  .py                    → Python
  .cs                    → C#
  .vb, .bas, .frm, .cls → VB6
  .php                   → PHP
  .go                    → Go
  .rs                    → Rust
  .kt, .kts             → Kotlin
  .ts, .tsx             → TypeScript
  .js, .jsx             → JavaScript
  .sql, .pls, .pks, .pkb → SQL/PL-SQL
  .c, .h                → C
  .cpp, .hpp, .cc       → C++
  .rb                    → Ruby
  .swift                 → Swift
  .pas, .dpr            → Delphi
  .asp                   → Classic ASP
  .cfm                   → ColdFusion
```

Source language is determined by most-frequent file extension across the project.

**Supported source languages:**

| Family | Languages |
|--------|-----------|
| Mainframe | COBOL, RPG |
| Legacy OOP | VB6, Delphi, PowerBuilder |
| Legacy Web | PHP, Classic ASP, ColdFusion |
| Enterprise | Java, C#, Python |
| Database | PL/SQL, T-SQL |
| Systems | C, C++ |
| Scripting | MUMPS |
2.2 Universal Code Understanding Engine
This is the intelligence core of the platform. Its job is to parse ANY source language and produce a normalized, language-agnostic semantic model called the Unified Semantic IR (USIR).

2.2.1 Multi-Language AST Parsers
Each supported language has a dedicated parser that produces a canonical parse tree:

text
Language Parsers:
  ├── COBOL: GnuCOBOL + custom ANTLR4 grammar (handles COMP-3, OCCURS DEPENDING ON)
  ├── Java: JavaParser (full AST) / Eclipse JDT
  ├── PHP: nikic/php-parser
  ├── Python: CPython ast module
  ├── VB6: ANTLR4 VB6 grammar
  ├── PL/SQL: ANTLR4 PLSQL grammar
  ├── C/C++: libclang (Clang AST)
  └── Generic: Tree-sitter grammars (for long-tail languages)
Critical for COBOL: Handle:

COPY statement inclusion (copybook resolution before parsing)

REPLACE directives applied before AST construction

REDEFINES clauses (overlapping memory layouts — tracked explicitly in IR)

OCCURS DEPENDING ON (dynamic array length — modeled as variable-length arrays in IR)

2.2.2 Unified Semantic IR (USIR) — The Heart of the Platform
The USIR is a language-neutral, graph-based representation of a program. It captures meaning — not syntax — enabling any-to-any language conversion without creating direct source-to-target mapping tables.

USIR Schema (JSON/Protobuf)
json
{
  "project_id": "proj_abc123",
  "modules": [
    {
      "module_id": "mod_001",
      "source_file": "ACCTPROC.cbl",
      "source_language": "COBOL85",
      "module_type": "BATCH_PROGRAM",
      "metadata": {
        "lines_of_code": 1842,
        "cyclomatic_complexity": 34,
        "detected_domain": "BANKING_ACCOUNT_PROCESSING"
      },
      "data_definitions": [
        {
          "id": "dd_001",
          "name": "WS-ACCOUNT-BALANCE",
          "ir_type": "DECIMAL",
          "precision": 11,
          "scale": 2,
          "source_type": "COMP-3",
          "scope": "MODULE",
          "redefines": null,
          "occurs": null
        }
      ],
      "functions": [
        {
          "id": "fn_001",
          "name": "CALCULATE-INTEREST",
          "kind": "PROCEDURE",
          "parameters": ["dd_001", "dd_002"],
          "return_type": "DECIMAL",
          "control_flow": { ... },
          "data_flow": { ... },
          "business_rules": [ ... ],
          "side_effects": ["WRITES: ACCOUNT-FILE", "CALLS: DATE-ROUTINE"],
          "error_handling": { ... }
        }
      ],
      "control_flow_graph": { ... },
      "data_flow_graph": { ... },
      "dependency_graph": { ... },
      "business_rules": [ ... ],
      "io_operations": [ ... ]
    }
  ]
}
USIR Node Types
Control Flow Nodes:

Node Type	Description	COBOL Source	IR Representation
SEQUENCE	Sequential statements	Procedure Division paragraphs	SeqBlock(stmts[])
CONDITIONAL	If/else branches	IF ... ELSE ... END-IF	CondNode(pred, then, else)
LOOP_FOR	Counted iteration	PERFORM N TIMES	ForLoop(counter, body)
LOOP_WHILE	Condition-driven loop	PERFORM UNTIL condition	WhileLoop(cond, body)
LOOP_FOREACH	Table iteration	PERFORM VARYING I FROM 1 BY 1	ForEachLoop(var, range, body)
CALL	Subprogram invocation	CALL 'SUBPROG' USING params	CallNode(target, args, return)
GOTO	Unconditional jump	GO TO paragraph	GotoNode(target) — flagged for human review
EXCEPTION	Error handling	ON EXCEPTION / ON SIZE ERROR	TryCatch(body, handlers[])
RETURN	Exit from function	STOP RUN / GOBACK	ReturnNode(value?)
Data Flow Nodes:

Node Type	Description
READ_VAR	Variable read
WRITE_VAR	Variable assignment
READ_FILE	Sequential/indexed file read
WRITE_FILE	File write
DB_QUERY	SQL SELECT
DB_MUTATION	SQL INSERT/UPDATE/DELETE
STREAM_CONSUME	Message queue read
STREAM_PRODUCE	Message queue publish
EXTERNAL_CALL	External system/API call
Business Rule Nodes:

json
{
  "rule_id": "br_001",
  "type": "VALIDATION",
  "description": "Account balance must not go below minimum threshold",
  "expression": "WS-BALANCE >= WS-MIN-BALANCE",
  "action_on_fail": "MOVE 'INSUFF-FUNDS' TO WS-ERROR-CODE",
  "origin_lines": [142, 156],
  "confidence": 0.97
}
2.2.3 Symbol Table
A flat-resolution global symbol table across the entire project:

text
SymbolTable {
  symbols: Map<qualified_name, SymbolEntry>
  
  SymbolEntry {
    id: string
    qualified_name: string   // e.g., "ACCTPROC.WS-ACCOUNT-BALANCE"
    kind: VARIABLE | FUNCTION | TYPE | CONSTANT | LABEL | MODULE
    type: IRType
    defined_in: module_id
    referenced_in: module_id[]
    mutated_in: module_id[]
    call_sites: CallSite[]
  }
}
2.2.4 Dependency Graph
A directed acyclic graph (DAG) representing all inter-module dependencies:

text
DependencyGraph {
  nodes: Module[]
  edges: Dependency[]
  
  Dependency {
    from: module_id
    to: module_id
    kind: CALLS | READS_DATA | WRITES_DATA | COPIES | INCLUDES
    weight: number  // frequency of interaction
  }
}
This graph drives:

Transformation ordering (topological sort → transform leaves first)

Microservice boundary detection (community detection algorithms on the graph)

Dead code identification (unreachable nodes)

2.2.5 Cross-File Linking
For projects with 1,000+ files, cross-file linking resolves:

COBOL COPY and REPLACE directives before parsing

Dynamic CALL targets by string constant analysis

INCLUDE / IMPORT chains

Database table/view ownership across multiple stored procedure files

2.3 Language Transformation Engine — MOST CRITICAL COMPONENT
This engine converts USIR into target-language code using a three-phase pipeline: IR enrichment, target mapping, and code emission.

Phase 1: Source → USIR (Ingestion Phase)
text
COBOL Source File
       │
       ▼
┌─────────────────────┐
│   Preprocessor      │  ← Resolve COPY/REPLACE
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│   ANTLR4 Parser     │  ← Build Parse Tree
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│   AST Builder       │  ← Typed AST nodes
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│  Semantic Analyzer  │  ← Type resolution, scope analysis
└────────┬────────────┘
         │
         ▼
┌─────────────────────┐
│   IR Emitter        │  ← Produce USIR JSON/Protobuf
└─────────────────────┘
COBOL-Specific Normalization Rules:

COBOL Construct	USIR Normalization
PERFORM paragraph THRU end-para	Inline paragraph body into a SeqBlock
GO TO paragraph	Convert to structured WhileLoop + CondNode where possible; flag unstructured jumps for review
EVALUATE (case/switch)	Map to SwitchNode(subject, cases[], default)
COMPUTE expr	Decompose into typed ArithNode tree
STRING ... INTO	Map to StringConcatNode
REDEFINES	Create UnionType in IR data definitions
OCCURS DEPENDING ON	Create DynamicArrayType(max_size, size_field_ref)
COMP-3 / Packed Decimal	Map to IRType.DECIMAL(precision, scale) — never to float
Batch JCL DD statements	Map to FileSourceNode with schema metadata
EXEC SQL ... END-EXEC	Extract SQL, parse into DB_QUERY / DB_MUTATION nodes
Phase 2: USIR Enrichment (AI-Augmented)
Before target code is generated, the USIR is enriched by LLM agents:

text
USIR (raw)
    │
    ▼
┌──────────────────────────────────┐
│  Business Rule Extractor Agent   │  ← LLM: "What business rules does this function enforce?"
└────────────┬─────────────────────┘
             │
             ▼
┌──────────────────────────────────┐
│  Domain Classifier Agent         │  ← LLM: "This is an interest calculation in banking domain"
└────────────┬─────────────────────┘
             │
             ▼
┌──────────────────────────────────┐
│  GOTO Restructurer Agent         │  ← Converts unstructured control flow to structured IR
└────────────┬─────────────────────┘
             │
             ▼
USIR (enriched)
Phase 3: USIR → Target Language (Emission Phase)
The emission phase uses a target language code generator — a templated, rule-based system augmented by LLM for idiom adaptation:

text
USIR (enriched)
       │
       ▼
┌─────────────────────────┐
│   Target Language       │  ← Java / Python / Go / Node.js
│   Profile Loader        │
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│   Type Mapper           │  ← Maps IR types to target types
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│   Pattern Mapper        │  ← Maps IR patterns to target idioms
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│   Code Template Engine  │  ← Jinja2 / Handlebars templates
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│   LLM Idiom Refiner     │  ← "Make this code idiomatic Java 17"
└────────┬────────────────┘
         │
         ▼
┌─────────────────────────┐
│   Consistency Validator │  ← Cross-file type checking, API contract validation
└─────────────────────────┘
Type Mapping Tables
Numeric Types:

IR Type	Java	Python	Go	TypeScript
INTEGER(8)	byte	int	int8	number
INTEGER(16)	short	int	int16	number
INTEGER(32)	int	int	int32	number
INTEGER(64)	long	int	int64	bigint
DECIMAL(p,s)	BigDecimal	Decimal	apd.Decimal	Decimal.js
FLOAT(32)	float	float	float32	number
FLOAT(64)	double	float	float64	number
BOOLEAN	boolean	bool	bool	boolean
⚠️ CRITICAL: COBOL COMP-3 packed decimal MUST map to BigDecimal / Decimal — NEVER to double or float. Floating-point arithmetic violates banking compliance requirements.

String Types:

IR Type	Java	Python	Go	TypeScript
STRING(fixed, n)	String (padded)	str	string	string
STRING(variable)	String	str	string	string
BINARY(n)	byte[]	bytes	[]byte	Buffer
Collection Types:

IR Type	Java	Python	Go	TypeScript
ARRAY(T, n)	T[]	List[T]	[n]T	T[]
DYNAMIC_ARRAY(T)	List<T>	List[T]	[]T	T[]
MAP(K, V)	HashMap<K,V>	Dict[K,V]	map[K]V	Map<K,V>
RECORD(fields)	POJO / Record	dataclass	struct	interface
Control Flow Pattern Mappings
COBOL → Java Example (Full):

text
// SOURCE: COBOL
PROCEDURE DIVISION.
    MAIN-LOGIC.
        PERFORM OPEN-FILES.
        PERFORM UNTIL WS-EOF = 'Y'
            READ ACCOUNT-FILE INTO WS-ACCOUNT-RECORD
                AT END MOVE 'Y' TO WS-EOF
                NOT AT END PERFORM PROCESS-ACCOUNT
            END-READ
        END-PERFORM.
        PERFORM CLOSE-FILES.
        STOP RUN.

    PROCESS-ACCOUNT.
        IF WS-ACCOUNT-TYPE = 'SAV'
            COMPUTE WS-INTEREST = WS-BALANCE * WS-INTEREST-RATE / 100
            ADD WS-INTEREST TO WS-BALANCE
            PERFORM UPDATE-BALANCE
        ELSE
            MOVE 'SKIP' TO WS-PROCESS-STATUS
        END-IF.
USIR (Intermediate):

json
{
  "function": "MAIN_LOGIC",
  "body": [
    {"type": "CALL", "target": "OPEN_FILES"},
    {
      "type": "LOOP_WHILE",
      "condition": {"op": "NEQ", "left": "WS_EOF", "right": "'Y'"},
      "body": [
        {
          "type": "READ_FILE",
          "source": "ACCOUNT_FILE",
          "into": "WS_ACCOUNT_RECORD",
          "at_end": {"type": "WRITE_VAR", "target": "WS_EOF", "value": "'Y'"},
          "not_at_end": {"type": "CALL", "target": "PROCESS_ACCOUNT"}
        }
      ]
    },
    {"type": "CALL", "target": "CLOSE_FILES"},
    {"type": "RETURN"}
  ]
}
Generated Java:

java
// TARGET: Java 17 — Generated by UCTP
@Service
public class AccountProcessor {

    private final AccountRepository accountRepository;
    private final AccountFileReader fileReader;

    public void mainLogic() throws ProcessingException {
        try (var reader = fileReader.open()) {
            AccountRecord record;
            while ((record = reader.readNext()) != null) {
                processAccount(record);
            }
        }
    }

    private void processAccount(AccountRecord account) {
        if ("SAV".equals(account.getAccountType())) {
            BigDecimal interest = account.getBalance()
                .multiply(account.getInterestRate())
                .divide(BigDecimal.valueOf(100), 2, RoundingMode.HALF_UP);
            account.setBalance(account.getBalance().add(interest));
            accountRepository.updateBalance(account);
        }
        // else: account status remains unchanged (SKIP)
    }
}
Language-Specific Transformation Strategies
COBOL Batch Jobs → REST APIs:

COBOL Pattern	Target API Pattern
File input DD statement	POST /api/v1/accounts/process with multipart upload OR streaming
PERFORM UNTIL EOF loop	Stream processing with pagination
WORKING-STORAGE SECTION globals	Request-scoped context object / DTO
RETURN-CODE / SQLCODE	HTTP status codes + structured error response
JCL STEP sequence	Orchestrated microservice call chain
Batch report output	PDF/CSV generation endpoint
PL/SQL Stored Procedures → Microservices:

PL/SQL Pattern	Microservice Pattern
Stored procedure	Service method
Package	Service class
Cursor	Repository query method (JPA/GORM)
Database trigger	Event listener / Domain event
DB sequence	UUID / Snowflake ID
Exception block	Service-layer exception + global handler
Plugin Architecture for New Languages
Every language is implemented as a Language Plugin conforming to the ILanguagePlugin interface:

typescript
interface ILanguagePlugin {
  // Metadata
  readonly languageId: string;       // e.g., "COBOL85"
  readonly languageFamily: string;   // e.g., "MAINFRAME"
  readonly version: string;

  // Parsing
  detect(content: string, filename: string): DetectionResult;
  parse(content: string, options: ParseOptions): ParseTree;
  buildAST(tree: ParseTree): LanguageAST;

  // IR Emission
  toUSIR(ast: LanguageAST, context: ProjectContext): USIRModule;

  // Code Generation (for target plugins)
  fromUSIR?(module: USIRModule, options: EmitOptions): GeneratedFile[];

  // Validation
  validateUSIR?(module: USIRModule): ValidationResult[];
}
Plugins are loaded dynamically from a plugin registry at runtime, enabling:

Community-contributed language plugins

Enterprise-licensed proprietary language plugins

Versioned plugin management (COBOL 74 vs COBOL 2002)

2.4 Modernization Engine
2.4.1 Architecture Transformation: Monolith → Microservices
Service Boundary Detection Algorithm:

text
1. Build dependency graph G from USIR
2. Apply community detection (Louvain algorithm) to identify cohesive clusters
3. For each cluster:
   a. Evaluate cohesion score (intra-cluster edge density)
   b. Evaluate coupling score (inter-cluster edge density)
   c. Apply Domain-Driven Design heuristics (entity ownership, bounded contexts)
4. Propose service boundaries with confidence scores
5. Present to user for approval/adjustment
6. Generate microservice scaffolding per approved boundary
Strangler Fig Pattern Support:

For large codebases, UCTP supports incremental migration:

Identify the highest-value, lowest-risk module first

Generate a facade layer that routes traffic between legacy and new services

Track migration progress as a percentage

2.4.2 Code Quality Improvements
Anti-Pattern	Detection Method	Remediation
Dead code	Unreachable nodes in CFG	Remove + document
God class	Class with >20 methods or >500 LOC	Split using SRP
Long method	Function with cyclomatic complexity >15	Extract method refactoring
Feature envy	Method accessing external fields >50%	Move method
Duplicate code	AST similarity matching (>85% match)	Extract to shared utility
Magic numbers	Literal constants in logic	Extract to named constants
Mutable globals	COBOL WORKING-STORAGE globals	Encapsulate in context objects
2.5 Documentation Engine
2.5.1 Generated Documentation Types
1. API Specification (OpenAPI 3.1):

text
# Auto-generated from USIR
openapi: 3.1.0
info:
  title: Account Processing Service
  description: |
    Migrated from ACCTPROC.cbl (COBOL batch program).
    Handles savings account interest calculation and balance updates.
  version: 1.0.0
paths:
  /accounts/{accountId}/interest:
    post:
      summary: Calculate and apply interest to savings account
      # ... full spec generated
2. Architecture Diagrams (Mermaid):

text
graph TD
    A[Account File Input] --> B[Account Processor Service]
    B --> C{Account Type?}
    C -->|SAV| D[Interest Calculator]
    C -->|OTHER| E[Skip Processing]
    D --> F[Balance Update Service]
    F --> G[(Account Database)]
3. Business Logic Document (Markdown):

Extracted from USIR business rule nodes

Plain-English descriptions generated by LLM from rule predicates

Grouped by domain (Accounts, Loans, Payments)

Cross-referenced with source file + line numbers

4. Data Dictionary:

Every USIR data definition rendered as a tabular data dictionary

Type, format, constraints, source field, target field

Especially valuable for COBOL COPYBOOK field mappings

2.6 Output Engine
2.6.1 Generated Project Structure (Java Spring Boot Example)
text
output/
├── account-processor-service/
│   ├── src/
│   │   ├── main/
│   │   │   ├── java/com/company/accounts/
│   │   │   │   ├── AccountProcessorApplication.java
│   │   │   │   ├── controller/
│   │   │   │   │   └── AccountController.java
│   │   │   │   ├── service/
│   │   │   │   │   ├── AccountService.java
│   │   │   │   │   └── InterestCalculatorService.java
│   │   │   │   ├── repository/
│   │   │   │   │   └── AccountRepository.java
│   │   │   │   ├── model/
│   │   │   │   │   ├── Account.java
│   │   │   │   │   └── InterestCalculationResult.java
│   │   │   │   └── exception/
│   │   │   │       └── InsufficientFundsException.java
│   │   │   └── resources/
│   │   │       ├── application.yaml
│   │   │       └── db/migration/V1__initial_schema.sql
│   │   └── test/
│   │       └── java/com/company/accounts/
│   │           ├── service/AccountServiceTest.java  ← Generated unit tests
│   │           └── integration/AccountIntegrationTest.java
│   ├── Dockerfile
│   ├── docker-compose.yml
│   ├── k8s/
│   │   ├── deployment.yaml
│   │   ├── service.yaml
│   │   ├── configmap.yaml
│   │   └── hpa.yaml
│   ├── .github/
│   │   └── workflows/
│   │       └── ci-cd.yaml
│   └── pom.xml
├── docs/
│   ├── api-spec.yaml
│   ├── architecture.md
│   ├── business-logic.md
│   └── data-dictionary.md
└── transformation-report.json   ← Full audit trail
2.6.2 Test Generation Strategy
Tests are generated from USIR business rules and data flow:

text
For each function in USIR:
  1. Extract input parameter ranges from data definitions
  2. Extract boundary conditions from business rule predicates
  3. Extract expected outputs from return statements
  4. Generate:
     - Happy path test (valid inputs → expected output)
     - Boundary tests (min/max values, zero, null)
     - Error path tests (invalid inputs → exception)
     - Business rule violation tests
3. System Architecture
3.1 High-Level Architecture
text
┌──────────────────────────────────────────────────────────────────┐
│                          CLIENT LAYER                            │
│   Next.js SPA + VS Code Extension + REST API (enterprise)        │
└──────────────────────────┬───────────────────────────────────────┘
                           │ HTTPS
┌──────────────────────────▼───────────────────────────────────────┐
│                        API GATEWAY                               │
│   Kong / AWS API Gateway — Auth, Rate Limiting, Routing          │
└──┬─────────────┬──────────────┬────────────────┬─────────────────┘
   │             │              │                │
   ▼             ▼              ▼                ▼
[Project     [Auth        [Billing         [Notification
 Service]     Service]     Service]         Service]
   │
   ▼
┌─────────────────────────────────────────────────────────────────┐
│                    ORCHESTRATION LAYER                           │
│              (Transformation Workflow Engine)                    │
│   Temporal.io — Durable workflow execution, retry, checkpointing │
└──┬──────────────────────────────────────────────────────────────┘
   │  Dispatches tasks via Kafka
   │
   ├──▶ [Parsing Workers]      — Language detection, AST building, USIR emission
   ├──▶ [AI Analysis Workers]  — LLM agents: business rule extraction, enrichment
   ├──▶ [Transform Workers]    — USIR → target language code generation
   ├──▶ [Doc Workers]          — Documentation generation
   └──▶ [Output Workers]       — Repo assembly, zip packaging, S3 upload

┌─────────────────────────────────────────────────────────────────┐
│                         DATA LAYER                              │
├────────────────┬────────────────┬───────────────┬───────────────┤
│  PostgreSQL     │   Redis         │   S3/MinIO     │  Pinecone /   │
│  (metadata,    │  (session,      │  (raw source   │  Weaviate     │
│  projects,     │  job status,    │  code, USIR,   │  (code        │
│  users, audit) │  cache)         │  generated)    │  embeddings)  │
└────────────────┴────────────────┴───────────────┴───────────────┘
3.2 Component Responsibilities
Component	Technology	Responsibility
API Gateway	Kong / AWS APIGW	Auth, routing, rate limiting, TLS termination
Project Service	FastAPI (Python)	Project CRUD, job orchestration trigger
Auth Service	Node.js + Keycloak	OAuth2/OIDC, RBAC, API keys
Orchestration	Temporal.io	Durable workflow execution with retry and checkpointing
Parsing Workers	Python (celery)	AST building, USIR emission
AI Workers	Python (celery)	LLM orchestration, RAG pipeline
Transform Workers	Python (celery)	Code generation, template rendering
Output Workers	Node.js	File assembly, git repo generation
Frontend	Next.js 14	SPA, code diff viewer, approval workflow
4. AI/LLM Pipeline
4.1 Code Chunking Strategy
Large codebases cannot be processed in a single LLM context window. UCTP uses a hierarchical chunking strategy:

text
Project
  └── Module (file)
        └── Function/Paragraph
              └── Block (if function > 200 tokens)

Chunking Rules:
  - Prefer semantic boundaries (function start/end)
  - Maximum chunk size: 3,000 tokens (leaves room for system prompt + output)
  - Overlap: 100 tokens at chunk boundaries for context continuity
  - COBOL: Paragraph boundaries are natural chunk points
  - Never split mid-statement
4.2 Embeddings + RAG Pipeline
text
Ingestion:
  1. Chunk all source files (function-level preferred)
  2. Generate embeddings via text-embedding-3-large (OpenAI) or local equivalent
  3. Store in Pinecone with metadata: {file, function, language, domain, module_id}

Retrieval (at transform time):
  1. For each target function being generated, embed the USIR function node
  2. Retrieve top-K most similar source chunks (K=5)
  3. Inject as context: "Similar functions in this codebase include..."
  4. This ensures naming consistency and pattern reuse across the project
Why RAG matters for code transformation:
Without cross-file context, an LLM generating file 847 of 1,000 has no awareness that a utility function it's about to generate already exists in file 12. RAG retrieval catches this and injects the reference.

4.3 Multi-Step Prompt Chain
text
Step 1: FILE ANALYSIS
  Input: raw source file
  Output: structured JSON summary (functions, dependencies, business rules)
  Model: Claude 3.5 Sonnet / GPT-4o

Step 2: IR CONVERSION
  Input: AST + file summary
  Output: USIR JSON for this module
  Model: GPT-4o (structured output mode, JSON schema enforced)

Step 3: IR MERGING
  Input: all module USIRs
  Process: graph merge, dedup symbols, resolve cross-references
  (Deterministic code — no LLM needed here)

Step 4: ENRICHMENT
  Input: merged USIR
  Output: USIR + business rules + domain labels
  Model: Claude 3.5 Sonnet

Step 5: CODE GENERATION
  Input: enriched USIR module + RAG context + target language profile
  Output: target language code file(s)
  Model: GPT-4o / Claude 3.5 Sonnet

Step 6: CONSISTENCY VALIDATION
  Input: all generated files
  Process: static type checking, API contract validation, import resolution
  Output: issues list → fed back to Step 5 for targeted regeneration
4.4 Model Selection Strategy
Task	Preferred Model	Fallback	Reason
Business rule extraction	Claude 3.5 Sonnet	GPT-4o	Better at nuanced natural language
USIR JSON generation	GPT-4o (JSON mode)	Claude 3.5	Strict structured output
Code generation	GPT-4o / Claude 3.5	CodeLlama-70B (local)	Quality + cost tradeoff
Documentation writing	Claude 3.5 Sonnet	GPT-4o	Superior prose quality
Validation / review	GPT-4o	Llama 3.1-70B	Cost optimization
5. Prompt Engineering Strategy
5.1 Prompt A — File-Level Analysis
text
SYSTEM:
You are a senior software analyst specializing in legacy code reverse engineering.
Your task is to analyze the provided {source_language} source code and extract a
structured analysis. Be precise and conservative — only state what is explicitly
present in the code, never infer beyond the evidence.

Output MUST be valid JSON conforming to the FileAnalysis schema.

USER:
Analyze the following {source_language} file: {filename}

```{source_language}
{source_code}
```

Extract:
1. All functions/paragraphs/procedures with their names, parameters, and return types
2. All external dependencies (called programs, imported modules, referenced files/tables)
3. Business rules as plain-English statements with the source line reference
4. Data structures defined in this file
5. Side effects (files read/written, databases modified, external services called)
6. Error handling patterns

Output as JSON:
{
  "filename": "...",
  "language": "...",
  "functions": [...],
  "dependencies": [...],
  "business_rules": [...],
  "data_structures": [...],
  "side_effects": [...],
  "error_handling": [...]
}
5.2 Prompt B — IR Conversion
text
SYSTEM:
You are a compiler engineer specializing in building language-agnostic
Intermediate Representations. Convert the provided {source_language} code
to the UCTP Unified Semantic IR (USIR) format.

Rules:
- NEVER lose information. If you cannot represent something, use an
  "OPAQUE" node with the raw source preserved.
- COBOL COMP-3 → IRType.DECIMAL(precision, scale) — never float
- Preserve all business rule predicates exactly
- Unstructured GOTO: attempt restructuring; if impossible, emit GotoNode
  with "needs_human_review: true"

Output MUST be valid JSON conforming to USIR schema version 2.1.

USER:
Convert this {source_language} function to USIR:

Function name: {function_name}
File analysis context: {file_analysis_json}

Source code:
```{source_language}
{function_source}
```

USIR output:
5.3 Prompt C — Target Code Generation
text
SYSTEM:
You are an expert {target_language} developer. Generate production-quality
{target_language} code from the provided Unified Semantic IR (USIR).

Target language profile:
- Language: {target_language} {target_version}
- Framework: {target_framework}
- Style guide: {style_guide}
- Architecture pattern: {architecture_pattern}

Code generation rules:
1. Preserve ALL business logic from the USIR exactly
2. Use idiomatic {target_language} patterns
3. Generate complete, compilable code — no placeholders
4. Add Javadoc/docstrings for all public methods
5. Use {target_decimal_type} for all monetary/decimal values
6. Implement proper exception handling using {target_exception_pattern}
7. Do NOT add logic not present in the USIR

Similar functions from this project (for naming/style consistency):
{rag_context}

USER:
Generate {target_language} code for the following USIR module:

{usir_module_json}

Generate:
1. Main implementation file
2. Unit test file (cover all business rules)
3. Any required DTO/model classes
5.4 Prompt D — Aggregation / Consistency Check
text
SYSTEM:
You are a code review expert. You are reviewing a set of {target_language}
files that were independently generated from a legacy system migration.
Your task is to identify inconsistencies and produce a fix list.

Check for:
1. Method/function references that don't exist in the generated codebase
2. Type mismatches at call sites
3. Duplicated utility functions that should be consolidated
4. Inconsistent naming (e.g., same concept named differently in different files)
5. Missing error handling at service boundaries
6. Circular dependencies

USER:
Review the following generated files and produce a structured inconsistency report:

{generated_files_manifest}

For each file, the public API surface is:
{api_surfaces_json}

Output a JSON list of issues, each with:
{
  "issue_id": "...",
  "severity": "CRITICAL|HIGH|MEDIUM|LOW",
  "file": "...",
  "line": ...,
  "description": "...",
  "suggested_fix": "..."
}
6. Technology Stack
6.1 Full Stack Overview
Frontend
Component	Technology	Rationale
Framework	Next.js 14 (App Router)	SSR for project dashboard, RSC for performance
UI Library	shadcn/ui + Tailwind CSS	Fast, accessible component primitives
Code Viewer	Monaco Editor	VS Code-grade diff viewer for before/after
Diagram Rendering	Mermaid.js + ReactFlow	Architecture diagram interactive view
State Management	Zustand + React Query	Simple global state + server state sync
Real-time	WebSocket (Socket.io)	Live transformation progress updates
Backend
Service	Technology	Rationale
API Gateway	Kong (self-hosted)	Plugin ecosystem, rate limiting, auth
Project Service	FastAPI (Python 3.12)	Async, OpenAPI auto-gen, Python AI ecosystem
Auth Service	Node.js + Keycloak	Enterprise SSO, SAML, RBAC
Workflow Engine	Temporal.io	Durable execution, retry semantics, visibility
Worker Runtime	Python + Celery	Rich NLP/AI library support
Parser Runtime	Python + Java sidecar	ANTLR4 (Java) called via gRPC from Python
AI/LLM
Component	Technology
Primary LLM	OpenAI GPT-4o + Claude 3.5 Sonnet (dual-model routing)
Local LLM fallback	Ollama + CodeLlama-70B (for air-gapped enterprise)
Embeddings	text-embedding-3-large (OpenAI) / nomic-embed-text (local)
LLM Orchestration	LangChain + LangGraph (multi-agent workflows)
Vector DB	Pinecone (SaaS) / Weaviate (self-hosted enterprise)
Prompt Management	LangSmith (tracing + versioning)
Data & Infrastructure
Component	Technology
Primary Database	PostgreSQL 16 (projects, users, audit)
Cache	Redis 7 (job status, session, rate limits)
Object Storage	AWS S3 / MinIO (self-hosted)
Message Queue	Apache Kafka (job dispatch, event streaming)
Search	Elasticsearch (code search across projects)
CDN	CloudFront
7. DevOps
7.1 Infrastructure Architecture
text
Production Environment:
  ├── AWS Multi-Region (us-east-1 primary, eu-west-1 secondary)
  ├── EKS (Kubernetes 1.29) — all services containerized
  ├── RDS Aurora PostgreSQL — Multi-AZ
  ├── ElastiCache Redis — Cluster mode
  ├── MSK (Managed Kafka)
  └── S3 with cross-region replication

Multi-Tenant Isolation:
  ├── Database: Row-level security (tenant_id on all tables)
  ├── Storage: S3 prefix-based isolation per tenant
  ├── Kubernetes: Namespace-per-enterprise-tier customers
  └── Network: VPC peering for dedicated enterprise deployments
7.2 CI/CD Pipeline
text
# .github/workflows/main.yaml (representative)
stages:
  - lint:       ESLint, Black, mypy, Trivy (container scan)
  - test:       Unit tests, integration tests, contract tests (Pact)
  - build:      Docker multi-stage builds (distroless base images)
  - push:       ECR (tagged: git-sha + semver)
  - deploy-staging: Helm upgrade, smoke tests
  - deploy-prod: Blue/green deployment via Argo CD
  - notify:     Slack + PagerDuty on failures
7.3 Autoscaling Workers
text
# Kubernetes HPA for Transform Workers
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
spec:
  scaleTargetRef:
    name: transform-worker
  minReplicas: 3
  maxReplicas: 200
  metrics:
    - type: External
      external:
        metric:
          name: kafka_consumer_lag
        target:
          type: AverageValue
          averageValue: "50"  # Scale up when lag > 50 messages per pod
Scaling triggers:

Kafka consumer lag (primary signal)

CPU utilization > 70%

Custom metric: active transformation jobs / worker count

8. Security
8.1 Data Protection
Concern	Solution
Encryption at rest	AES-256 (S3 SSE-KMS, RDS encryption)
Encryption in transit	TLS 1.3 everywhere (internal + external)
Private repo tokens	AWS Secrets Manager (never stored in DB)
Source code isolation	Per-project S3 prefix + IAM policy per tenant
Air-gapped deployment	Full on-premise option with Helm chart (no external LLM calls)
8.2 Access Control
text
Roles:
  ├── PLATFORM_ADMIN     — Full access, billing, user management
  ├── PROJECT_OWNER      — Create/delete projects, manage team
  ├── DEVELOPER          — View + approve transformations, download output
  ├── VIEWER             — Read-only access to results and documentation
  └── API_CLIENT         — Service account for CI/CD integration

Row-Level Security (PostgreSQL):
  CREATE POLICY tenant_isolation ON projects
    USING (tenant_id = current_setting('app.tenant_id')::uuid);
8.3 Compliance
SOC 2 Type II audit trail (all transformation decisions logged)

GDPR: No source code retention beyond project lifetime (configurable purge)

HIPAA: BAA available for healthcare customers

Source code never used for LLM training (contractual guarantee + data processing agreement)

9. Performance
9.1 Handling Large Codebases (1M+ LOC)
Parallel Processing Architecture:

text
1M LOC codebase (e.g., 10,000 COBOL files @ 100 LOC each)

Phase 1 — Parsing (parallelized by file):
  200 parsing workers × 50 files each = 10,000 files
  Estimated time: ~15 minutes (50ms per file avg)

Phase 2 — AI Analysis (parallelized by function):
  ~100,000 functions total
  500 AI workers × LLM API rate limits
  Estimated time: ~45 minutes (depends on LLM throughput)

Phase 3 — IR Merge (single pass, fast):
  Graph merge algorithm: O(N log N)
  Estimated time: ~2 minutes

Phase 4 — Code Generation (parallelized by module):
  10,000 modules → 500 workers
  Estimated time: ~30 minutes

Phase 5 — Consistency validation + output packaging:
  Estimated time: ~10 minutes

TOTAL: ~1.5–2 hours for 1M LOC (with 500 workers)
9.2 Cost Optimization
Strategy	Savings
Tiered model routing: use GPT-3.5 for simple analysis, GPT-4o for complex generation	60–70% LLM cost reduction
Semantic caching: cache LLM responses for identical USIR nodes	20–30% cache hit rate on large monorepos
Incremental processing: only re-process files changed since last run	Near-zero cost on incremental updates
Batch API: use OpenAI Batch API for async non-urgent jobs	50% cost reduction
Local LLM fallback: CodeLlama for low-complexity files	Configurable by tier
10. UX Flow
10.1 User Journey
text
1. ONBOARD
   └── Connect repo (GitHub OAuth) or upload ZIP
       └── Language detection runs automatically (30s)

2. CONFIGURE
   ├── Select target stack (e.g., "COBOL → Java 17 + Spring Boot")
   ├── Select architecture style (Monolith / Microservices / Serverless)
   └── Configure output preferences (naming conventions, test frameworks)

3. ANALYZE (async)
   ├── Progress: "Parsing files... 847/1,203"
   ├── Progress: "Extracting business rules... 23%"
   └── Duration indicator (estimated time remaining)

4. PREVIEW DASHBOARD
   ├── Architecture diagram (proposed service boundaries)
   ├── Business logic summary (extracted domain rules)
   ├── Sample transformations (3 representative files, before/after diff)
   ├── Risk report (flagged GOTO nodes, ambiguous constructs)
   └── Cost/time estimate for full transformation

5. HUMAN APPROVAL GATE
   ├── Approve service boundaries (drag to adjust)
   ├── Review flagged items (GOTO restructuring, REDEFINES handling)
   └── Confirm → trigger full transformation

6. TRANSFORM (async)
   └── Real-time progress per service / per file

7. REVIEW OUTPUT
   ├── Full code diff viewer (Monaco Editor)
   ├── Test results (auto-run generated tests)
   ├── Documentation preview
   └── Download ZIP or push to new repo branch
11. Risks & Mitigations
Risk	Severity	Mitigation
Incorrect semantic translation	CRITICAL	IR-level unit tests for every transformation rule; LLM output validated by static analysis; generated tests must pass before delivery 
COBOL GOTO spaghetti	HIGH	Automatic restructuring attempt + mandatory human review gate for unresolvable GOTOs; annotated in output
LLM hallucination	HIGH	Structured output (JSON schema enforcement), RAG for factual grounding, rule-based validator as post-LLM gate 
REDEFINES / overlapping data	HIGH	Explicit UnionType IR node; target code generates explicit field accessor methods
PL/SQL cursor semantics	MEDIUM	Cursor → pagination or streaming result set; test generated with Oracle-compatible dataset
Concurrency model mismatch	MEDIUM	Target concurrency profile specified upfront; COBOL sequential → Java synchronized methods flagged
Character encoding (EBCDIC)	MEDIUM	EBCDIC → UTF-8 normalization as first pipeline step; encoding detected per-file
LLM API downtime	LOW	Dual-provider routing (OpenAI primary, Anthropic fallback); local LLM tertiary fallback
IP / confidentiality leak	LOW	Zero-retention data processing agreements; optional fully air-gapped deployment
