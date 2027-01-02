import { GoogleGenAI } from '@google/genai';
import { extractJsonObject } from './judgeEngine';

export type VisualDiagramType =
  | 'flowchart'
  | 'architecture'
  | 'timeline'
  | 'concept_map'
  | 'comparison'
  | 'bar_chart';

export interface VisualNode {
  id: string;
  label: string;
  subtitle: string;
  detail: string;
  group: 'input' | 'process' | 'decision' | 'output' | 'storage' | 'external';
  step: number;
}

export interface VisualEdge {
  from: string;
  to: string;
  label: string;
}

export interface VisualChartDatum {
  label: string;
  value: number;
  note: string;
}

export interface VisualComparisonRow {
  criterion: string;
  leftValue: string;
  rightValue: string;
}

export interface VisualExplanationBlueprint {
  diagramType: VisualDiagramType;
  title: string;
  summary: string;
  unit?: string;
  leftTitle?: string;
  rightTitle?: string;
  nodes: VisualNode[];
  edges: VisualEdge[];
  chartData: VisualChartDatum[];
  comparisonRows: VisualComparisonRow[];
  keyTakeaways: string[];
}

export interface GenerateVisualInput {
  topic: string;
  preferredType?: VisualDiagramType | 'auto';
  model: 'gemini-3.5-flash-lite' | 'gemini-helium';
  maxNodes: number;
}

export interface GenerateVisualResult {
  blueprint: VisualExplanationBlueprint;
  modelUsed: string;
  latencyMs: number;
}

const VALID_TYPES = new Set<VisualDiagramType>([
  'flowchart',
  'architecture',
  'timeline',
  'concept_map',
  'comparison',
  'bar_chart',
]);

const VALID_GROUPS = new Set<VisualNode['group']>([
  'input',
  'process',
  'decision',
  'output',
  'storage',
  'external',
]);

let cachedKey: string | null = null;
let cachedClient: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_KEY_MISSING');
  }
  if (cachedClient && cachedKey === apiKey) {
    return cachedClient;
  }
  cachedKey = apiKey;
  cachedClient = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return cachedClient;
}

function cleanStr(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, maxLen) || fallback;
}

export function sanitizeVisualBlueprint(
  raw: unknown,
  fallbackType: VisualDiagramType,
  maxNodes: number
): VisualExplanationBlueprint {
  if (!raw || typeof raw !== 'object') {
    throw new Error('VISUAL_INVALID_JSON');
  }
  const obj = raw as Record<string, unknown>;
  const rawType = typeof obj.diagramType === 'string' ? obj.diagramType.toLowerCase().trim() : '';
  const diagramType: VisualDiagramType = VALID_TYPES.has(rawType as VisualDiagramType)
    ? (rawType as VisualDiagramType)
    : fallbackType;

  const title = cleanStr(obj.title, 120, 'Visual Explanation');
  const summary = cleanStr(obj.summary, 600, '');

  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const seenIds = new Set<string>();
  const nodes: VisualNode[] = [];
  for (let i = 0; i < Math.min(rawNodes.length, maxNodes); i += 1) {
    const item = rawNodes[i];
    if (!item || typeof item !== 'object') continue;
    const n = item as Record<string, unknown>;
    const rawId = cleanStr(n.id, 32, `n${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '');
    const id = rawId && !seenIds.has(rawId) ? rawId : `n${i + 1}`;
    seenIds.add(id);
    const rawGroup = typeof n.group === 'string' ? n.group.toLowerCase().trim() : '';
    const group: VisualNode['group'] = VALID_GROUPS.has(rawGroup as VisualNode['group'])
      ? (rawGroup as VisualNode['group'])
      : i === 0
      ? 'input'
      : i === Math.min(rawNodes.length, maxNodes) - 1
      ? 'output'
      : 'process';
    const stepNum = Number(n.step);
    nodes.push({
      id,
      label: cleanStr(n.label, 48, `Step ${i + 1}`),
      subtitle: cleanStr(n.subtitle, 64, ''),
      detail: cleanStr(n.detail, 320, ''),
      group,
      step: Number.isFinite(stepNum) && stepNum > 0 ? Math.round(stepNum) : i + 1,
    });
  }

  const rawEdges = Array.isArray(obj.edges) ? obj.edges : [];
  const edges: VisualEdge[] = [];
  for (const item of rawEdges.slice(0, maxNodes * 2)) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const from = cleanStr(e.from, 32, '').replace(/[^a-zA-Z0-9_-]/g, '');
    const to = cleanStr(e.to, 32, '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (seenIds.has(from) && seenIds.has(to) && from !== to) {
      edges.push({ from, to, label: cleanStr(e.label, 36, '') });
    }
  }

  // Ensure connected flow if model skipped edges on sequential diagrams
  if (edges.length === 0 && nodes.length >= 2 && diagramType !== 'comparison' && diagramType !== 'bar_chart') {
    for (let i = 0; i < nodes.length - 1; i += 1) {
      edges.push({ from: nodes[i].id, to: nodes[i + 1].id, label: '' });
    }
  }

  const rawChart = Array.isArray(obj.chartData) ? obj.chartData : [];
  const chartData: VisualChartDatum[] = [];
  for (const item of rawChart.slice(0, Math.max(4, maxNodes))) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const val = Number(c.value);
    if (!Number.isFinite(val)) continue;
    chartData.push({
      label: cleanStr(c.label, 36, 'Item'),
      value: Math.round(val * 100) / 100,
      note: cleanStr(c.note, 140, ''),
    });
  }

  const rawRows = Array.isArray(obj.comparisonRows) ? obj.comparisonRows : [];
  const comparisonRows: VisualComparisonRow[] = [];
  for (const item of rawRows.slice(0, 10)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const criterion = cleanStr(r.criterion, 60, '');
    if (!criterion) continue;
    comparisonRows.push({
      criterion,
      leftValue: cleanStr(r.leftValue, 180, '—'),
      rightValue: cleanStr(r.rightValue, 180, '—'),
    });
  }

  const rawTakeaways = Array.isArray(obj.keyTakeaways) ? obj.keyTakeaways : [];
  const keyTakeaways = rawTakeaways
    .map((t) => cleanStr(t, 200, ''))
    .filter(Boolean)
    .slice(0, 6);

  if (diagramType === 'bar_chart' && chartData.length === 0) {
    throw new Error('VISUAL_EMPTY_CHART');
  }
  if (diagramType === 'comparison' && comparisonRows.length === 0) {
    throw new Error('VISUAL_EMPTY_COMPARISON');
  }
  if (diagramType !== 'bar_chart' && diagramType !== 'comparison' && nodes.length < 2) {
    throw new Error('VISUAL_EMPTY_NODES');
  }

  return {
    diagramType,
    title,
    summary,
    unit: cleanStr(obj.unit, 24, '') || undefined,
    leftTitle: cleanStr(obj.leftTitle, 40, '') || undefined,
    rightTitle: cleanStr(obj.rightTitle, 40, '') || undefined,
    nodes,
    edges,
    chartData,
    comparisonRows,
    keyTakeaways,
  };
}

export async function generateVisualExplanation(
  input: GenerateVisualInput
): Promise<GenerateVisualResult> {
  const topic = input.topic.trim();
  if (!topic || topic.length > 2000) {
    throw new Error('INVALID_VISUAL_TOPIC');
  }
  const preferred: VisualDiagramType | 'auto' =
    input.preferredType && input.preferredType !== 'auto' && VALID_TYPES.has(input.preferredType)
      ? input.preferredType
      : 'auto';

  const fallbackType: VisualDiagramType = preferred === 'auto' ? 'flowchart' : preferred;
  const maxNodes = Math.max(2, Math.min(14, Math.round(input.maxNodes)));

  const ai = getClient();
  const start = Date.now();

  const typeInstruction =
    preferred === 'auto'
      ? 'Pick the clearest diagramType from: flowchart, architecture, timeline, concept_map, comparison, bar_chart.'
      : `Use diagramType "${preferred}".`;

  const prompt = `You are a visual educator and systems architect. Produce a structured JSON blueprint that visually explains the user's topic.
Return ONLY valid JSON with no markdown commentary outside JSON.

${typeInstruction}
Limit nodes to between 3 and ${maxNodes} items.
Keep node labels short (max 4 words) and subtitles concise (max 6 words) so diagrams render cleanly.
For bar_chart, provide realistic relative or standard numerical chartData with a short unit label (mark approximate/relative values honestly in summary).
For comparison, provide leftTitle, rightTitle, and 4 to 8 comparisonRows.
For flowchart, architecture, timeline, or concept_map, provide nodes (with id, label, subtitle, detail, group in ["input","process","decision","output","storage","external"], step) and edges (from, to, label).
Always include title, summary (1–2 sentences), and 3–5 keyTakeaways.

JSON schema:
{
  "diagramType": "flowchart" | "architecture" | "timeline" | "concept_map" | "comparison" | "bar_chart",
  "title": "string",
  "summary": "string",
  "unit": "string (optional, for bar_chart)",
  "leftTitle": "string (optional, for comparison)",
  "rightTitle": "string (optional, for comparison)",
  "nodes": [{ "id": "n1", "label": "string", "subtitle": "string", "detail": "string", "group": "input|process|decision|output|storage|external", "step": 1 }],
  "edges": [{ "from": "n1", "to": "n2", "label": "string" }],
  "chartData": [{ "label": "string", "value": 10, "note": "string" }],
  "comparisonRows": [{ "criterion": "string", "leftValue": "string", "rightValue": "string" }],
  "keyTakeaways": ["string"]
}

User topic: ${topic}`;

  const interaction = await ai.interactions.create({
    model: input.model,
    input: prompt,
    store: false,
  });

  const text = interaction.output_text?.trim() || '';
  if (!text) {
    throw new Error('EMPTY_VISUAL_RESPONSE');
  }

  let parsed: unknown;
  try {
    const jsonStr = extractJsonObject(text);
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('VISUAL_INVALID_JSON');
  }

  const blueprint = sanitizeVisualBlueprint(parsed, fallbackType, maxNodes);

  return {
    blueprint,
    modelUsed: input.model,
    latencyMs: Date.now() - start,
  };
}
