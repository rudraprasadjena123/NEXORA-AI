import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  BarChart,
  Bar,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Crown,
  Download,
  GitBranch,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Sparkles,
} from 'lucide-react';
import { ApiError } from '../lib/apiClient';
import {
  nexoraApi,
  type VisualDiagramType,
  type VisualExplanationBlueprint,
  type VisualNode,
} from '../lib/nexoraApi';
import { getPlanDefinition, type PlanTier } from '../lib/plans';
import type { MediaUsageState } from './UpgradeModal';

interface VisualExplanationPanelProps {
  planTier: PlanTier;
  mediaUsage: MediaUsageState;
  onMediaUsageUpdate: (next: MediaUsageState) => void;
  onOpenUpgrade: () => void;
}

const DIAGRAM_TYPES: { key: VisualDiagramType | 'auto'; label: string }[] = [
  { key: 'auto', label: 'Auto-Pick' },
  { key: 'flowchart', label: 'Flowchart' },
  { key: 'architecture', label: 'Architecture' },
  { key: 'timeline', label: 'Timeline' },
  { key: 'concept_map', label: 'Concept Map' },
  { key: 'comparison', label: 'Comparison' },
  { key: 'bar_chart', label: 'Bar Chart' },
];

const STARTER_TOPICS: { label: string; type: VisualDiagramType | 'auto'; topic: string }[] = [
  {
    label: 'HTTPS Handshake',
    type: 'flowchart',
    topic: 'Explain how the HTTPS TLS 1.3 handshake establishes a secure encrypted connection step by step',
  },
  {
    label: 'RAG Architecture',
    type: 'architecture',
    topic: 'System architecture of Retrieval-Augmented Generation (RAG) with document chunking, embeddings, vector DB, and LLM synthesis',
  },
  {
    label: 'SQL vs NoSQL',
    type: 'comparison',
    topic: 'Visual comparison of PostgreSQL (SQL) vs Firestore (NoSQL) for SaaS web apps',
  },
  {
    label: 'AI Evolution',
    type: 'timeline',
    topic: 'Timeline of major milestones in modern AI from perceptrons and transformers to multi-agent systems',
  },
  {
    label: 'Sort Complexity',
    type: 'bar_chart',
    topic: 'Relative operations chart comparing Bubble Sort, Merge Sort, Quick Sort, and Timsort on n = 100 items',
  },
];

const GROUP_STYLE: Record<
  VisualNode['group'],
  { fill: string; stroke: string; badge: string; text: string }
> = {
  input: { fill: '#eef2ff', stroke: '#4f46e5', badge: '#4f46e5', text: '#1e1b4b' },
  process: { fill: '#f8fafc', stroke: '#475569', badge: '#334155', text: '#0f172a' },
  decision: { fill: '#fffbeb', stroke: '#d97706', badge: '#d97706', text: '#451a03' },
  output: { fill: '#ecfdf5', stroke: '#059669', badge: '#059669', text: '#064e3b' },
  storage: { fill: '#f0f9ff', stroke: '#0284c7', badge: '#0284c7', text: '#0c4a6e' },
  external: { fill: '#fdf2f8', stroke: '#db2777', badge: '#db2777', text: '#500724' },
};

const NODE_W = 200;
const NODE_H = 82;
const GAP_X = 64;
const GAP_Y = 58;
const PAD_X = 36;
const PAD_Y = 36;

interface NodePosition {
  x: number;
  y: number;
  cx: number;
  cy: number;
  node: VisualNode;
}

function layoutNodes(nodes: VisualNode[], diagramType: VisualDiagramType) {
  const cols =
    diagramType === 'timeline'
      ? Math.min(4, Math.max(2, nodes.length))
      : nodes.length <= 3
      ? nodes.length
      : Math.min(3, Math.ceil(Math.sqrt(nodes.length * 1.4)));

  const positions = new Map<string, NodePosition>();
  let maxRow = 0;

  nodes.forEach((node, idx) => {
    const row = Math.floor(idx / cols);
    const rawCol = idx % cols;
    // Snake layout keeps arrows clean between rows
    const col = row % 2 === 1 && diagramType !== 'architecture' ? cols - 1 - rawCol : rawCol;
    const x = PAD_X + col * (NODE_W + GAP_X);
    const y = PAD_Y + row * (NODE_H + GAP_Y);
    positions.set(node.id, {
      x,
      y,
      cx: x + NODE_W / 2,
      cy: y + NODE_H / 2,
      node,
    });
    if (row > maxRow) maxRow = row;
  });

  const width = PAD_X * 2 + cols * NODE_W + (cols - 1) * GAP_X;
  const height = PAD_Y * 2 + (maxRow + 1) * NODE_H + maxRow * GAP_Y;
  return { positions, width, height };
}

function computeEdgePath(src: NodePosition, dst: NodePosition): {
  d: string;
  lx: number;
  ly: number;
} {
  const sameRow = Math.abs(src.cy - dst.cy) < 10;
  if (sameRow) {
    const right = dst.cx > src.cx;
    const x1 = right ? src.x + NODE_W : src.x;
    const x2 = right ? dst.x : dst.x + NODE_W;
    return {
      d: `M ${x1} ${src.cy} L ${x2} ${dst.cy}`,
      lx: (x1 + x2) / 2,
      ly: src.cy - 8,
    };
  }
  const goingDown = dst.cy > src.cy;
  const y1 = goingDown ? src.y + NODE_H : src.y;
  const y2 = goingDown ? dst.y : dst.y + NODE_H;
  const midY = (y1 + y2) / 2;
  return {
    d: `M ${src.cx} ${y1} C ${src.cx} ${midY}, ${dst.cx} ${midY}, ${dst.cx} ${y2}`,
    lx: (src.cx + dst.cx) / 2,
    ly: midY - 6,
  };
}

function wrapLine(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const next = current ? `${current} ${w}` : w;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = w;
      if (lines.length === 2) break;
    } else {
      current = next;
    }
  }
  if (current && lines.length < 2) lines.push(current);
  return lines;
}

export function VisualExplanationPanel({
  planTier,
  mediaUsage,
  onMediaUsageUpdate,
  onOpenUpgrade,
}: VisualExplanationPanelProps) {
  const plan = getPlanDefinition(planTier);
  const svgRef = useRef<SVGSVGElement>(null);

  const [topic, setTopic] = useState('');
  const [preferredType, setPreferredType] = useState<VisualDiagramType | 'auto'>('auto');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    blueprint: VisualExplanationBlueprint;
    modelUsed: string;
    latencyMs: number;
  } | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const handleGenerate = async (e?: FormEvent, overrideTopic?: string, overrideType?: VisualDiagramType | 'auto') => {
    e?.preventDefault();
    const effectiveTopic = (overrideTopic ?? topic).trim();
    const effectiveType = overrideType ?? preferredType;
    if (!effectiveTopic) {
      setError('Describe a concept, system, process, or comparison to visualize.');
      return;
    }
    setError(null);
    setLoading(true);
    setSelectedNodeId(null);
    try {
      const res = await nexoraApi.generateVisualExplanation({
        topic: effectiveTopic,
        preferredType: effectiveType,
      });
      setResult({
        blueprint: res.blueprint,
        modelUsed: res.modelUsed,
        latencyMs: res.latencyMs,
      });
      if (res.blueprint.nodes.length > 0) {
        setSelectedNodeId(res.blueprint.nodes[0].id);
      }
      if (res.mediaUsage) {
        onMediaUsageUpdate(res.mediaUsage);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to generate visual explanation right now.');
    } finally {
      setLoading(false);
    }
  };

  const layout = useMemo(() => {
    if (!result?.blueprint || result.blueprint.nodes.length === 0) return null;
    return layoutNodes(result.blueprint.nodes, result.blueprint.diagramType);
  }, [result]);

  const selectedNode = useMemo(() => {
    if (!result?.blueprint || !selectedNodeId) return null;
    return result.blueprint.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [result, selectedNodeId]);

  const serializeSvg = (): { svgString: string; width: number; height: number } | null => {
    const svgEl = svgRef.current;
    if (!svgEl || !layout) return null;
    const serializer = new XMLSerializer();
    let svgString = serializer.serializeToString(svgEl);
    if (!svgString.includes('xmlns="http://www.w3.org/2000/svg"')) {
      svgString = svgString.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    return { svgString, width: layout.width, height: layout.height };
  };

  const handleDownloadSvg = () => {
    const serialized = serializeSvg();
    if (!serialized) return;
    const blob = new Blob([serialized.svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexora-visual-${Date.now()}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDownloadPng = () => {
    if (!plan.visualPngExport) {
      onOpenUpgrade();
      return;
    }
    const serialized = serializeSvg();
    if (!serialized) return;
    const scale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = serialized.width * scale;
    canvas.height = serialized.height * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const svgBlob = new Blob([serialized.svgString], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new window.Image();
    img.onload = () => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const pngUrl = URL.createObjectURL(pngBlob);
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = `nexora-visual-${Date.now()}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(pngUrl), 1000);
      }, 'image/png');
    };
    img.src = url;
  };

  const isDiagram =
    result &&
    result.blueprint.diagramType !== 'bar_chart' &&
    result.blueprint.diagramType !== 'comparison' &&
    layout !== null;

  return (
    <div className="space-y-6">
      <form
        onSubmit={(e) => void handleGenerate(e)}
        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span>
            Interactive diagrams, architectures, timelines, comparisons & charts powered by{' '}
            <code className="font-mono">{plan.visionModel}</code> (up to {plan.visualMaxNodes} nodes).
          </span>
          <span className="tabular-nums">
            Daily: <strong>{mediaUsage.visualUsed ?? 0} / {mediaUsage.visualLimit ?? plan.visualDailyLimit}</strong>
          </span>
        </div>

        {/* Starter chips */}
        <div className="flex flex-wrap gap-2">
          {STARTER_TOPICS.map((s) => (
            <button
              key={s.label}
              type="button"
              disabled={loading}
              onClick={() => {
                setTopic(s.topic);
                setPreferredType(s.type);
                void handleGenerate(undefined, s.topic, s.type);
              }}
              className="px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors cursor-pointer"
            >
              {s.label}
            </button>
          ))}
        </div>

        {/* Diagram Type Selector */}
        <div className="flex flex-wrap gap-1.5">
          {DIAGRAM_TYPES.map((dt) => (
            <button
              key={dt.key}
              type="button"
              onClick={() => setPreferredType(dt.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                preferredType === dt.key
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-indigo-400'
              }`}
            >
              {dt.label}
            </button>
          ))}
        </div>

        <textarea
          rows={3}
          maxLength={2000}
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          placeholder="Ask for any visual explanation (e.g. 'How JWT authentication works', 'Compare REST vs GraphQL', 'Timeline of Web evolution', 'Database indexing flowchart')..."
          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-500 dark:placeholder:text-slate-400 p-3.5 text-sm resize-y"
        />

        {error && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Works live on your free-tier key — crisp vector SVG & interactive charts (no fake images).
          </span>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white cursor-pointer"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
            Generate Visual Explanation
          </button>
        </div>
      </form>

      {/* Output Canvas */}
      {result && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-medium text-indigo-600 dark:text-indigo-400">
                <GitBranch className="w-3.5 h-3.5" />
                <span className="uppercase tracking-wide">{result.blueprint.diagramType.replace('_', ' ')}</span>
                <span className="text-slate-500 dark:text-slate-400">· {result.modelUsed} · {result.latencyMs} ms</span>
              </div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50">
                {result.blueprint.title}
              </h2>
              {result.blueprint.summary && (
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 max-w-3xl">
                  {result.blueprint.summary}
                </p>
              )}
            </div>

            {isDiagram && (
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  SVG
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPng}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-indigo-300 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 cursor-pointer"
                >
                  {plan.visualPngExport ? <ImageIcon className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                  PNG {plan.visualPngExport ? '(2× HD)' : '(Pro)'}
                </button>
              </div>
            )}
          </div>

          {/* 1. Interactive Vector SVG Diagram */}
          {isDiagram && layout && (
            <div className="space-y-4">
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white p-3">
                <svg
                  ref={svgRef}
                  viewBox={`0 0 ${layout.width} ${layout.height}`}
                  width={layout.width}
                  height={layout.height}
                  className="block mx-auto max-w-full h-auto"
                  role="img"
                  aria-label={result.blueprint.title}
                >
                  <defs>
                    <marker
                      id="nexora-arrow"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
                    </marker>
                  </defs>

                  <rect width={layout.width} height={layout.height} fill="#ffffff" rx="8" />

                  {/* Edges */}
                  {result.blueprint.edges.map((edge, idx) => {
                    const src = layout.positions.get(edge.from);
                    const dst = layout.positions.get(edge.to);
                    if (!src || !dst) return null;
                    const { d, lx, ly } = computeEdgePath(src, dst);
                    return (
                      <g key={`${edge.from}-${edge.to}-${idx}`}>
                        <path
                          d={d}
                          fill="none"
                          stroke="#64748b"
                          strokeWidth={1.8}
                          markerEnd="url(#nexora-arrow)"
                        />
                        {edge.label && (
                          <text
                            x={lx}
                            y={ly}
                            textAnchor="middle"
                            fontSize={10}
                            fontFamily="system-ui, sans-serif"
                            fill="#475569"
                          >
                            {edge.label}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Nodes */}
                  {result.blueprint.nodes.map((node) => {
                    const pos = layout.positions.get(node.id);
                    if (!pos) return null;
                    const colors = GROUP_STYLE[node.group] ?? GROUP_STYLE.process;
                    const isSelected = selectedNodeId === node.id;
                    const titleLines = wrapLine(node.label, 21);

                    return (
                      <g
                        key={node.id}
                        onClick={() => setSelectedNodeId(node.id)}
                        style={{ cursor: 'pointer' }}
                      >
                        <rect
                          x={pos.x}
                          y={pos.y}
                          width={NODE_W}
                          height={NODE_H}
                          rx={10}
                          fill={colors.fill}
                          stroke={isSelected ? '#4f46e5' : colors.stroke}
                          strokeWidth={isSelected ? 2.8 : 1.5}
                        />
                        <circle cx={pos.x + 18} cy={pos.y + 18} r={10} fill={colors.badge} />
                        <text
                          x={pos.x + 18}
                          y={pos.y + 22}
                          textAnchor="middle"
                          fontSize={10}
                          fontWeight={700}
                          fontFamily="system-ui, sans-serif"
                          fill="#ffffff"
                        >
                          {node.step}
                        </text>
                        <text
                          x={pos.x + 36}
                          y={pos.y + 22}
                          fontSize={12}
                          fontWeight={700}
                          fontFamily="system-ui, sans-serif"
                          fill={colors.text}
                        >
                          {titleLines[0] ?? node.label}
                        </text>
                        {titleLines[1] && (
                          <text
                            x={pos.x + 36}
                            y={pos.y + 38}
                            fontSize={12}
                            fontWeight={700}
                            fontFamily="system-ui, sans-serif"
                            fill={colors.text}
                          >
                            {titleLines[1]}
                          </text>
                        )}
                        {node.subtitle && (
                          <text
                            x={pos.x + 14}
                            y={pos.y + NODE_H - 14}
                            fontSize={10.5}
                            fontFamily="system-ui, sans-serif"
                            fill="#475569"
                          >
                            {node.subtitle.slice(0, 30)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>

              {selectedNode && (
                <div className="rounded-lg border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/50 dark:bg-indigo-950/25 p-4 space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-indigo-800 dark:text-indigo-200">
                    <Layers className="w-3.5 h-3.5" />
                    <span>
                      Step {selectedNode.step}: {selectedNode.label}
                    </span>
                    <span className="uppercase text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/80 dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800">
                      {selectedNode.group}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                    {selectedNode.detail || selectedNode.subtitle || 'Click any node in the diagram to inspect its role.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {/* 2. Interactive Bar Chart */}
          {result.blueprint.diagramType === 'bar_chart' && result.blueprint.chartData.length > 0 && (
            <div className="space-y-4">
              <div className="h-72 w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-4">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={result.blueprint.chartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.25} />
                    <XAxis dataKey="label" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: 'var(--nx-tooltip-bg)',
                        border: '1px solid var(--nx-tooltip-border)',
                        borderRadius: '0.5rem',
                        color: 'var(--nx-text)',
                        boxShadow: '0 8px 24px rgba(15, 23, 42, 0.14)',
                      }}
                      labelStyle={{ color: 'var(--nx-text)', fontWeight: 600 }}
                      itemStyle={{ color: 'var(--nx-text-muted)' }}
                    />
                    <Bar
                      dataKey="value"
                      name={result.blueprint.unit || 'Value'}
                      fill="#4f46e5"
                      radius={[6, 6, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {result.blueprint.chartData.map((d) => (
                  <div
                    key={d.label}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs space-y-0.5"
                  >
                    <div className="font-semibold text-slate-900 dark:text-slate-100 flex justify-between gap-2">
                      <span>{d.label}</span>
                      <span className="font-mono text-indigo-600 dark:text-indigo-400">
                        {d.value} {result.blueprint.unit || ''}
                      </span>
                    </div>
                    {d.note && <p className="text-slate-500 dark:text-slate-400">{d.note}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. Visual Comparison Matrix */}
          {result.blueprint.diagramType === 'comparison' && result.blueprint.comparisonRows.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-3 px-4 font-semibold text-slate-600 dark:text-slate-400">Criterion</th>
                    <th className="py-3 px-4 font-semibold text-indigo-700 dark:text-indigo-300">
                      {result.blueprint.leftTitle || 'Option A'}
                    </th>
                    <th className="py-3 px-4 font-semibold text-emerald-700 dark:text-emerald-300">
                      {result.blueprint.rightTitle || 'Option B'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {result.blueprint.comparisonRows.map((row) => (
                    <tr key={row.criterion}>
                      <td className="py-3 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.criterion}
                      </td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{row.leftValue}</td>
                      <td className="py-3 px-4 text-slate-700 dark:text-slate-300">{row.rightValue}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Key Takeaways */}
          {result.blueprint.keyTakeaways.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Key Takeaways
              </div>
              <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 list-disc list-inside">
                {result.blueprint.keyTakeaways.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          )}

          {planTier === 'FREE' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 pt-1">
              <span>Upgrade to Pro (₹20/month) for up to 14 nodes, 50 diagrams/day, Gemini Helium & 2× HD PNG export.</span>
              <button
                type="button"
                onClick={onOpenUpgrade}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-indigo-300 dark:border-indigo-800 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 cursor-pointer"
              >
                <Crown className="w-3.5 h-3.5" />
                Upgrade ₹20/mo
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
