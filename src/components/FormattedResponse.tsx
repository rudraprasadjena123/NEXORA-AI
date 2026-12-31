import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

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

function buildComponents(compact: boolean): Components {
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
      <div className="my-3.5 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/50">
        <table className={`w-full border-collapse text-left ${compact ? 'text-[11px]' : 'text-xs'}`}>
          {children}
        </table>
      </div>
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
      <th className="px-3.5 py-2.5 font-semibold whitespace-nowrap border-b border-slate-200 dark:border-slate-700">
        {children}
      </th>
    ),
    td: ({ children }) => (
      <td className="px-3.5 py-2.5 align-top text-slate-700 dark:text-slate-200 leading-relaxed">
        {children}
      </td>
    ),
    pre: ({ children }) => (
      <pre className="my-3 overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-950 text-slate-100 p-3.5 font-mono text-xs leading-relaxed">
        {children}
      </pre>
    ),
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

const STANDARD_COMPONENTS = buildComponents(false);
const COMPACT_COMPONENTS = buildComponents(true);

export function FormattedResponse({
  content,
  streaming = false,
  compact = false,
  className = '',
}: FormattedResponseProps) {
  return (
    <div className={`${compact ? 'text-xs' : 'text-sm'} break-words ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={compact ? COMPACT_COMPONENTS : STANDARD_COMPONENTS}
      >
        {content}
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
