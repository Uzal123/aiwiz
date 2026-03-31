"""Kafka producer/consumer helpers for Python services."""

import json
import structlog
from aiokafka import AIOKafkaProducer, AIOKafkaConsumer

from .config import get_settings

logger = structlog.get_logger()
settings = get_settings()

_producer: AIOKafkaProducer | None = None


class Topics:
    PARSE_JOB = "aiwiz.parse.job"
    PARSE_RESULT = "aiwiz.parse.result"
    ANALYSIS_JOB = "aiwiz.analysis.job"
    ANALYSIS_RESULT = "aiwiz.analysis.result"
    TRANSFORM_JOB = "aiwiz.transform.job"
    TRANSFORM_RESULT = "aiwiz.transform.result"
    PROJECT_STATUS = "aiwiz.project.status"


async def get_producer() -> AIOKafkaProducer:
    global _producer
    if _producer is None:
        _producer = AIOKafkaProducer(
            bootstrap_servers=settings.kafka_brokers,
            value_serializer=lambda v: json.dumps(v).encode("utf-8"),
            key_serializer=lambda k: k.encode("utf-8") if k else None,
        )
        await _producer.start()
        logger.info("kafka_producer_started")
    return _producer


async def publish_event(topic: str, key: str, value: dict) -> None:
    producer = await get_producer()
    await producer.send_and_wait(topic, value=value, key=key)
    logger.debug("kafka_published", topic=topic, key=key)


def create_consumer(group_id: str, *topics: str) -> AIOKafkaConsumer:
    return AIOKafkaConsumer(
        *topics,
        bootstrap_servers=settings.kafka_brokers,
        group_id=group_id,
        value_deserializer=lambda v: json.loads(v.decode("utf-8")),
        key_deserializer=lambda k: k.decode("utf-8") if k else None,
        auto_offset_reset="earliest",
    )
