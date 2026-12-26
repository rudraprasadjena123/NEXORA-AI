import { useMemo, useState } from 'react';
import { Check, Copy, Download, Search, KeyRound, Link2 } from 'lucide-react';
import {
  generateTableDDL,
  RELATION_EDGES,
  SCHEMA_DOMAINS,
  TABLES,
  type SchemaDomain,
} from '../data/schemaData';

const DOMAIN_ACCENT: Record<SchemaDomain, { stroke: string; label: string }> = {
  'Identity & Access': { stroke: '#4f46e5', label: 'text-indigo-600 dark:text-indigo-400' },
  'Providers & Models': { stroke: '#2563eb', label: 'text-blue-600 dark:text-blue-400' },
  'Conversations & Arena': { stroke: '#0d9488', label: 'text-teal-600 dark:text-teal-400' },
  'Evaluation & Debate': { stroke: '#d97706', label: 'text-amber-600 dark:text-amber-400' },
  'Documents & Templates': { stroke: '#7c3aed', label: 'text-violet-600 dark:text-violet-400' },
  'Usage & Governance': { stroke: '#dc2626', label: 'text-rose-600 dark:text-rose-400' },
};

export function SchemaExplorerView() {
  const [selectedTableId, setSelectedTableId] = useState<string>('model_responses');
  const [activeDomain, setActiveDomain] = useState<SchemaDomain | 'All'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [inspectorTab, setInspectorTab] = useState<'columns' | 'indexes' | 'ddl'>('columns');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const selectedTable = useMemo(
    () => TABLES.find((t) => t.id === selectedTableId) ?? TABLES[0],
    [selectedTableId]
  );

  const filteredTables = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return TABLES.filter((t) => {
      const domainMatch = activeDomain === 'All' || t.domain === activeDomain;
      const queryMatch =
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.summary.toLowerCase().includes(q) ||
        t.columns.some((c) => c.name.toLowerCase().includes(q));
      return domainMatch && queryMatch;
    });
  }, [activeDomain, searchQuery]);

  const tableMap = useMemo(() => new Map(TABLES.map((t) => [t.id, t])), []);

  const connectedIds = useMemo(() => {
    const set = new Set<string>([selectedTableId]);
    for (const edge of RELATION_EDGES) {
      if (edge.from === selectedTableId) set.add(edge.to);
      if (edge.to === selectedTableId) set.add(edge.from);
    }
    return set;
  }, [selectedTableId]);

  const handleCopySQL = async (sql: string, id: string) => {
    try {
      await navigator.clipboard.writeText(sql);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      setCopiedId(null);
    }
  };

  const handleDownloadFullFlyway = () => {
    const header = `-- NEXORA AI — Flyway Migration V1__init_schema.sql\n-- Target: MySQL 8.0 (InnoDB, utf8mb4_unicode_ci)\n-- All 17 normalized relational tables\n\n`;
    const body = TABLES.map(generateTableDDL).join('\n\n');
    const blob = new Blob([header + body + '\n'], { type: 'text/sql;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'V1__init_schema.sql';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
            Phase 1 Deliverable · MySQL 8 Database Design
          </p>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            17-Table Relational ER Diagram & Flyway DDL
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Click any table node in the ER map or list to inspect columns, primary/foreign keys, composite indexes, cascade behavior, and exact MySQL 8 DDL.
          </p>
        </div>
        <button
          type="button"
          onClick={handleDownloadFullFlyway}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          Download V1__init_schema.sql
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 flex-wrap p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
          <button
            type="button"
            onClick={() => setActiveDomain('All')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeDomain === 'All'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            All (17)
          </button>
          {SCHEMA_DOMAINS.map((domain) => (
            <button
              key={domain}
              type="button"
              onClick={() => setActiveDomain(domain)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeDomain === domain
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {domain}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search table or column..."
            aria-label="Search table or column"
            className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
          />
        </div>
      </div>

      {/* Interactive SVG ER Diagram */}
      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
          <span>Interactive Entity Relationship Map · 19 Foreign-Key Links</span>
          <span className="tabular-nums">Selected: <strong className="text-slate-800 dark:text-slate-200 font-mono">{selectedTable.name}</strong></span>
        </div>
        <div className="overflow-x-auto bg-slate-50/60 dark:bg-[#0B1120]">
          <svg
            viewBox="0 0 995 650"
            className="w-full min-w-[780px] h-auto block select-none"
            role="img"
            aria-label="NEXORA AI 17-table MySQL 8 Entity Relationship Diagram"
          >
            {/* Relationship lines */}
            {RELATION_EDGES.map((edge) => {
              const from = tableMap.get(edge.from);
              const to = tableMap.get(edge.to);
              if (!from || !to) return null;
              const x1 = from.x + from.w / 2;
              const y1 = from.y + from.h / 2;
              const x2 = to.x + to.w / 2;
              const y2 = to.y + to.h / 2;
              const isHighlighted = edge.from === selectedTableId || edge.to === selectedTableId;
              return (
                <g key={`${edge.from}-${edge.to}`}>
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={isHighlighted ? '#4f46e5' : '#94a3b8'}
                    strokeOpacity={isHighlighted ? 0.95 : 0.3}
                    strokeWidth={isHighlighted ? 2.2 : 1.2}
                    strokeDasharray={isHighlighted ? undefined : '4 3'}
                  />
                  {isHighlighted && (
                    <text
                      x={(x1 + x2) / 2}
                      y={(y1 + y2) / 2 - 4}
                      textAnchor="middle"
                      fontSize="10"
                      fontFamily="JetBrains Mono, monospace"
                      fill="#6366f1"
                      fontWeight="600"
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Table nodes */}
            {TABLES.map((table) => {
              const isSelected = table.id === selectedTableId;
              const isRelated = connectedIds.has(table.id);
              const matchesFilter = filteredTables.some((ft) => ft.id === table.id);
              const accent = DOMAIN_ACCENT[table.domain].stroke;
              const opacity = matchesFilter ? (isRelated ? 1 : 0.72) : 0.22;

              return (
                <g
                  key={table.id}
                  transform={`translate(${table.x}, ${table.y})`}
                  onClick={() => setSelectedTableId(table.id)}
                  className="cursor-pointer transition-opacity"
                  style={{ opacity }}
                >
                  <rect
                    width={table.w}
                    height={table.h}
                    rx="8"
                    className={
                      isSelected
                        ? 'fill-indigo-50 dark:fill-indigo-950 stroke-indigo-600 dark:stroke-indigo-400'
                        : 'fill-white dark:fill-slate-900 stroke-slate-300 dark:stroke-slate-700 hover:stroke-indigo-400'
                    }
                    strokeWidth={isSelected ? 2 : 1}
                  />
                  <rect width={table.w} height="5" rx="2" fill={accent} />
                  <text
                    x="12"
                    y="28"
                    fontSize="12"
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight="600"
                    className="fill-slate-900 dark:fill-slate-100"
                  >
                    {table.name}
                  </text>
                  <text
                    x="12"
                    y="45"
                    fontSize="10"
                    fontFamily="DM Sans, sans-serif"
                    className="fill-slate-500 dark:fill-slate-400"
                  >
                    {table.columns.length} columns · {table.foreignKeys.length} FK
                  </text>
                  <text
                    x="12"
                    y="60"
                    fontSize="9.5"
                    fontFamily="DM Sans, sans-serif"
                    fill={accent}
                  >
                    {table.domain}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      {/* Table Selector + Inspector Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 divide-y divide-slate-200 dark:divide-slate-800 max-h-[520px] overflow-y-auto">
          {filteredTables.length === 0 ? (
            <div className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">
              No tables match your filter. Clear search to view all 17 tables.
            </div>
          ) : (
            filteredTables.map((t) => {
              const active = t.id === selectedTableId;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTableId(t.id)}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    active
                      ? 'bg-indigo-50/80 dark:bg-indigo-950/40'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {t.name}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      {t.columns.length} cols
                    </span>
                  </div>
                  <div className={`text-[11px] mt-0.5 ${DOMAIN_ACCENT[t.domain].label}`}>
                    {t.domain}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="xl:col-span-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
          <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="font-mono text-lg font-semibold text-slate-900 dark:text-slate-50">
                  {selectedTable.name}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {selectedTable.domain} · {selectedTable.engine} · {selectedTable.columns.length} columns
                </p>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                {(['columns', 'indexes', 'ddl'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setInspectorTab(tab)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      inspectorTab === tab
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {tab === 'columns' ? 'Columns' : tab === 'indexes' ? 'Indexes & FKs' : 'Flyway SQL'}
                  </button>
                ))}
              </div>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">{selectedTable.summary}</p>
          </div>

          {inspectorTab === 'columns' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 font-semibold">
                    <th className="py-2.5 px-4">Column</th>
                    <th className="py-2.5 px-4">MySQL Type</th>
                    <th className="py-2.5 px-4">Key</th>
                    <th className="py-2.5 px-4">Null</th>
                    <th className="py-2.5 px-4">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {selectedTable.columns.map((col) => (
                    <tr key={col.name} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-4 font-mono font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {col.name}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-indigo-700 dark:text-indigo-300 whitespace-nowrap">
                        {col.type}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {col.key ? (
                          <span className="inline-flex items-center gap-1">
                            <KeyRound className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                            {col.key}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {col.nullable ? 'NULL' : 'NOT NULL'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{col.notes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {inspectorTab === 'indexes' && (
            <div className="p-5 space-y-6">
              <div>
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                  Indexes ({selectedTable.indexes.length})
                </h3>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                  {selectedTable.indexes.map((idx) => (
                    <div key={idx.name} className="p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{idx.name}</span>
                        <span className="text-slate-500 dark:text-slate-400 ml-2">
                          ({idx.columns.join(', ')}) {idx.unique ? '· UNIQUE' : ''}
                        </span>
                      </div>
                      <span className="text-slate-500 dark:text-slate-400">{idx.purpose}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-3">
                  Foreign Keys ({selectedTable.foreignKeys.length})
                </h3>
                {selectedTable.foreignKeys.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Root entity — no outgoing foreign-key constraints.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-md">
                    {selectedTable.foreignKeys.map((fk) => (
                      <div key={fk.column} className="p-3 text-xs flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-2 font-mono">
                          <Link2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                          <span className="text-slate-900 dark:text-slate-100">{fk.column}</span>
                          <span className="text-slate-400">→</span>
                          <button
                            type="button"
                            onClick={() => setSelectedTableId(fk.refTable)}
                            className="text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                          >
                            {fk.refTable}.{fk.refColumn}
                          </button>
                        </div>
                        <span className="font-mono text-slate-500 dark:text-slate-400">
                          ON DELETE {fk.onDelete}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {inspectorTab === 'ddl' && (
            <div>
              <div className="flex items-center justify-between px-4 py-2.5 bg-slate-900 border-b border-slate-800 text-xs text-slate-300">
                <span className="font-mono">V1__init_schema.sql · {selectedTable.name}</span>
                <button
                  type="button"
                  onClick={() => handleCopySQL(generateTableDDL(selectedTable), selectedTable.id)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-700 hover:bg-slate-800 text-slate-200 cursor-pointer"
                >
                  {copiedId === selectedTable.id ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedId === selectedTable.id ? 'Copied' : 'Copy SQL'}
                </button>
              </div>
              <pre className="p-4 text-xs font-mono leading-relaxed overflow-x-auto bg-slate-950 text-slate-100">
                <code>{generateTableDDL(selectedTable)}</code>
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
