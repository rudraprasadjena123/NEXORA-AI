import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { FileText, Loader2, Trash2, UploadCloud, X } from 'lucide-react';
import { isRemoteBackendConfigured, ApiError } from '../lib/apiClient';
import { nexoraApi, type DocumentSummaryDto } from '../lib/nexoraApi';
import { FormattedResponse } from './FormattedResponse';
import { getPlanDefinition, type PlanTier } from '../lib/plans';

interface DocumentsViewProps {
  userId?: string | null;
  planTier?: PlanTier;
  onOpenUpgrade?: () => void;
  onDocumentAnalyzed?: (entry: {
    filename: string;
    mode: string;
    question: string;
    answer: string;
    latencyMs?: number;
    modelUsed?: string;
    conversationId?: string;
    messageId?: string;
  }) => void;
  reopenedEntry?: { title: string; question: string; answer: string } | null;
}

const PREVIEW_ALLOWED_EXTS = ['.pdf', '.txt', '.md', '.csv'];
const REMOTE_ALLOWED_EXTS = ['.pdf', '.docx', '.txt', '.md', '.csv'];

function inferMime(file: File): string {
  if (file.type) return file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.docx')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.csv')) return 'text/csv';
  return 'text/plain';
}

export function DocumentsView({ userId, planTier = 'FREE', onOpenUpgrade, onDocumentAnalyzed, reopenedEntry }: DocumentsViewProps) {
  const activePlan = getPlanDefinition(planTier);
  const maxBytes = activePlan.maxDocSizeMb * 1024 * 1024;
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [savedDoc, setSavedDoc] = useState<DocumentSummaryDto | null>(null);
  const [savedDocs, setSavedDocs] = useState<DocumentSummaryDto[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [pdfBase64, setPdfBase64] = useState<string | null>(null);
  const [mode, setMode] = useState<'summarize' | 'qa'>('summarize');
  const [question, setQuestion] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    filename: string;
    answer: string;
    chunkCount: number;
    latencyMs: number;
    modelUsed: string;
  } | null>(null);

  const displayedResult =
    result ??
    (reopenedEntry
      ? {
          filename: reopenedEntry.title,
          answer: reopenedEntry.answer,
          chunkCount: 0,
          latencyMs: 0,
          modelUsed: 'Saved session',
        }
      : null);

  const remoteMode = isRemoteBackendConfigured();
  const allowedExts = remoteMode ? REMOTE_ALLOWED_EXTS : PREVIEW_ALLOWED_EXTS;

  const refreshSavedDocs = async () => {
    if (!remoteMode || !userId) return;
    setLoadingDocs(true);
    try {
      const page = await nexoraApi.listDocuments(0, 20);
      setSavedDocs(page.content ?? []);
    } catch {
      // Non-blocking library refresh
    } finally {
      setLoadingDocs(false);
    }
  };

  useEffect(() => {
    if (remoteMode && userId) {
      void refreshSavedDocs();
    } else {
      setSavedDocs([]);
      setSavedDoc(null);
    }
  }, [remoteMode, userId]);

  const loadFile = async (file: File) => {
    setError(null);
    setResult(null);
    setSavedDoc(null);
    const lower = file.name.toLowerCase();
    if (!allowedExts.some((ext) => lower.endsWith(ext))) {
      setError(
        remoteMode
          ? 'Unsupported file format. Choose a PDF, DOCX, TXT, Markdown (.md), or CSV file.'
          : 'Unsupported file format. Choose a PDF, TXT, Markdown (.md), or CSV file.'
      );
      return;
    }
    if (file.size === 0 || file.size > maxBytes) {
      setError(
        planTier === 'FREE'
          ? `Free plan supports files up to ${activePlan.maxDocSizeMb} MB. Upgrade to Pro (₹20/month) for 10 MB uploads.`
          : `File size must be between 1 byte and ${activePlan.maxDocSizeMb} MB.`
      );
      if (planTier === 'FREE') onOpenUpgrade?.();
      return;
    }

    setSelectedFile(file);
    if (lower.endsWith('.pdf')) {
      setPreviewText(null);
      const reader = new FileReader();
      reader.onload = () => {
        const str = typeof reader.result === 'string' ? reader.result : '';
        const base64 = str.includes(',') ? str.split(',')[1] : str;
        setPdfBase64(base64);
      };
      reader.readAsDataURL(file);
    } else if (lower.endsWith('.docx')) {
      setPdfBase64(null);
      setPreviewText(null);
    } else {
      setPdfBase64(null);
      const text = await file.text();
      setPreviewText(text);
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) loadFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) loadFile(file);
  };

  const handleAnalyze = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile && !savedDoc) {
      setError('Upload a document or select a saved document first.');
      return;
    }
    if (mode === 'qa' && !question.trim()) {
      setError('Enter a question about the document.');
      return;
    }

    setError(null);
    setLoading(true);
    try {
      const promptQuestion = mode === 'summarize' ? 'Summarize this document' : question.trim();
      const targetName = savedDoc?.filename ?? selectedFile!.name;
      let data;
      if (remoteMode) {
        if (savedDoc) {
          data = await nexoraApi.askDocument(savedDoc.id, { mode, question: promptQuestion });
        } else {
          const uploaded = await nexoraApi.uploadDocument(selectedFile!);
          if (uploaded.previewText) setPreviewText(uploaded.previewText);
          setSavedDoc(uploaded.document);
          setSelectedFile(null);
          data = await nexoraApi.askDocument(uploaded.document.id, { mode, question: promptQuestion });
          void refreshSavedDocs();
        }
      } else {
        const mimeType = inferMime(selectedFile!);
        data = await nexoraApi.analyzeDocument({
          filename: targetName,
          mimeType,
          mode,
          question: promptQuestion,
          textContent: previewText ?? undefined,
          pdfBase64: pdfBase64 ?? undefined,
        });
      }
      setResult(data);
      onDocumentAnalyzed?.({
        filename: targetName,
        mode,
        question: mode === 'summarize' ? `Summarize ${targetName}` : question.trim(),
        answer: data.answer,
        latencyMs: data.latencyMs,
        modelUsed: data.modelUsed,
        conversationId: data.conversationId,
        messageId: data.messageId,
      });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Network error while analyzing document. Please retry.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteSavedDoc = async (id: string) => {
    try {
      await nexoraApi.deleteDocument(id);
      setSavedDocs((prev) => prev.filter((d) => d.id !== id));
      if (savedDoc?.id === id) {
        setSavedDoc(null);
        setResult(null);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete document.');
    }
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 dark:border-slate-800 pb-4 space-y-1">
        <p className="text-sm font-medium text-indigo-600 dark:text-indigo-400">
          Phase 6 Live · Document Intelligence
        </p>
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
          Upload, Summarize & Ask Questions
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Analyze PDF, TXT, Markdown, or CSV files up to 10 MB with chunked context grounding via Gemini (Spring Boot Apache Tika extractor included in <span className="font-mono text-xs">/nexora-backend</span>).
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Upload & Controls */}
        <form
          onSubmit={handleAnalyze}
          className="lg:col-span-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-5"
        >
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click();
            }}
            className={`rounded-lg border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${
              dragActive
                ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30'
                : 'border-slate-300 dark:border-slate-700 hover:border-indigo-400'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept={remoteMode ? '.pdf,.docx,.txt,.md,.csv' : '.pdf,.txt,.md,.csv'}
              onChange={handleFileChange}
              className="hidden"
            />
            <UploadCloud className="w-8 h-8 text-indigo-600 dark:text-indigo-400 mx-auto" />
            <p className="mt-3 text-sm font-medium text-slate-900 dark:text-slate-100">
              Drop a file here or click to browse
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {remoteMode ? 'PDF, DOCX, TXT, Markdown, CSV · Maximum 10 MB' : 'PDF, TXT, Markdown, CSV · Maximum 10 MB'}
            </p>
          </div>

          {(selectedFile || savedDoc) && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-slate-200 dark:border-slate-800 px-3.5 py-2.5 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span className="font-mono font-medium truncate text-slate-900 dark:text-slate-100">
                  {savedDoc?.filename ?? selectedFile?.name}
                </span>
                <span className="text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                  ({Math.max(1, Math.round(((savedDoc?.sizeBytes ?? selectedFile?.size) ?? 0) / 1024))} KB{savedDoc ? ' · Saved' : ''})
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedFile(null);
                  setSavedDoc(null);
                  setPreviewText(null);
                  setPdfBase64(null);
                  setResult(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label="Remove file"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 w-fit">
            {(['summarize', 'qa'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  mode === m
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {m === 'summarize' ? 'Summarize' : 'Ask Question'}
              </button>
            ))}
          </div>

          {mode === 'qa' && (
            <div className="space-y-1.5">
              <label htmlFor="doc-question" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Question about this document
              </label>
              <textarea
                id="doc-question"
                rows={3}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Example: What are the key risks or deadlines mentioned in this file?"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
              />
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || (!selectedFile && !savedDoc)}
            className="w-full py-2.5 px-4 text-sm font-medium rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            {loading ? 'Analyzing Document...' : mode === 'summarize' ? 'Summarize Document' : 'Answer Question'}
          </button>
        </form>

        {/* Preview & Output */}
        <div className="lg:col-span-6 space-y-5">
          {previewText && (
            <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 overflow-hidden">
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-600 dark:text-slate-400">
                Extracted Text Preview (first 1,200 chars)
              </div>
              <pre className="p-4 text-xs font-mono leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto text-slate-700 dark:text-slate-300">
                {previewText.slice(0, 1200)}
                {previewText.length > 1200 ? '\n…' : ''}
              </pre>
            </section>
          )}

          <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3 min-h-[200px]">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {displayedResult ? `Analysis Result · ${displayedResult.filename}` : 'Analysis Result'}
              </h2>
              {displayedResult && (
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                  {displayedResult.chunkCount > 0
                    ? `${displayedResult.modelUsed} · ${displayedResult.chunkCount} chunk${displayedResult.chunkCount === 1 ? '' : 's'} · ${displayedResult.latencyMs.toLocaleString()} ms`
                    : displayedResult.modelUsed}
                </span>
              )}
            </div>
            {displayedResult ? (
              <div className="space-y-2">
                {!result && reopenedEntry?.question && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Prompt: <span className="text-slate-700 dark:text-slate-300">{reopenedEntry.question}</span>
                  </p>
                )}
                <FormattedResponse content={displayedResult.answer} />
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 py-8 text-center">
                Upload a supported file and run Summarize or Ask Question to see grounded results here.
              </p>
            )}
          </section>
        </div>
      </div>

      {remoteMode && userId && (
        <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 p-5 space-y-3">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2.5">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Saved Document Library ({savedDocs.length})
            </h2>
            {loadingDocs && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
          </div>
          {savedDocs.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Uploaded files are stored privately for follow-up Q&A without re-uploading.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {savedDocs.map((doc) => (
                <div key={doc.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setSavedDoc(doc);
                      setSelectedFile(null);
                      setPreviewText(null);
                      setPdfBase64(null);
                      setError(null);
                      if (doc.summaryText) {
                        setResult({
                          filename: doc.filename,
                          answer: doc.summaryText,
                          chunkCount: doc.chunkCount,
                          latencyMs: 0,
                          modelUsed: 'Saved summary',
                        });
                      }
                    }}
                    className={`min-w-0 text-left flex-1 cursor-pointer hover:text-indigo-600 dark:hover:text-indigo-400 ${
                      savedDoc?.id === doc.id ? 'font-semibold text-indigo-600 dark:text-indigo-400' : 'text-slate-800 dark:text-slate-200'
                    }`}
                  >
                    <div className="truncate font-mono">{doc.filename}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {Math.max(1, Math.round(doc.sizeBytes / 1024))} KB · {doc.chunkCount} chunk{doc.chunkCount === 1 ? '' : 's'} · {doc.extractionStatus}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteSavedDoc(doc.id)}
                    className="p-1.5 rounded text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer shrink-0"
                    aria-label={`Delete ${doc.filename}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
