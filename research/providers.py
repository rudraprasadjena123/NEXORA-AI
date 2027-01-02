"""REST provider clients and live model availability checks for Gemini, Groq, and OpenRouter.

Reads API keys exclusively from environment variables:
  - GEMINI_API_KEY
  - GROQ_API_KEY
  - OPENROUTER_API_KEY
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ModelSpec:
    slot: str           # e.g. "m1", "m2", "m3"
    provider: str       # "gemini" | "groq" | "openrouter"
    model: str          # exact provider model ID
    family: str         # distinct model family label
    env_key: str        # environment variable containing API key


DEFAULT_MODELS: list[ModelSpec] = [
    ModelSpec(
        slot="m1",
        provider="gemini",
        model="gemini-3.5-flash-lite",
        family="google-gemini",
        env_key="GEMINI_API_KEY",
    ),
    ModelSpec(
        slot="m2",
        provider="groq",
        model="openai/gpt-oss-120b",
        family="openai-oss",
        env_key="GROQ_API_KEY",
    ),
    ModelSpec(
        slot="m3",
        provider="openrouter",
        model="nvidia/nemotron-3-ultra-550b-a55b:free",
        family="nvidia-nemotron",
        env_key="OPENROUTER_API_KEY",
    ),
]


@dataclass
class ProviderCallResult:
    raw_text: str
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None
    latency_ms: float
    status_code: int | None
    error: str | None


def read_env_key(name: str) -> str:
    raw = os.environ.get(name, "").strip()
    if (raw.startswith('"') and raw.endswith('"')) or (raw.startswith("'") and raw.endswith("'")):
        raw = raw[1:-1].strip()
    return raw


def _request_json(
    method: str,
    url: str,
    headers: dict[str, str],
    body: dict[str, Any] | None = None,
    timeout: float = 90.0,
) -> tuple[int, dict[str, Any], float]:
    payload_bytes = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Accept": "application/json", "User-Agent": "nexora-mmlu-pro-pilot/1.0", **headers}
    if payload_bytes is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=payload_bytes, headers=req_headers, method=method)
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return resp.status, json.loads(raw), elapsed_ms


def _safe_error_text(err: urllib.error.HTTPError) -> str:
    try:
        raw = err.read().decode("utf-8", errors="replace")
        return raw[:300].replace("\n", " ")
    except Exception:
        return str(err.reason)


def check_model_available(spec: ModelSpec) -> tuple[bool, str]:
    """Query the provider's live /models endpoint to confirm the exact model ID exists."""
    api_key = read_env_key(spec.env_key)
    if not api_key:
        return False, f"missing env var {spec.env_key}"

    try:
        if spec.provider == "gemini":
            # Use header instead of URL query param so the key never appears in logs/tracebacks
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{spec.model}"
            _, data, _ = _request_json("GET", url, {"x-goog-api-key": api_key}, timeout=20.0)
            methods = data.get("supportedGenerationMethods") or []
            if "generateContent" in methods:
                return True, f"available ({data.get('displayName', spec.model)})"
            return False, f"model found but lacks generateContent: {methods}"

        if spec.provider == "groq":
            _, data, _ = _request_json(
                "GET",
                "https://api.groq.com/openai/v1/models",
                {"Authorization": f"Bearer {api_key}"},
                timeout=20.0,
            )
            ids = {m.get("id") for m in data.get("data", [])}
            if spec.model in ids:
                return True, "available"
            return False, f"not in Groq /models ({len(ids)} models returned)"

        if spec.provider == "openrouter":
            _, data, _ = _request_json(
                "GET",
                "https://openrouter.ai/api/v1/models",
                {"Authorization": f"Bearer {api_key}"},
                timeout=20.0,
            )
            ids = {m.get("id") for m in data.get("data", [])}
            if spec.model in ids:
                return True, "available"
            return False, f"not in OpenRouter /models ({len(ids)} models returned)"

        return False, f"unknown provider: {spec.provider}"
    except urllib.error.HTTPError as e:
        return False, f"HTTP {e.code}: {_safe_error_text(e)}"
    except Exception as e:
        return False, f"network error: {e}"


def _extract_gemini_text(data: dict[str, Any]) -> str:
    candidates = data.get("candidates") or []
    if not candidates:
        return ""
    parts = (candidates[0].get("content") or {}).get("parts") or []
    non_thought = [p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought") and p.get("text")]
    if non_thought:
        return "".join(non_thought).strip()
    fallback = [p.get("text", "") for p in parts if isinstance(p, dict) and p.get("text")]
    return "".join(fallback).strip()


def call_model(
    spec: ModelSpec,
    prompt: str,
    *,
    temperature: float = 0.0,
    max_tokens: int = 1024,
    retries: int = 2,
) -> ProviderCallResult:
    """Execute one real API call with retry/backoff on transient 429/503 responses."""
    api_key = read_env_key(spec.env_key)
    if not api_key:
        return ProviderCallResult(
            raw_text="",
            input_tokens=None,
            output_tokens=None,
            total_tokens=None,
            latency_ms=0.0,
            status_code=None,
            error=f"missing env var {spec.env_key}",
        )

    last_error = "unknown error"
    last_status: int | None = None
    last_latency = 0.0

    for attempt in range(retries + 1):
        t0 = time.perf_counter()
        try:
            if spec.provider == "gemini":
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{spec.model}:generateContent"
                body = {
                    "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                    "generationConfig": {
                        "temperature": temperature,
                        "maxOutputTokens": max_tokens,
                    },
                }
                status, data, elapsed = _request_json("POST", url, {"x-goog-api-key": api_key}, body)
                usage = data.get("usageMetadata") or {}
                in_tok = usage.get("promptTokenCount")
                out_tok = usage.get("candidatesTokenCount")
                tot_tok = usage.get("totalTokenCount")
                return ProviderCallResult(
                    raw_text=_extract_gemini_text(data),
                    input_tokens=int(in_tok) if isinstance(in_tok, (int, float)) else None,
                    output_tokens=int(out_tok) if isinstance(out_tok, (int, float)) else None,
                    total_tokens=int(tot_tok) if isinstance(tot_tok, (int, float)) else None,
                    latency_ms=round(elapsed, 2),
                    status_code=status,
                    error=None,
                )

            if spec.provider == "groq":
                url = "https://api.groq.com/openai/v1/chat/completions"
                body = {
                    "model": spec.model,
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                    "messages": [{"role": "user", "content": prompt}],
                }
                status, data, elapsed = _request_json(
                    "POST", url, {"Authorization": f"Bearer {api_key}"}, body
                )
            elif spec.provider == "openrouter":
                url = "https://openrouter.ai/api/v1/chat/completions"
                body = {
                    "model": spec.model,
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                    "messages": [{"role": "user", "content": prompt}],
                }
                status, data, elapsed = _request_json(
                    "POST",
                    url,
                    {
                        "Authorization": f"Bearer {api_key}",
                        "HTTP-Referer": "https://nexora-ai.local",
                        "X-Title": "NEXORA MMLU-Pro Pilot",
                    },
                    body,
                )
            else:
                return ProviderCallResult("", None, None, None, 0.0, None, f"unknown provider: {spec.provider}")

            choices = data.get("choices") or []
            msg = (choices[0].get("message") or {}) if choices else {}
            text = str(msg.get("content") or "").strip()
            usage = data.get("usage") or {}
            in_tok = usage.get("prompt_tokens")
            out_tok = usage.get("completion_tokens")
            tot_tok = usage.get("total_tokens")
            return ProviderCallResult(
                raw_text=text,
                input_tokens=int(in_tok) if isinstance(in_tok, (int, float)) else None,
                output_tokens=int(out_tok) if isinstance(out_tok, (int, float)) else None,
                total_tokens=int(tot_tok) if isinstance(tot_tok, (int, float)) else None,
                latency_ms=round(elapsed, 2),
                status_code=status,
                error=None,
            )

        except urllib.error.HTTPError as e:
            last_latency = (time.perf_counter() - t0) * 1000.0
            last_status = e.code
            last_error = f"HTTP {e.code}: {_safe_error_text(e)}"
            if e.code in (429, 502, 503, 504) and attempt < retries:
                time.sleep(2.0 * (2**attempt))
                continue
            break
        except Exception as e:
            last_latency = (time.perf_counter() - t0) * 1000.0
            last_error = f"{type(e).__name__}: {e}"
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))
                continue
            break

    return ProviderCallResult(
        raw_text="",
        input_tokens=None,
        output_tokens=None,
        total_tokens=None,
        latency_ms=round(last_latency, 2),
        status_code=last_status,
        error=last_error,
    )
