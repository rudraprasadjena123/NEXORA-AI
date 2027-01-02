"""Offline unit tests for parsing, tie/unparseable handling, cascade gating, and cache reuse.

Uses zero live API calls and reports zero benchmark accuracy numbers.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from research.cache import CachedCallRecord, ResponseCache
from research.dataset import MmluProQuestion
from research.methods import (
    evaluate_question_all_methods,
    extract_answer_letter,
    resolve_majority_vote,
    should_escalate_2_to_3,
)
from research.providers import ModelSpec, ProviderCallResult


def _dummy_q() -> MmluProQuestion:
    return MmluProQuestion(
        question_id="q1",
        category="math",
        question="What is 2 + 2?",
        options=["1", "2", "3", "4"],
        gold_answer="D",
        valid_letters=["A", "B", "C", "D"],
        src="unit",
    )


def _rec(ans: str | None, err: str | None = None, slot: str = "m1") -> CachedCallRecord:
    return CachedCallRecord(
        cache_key=f"k_{slot}_{ans}",
        provider="test",
        model=slot,
        family=slot,
        stage="initial",
        question_id="q1",
        category="math",
        temperature=0.0,
        max_tokens=128,
        prompt_sha256="abc",
        raw_text="" if ans is None else f"FINAL_ANSWER: {ans}",
        extracted_answer=ans,
        parse_ok=ans is not None,
        input_tokens=10,
        output_tokens=5,
        total_tokens=15,
        latency_ms=10.0,
        status_code=200 if err is None else 500,
        error=err,
        timestamp_utc="2027-01-02T00:00:00+00:00",
    )


class PilotLogicTests(unittest.TestCase):
    def test_extract_answer_letter(self) -> None:
        self.assertEqual(extract_answer_letter("Working...\nFINAL_ANSWER: C", ["A", "B", "C", "D"]), ("C", True))
        self.assertEqual(extract_answer_letter("First guess A\nFINAL_ANSWER: (d)", ["A", "B", "C", "D"]), ("D", True))
        self.assertEqual(extract_answer_letter("FINAL_ANSWER: J", ["A", "B", "C", "D"]), (None, False))
        self.assertEqual(extract_answer_letter("No letter here.", ["A", "B", "C", "D"]), (None, False))
        self.assertEqual(extract_answer_letter("Therefore, the correct answer is B.", ["A", "B", "C", "D"]), ("B", True))

    def test_majority_tie_and_unparseable_rules(self) -> None:
        # 3-0 unanimous
        self.assertEqual(resolve_majority_vote([_rec("D"), _rec("D"), _rec("D")]).status, "UNANIMOUS")
        # 2-1 majority
        r = resolve_majority_vote([_rec("A"), _rec("D"), _rec("D")])
        self.assertEqual((r.status, r.answer), ("MAJORITY", "D"))
        # 2-0 + 1 unparseable -> MAJORITY
        r = resolve_majority_vote([_rec("D"), _rec("D"), _rec(None)])
        self.assertEqual((r.status, r.answer), ("MAJORITY", "D"))
        # 1-1-1 tie -> strict answer None
        r = resolve_majority_vote([_rec("A"), _rec("B"), _rec("D")], primary_fallback_answer="A")
        self.assertEqual((r.status, r.answer, r.tiebreak_answer), ("TIE", None, "A"))
        # 1-1 + 1 unparseable -> strict TIE
        r = resolve_majority_vote([_rec("A"), _rec("D"), _rec(None)], primary_fallback_answer="A")
        self.assertEqual((r.status, r.answer), ("TIE", None))
        # 0 valid -> UNPARSEABLE
        r = resolve_majority_vote([_rec(None), _rec(None), _rec(None)])
        self.assertEqual((r.status, r.answer), ("UNPARSEABLE", None))
        # 1 valid, 2 unparseable -> SINGLE_VALID (flagged explicitly)
        r = resolve_majority_vote([_rec("D"), _rec(None), _rec(None)])
        self.assertEqual((r.status, r.answer), ("SINGLE_VALID", "D"))

    def test_cascade_escalation_and_cache_reuse(self) -> None:
        agree, reason = should_escalate_2_to_3(_rec("D"), _rec("D"))
        self.assertEqual((agree, reason), (False, "agreement"))
        diff, reason = should_escalate_2_to_3(_rec("A"), _rec("D"))
        self.assertEqual((diff, reason), (True, "disagreement"))
        unp, reason = should_escalate_2_to_3(_rec(None), _rec("D"))
        self.assertEqual((unp, reason), (True, "unparseable_in_pair"))

        models = [
            ModelSpec("m1", "gemini", "g-test", "google", "GEMINI_API_KEY"),
            ModelSpec("m2", "groq", "gr-test", "openai-oss", "GROQ_API_KEY"),
            ModelSpec("m3", "openrouter", "or-test", "nvidia", "OPENROUTER_API_KEY"),
        ]
        call_count = 0

        def fake_transport(spec: ModelSpec, prompt: str, temp: float, max_tok: int) -> ProviderCallResult:
            nonlocal call_count
            call_count += 1
            return ProviderCallResult("FINAL_ANSWER: D", 10, 5, 15, 12.0, 200, None)

        with tempfile.TemporaryDirectory() as tmp:
            cache = ResponseCache(Path(tmp))
            q = _dummy_q()
            # First run: 3 initial + 1 judge + 3 rebuttals + 1 debate judge = 8 unique calls total
            outcomes1 = evaluate_question_all_methods(
                q=q,
                models=models,
                judge_spec=models[0],
                cache=cache,
                allow_live_calls=True,
                call_fn=fake_transport,
            )
            self.assertEqual(call_count, 8)
            self.assertEqual(len(outcomes1), 9)
            # On agreed pair, all 3 cascade methods report exactly 2 calls_used
            by_name = {o.method: o for o in outcomes1}
            for cname in ("cascade_majority", "cascade_judge", "cascade_debate"):
                self.assertEqual(by_name[cname].calls_used, 2)
                self.assertFalse(by_name[cname].escalated)

            # Second run with same cache must make ZERO additional calls
            evaluate_question_all_methods(
                q=q,
                models=models,
                judge_spec=models[0],
                cache=cache,
                allow_live_calls=True,
                call_fn=fake_transport,
            )
            self.assertEqual(call_count, 8)


if __name__ == "__main__":
    unittest.main()
