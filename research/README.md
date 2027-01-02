# Isolated MMLU-Pro 20-Question Pilot (`research/`)

This standalone Python 3.11 module evaluates multi-model agreement, cost, and accuracy on a **fixed-seed, stratified 20-question sample of `TIGER-Lab/MMLU-Pro` (`test` split)** without modifying the main NEXORA AI application.

## Default Models (3 Distinct Families)
| Slot | Provider | Default Model ID | Family | Env Var |
| --- | --- | --- | --- | --- |
| `m1` (primary & default judge) | Gemini | `gemini-3.5-flash-lite` | `google-gemini` | `GEMINI_API_KEY` |
| `m2` | Groq | `openai/gpt-oss-120b` | `openai-oss` | `GROQ_API_KEY` |
| `m3` | OpenRouter | `nvidia/nemotron-3-ultra-550b-a55b:free` | `nvidia-nemotron` | `OPENROUTER_API_KEY` |

Override any model via `--gemini-model`, `--groq-model`, or `--openrouter-model`. Every `--run` first checks live `/models` endpoints (using auth headers, never URL keys) and aborts cleanly if any model is unavailable.

## Methods Compared (100% Cache Reuse)
All unique API calls are stored as JSON in `research/cache/responses/<sha256>.json` with raw text, extracted letter, parse flag, input/output/total tokens, latency (ms), status code, error, and UTC timestamp. Subsequent methods reuse saved responses with zero repeat calls.

- `single_m1_gemini`, `single_m2_groq`, `single_m3_openrouter` (1 call/question)
- `majority_3` (3 calls/question — vote across all 3 models)
- `ai_judge` (4 calls/question — neutral-label judge over all 3 Round 1 answers)
- `debate` (7 calls/question — Round 1 → 3 Round 2 rebuttals → judge verdict)
- `cascade_majority` (2 calls if `m1 == m2`, else 3 calls → majority vote)
- `cascade_judge` (2 calls if `m1 == m2`, else 4 calls → AI judge over all 3)
- `cascade_debate` (2 calls if `m1 == m2`, else 7 calls → debate + judge verdict)

## Explicit Tie & Unparseable Rules
- Answers are parsed strictly from `FINAL_ANSWER: <letter>` (with narrow fallback only inside the question's valid option range `A..last`). Unparseable/error outputs are `None` and **excluded from votes**.
- **3-0** → `UNANIMOUS`; **2-1** or **2-0 + 1 unreadable** → `MAJORITY`.
- **1-1-1** or **1-1 + 1 unreadable** → `TIE` (strict `predicted_answer=None`, scored `0`).
- **0 valid votes** → `UNPARSEABLE` (strict score `0`).
- **1 valid vote, 2 unreadable** → `SINGLE_VALID` (flagged explicitly).
- A separate `Acc(TB)` diagnostic column shows primary-model tiebreak accuracy so real ties are never hidden inside strict accuracy.
- On the 2-then-3 cascade, any disagreement **or** unreadable answer in `(m1, m2)` escalates to `m3`. Agreed wrong pairs are counted explicitly under `CW` (`correlated_wrong`).

## Commands (Run Only After Approval)

```bash
# 1. Verify live model availability across Gemini, Groq, and OpenRouter
python3 -m research.mmlu_pro_pilot --check-models

# 2. Fetch and freeze the 20 stratified MMLU-Pro questions (seed=42)
python3 -m research.mmlu_pro_pilot --fetch-only --seed 42 --n 20

# 3. Run the full 20-question pilot (reuses cache automatically)
python3 -m research.mmlu_pro_pilot --run --seed 42 --n 20

# 4. Re-print summary from saved real responses (makes zero API calls)
python3 -m research.mmlu_pro_pilot --report-only --seed 42 --n 20
```

Offline unit tests (zero API calls, zero fake accuracy):
```bash
python3 -m unittest research/test_logic.py
```
