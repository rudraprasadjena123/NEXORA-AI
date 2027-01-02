import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Code2, Copy, Download, Eye, Loader2 } from 'lucide-react';

interface FormattedResponseProps {
  content: string;
  streaming?: boolean;
  compact?: boolean;
  className?: string;
}

function isSafeHttpUrl(rawHref?: string): boolean {
  if (!rawHref) return false;
  try {
    const parsed = new URL(rawHref);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalizes common LLM Markdown formatting quirks outside fenced code blocks
 * so remark-gfm reliably parses tables even when models omit blank lines
 * before a table header or after a table footer.
 */
function preprocessMarkdown(raw: string): string {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const out: string[] = [];
  let inFence = false;

  const isSeparatorLine = (line: string) =>
    /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line) && line.includes('-');

  const looksLikeTableRow = (line: string) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && trimmed.includes('|') && !trimmed.startsWith('```');
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }

    if (inFence) {
      out.push(line);
      continue;
    }

    const nextLine = i + 1 < lines.length ? lines[i + 1] : '';
    const isTableHeaderStart = looksLikeTableRow(line) && isSeparatorLine(nextLine);

    if (isTableHeaderStart && out.length > 0 && out[out.length - 1].trim() !== '') {
      out.push('');
    }

    if (isTableHeaderStart) {
      const trimLeading = line.replace(/^\s+/, '');
      out.push(trimLeading);
      continue;
    }

    // If previous line looked like a table row and this line does not, insert blank line cleanly
    const prevLine = out.length > 0 ? out[out.length - 1] : '';
    const prevWasTable =
      looksLikeTableRow(prevLine) &&
      (prevLine.trim().startsWith('|') || isSeparatorLine(prevLine));
    if (
      prevWasTable &&
      trimmed !== '' &&
      !looksLikeTableRow(line) &&
      !trimmed.startsWith('#') &&
      !trimmed.startsWith('>') &&
      !trimmed.startsWith('-') &&
      !trimmed.startsWith('*') &&
      !/^\d+\./.test(trimmed)
    ) {
      out.push('');
    }

    out.push(line);
  }

  return out.join('\n');
}

function sanitizeMermaidSvg(svg: string): string {
  // Ensure explicit xmlns & clean dimensions for sandboxed data:image/svg+xml rendering
  let cleaned = svg.trim();
  if (!cleaned.includes('xmlns=')) {
    cleaned = cleaned.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return cleaned;
}

let mermaidInitialized = false;
async function renderMermaidToSvg(id: string, code: string): Promise<string> {
  const mermaidModule = await import('mermaid');
  const mermaid = mermaidModule.default;
  if (!mermaidInitialized) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'default',
      suppressErrorRendering: true,
      flowchart: {
        useMaxWidth: true,
        curve: 'basis',
      },
      sequence: {
        useMaxWidth: true,
      },
      themeVariables: {
        fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        fontSize: '13px',
        primaryColor: '#eef2ff',
        primaryBorderColor: '#6366f1',
        primaryTextColor: '#0f172a',
        secondaryColor: '#f8fafc',
        tertiaryColor: '#ecfdf5',
        lineColor: '#475569',
      },
    });
    mermaidInitialized = true;
  }
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const result = await mermaid.render(safeId, code);
  return sanitizeMermaidSvg(result.svg);
}

function MermaidDiagramBlock({
  code,
  streaming,
}: {
  code: string;
  streaming: boolean;
}) {
  const reactId = useId();
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<'diagram' | 'source'>('diagram');
  const [copied, setCopied] = useState(false);

  const trimmed = code.trim();

  useEffect(() => {
    if (streaming || !trimmed) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const renderKey = `nexora-mmd-${reactId}-${Date.now()}`;
    renderMermaidToSvg(renderKey, trimmed)
      .then((renderedSvg) => {
        if (cancelled) return;
        setSvg(renderedSvg);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setSvg(null);
        setError(err instanceof Error ? err.message.split('\n')[0] : 'Invalid diagram syntax');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reactId, streaming, trimmed]);

  const dataUrl = useMemo(() => {
    if (!svg) return null;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [svg]);

  const handleDownloadSvg = () => {
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexora-diagram-${Date.now()}.svg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(trimmed);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="my-3.5 rounded-lg border border-indigo-200 dark:border-indigo-900/70 bg-white dark:bg-slate-950 overflow-hidden">
      <div className="px-3 py-2 bg-indigo-50/70 dark:bg-indigo-950/40 border-b border-indigo-100 dark:border-indigo-900/60 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
          Diagram (Mermaid)
        </span>
        <div className="flex items-center gap-1.5">
          {dataUrl && (
            <>
              <button
                type="button"
                onClick={() => setView((v) => (v === 'diagram' ? 'source' : 'diagram'))}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {view === 'diagram' ? <Code2 className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                {view === 'diagram' ? 'Source' : 'Diagram'}
              </button>
              <button
                type="button"
                onClick={handleDownloadSvg}
                className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-indigo-200 dark:border-indigo-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-indigo-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Download className="w-3 h-3" />
                SVG
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </div>

      {streaming ? (
        <div className="p-3.5 space-y-2">
          <div className="inline-flex items-center gap-1.5 text-[11px] text-indigo-600 dark:text-indigo-400">
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>Rendering diagram once response finishes...</span>
          </div>
          <pre className="overflow-x-auto rounded bg-slate-950 text-slate-200 p-3 font-mono text-[11px] leading-relaxed">
            <code>{trimmed}</code>
          </pre>
        </div>
      ) : view === 'diagram' && loading ? (
        <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400" />
          <span>Drawing diagram...</span>
        </div>
      ) : view === 'diagram' && dataUrl ? (
        <div className="p-4 bg-white dark:bg-slate-50 overflow-x-auto flex justify-center border-t border-slate-100 dark:border-slate-800">
          <img
            src={dataUrl}
            alt="Rendered Mermaid diagram"
            className="max-w-full h-auto block"
          />
        </div>
      ) : (
        <div className="p-3.5 space-y-2">
          {error && view === 'diagram' && (
            <p className="text-[11px] text-amber-700 dark:text-amber-400">
              Showing source code (diagram syntax could not be rendered: {error}).
            </p>
          )}
          <pre className="overflow-x-auto rounded bg-slate-950 text-slate-100 p-3 font-mono text-[11px] leading-relaxed">
            <code>{trimmed}</code>
          </pre>
        </div>
      )}
    </div>
  );
}

function tableToCsv(table: HTMLTableElement): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  return rows
    .map((row) =>
      Array.from(row.querySelectorAll('th, td'))
        .map((cell) => {
          const text = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
          const escaped = text.replace(/"/g, '""');
          return `"${escaped}"`;
        })
        .join(',')
    )
    .join('\n');
}

function MarkdownTableWrapper({
  children,
  compact,
}: {
  children: React.ReactNode;
  compact: boolean;
}) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copiedCsv, setCopiedCsv] = useState(false);

  const handleCopyCsv = async () => {
    if (!tableRef.current) return;
    try {
      await navigator.clipboard.writeText(tableToCsv(tableRef.current));
      setCopiedCsv(true);
      setTimeout(() => setCopiedCsv(false), 1500);
    } catch {
      setCopiedCsv(false);
    }
  };

  return (
    <div className="my-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/50 overflow-hidden">
      <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Table
        </span>
        <button
          type="button"
          onClick={() => void handleCopyCsv()}
          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
        >
          {copiedCsv ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
          {copiedCsv ? 'Copied CSV' : 'Copy CSV'}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table
          ref={tableRef}
          className={`w-full border-collapse text-left ${compact ? 'text-[11px]' : 'text-xs'}`}
        >
          {children}
        </table>
      </div>
    </div>
  );
}

function buildComponents(compact: boolean, streaming: boolean): Components {
  return {
    h1: ({ children }) => (
      <h1
        className={`${
          compact ? 'text-sm mt-3 mb-1.5' : 'text-lg mt-5 mb-2.5'
        } first:mt-0 font-semibold tracking-tight text-slate-900 dark:text-slate-50 border-b border-slate-200 dark:border-slate-800 pb-1.5`}
      >
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2
        className={`${
          compact ? 'text-[13px] mt-3 mb-1.5' : 'text-base mt-5 mb-2'
        } first:mt-0 font-semibold tracking-tight text-slate-900 dark:text-slate-50 border-b border-slate-200/80 dark:border-slate-800/80 pb-1`}
      >
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3
        className={`${
          compact ? 'text-xs mt-3 mb-1.5' : 'text-[15px] mt-5 mb-2'
        } first:mt-0 font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-2`}
      >
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400 shrink-0" aria-hidden="true" />
        <span>{children}</span>
      </h3>
    ),
    h4: ({ children }) => (
      <h4
        className={`${
          compact ? 'text-[11px] mt-2.5 mb-1' : 'text-xs mt-4 mb-1.5'
        } first:mt-0 font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-400`}
      >
        {children}
      </h4>
    ),
    p: ({ children }) => (
      <p className={`${compact ? 'my-1.5 leading-relaxed' : 'my-2.5 leading-relaxed'} first:mt-0 last:mb-0 text-slate-700 dark:text-slate-200`}>
        {children}
      </p>
    ),
    strong: ({ children }) => (
      <strong className="font-semibold text-slate-900 dark:text-slate-50">{children}</strong>
    ),
    em: ({ children }) => (
      <em className="italic text-slate-700 dark:text-slate-300">{children}</em>
    ),
    ul: ({ children }) => (
      <ul className={`${compact ? 'my-1.5 pl-4 space-y-1' : 'my-2.5 pl-5 space-y-1.5'} list-disc marker:text-indigo-500 dark:marker:text-indigo-400 [&_ul]:list-[circle] [&_ul]:mt-1 [&_ul]:mb-1 [&_ul]:marker:text-slate-400 dark:[&_ul]:marker:text-slate-500`}>
        {children}
      </ul>
    ),
    ol: ({ children }) => (
      <ol className={`${compact ? 'my-1.5 pl-4 space-y-1' : 'my-2.5 pl-5 space-y-1.5'} list-decimal marker:font-semibold marker:text-indigo-600 dark:marker:text-indigo-400`}>
        {children}
      </ol>
    ),
    li: ({ children }) => (
      <li className="leading-relaxed text-slate-700 dark:text-slate-200 pl-0.5">{children}</li>
    ),
    hr: () => (
      <hr className={`${compact ? 'my-3' : 'my-5'} border-t border-slate-200 dark:border-slate-800`} />
    ),
    blockquote: ({ children }) => (
      <blockquote className="my-3 border-l-2 border-indigo-500 bg-indigo-50/50 dark:bg-indigo-950/25 rounded-r-md px-3.5 py-2 text-slate-700 dark:text-slate-300 italic">
        {children}
      </blockquote>
    ),
    table: ({ children }) => (
      <MarkdownTableWrapper compact={compact}>{children}</MarkdownTableWrapper>
    ),
    thead: ({ children }) => (
      <thead className="bg-slate-100 dark:bg-slate-800/90 text-slate-800 dark:text-slate-100">
        {children}
      </thead>
    ),
    tbody: ({ children }) => (
      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">{children}</tbody>
    ),
    tr: ({ children }) => (
      <tr className="even:bg-slate-50/70 dark:even:bg-slate-900/40 hover:bg-indigo-50/30 dark:hover:bg-indigo-950/20 transition-colors">
        {children}
      </tr>
    ),
    th: ({ children }) => (
      <th className="px-3 py-2.5 font-semibold min-w-[96px] border-b border-r last:border-r-0 border-slate-200 dark:border-slate-700">
        {children}
      </th>
    ),
    td: ({ children }) => (
      <td className="px-3 py-2.5 align-top text-slate-700 dark:text-slate-200 leading-relaxed border-r last:border-r-0 border-slate-100 dark:border-slate-800/80">
        {children}
      </td>
    ),
    pre: ({ children }) => {
      if (React.isValidElement(children)) {
        const props = children.props as { className?: string; children?: React.ReactNode };
        const className = typeof props.className === 'string' ? props.className : '';
        if (/(^|\s)language-mermaid(\s|$)/i.test(className)) {
          const codeText = String(props.children ?? '');
          return <MermaidDiagramBlock code={codeText} streaming={streaming} />;
        }
      }
      return (
        <pre className="my-3 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 text-slate-100 p-3.5 font-mono text-xs leading-relaxed">
          {children}
        </pre>
      );
    },
    code: ({ className, children }) => {
      const langMatch = /language-([\w-]+)/.exec(className || '');
      const text = String(children ?? '');
      const isBlock = Boolean(langMatch) || text.includes('\n');

      if (isBlock) {
        return (
          <code className="block font-mono text-xs text-slate-100">
            {langMatch && (
              <span className="block mb-2 pb-1.5 border-b border-slate-800 text-[10px] font-sans uppercase tracking-wider text-slate-400">
                {langMatch[1]}
              </span>
            )}
            {children}
          </code>
        );
      }

      return (
        <code className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 font-mono text-[0.86em] break-words">
          {children}
        </code>
      );
    },
    a: ({ href, children }) => {
      if (!isSafeHttpUrl(href)) {
        return <span className="text-slate-700 dark:text-slate-300">{children}</span>;
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-600 dark:text-indigo-400 underline underline-offset-2 hover:text-indigo-700 dark:hover:text-indigo-300"
        >
          {children}
        </a>
      );
    },
  };
}

const STANDARD_COMPONENTS = buildComponents(false, false);
const STANDARD_STREAMING_COMPONENTS = buildComponents(false, true);
const COMPACT_COMPONENTS = buildComponents(true, false);
const COMPACT_STREAMING_COMPONENTS = buildComponents(true, true);

export function FormattedResponse({
  content,
  streaming = false,
  compact = false,
  className = '',
}: FormattedResponseProps) {
  const prepared = useMemo(() => preprocessMarkdown(content), [content]);
  const components = compact
    ? streaming
      ? COMPACT_STREAMING_COMPONENTS
      : COMPACT_COMPONENTS
    : streaming
    ? STANDARD_STREAMING_COMPONENTS
    : STANDARD_COMPONENTS;

  return (
    <div className={`${compact ? 'text-xs' : 'text-sm'} break-words ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {prepared}
      </ReactMarkdown>
      {streaming && (
        <span
          className="inline-block w-1.5 h-4 ml-0.5 mt-1 align-middle bg-indigo-600 dark:bg-indigo-400 animate-pulse"
          aria-hidden="true"
        />
      )}
    </div>
  );
}
