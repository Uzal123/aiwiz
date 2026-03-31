# Aiwiz

AI-powered SaaS platform that converts, modernizes, and documents legacy codebases into any target technology stack.

## Architecture

```
Frontend (Next.js 14)  →  Backend (Express/Prisma)  →  Python Services (FastAPI)
     :3000                     :3001                    Parser :8001
                                                        Orchestrator :8002
                                                        Agents :8003-8007
```

## Quick Start

```bash
# 1. Clone and install
npm install
cd backend && npm install
cd ../frontend && npm install

# 2. Start infrastructure
docker compose up -d

# 3. Run database migrations
npm run db:migrate

# 4. Start Python services
cd python && pip install -r requirements.txt
uvicorn parser.main:app --port 8001 &
uvicorn orchestrator.main:app --port 8002 &

# 5. Start dev servers
npm run dev
```

## Project Structure

```
├── backend/          # Express + Prisma + TypeScript
├── frontend/         # Next.js 14 + shadcn/ui + Tailwind
├── python/           # FastAPI services
│   ├── shared/       # Common utilities (LLM gateway, Redis, RAG)
│   ├── parser/       # Language detection + AST parsing + USIR emission
│   ├── orchestrator/ # LangGraph workflow pipeline
│   └── agents/       # AI agents (analysis, compat, convertor, modulizer, reporting)
├── infra/            # Docker Compose, monitoring configs
└── .github/          # CI/CD workflows
```

## Pipeline

```
Parse → Analysis + Compatibility (parallel) → Human Review Gate → Convertor → Modulizer → Reporting
```
