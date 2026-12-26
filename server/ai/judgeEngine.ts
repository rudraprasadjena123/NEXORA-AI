import { ModelRouter } from './modelRouter';
import type { ProviderResponse } from './types';

export interface DisagreementItem {
  topic: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  type: 'CONTRADICTION' | 'UNSUPPORTED_CLAIM' | 'SCOPE_GAP' | 'TONE_DIFF';
  modelsInvolved: string[];
  explanation: string;
  evidenceNote: string;
}

export interface RubricEntry {
  modelDisplayName: string;
  relevance: string;
  completeness: string;
  logicalConsistency: string;
  clarity: string;
  evidenceNote: string;
  missingInformation: string;
}

export interface JudgeEvaluationResult {
  judgeModelId: string;
  judgeModelName: string;
  evaluationType: 'JUDGE' | 'DEBATE_VERDICT';
  similarities: string[];
  disagreements: DisagreementItem[];
  rubric: RubricEntry[];
  consolidatedAnswer: string;
  uncertaintyNotes: string;
  disclaimer: string;
  latencyMs: number;
}

export interface DebateRunResult {
  initialResponses: ProviderResponse[];
  rebuttalResponses: ProviderResponse[];
  verdict: JudgeEvaluationResult;
  roundsExecuted: number;
  dailyUsed: number;
  dailyLimit: number;
}

const DISCLAIMER =
  'AI-generated comparison notes assist human review and do not prove factual correctness. Verify critical claims against primary sources.';

const MAX_RESPONSE_CHARS = 12_000;

function clipText(text: string | undefined, maxChars = MAX_RESPONSE_CHARS): string {
  if (!text) return '[No output]';
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[truncated]` : text;
}

export function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('JUDGE_JSON_MISSING');
  }
  return candidate.slice(start, end + 1);
}

function buildJudgePrompt(
  question: string,
  responses: ProviderResponse[],
  mode: 'JUDGE' | 'DEBATE_VERDICT',
  rebuttals?: ProviderResponse[]
): string {
  const initialBlock = responses
    .map(
      (r, i) =>
        `### Response ${i + 1}: ${r.modelDisplayName} (${r.provider} / ${r.modelId})\n${clipText(r.text)}`
    )
    .join('\n\n');

  const rebuttalBlock =
    rebuttals && rebuttals.length > 0
      ? `\n\n## Round 2 Rebuttals\n` +
        rebuttals
          .map(
            (r, i) =>
              `### Rebuttal ${i + 1}: ${r.modelDisplayName}\n${clipText(r.text)}`
          )
          .join('\n\n')
      : '';

  return [
    `Mode: ${mode}`,
    `Original User Question:\n${question}`,
    `\n## Round 1 Model Responses\n${initialBlock}${rebuttalBlock}`,
    `\nEvaluate the responses impartially. Return ONLY valid JSON (no markdown commentary outside JSON) matching this exact structure:`,
    `{
  "similarities": ["string"],
  "disagreements": [
    {
      "topic": "string",
      "severity": "LOW" | "MEDIUM" | "HIGH",
      "type": "CONTRADICTION" | "UNSUPPORTED_CLAIM" | "SCOPE_GAP" | "TONE_DIFF",
      "modelsInvolved": ["string"],
      "explanation": "string",
      "evidenceNote": "string"
    }
  ],
  "rubric": [
    {
      "modelDisplayName": "string",
      "relevance": "concise assessment",
      "completeness": "concise assessment",
      "logicalConsistency": "concise assessment",
      "clarity": "concise assessment",
      "evidenceNote": "citations/evidence observation",
      "missingInformation": "gaps or caveats"
    }
  ],
  "consolidatedAnswer": "Balanced synthesis preserving important disagreements instead of hiding them",
  "uncertaintyNotes": "Explicit uncertainties, assumptions, or facts requiring external verification"
}`,
  ].join('\n');
}

export async function runJudgeEvaluation(
  router: ModelRouter,
  params: {
    question: string;
    responses: ProviderResponse[];
    judgeModelId: string;
    evaluationType: 'JUDGE' | 'DEBATE_VERDICT';
    rebuttals?: ProviderResponse[];
  }
): Promise<{ evaluation: JudgeEvaluationResult; dailyUsed: number; dailyLimit: number }> {
  const successful = params.responses.filter((r) => r.status === 'SUCCESS' && r.text?.trim());
  if (successful.length === 0) {
    throw new Error('NO_RESPONSES_TO_EVALUATE');
  }

  const prompt = buildJudgePrompt(
    params.question,
    successful,
    params.evaluationType,
    params.rebuttals?.filter((r) => r.status === 'SUCCESS' && r.text?.trim())
  );

  const judgeRes = await router.askArena(
    {
      prompt,
      taskCategory: 'reasoning',
      autoRoute: false,
      modelIds: [params.judgeModelId],
    },
    params.evaluationType === 'DEBATE_VERDICT' ? 'DEBATE' : 'JUDGE'
  );

  const output = judgeRes.responses[0];
  if (!output || output.status !== 'SUCCESS' || !output.text) {
    throw new Error(output?.errorMessage || 'JUDGE_MODEL_UNAVAILABLE');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(extractJsonObject(output.text)) as Record<string, unknown>;
  } catch {
    throw new Error('JUDGE_INVALID_JSON');
  }

  const similarities = Array.isArray(parsed.similarities)
    ? parsed.similarities.filter((s): s is string => typeof s === 'string')
    : [];

  const disagreements: DisagreementItem[] = Array.isArray(parsed.disagreements)
    ? parsed.disagreements
        .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object')
        .map((d) => ({
          topic: String(d.topic ?? 'Difference noted'),
          severity:
            d.severity === 'HIGH' || d.severity === 'MEDIUM' || d.severity === 'LOW'
              ? d.severity
              : 'MEDIUM',
          type:
            d.type === 'CONTRADICTION' ||
            d.type === 'UNSUPPORTED_CLAIM' ||
            d.type === 'SCOPE_GAP' ||
            d.type === 'TONE_DIFF'
              ? d.type
              : 'SCOPE_GAP',
          modelsInvolved: Array.isArray(d.modelsInvolved)
            ? d.modelsInvolved.filter((m): m is string => typeof m === 'string')
            : [],
          explanation: String(d.explanation ?? ''),
          evidenceNote: String(d.evidenceNote ?? ''),
        }))
    : [];

  const rubric: RubricEntry[] = Array.isArray(parsed.rubric)
    ? parsed.rubric
        .filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object')
        .map((r) => ({
          modelDisplayName: String(r.modelDisplayName ?? 'Model'),
          relevance: String(r.relevance ?? '—'),
          completeness: String(r.completeness ?? '—'),
          logicalConsistency: String(r.logicalConsistency ?? '—'),
          clarity: String(r.clarity ?? '—'),
          evidenceNote: String(r.evidenceNote ?? '—'),
          missingInformation: String(r.missingInformation ?? '—'),
        }))
    : [];

  const evaluation: JudgeEvaluationResult = {
    judgeModelId: output.modelId,
    judgeModelName: output.modelDisplayName,
    evaluationType: params.evaluationType,
    similarities,
    disagreements,
    rubric,
    consolidatedAnswer: String(parsed.consolidatedAnswer ?? output.text),
    uncertaintyNotes: String(
      parsed.uncertaintyNotes ?? 'Verify key claims with independent primary sources.'
    ),
    disclaimer: DISCLAIMER,
    latencyMs: output.latencyMs,
  };

  return { evaluation, dailyUsed: judgeRes.dailyUsed, dailyLimit: judgeRes.dailyLimit };
}

export async function runBoundedDebate(
  router: ModelRouter,
  params: {
    question: string;
    initialResponses: ProviderResponse[];
    judgeModelId: string;
  }
): Promise<DebateRunResult> {
  const successful = params.initialResponses.filter((r) => r.status === 'SUCCESS' && r.text?.trim());
  if (successful.length < 1) {
    throw new Error('NO_RESPONSES_TO_DEBATE');
  }

  // Strictly bounded to 1 rebuttal round (max 2 models to prevent runaway quota usage)
  const debaters = successful.slice(0, 2);
  const rebuttalResponses: ProviderResponse[] = [];

  for (const participant of debaters) {
    const others = successful
      .filter((o) => o.modelId !== participant.modelId)
      .map((o) => `${o.modelDisplayName}:\n${clipText(o.text, 6000)}`)
      .join('\n\n---\n\n');

    const rebuttalPrompt = [
      `Original Question: ${params.question}`,
      `\nYour Previous Answer (${participant.modelDisplayName}):\n${clipText(participant.text, 6000)}`,
      others
        ? `\nOther Model Response(s) to Critically Review:\n${others}`
        : `\nCritically review your own previous answer for blind spots, unsupported assumptions, and missing edge cases.`,
      `\nWrite a concise Round 2 rebuttal (max 220 words): identify valid points, rebut questionable claims with clear reasoning, and note remaining uncertainties.`,
    ].join('\n');

    const res = await router.askArena(
      {
        prompt: rebuttalPrompt,
        taskCategory: 'reasoning',
        autoRoute: false,
        modelIds: [participant.modelId],
      },
      'DEBATE'
    );
    if (res.responses[0]) {
      rebuttalResponses.push(res.responses[0]);
    }
  }

  const { evaluation, dailyUsed, dailyLimit } = await runJudgeEvaluation(router, {
    question: params.question,
    responses: successful,
    rebuttals: rebuttalResponses,
    judgeModelId: params.judgeModelId,
    evaluationType: 'DEBATE_VERDICT',
  });

  return {
    initialResponses: successful,
    rebuttalResponses,
    verdict: evaluation,
    roundsExecuted: 1,
    dailyUsed,
    dailyLimit,
  };
}
