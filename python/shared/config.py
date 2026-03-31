from pydantic_settings import BaseSettings
from functools import lru_cache


class Settings(BaseSettings):
    """Shared configuration for all Python services."""

    # Service
    service_name: str = "aiwiz-service"
    debug: bool = False
    log_level: str = "INFO"

    # Database
    database_url: str = "postgresql+asyncpg://aiwiz:aiwiz_dev@localhost:5432/aiwiz"

    # Redis
    redis_url: str = "redis://localhost:6379"

    # Kafka
    kafka_brokers: str = "localhost:9094"

    # Object Storage (MinIO / S3)
    s3_endpoint: str = "http://localhost:9000"
    s3_access_key: str = "minioadmin"
    s3_secret_key: str = "minioadmin"
    s3_bucket: str = "aiwiz-projects"
    s3_region: str = "us-east-1"

    # Qdrant
    qdrant_url: str = "http://localhost:6333"

    # Neo4j
    neo4j_uri: str = "bolt://localhost:7687"
    neo4j_user: str = "neo4j"
    neo4j_password: str = "neo4j_dev"

    # LLM
    litellm_url: str = "http://localhost:4000"
    llm_model_analysis: str = "claude-3-5-sonnet"
    llm_model_ir_generation: str = "gpt-4o"
    llm_model_code_generation: str = "gpt-4o"
    llm_model_documentation: str = "claude-3-5-sonnet"
    llm_model_validation: str = "gpt-4o"
    embedding_model: str = "text-embedding-3-large"

    # Backend service
    backend_url: str = "http://localhost:3001"

    model_config = {"env_file": "../.env", "env_file_encoding": "utf-8", "extra": "ignore"}


@lru_cache()
def get_settings() -> Settings:
    return Settings()
