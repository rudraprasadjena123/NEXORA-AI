"""CLI runner for the isolated 20-question MMLU-Pro multi-model evaluation pilot.

Usage examples (run from repository root):
  python3 -m research.mmlu_pro_pilot --check-models
  python3 -m research.mmlu_pro_pilot --fetch-only --seed 42 --n 20
  python3 -m research.mmlu_pro_pilot --run --seed 42 --n 20
  python3 -m research.mmlu_pro_pilot --report-only --seed 42 --n 20
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import defaultdict
from dataclasses import asdict
from pathlib import Path
from typing import Any

from .cache import ResponseCache
from .dataset import load_or_fetch_mmlu_pro_sample
from .methods import MethodOutcome, evaluate_question_all_methods
from .providers import DEFAULT_MODELS, ModelSpec, check_model_available


def build_model_specs(args: argparse.Namespace) -> list[ModelSpec]:
    return [
        ModelSpec(
            slot="m1",
            provider="gemini",
            model=args.gemini_model,
            family="google-gemini",
            env_key="GEMINI_API_KEY",
        ),
        ModelSpec(
            slot="m2",
            provider="groq",
            model=args.groq_model,
            family="openai-oss" if "gpt-oss" in args.groq_model else args.groq_model.split("/")[0],
            env_key="GROQ_API_KEY",
        ),
        ModelSpec(
            slot="m3",
            provider="openrouter",
            model=args.openrouter_model,
            family=(
                "nvidia-nemotron"
                if "nemotron" in args.openrouter_model
                else args.openrouter_model.split("/")[0]
            ),
            env_key="OPENROUTER_API_KEY",
        ),
    ]


def summarize_methods(outcomes: list[MethodOutcome]) -> list[dict[str, Any]]:
    grouped: dict[str, list[MethodOutcome]] = defaultdict(list)
    for o in outcomes:
        grouped[o.method].append(o)

    rows: list[dict[str, Any]] = []
    for method, items in grouped.items():
        completed = [i for i in items if not i.missing]
        n_total = len(items)
        n_done = len(completed)
        if n_done == 0:
            rows.append(
                {
                    "method": method,
                    "n_total": n_total,
                    "n_completed": 0,
                    "accuracy": None,
                    "accuracy_tiebreak": None,
                    "correct": 0,
                    "ties": 0,
                    "unparseable": 0,
                    "errors": 0,
                    "escalated": 0,
                    "correlated_wrong": 0,
                    "total_calls": 0,
                    "avg_calls_per_q": 0.0,
                    "input_tokens": 0,
                    "output_tokens": 0,
                    "avg_latency_ms": 0.0,
                }
            )
            continue

        correct = sum(1 for i in completed if i.correct)
        correct_tb = sum(1 for i in completed if i.correct_with_tiebreak)
        ties = sum(1 for i in completed if i.status == "TIE")
        unparseable = sum(1 for i in completed if i.status == "UNPARSEABLE")
        errors = sum(i.errors for i in completed)
        escalated = sum(1 for i in completed if i.escalated)
        corr_wrong = sum(1 for i in completed if i.correlated_wrong)
        total_calls = sum(i.calls_used for i in completed)
        in_tok = sum(i.input_tokens for i in completed)
        out_tok = sum(i.output_tokens for i in completed)
        avg_lat = sum(i.latency_ms for i in completed) / n_done

        rows.append(
            {
                "method": method,
                "n_total": n_total,
                "n_completed": n_done,
                "accuracy": round(correct / n_done, 4),
                "accuracy_tiebreak": round(correct_tb / n_done, 4),
                "correct": correct,
                "ties": ties,
                "unparseable": unparseable,
                "errors": errors,
                "escalated": escalated,
                "correlated_wrong": corr_wrong,
                "total_calls": total_calls,
                "avg_calls_per_q": round(total_calls / n_done, 2),
                "input_tokens": in_tok,
                "output_tokens": out_tok,
                "avg_latency_ms": round(avg_lat, 1),
            }
        )
    return rows


def print_summary_table(rows: list[dict[str, Any]], cache: ResponseCache) -> None:
    if not rows or all(r["n_completed"] == 0 for r in rows):
        print("No real cached API responses found yet. Run with --run (with API keys set) to collect data.")
        return

    header = (
        f"{'Method':<24} {'Done':>5} {'Acc':>7} {'Acc(TB)':>7} "
        f"{'Tie':>4} {'Unp':>4} {'Err':>4} {'Esc':>4} {'CW':>3} "
        f"{'Calls/Q':>7} {'InTok':>7} {'OutTok':>7} {'Lat(ms)':>8}"
    )
    print("\n" + header)
    print("-" * len(header))
    for r in rows:
        acc = f"{r['accuracy'] * 100:6.1f}%" if r["accuracy"] is not None else "   n/a "
        acc_tb = f"{r['accuracy_tiebreak'] * 100:6.1f}%" if r["accuracy_tiebreak"] is not None else "   n/a "
        print(
            f"{r['method']:<24} {r['n_completed']:>5} {acc:>7} {acc_tb:>7} "
            f"{r['ties']:>4} {r['unparseable']:>4} {r['errors']:>4} {r['escalated']:>4} {r['correlated_wrong']:>3} "
            f"{r['avg_calls_per_q']:>7.2f} {r['input_tokens']:>7} {r['output_tokens']:>7} {r['avg_latency_ms']:>8.1f}"
        )
    print(f"\nCache stats: {cache.hits} hits (reused), {cache.misses} misses")
    print("Legend: Acc(TB)=primary-model tiebreak diagnostic; Tie=1-1-1 or 1-1; Unp=unparseable; Esc=escalated 2->3; CW=correlated wrong on agreed pair.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Isolated 20-question MMLU-Pro pilot benchmark.")
    parser.add_argument("--seed", type=int, default=42, help="Fixed sampling seed (default: 42)")
    parser.add_argument("--n", type=int, default=20, help="Number of MMLU-Pro questions (default: 20)")
    parser.add_argument("--gemini-model", default=DEFAULT_MODELS[0].model)
    parser.add_argument("--groq-model", default=DEFAULT_MODELS[1].model)
    parser.add_argument("--openrouter-model", default=DEFAULT_MODELS[2].model)
    parser.add_argument("--judge-slot", choices=["m1", "m2", "m3"], default="m1", help="Model slot acting as AI Judge")
    parser.add_argument("--temperature", type=float, default=0.0)
    parser.add_argument("--max-tokens", type=int, default=1024)
    parser.add_argument("--cache-dir", default="research/cache")
    parser.add_argument("--data-dir", default="research/data")
    parser.add_argument("--output-dir", default="research/results")
    parser.add_argument("--check-models", action="store_true", help="Verify live model availability only")
    parser.add_argument("--fetch-only", action="store_true", help="Fetch and freeze the 20 MMLU-Pro questions only")
    parser.add_argument("--run", action="store_true", help="Call live APIs (reusing cache) and write report")
    parser.add_argument("--report-only", action="store_true", help="Summarize existing real cached responses only")
    parser.add_argument("--force-refetch", action="store_true", help="Re-download the MMLU-Pro sample file")
    args = parser.parse_args(argv)

    models = build_model_specs(args)
    families = [m.family for m in models]
    if len(set(families)) != 3:
        print(f"WARNING: Selected models do not represent 3 distinct families: {families}", file=sys.stderr)

    judge_spec = next(m for m in models if m.slot == args.judge_slot)

    if args.check_models:
        all_ok = True
        print("Checking live provider model availability:")
        for spec in models:
            ok, detail = check_model_available(spec)
            status = "OK" if ok else "FAIL"
            print(f"  [{status}] {spec.slot} {spec.provider}:{spec.model} ({spec.family}) — {detail}")
            if not ok:
                all_ok = False
        return 0 if all_ok else 1

    if args.fetch_only:
        questions, q_path = load_or_fetch_mmlu_pro_sample(
            n=args.n, seed=args.seed, data_dir=args.data_dir, force_refetch=args.force_refetch
        )
        cats: dict[str, int] = defaultdict(int)
        for q in questions:
            cats[q.category] += 1
        print(f"Saved {len(questions)} MMLU-Pro questions (seed={args.seed}) to {q_path}")
        print(f"Categories: {dict(sorted(cats.items()))}")
        return 0

    if not args.run and not args.report_only:
        parser.print_help()
        print("\nPass --check-models, --fetch-only, --run, or --report-only.")
        return 0

    allow_live = bool(args.run)
    if allow_live:
        print("Preflight: checking live model availability before spending tokens...")
        for spec in models:
            ok, detail = check_model_available(spec)
            print(f"  [{'OK' if ok else 'FAIL'}] {spec.provider}:{spec.model} — {detail}")
            if not ok:
                print(
                    f"\nAborting before API calls because {spec.provider}:{spec.model} is unavailable.",
                    file=sys.stderr,
                )
                return 1

    questions, q_path = load_or_fetch_mmlu_pro_sample(
        n=args.n, seed=args.seed, data_dir=args.data_dir, force_refetch=args.force_refetch
    )
    cache = ResponseCache(args.cache_dir)
    all_outcomes: list[MethodOutcome] = []

    for idx, q in enumerate(questions, start=1):
        if allow_live:
            print(f"[{idx:>2}/{len(questions)}] qid={q.question_id} ({q.category}, gold={q.gold_answer})", flush=True)
        outcomes = evaluate_question_all_methods(
            q=q,
            models=models,
            judge_spec=judge_spec,
            cache=cache,
            temperature=args.temperature,
            max_tokens=args.max_tokens,
            allow_live_calls=allow_live,
        )
        all_outcomes.extend(outcomes)

    rows = summarize_methods(all_outcomes)
    print_summary_table(rows, cache)

    if any(r["n_completed"] > 0 for r in rows):
        out_dir = Path(args.output_dir)
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / f"mmlu_pro_{len(questions)}_seed{args.seed}.json"
        out_file.write_text(
            json.dumps(
                {
                    "dataset": "TIGER-Lab/MMLU-Pro",
                    "dataset_file": str(q_path),
                    "seed": args.seed,
                    "n_questions": len(questions),
                    "models": [asdict(m) for m in models],
                    "judge_model": asdict(judge_spec),
                    "cache_stats": {"hits": cache.hits, "misses": cache.misses},
                    "summary": rows,
                    "outcomes": [asdict(o) for o in all_outcomes],
                },
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        print(f"Saved real evaluation results to {out_file}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
