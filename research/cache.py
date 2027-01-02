"""Content-addressed JSON cache for real API responses (no duplicate calls across methods)."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


@dataclass
class CachedCallRecord:
    cache_key: str
    provider: str
    model: str
    family: str
    stage: str
    question_id: str
    category: str
    temperature: float
    max_tokens: int
    prompt_sha256: str
    raw_text: str
    extracted_answer: str | None
    parse_ok: bool
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None
    latency_ms: float
    status_code: int | None
    error: str | None
    timestamp_utc: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CachedCallRecord":
        return cls(**data)


def make_cache_key(
    *,
    provider: str,
    model: str,
    stage: str,
    question_id: str,
    prompt: str,
    temperature: float,
    max_tokens: int,
) -> tuple[str, str]:
    prompt_sha = hashlib.sha256(prompt.encode("utf-8")).hexdigest()
    material = json.dumps(
        {
            "provider": provider,
            "model": model,
            "stage": stage,
            "question_id": str(question_id),
            "prompt_sha256": prompt_sha,
            "temperature": temperature,
            "max_tokens": max_tokens,
        },
        sort_keys=True,
    )
    key = hashlib.sha256(material.encode("utf-8")).hexdigest()
    return key, prompt_sha


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class ResponseCache:
    """One JSON file per unique call key under research/cache/responses/."""

    def __init__(self, root_dir: Path | str = "research/cache") -> None:
        self.root_dir = Path(root_dir)
        self.responses_dir = self.root_dir / "responses"
        self.responses_dir.mkdir(parents=True, exist_ok=True)
        self.hits = 0
        self.misses = 0

    def _path_for(self, key: str) -> Path:
        return self.responses_dir / f"{key}.json"

    def get(self, key: str) -> CachedCallRecord | None:
        path = self._path_for(key)
        if not path.exists():
            self.misses += 1
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            self.hits += 1
            return CachedCallRecord.from_dict(data)
        except Exception:
            self.misses += 1
            return None

    def put(self, record: CachedCallRecord) -> Path:
        path = self._path_for(record.cache_key)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(
            json.dumps(record.to_dict(), indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        os.replace(tmp, path)
        return path

    def load_all(self) -> list[CachedCallRecord]:
        out: list[CachedCallRecord] = []
        for path in sorted(self.responses_dir.glob("*.json")):
            try:
                out.append(CachedCallRecord.from_dict(json.loads(path.read_text(encoding="utf-8"))))
            except Exception:
                continue
        return out
