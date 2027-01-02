"""Prompt builders, answer extraction, tie/unparseable rules, and pilot comparison methods."""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from typing import Callable

from .cache import CachedCallRecord, ResponseCache, make_cache_key, utc_now_iso
from .dataset import MmluProQuestion
from .providers import ModelSpec, ProviderCallResult, call_model

FINAL_ANSWER_RE = re.compile(r"FINAL_ANSWER\s*[:\-]\s*\(?([A-J])\)?(?![A-Za-z0-9])", re.IGNORECASE)
FALLBACK_ANSWER_RE = re.compile(
    r"(?:the\s+answer\s+is|final\s+answer\s+is|correct\s+option\s+is|correct\s+answer\s+is|choice\s+is)\s*[:*\-\s]*\(?([A-J])\)?[\.\s\*]*$",
    re.IGNORECASE | re.MULTILINE,
)
STANDALONE_LETTER_RE = re.compile(r"^\s*\(?([A-J])\)?[\.\s\*]*$")


def extract_answer_letter(text: str, valid_letters: list[str]) -> tuple[str | None, bool]:
    """Extract a single multiple-choice option letter strictly inside valid_letters."""
    if not text or not text.strip():
        return None, False
    allowed = {c.upper() for c in valid_letters}

    # Priority 1: last explicit FINAL_ANSWER: <LETTER>
    matches = FINAL_ANSWER_RE.findall(text)
    if matches:
        letter = matches[-1].upper()
        return (letter, True) if letter in allowed else (None, False)

    # Priority 2: explicit phrase near end of response
    tail = text[-600:]
    fb_matches = FALLBACK_ANSWER_RE.findall(tail)
    if fb_matches:
        letter = fb_matches[-1].upper()
        return (letter, True) if letter in allowed else (None, False)

    # Priority 3: standalone letter on the last non-empty line
    for line in reversed(text.splitlines()):
        stripped = line.strip()
        if not stripped:
            continue
        m = STANDALONE_LETTER_RE.match(stripped)
        if m:
            letter = m.group(1).upper()
            return (letter, True) if letter in allowed else (None, False)
        break

    return None, False


def format_options(q: MmluProQuestion) -> str:
    return "\n".join(f"{letter}. {opt}" for letter, opt in zip(q.valid_letters, q.options))


def build_initial_prompt(q: MmluProQuestion) -> str:
    last = q.valid_letters[-1]
    return (
        f"You are solving a multiple-choice question from {q.category.replace('_', ' ')}.\n"
        f"Think concisely step by step, then end with EXACTLY one final line:\n"
        f"FINAL_ANSWER: <letter from A to {last}>\n\n"
        f"Question:\n{q.question}\n\n"
        f"Options:\n{format_options(q)}"
    )


def build_judge_prompt(
    q: MmluProQuestion,
    initial_records: list[CachedCallRecord],
    rebuttal_records: list[CachedCallRecord] | None = None,
) -> str:
    last = q.valid_letters[-1]
    # Neutral labels prevent brand/provider bias in the Judge
    sections = []
    for idx, rec in enumerate(initial_records, start=1):
        body = rec.raw_text.strip() if rec.raw_text.strip() else f"[Unavailable/error: {rec.error or 'empty'}]"
        sections.append(f"### Candidate {idx}\n{body[:3000]}")

    rebuttal_block = ""
    if rebuttal_records is not None:
        r_sections = []
        for idx, rec in enumerate(rebuttal_records, start=1):
            body = (
                rec.raw_text.strip()
                if rec.raw_text.strip()
                else f"[No rebuttal available: {rec.error or 'empty'}]"
            )
            r_sections.append(f"### Candidate {idx} Rebuttal\n{body[:2000]}")
        rebuttal_block = "\n\n## Round 2 Rebuttals\n" + "\n\n".join(r_sections)

    return (
        f"You are an impartial evaluator comparing multiple candidate answers to a multiple-choice question.\n"
        f"Check each candidate's reasoning carefully and determine the most mathematically and factually sound option.\n"
        f"Do NOT blindly follow majority count if a minority argument proves the others wrong.\n"
        f"End with EXACTLY one final line:\n"
        f"FINAL_ANSWER: <letter from A to {last}>\n\n"
        f"Question:\n{q.question}\n\n"
        f"Options:\n{format_options(q)}\n\n"
        f"## Round 1 Candidate Answers\n" + "\n\n".join(sections) + rebuttal_block
    )


def build_rebuttal_prompt(
    q: MmluProQuestion,
    own_rec: CachedCallRecord,
    other_recs: list[CachedCallRecord],
) -> str:
    last = q.valid_letters[-1]
    own_text = own_rec.raw_text.strip() if own_rec.raw_text.strip() else "[No prior response]"
    others_blocks = []
    for i, rec in enumerate(other_recs, start=1):
        label = chr(ord("A") + i - 1)
        body = rec.raw_text.strip() if rec.raw_text.strip() else "[Unavailable]"
        others_blocks.append(f"### Peer {label}\n{body[:2500]}")
    return (
        f"You previously answered a multiple-choice question. Review the peers' arguments critically.\n"
        f"Point out any flaw in your own or a peer's reasoning, update your answer if convinced, or defend it concisely.\n"
        f"End with EXACTLY one final line:\n"
        f"FINAL_ANSWER: <letter from A to {last}>\n\n"
        f"Question:\n{q.question}\n\n"
        f"Options:\n{format_options(q)}\n\n"
        f"### Your Round 1 Response\n{own_text[:2500]}\n\n"
        + "\n\n".join(others_blocks)
    )


@dataclass
class VoteResolution:
    answer: str | None
    status: str  # "UNANIMOUS" | "MAJORITY" | "SINGLE_VALID" | "TIE" | "UNPARSEABLE"
    vote_counts: dict[str, int]
    tiebreak_answer: str | None


def resolve_majority_vote(
    records: list[CachedCallRecord],
    *,
    primary_fallback_answer: str | None = None,
) -> VoteResolution:
    """Explicit, transparent majority vote with strict tie & unparseable rules.

    Rules:
      - Unparseable/error records (extracted_answer is None) are excluded from vote counts.
      - 0 valid votes              -> status='UNPARSEABLE', answer=None (strict score = 0).
      - All 3 agree                -> status='UNANIMOUS', answer=winner.
      - Unique top count >= 2      -> status='MAJORITY', answer=winner (handles 2-1 and 2-0+unreadable).
      - 1 valid vote, 2 unreadable -> status='SINGLE_VALID', answer=that letter (flagged explicitly).
      - Top tie (1-1-1 or 1-1)     -> status='TIE', answer=None (strict score = 0).
      - tiebreak_answer falls back to primary_fallback_answer (if valid) solely for a separate
        diagnostic column so real ties are never hidden inside strict accuracy.
    """
    valid = [r.extracted_answer for r in records if r.extracted_answer is not None]
    counts = Counter(valid)
    counts_dict = dict(sorted(counts.items()))

    if not valid:
        return VoteResolution(
            answer=None,
            status="UNPARSEABLE",
            vote_counts=counts_dict,
            tiebreak_answer=primary_fallback_answer,
        )

    ranked = counts.most_common()
    top_letter, top_count = ranked[0]
    second_count = ranked[1][1] if len(ranked) > 1 else 0

    if len(ranked) == 1 and top_count == len(records) and len(records) >= 2:
        return VoteResolution(top_letter, "UNANIMOUS", counts_dict, top_letter)

    if top_count >= 2 and top_count > second_count:
        return VoteResolution(top_letter, "MAJORITY", counts_dict, top_letter)

    if top_count == 1 and len(valid) == 1:
        return VoteResolution(top_letter, "SINGLE_VALID", counts_dict, top_letter)

    # True tie (1-1-1 or 1-1 with 1 unreadable)
    return VoteResolution(None, "TIE", counts_dict, primary_fallback_answer)


def should_escalate_2_to_3(r1: CachedCallRecord, r2: CachedCallRecord) -> tuple[bool, str]:
    """Escalate from 2 models to 3 when either answer is unreadable OR they disagree."""
    if r1.extracted_answer is None or r2.extracted_answer is None:
        return True, "unparseable_in_pair"
    if r1.extracted_answer != r2.extracted_answer:
        return True, "disagreement"
    return False, "agreement"


@dataclass
class MethodOutcome:
    method: str
    question_id: str
    category: str
    gold_answer: str
    predicted_answer: str | None
    tiebreak_answer: str | None
    status: str
    correct: bool
    correct_with_tiebreak: bool
    escalated: bool
    correlated_wrong: bool
    calls_used: int
    input_tokens: int
    output_tokens: int
    latency_ms: float
    errors: int
    missing: bool


CallFn = Callable[[ModelSpec, str, float, int], ProviderCallResult]


def _default_call(spec: ModelSpec, prompt: str, temperature: float, max_tokens: int) -> ProviderCallResult:
    return call_model(spec, prompt, temperature=temperature, max_tokens=max_tokens)


def execute_cached_call(
    *,
    cache: ResponseCache,
    spec: ModelSpec,
    stage: str,
    q: MmluProQuestion,
    prompt: str,
    temperature: float = 0.0,
    max_tokens: int = 1024,
    allow_live_calls: bool = True,
    call_fn: CallFn = _default_call,
) -> CachedCallRecord | None:
    """Return cached record if present; otherwise call live API (if allowed) and persist it."""
    key, prompt_sha = make_cache_key(
        provider=spec.provider,
        model=spec.model,
        stage=stage,
        question_id=q.question_id,
        prompt=prompt,
        temperature=temperature,
        max_tokens=max_tokens,
    )
    existing = cache.get(key)
    if existing is not None:
        return existing

    if not allow_live_calls:
        return None

    res = call_fn(spec, prompt, temperature, max_tokens)
    extracted, ok = (None, False) if res.error else extract_answer_letter(res.raw_text, q.valid_letters)
    rec = CachedCallRecord(
        cache_key=key,
        provider=spec.provider,
        model=spec.model,
        family=spec.family,
        stage=stage,
        question_id=q.question_id,
        category=q.category,
        temperature=temperature,
        max_tokens=max_tokens,
        prompt_sha256=prompt_sha,
        raw_text=res.raw_text,
        extracted_answer=extracted,
        parse_ok=ok,
        input_tokens=res.input_tokens,
        output_tokens=res.output_tokens,
        total_tokens=res.total_tokens,
        latency_ms=res.latency_ms,
        status_code=res.status_code,
        error=res.error,
        timestamp_utc=utc_now_iso(),
    )
    cache.put(rec)
    return rec


def _sum_metrics(records: list[CachedCallRecord]) -> tuple[int, int, float, int]:
    in_tok = sum(r.input_tokens or 0 for r in records)
    out_tok = sum(r.output_tokens or 0 for r in records)
    lat = round(sum(r.latency_ms for r in records), 2)
    errs = sum(1 for r in records if r.error)
    return in_tok, out_tok, lat, errs


def evaluate_question_all_methods(
    *,
    q: MmluProQuestion,
    models: list[ModelSpec],
    judge_spec: ModelSpec,
    cache: ResponseCache,
    temperature: float = 0.0,
    max_tokens: int = 1024,
    allow_live_calls: bool = True,
    call_fn: CallFn = _default_call,
) -> list[MethodOutcome]:
    """Run (or replay from cache) all comparison methods on one question without duplicate calls."""
    if len(models) != 3:
        raise ValueError("Expected exactly 3 models (m1, m2, m3).")
    m1, m2, m3 = models
    outcomes: list[MethodOutcome] = []

    def _missing_outcome(method: str, escalated: bool = False) -> MethodOutcome:
        return MethodOutcome(
            method=method,
            question_id=q.question_id,
            category=q.category,
            gold_answer=q.gold_answer,
            predicted_answer=None,
            tiebreak_answer=None,
            status="MISSING",
            correct=False,
            correct_with_tiebreak=False,
            escalated=escalated,
            correlated_wrong=False,
            calls_used=0,
            input_tokens=0,
            output_tokens=0,
            latency_ms=0.0,
            errors=0,
            missing=True,
        )

    # 1. Initial Round 1 responses (shared across ALL methods)
    init_prompt = build_initial_prompt(q)
    r_init: list[CachedCallRecord | None] = [
        execute_cached_call(
            cache=cache,
            spec=spec,
            stage="initial",
            q=q,
            prompt=init_prompt,
            temperature=temperature,
            max_tokens=max_tokens,
            allow_live_calls=allow_live_calls,
            call_fn=call_fn,
        )
        for spec in (m1, m2, m3)
    ]

    # Single-model baselines (all 3 reported individually)
    for spec, rec in zip((m1, m2, m3), r_init):
        name = f"single_{spec.slot}_{spec.provider}"
        if rec is None:
            outcomes.append(_missing_outcome(name))
            continue
        in_tok, out_tok, lat, errs = _sum_metrics([rec])
        pred = rec.extracted_answer
        status = "OK" if pred is not None else ("ERROR" if rec.error else "UNPARSEABLE")
        outcomes.append(
            MethodOutcome(
                method=name,
                question_id=q.question_id,
                category=q.category,
                gold_answer=q.gold_answer,
                predicted_answer=pred,
                tiebreak_answer=pred,
                status=status,
                correct=pred == q.gold_answer,
                correct_with_tiebreak=pred == q.gold_answer,
                escalated=False,
                correlated_wrong=False,
                calls_used=1,
                input_tokens=in_tok,
                output_tokens=out_tok,
                latency_ms=lat,
                errors=errs,
                missing=False,
            )
        )

    if any(r is None for r in r_init):
        for name in ("majority_3", "ai_judge", "debate", "cascade_majority", "cascade_judge", "cascade_debate"):
            outcomes.append(_missing_outcome(name))
        return outcomes

    r1, r2, r3 = r_init[0], r_init[1], r_init[2]
    assert r1 is not None and r2 is not None and r3 is not None
    all_init = [r1, r2, r3]

    # 2. 3-model majority vote
    maj = resolve_majority_vote(all_init, primary_fallback_answer=r1.extracted_answer)
    in_tok, out_tok, lat, errs = _sum_metrics(all_init)
    outcomes.append(
        MethodOutcome(
            method="majority_3",
            question_id=q.question_id,
            category=q.category,
            gold_answer=q.gold_answer,
            predicted_answer=maj.answer,
            tiebreak_answer=maj.tiebreak_answer,
            status=maj.status,
            correct=maj.answer == q.gold_answer,
            correct_with_tiebreak=maj.tiebreak_answer == q.gold_answer,
            escalated=False,
            correlated_wrong=False,
            calls_used=3,
            input_tokens=in_tok,
            output_tokens=out_tok,
            latency_ms=lat,
            errors=errs,
            missing=False,
        )
    )

    # 3. Always AI Judge (calls judge on all 3 Round 1 answers — reused by cascade_judge!)
    judge_prompt = build_judge_prompt(q, all_init)
    r_judge = execute_cached_call(
        cache=cache,
        spec=judge_spec,
        stage="judge",
        q=q,
        prompt=judge_prompt,
        temperature=temperature,
        max_tokens=max_tokens,
        allow_live_calls=allow_live_calls,
        call_fn=call_fn,
    )
    if r_judge is None:
        outcomes.append(_missing_outcome("ai_judge"))
    else:
        j_recs = [*all_init, r_judge]
        in_tok, out_tok, lat, errs = _sum_metrics(j_recs)
        j_pred = r_judge.extracted_answer
        j_status = "OK" if j_pred is not None else ("ERROR" if r_judge.error else "UNPARSEABLE")
        outcomes.append(
            MethodOutcome(
                method="ai_judge",
                question_id=q.question_id,
                category=q.category,
                gold_answer=q.gold_answer,
                predicted_answer=j_pred,
                tiebreak_answer=j_pred if j_pred is not None else maj.tiebreak_answer,
                status=j_status,
                correct=j_pred == q.gold_answer,
                correct_with_tiebreak=(j_pred if j_pred is not None else maj.tiebreak_answer) == q.gold_answer,
                escalated=False,
                correlated_wrong=False,
                calls_used=4,
                input_tokens=in_tok,
                output_tokens=out_tok,
                latency_ms=lat,
                errors=errs,
                missing=False,
            )
        )

    # 4. Always Debate (Round 1 -> Round 2 rebuttals -> Debate Judge — reused by cascade_debate!)
    escalate, _ = should_escalate_2_to_3(r1, r2)
    r_rebuttals: list[CachedCallRecord | None] = []
    for idx, (spec, own) in enumerate(zip((m1, m2, m3), all_init)):
        others = [x for j, x in enumerate(all_init) if j != idx]
        reb_prompt = build_rebuttal_prompt(q, own, others)
        r_rebuttals.append(
            execute_cached_call(
                cache=cache,
                spec=spec,
                stage="debate_rebuttal",
                q=q,
                prompt=reb_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                allow_live_calls=allow_live_calls,
                call_fn=call_fn,
            )
        )

    r_debate_judge: CachedCallRecord | None = None
    if all(x is not None for x in r_rebuttals):
        valid_rebuttals = [x for x in r_rebuttals if x is not None]
        deb_judge_prompt = build_judge_prompt(q, all_init, valid_rebuttals)
        r_debate_judge = execute_cached_call(
            cache=cache,
            spec=judge_spec,
            stage="debate_judge",
            q=q,
            prompt=deb_judge_prompt,
            temperature=temperature,
            max_tokens=max_tokens,
            allow_live_calls=allow_live_calls,
            call_fn=call_fn,
        )

    if r_debate_judge is None or any(x is None for x in r_rebuttals):
        outcomes.append(_missing_outcome("debate"))
    else:
        d_recs = [*all_init, *[x for x in r_rebuttals if x is not None], r_debate_judge]
        in_tok, out_tok, lat, errs = _sum_metrics(d_recs)
        d_pred = r_debate_judge.extracted_answer
        d_status = "OK" if d_pred is not None else ("ERROR" if r_debate_judge.error else "UNPARSEABLE")
        outcomes.append(
            MethodOutcome(
                method="debate",
                question_id=q.question_id,
                category=q.category,
                gold_answer=q.gold_answer,
                predicted_answer=d_pred,
                tiebreak_answer=d_pred if d_pred is not None else maj.tiebreak_answer,
                status=d_status,
                correct=d_pred == q.gold_answer,
                correct_with_tiebreak=(d_pred if d_pred is not None else maj.tiebreak_answer) == q.gold_answer,
                escalated=False,
                correlated_wrong=False,
                calls_used=7,
                input_tokens=in_tok,
                output_tokens=out_tok,
                latency_ms=lat,
                errors=errs,
                missing=False,
            )
        )

    # 5. 2-then-3 Cascade (M1 + M2 first; call M3 and escalate ONLY when M1 & M2 disagree/unparseable)
    pair = [r1, r2]
    pair_in, pair_out, pair_lat, pair_errs = _sum_metrics(pair)
    if not escalate:
        agreed = r1.extracted_answer
        corr_wrong = agreed != q.gold_answer
        for name in ("cascade_majority", "cascade_judge", "cascade_debate"):
            outcomes.append(
                MethodOutcome(
                    method=name,
                    question_id=q.question_id,
                    category=q.category,
                    gold_answer=q.gold_answer,
                    predicted_answer=agreed,
                    tiebreak_answer=agreed,
                    status="AGREED_PAIR",
                    correct=agreed == q.gold_answer,
                    correct_with_tiebreak=agreed == q.gold_answer,
                    escalated=False,
                    correlated_wrong=corr_wrong,
                    calls_used=2,
                    input_tokens=pair_in,
                    output_tokens=pair_out,
                    latency_ms=pair_lat,
                    errors=pair_errs,
                    missing=False,
                )
            )
    else:
        # Escalation option A: 2 -> 3 + majority vote
        in_tok, out_tok, lat, errs = _sum_metrics(all_init)
        outcomes.append(
            MethodOutcome(
                method="cascade_majority",
                question_id=q.question_id,
                category=q.category,
                gold_answer=q.gold_answer,
                predicted_answer=maj.answer,
                tiebreak_answer=maj.tiebreak_answer,
                status=maj.status,
                correct=maj.answer == q.gold_answer,
                correct_with_tiebreak=maj.tiebreak_answer == q.gold_answer,
                escalated=True,
                correlated_wrong=False,
                calls_used=3,
                input_tokens=in_tok,
                output_tokens=out_tok,
                latency_ms=lat,
                errors=errs,
                missing=False,
            )
        )

        # Escalation option B: 2 -> 3 + AI Judge
        if r_judge is None:
            outcomes.append(_missing_outcome("cascade_judge", escalated=True))
        else:
            j_recs = [*all_init, r_judge]
            in_tok, out_tok, lat, errs = _sum_metrics(j_recs)
            j_pred = r_judge.extracted_answer
            j_status = "OK" if j_pred is not None else ("ERROR" if r_judge.error else "UNPARSEABLE")
            outcomes.append(
                MethodOutcome(
                    method="cascade_judge",
                    question_id=q.question_id,
                    category=q.category,
                    gold_answer=q.gold_answer,
                    predicted_answer=j_pred,
                    tiebreak_answer=j_pred if j_pred is not None else maj.tiebreak_answer,
                    status=j_status,
                    correct=j_pred == q.gold_answer,
                    correct_with_tiebreak=(j_pred if j_pred is not None else maj.tiebreak_answer) == q.gold_answer,
                    escalated=True,
                    correlated_wrong=False,
                    calls_used=4,
                    input_tokens=in_tok,
                    output_tokens=out_tok,
                    latency_ms=lat,
                    errors=errs,
                    missing=False,
                )
            )

        # Escalation option C: 2 -> 3 + Debate
        if r_debate_judge is None or any(x is None for x in r_rebuttals):
            outcomes.append(_missing_outcome("cascade_debate", escalated=True))
        else:
            d_recs = [*all_init, *[x for x in r_rebuttals if x is not None], r_debate_judge]
            in_tok, out_tok, lat, errs = _sum_metrics(d_recs)
            d_pred = r_debate_judge.extracted_answer
            d_status = "OK" if d_pred is not None else ("ERROR" if r_debate_judge.error else "UNPARSEABLE")
            outcomes.append(
                MethodOutcome(
                    method="cascade_debate",
                    question_id=q.question_id,
                    category=q.category,
                    gold_answer=q.gold_answer,
                    predicted_answer=d_pred,
                    tiebreak_answer=d_pred if d_pred is not None else maj.tiebreak_answer,
                    status=d_status,
                    correct=d_pred == q.gold_answer,
                    correct_with_tiebreak=(d_pred if d_pred is not None else maj.tiebreak_answer) == q.gold_answer,
                    escalated=True,
                    correlated_wrong=False,
                    calls_used=7,
                    input_tokens=in_tok,
                    output_tokens=out_tok,
                    latency_ms=lat,
                    errors=errs,
                    missing=False,
                )
            )

    return outcomes
