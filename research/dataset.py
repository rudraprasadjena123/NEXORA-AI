"""Fixed-seed stratified MMLU-Pro loader using the Hugging Face Datasets Server API."""

from __future__ import annotations

import json
import random
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

HF_DATASET = "TIGER-Lab/MMLU-Pro"
HF_SIZE_URL = "https://datasets-server.huggingface.co/size"
HF_ROWS_URL = "https://datasets-server.huggingface.co/rows"
LETTERS = "ABCDEFGHIJ"


@dataclass(frozen=True)
class MmluProQuestion:
    question_id: str
    category: str
    question: str
    options: list[str]
    gold_answer: str
    valid_letters: list[str]
    src: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MmluProQuestion":
        return cls(**data)


def _http_get_json(url: str, timeout: float = 30.0) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "nexora-mmlu-pro-pilot/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _fetch_test_split_size() -> int:
    params = urllib.parse.urlencode({"dataset": HF_DATASET})
    data = _http_get_json(f"{HF_SIZE_URL}?{params}")
    for split_info in data.get("size", {}).get("splits", []):
        if split_info.get("config") == "default" and split_info.get("split") == "test":
            return int(split_info["num_rows"])
    return 12032


def _fetch_rows(offset: int, length: int) -> list[dict[str, Any]]:
    params = urllib.parse.urlencode(
        {
            "dataset": HF_DATASET,
            "config": "default",
            "split": "test",
            "offset": offset,
            "length": length,
        }
    )
    data = _http_get_json(f"{HF_ROWS_URL}?{params}")
    return [item["row"] for item in data.get("rows", []) if "row" in item]


def _normalize_row(row: dict[str, Any]) -> MmluProQuestion | None:
    raw_options = [str(o) for o in (row.get("options") or [])]
    if not raw_options or len(raw_options) > len(LETTERS):
        return None
    gold = str(row.get("answer", "")).strip().upper()
    valid_letters = list(LETTERS[: len(raw_options)])
    if gold not in valid_letters:
        return None
    q_text = str(row.get("question", "")).strip()
    if not q_text:
        return None
    return MmluProQuestion(
        question_id=str(row.get("question_id")),
        category=str(row.get("category", "unknown")).strip().lower(),
        question=q_text,
        options=raw_options,
        gold_answer=gold,
        valid_letters=valid_letters,
        src=str(row.get("src", "")),
    )


def load_or_fetch_mmlu_pro_sample(
    *,
    n: int = 20,
    seed: int = 42,
    data_dir: Path | str = "research/data",
    force_refetch: bool = False,
) -> tuple[list[MmluProQuestion], Path]:
    """Sample n questions across MMLU-Pro categories using a fixed seed and freeze to disk."""
    out_dir = Path(data_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    cache_file = out_dir / f"mmlu_pro_{n}_seed{seed}.json"

    if cache_file.exists() and not force_refetch:
        payload = json.loads(cache_file.read_text(encoding="utf-8"))
        return [MmluProQuestion.from_dict(q) for q in payload["questions"]], cache_file

    rng = random.Random(seed)
    total_rows = _fetch_test_split_size()

    # Sample evenly spaced blocks across the full test split so multiple categories are covered
    # without downloading all 12,032 rows.
    num_blocks = min(14, max(n, 8))
    block_size = max(1, total_rows // num_blocks)
    rows_per_block = 8
    candidates_by_cat: dict[str, list[MmluProQuestion]] = {}
    seen_ids: set[str] = set()

    for b in range(num_blocks):
        start_min = b * block_size
        start_max = max(start_min, min(total_rows - rows_per_block, (b + 1) * block_size - rows_per_block))
        offset = rng.randint(start_min, start_max) if start_max > start_min else start_min
        for raw in _fetch_rows(offset, rows_per_block):
            q = _normalize_row(raw)
            if not q or q.question_id in seen_ids:
                continue
            seen_ids.add(q.question_id)
            candidates_by_cat.setdefault(q.category, []).append(q)

    # Round-robin stratified selection with deterministic per-category shuffle
    categories = sorted(candidates_by_cat.keys())
    rng.shuffle(categories)
    for cat in categories:
        rng.shuffle(candidates_by_cat[cat])

    selected: list[MmluProQuestion] = []
    idx_by_cat = {cat: 0 for cat in categories}
    while len(selected) < n:
        progressed = False
        for cat in categories:
            pos = idx_by_cat[cat]
            pool = candidates_by_cat[cat]
            if pos < len(pool):
                selected.append(pool[pos])
                idx_by_cat[cat] = pos + 1
                progressed = True
                if len(selected) >= n:
                    break
        if not progressed:
            break

    if len(selected) < n:
        raise RuntimeError(
            f"Only collected {len(selected)} MMLU-Pro questions (expected {n}). Re-try with network access."
        )

    payload = {
        "dataset": HF_DATASET,
        "split": "test",
        "seed": seed,
        "n": len(selected),
        "total_test_rows": total_rows,
        "categories": sorted({q.category for q in selected}),
        "questions": [q.to_dict() for q in selected],
    }
    cache_file.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return selected, cache_file
