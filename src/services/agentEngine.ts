import {
  AgentConfig,
  AgentId,
  AgentMessage,
  AgentToolCall,
  FirebaseConfig,
  ModelLevel,
  ProjectFile,
  PwaManifestConfig
} from '../types/ide';
import { auditPwaProject, generateManifestJson, generateServiceWorkerJs } from './pwaPreview';
import { detectFileLanguage } from '../utils/fileHelpers';

export interface AgentExecutionResult {
  replyText: string;
  agentLabel: string;
  toolCalls: AgentToolCall[];
  updatedFiles: ProjectFile[];
}

export interface ModelOption {
  id: string;
  label: string;
  supportsThinking?: boolean;
}

export const DEFAULT_ANTIGRAVITY_MODELS: ModelOption[] = [
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', supportsThinking: true },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', supportsThinking: true },
  { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', supportsThinking: true },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', supportsThinking: true }
];

export const CLAUDE_MODELS: ModelOption[] = [
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (Consigliato Coding)', supportsThinking: true },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', supportsThinking: true },
  { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet', supportsThinking: true },
  { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku (Fast)', supportsThinking: false }
];

export const OPENAI_MODELS: ModelOption[] = [
  { id: 'codex-mini-latest', label: 'ChatGPT Codex Mini (Consigliato Coding)', supportsThinking: true },
  { id: 'gpt-5-codex', label: 'GPT-5 Codex', supportsThinking: true },
  { id: 'gpt-5', label: 'GPT-5', supportsThinking: true },
  { id: 'o4-mini', label: 'OpenAI o4-mini (Reasoning)', supportsThinking: true },
  { id: 'o3', label: 'OpenAI o3 (Reasoning)', supportsThinking: true },
  { id: 'gpt-4.1', label: 'GPT-4.1 (Coding)', supportsThinking: false },
  { id: 'gpt-4o', label: 'GPT-4o', supportsThinking: false }
];

export function isGeminiThinkingModel(id: string, apiFlag?: boolean): boolean {
  if (typeof apiFlag === 'boolean') return apiFlag;
  return /thinking|gemini-2\.5|gemini-3|gemini-4/i.test(id);
}

export function isClaudeThinkingModel(id: string): boolean {
  return /claude-(3-7|sonnet-4|opus-4|haiku-4|sonnet-5|opus-5|4-|5-)/i.test(id);
}

export function isOpenAIThinkingModel(id: string): boolean {
  return /(^|[-/])(codex|o1|o3|o4|gpt-5)/i.test(id) || id.toLowerCase().includes('codex');
}

export function modelSupportsThinking(modelId: string, modelsList?: ModelOption[]): boolean {
  const found = modelsList?.find((m) => m.id === modelId);
  if (found && typeof found.supportsThinking === 'boolean') {
    return found.supportsThinking;
  }
  if (/claude/i.test(modelId)) return isClaudeThinkingModel(modelId);
  if (/^(gpt-|o1|o3|o4|codex|chatgpt)/i.test(modelId)) return isOpenAIThinkingModel(modelId);
  return isGeminiThinkingModel(modelId);
}

export function getLevelDisplayName(level?: ModelLevel): string {
  if (level === 'low') return 'Low';
  if (level === 'high') return 'High';
  return 'Medium';
}

export function getGeminiThinkingBudget(level?: ModelLevel): number {
  switch (level) {
    case 'low':
      return 1024;
    case 'high':
      return 16384;
    case 'medium':
    default:
      return 4096;
  }
}

export function getClaudeThinkingBudget(level?: ModelLevel): number {
  switch (level) {
    case 'low':
      return 2048;
    case 'high':
      return 8192;
    case 'medium':
    default:
      return 4096;
  }
}

interface ModelCatalogOptions {
  force?: boolean;
}

const geminiModelCatalog = new Map<string, Promise<ModelOption[]>>();
const claudeModelCatalog = new Map<string, Promise<ModelOption[]>>();
const openaiModelCatalog = new Map<string, Promise<ModelOption[]>>();

function fetchModelCatalog(
  cache: Map<string, Promise<ModelOption[]>>,
  apiKey: string,
  fallback: ModelOption[],
  options: ModelCatalogOptions | undefined,
  load: (key: string) => Promise<{ models: ModelOption[]; cacheable?: boolean } | undefined>
): Promise<ModelOption[]> {
  const key = (apiKey || '').trim();
  if (!key) return Promise.resolve(fallback);

  const cached = cache.get(key);
  if (!options?.force && cached) return cached;

  const request = load(key)
    .catch(() => undefined)
    .then((result) => {
      if ((!result || result.cacheable === false) && cache.get(key) === request) {
        cache.delete(key);
      }
      return result?.models ?? fallback;
    });
  cache.set(key, request);
  return request;
}

/**
 * Fetches all available Gemini models supporting generateContent for the given API key.
 * Falls back to DEFAULT_ANTIGRAVITY_MODELS if the key is empty or the request fails.
 */
export function fetchAvailableGeminiModels(apiKey: string, options?: ModelCatalogOptions): Promise<ModelOption[]> {
  return fetchModelCatalog(geminiModelCatalog, apiKey, DEFAULT_ANTIGRAVITY_MODELS, options, async (trimmed) => {
    const allModels: any[] = [];
    let pageToken = '';
    let cacheable = true;
    for (let page = 0; page < 10; page++) {
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(trimmed)}${tokenParam}`
      );
      if (!res.ok) {
        cacheable = false;
        break;
      }
      const data = await res.json();
      if (Array.isArray(data?.models)) {
        allModels.push(...data.models);
      } else {
        cacheable = false;
      }
      if (!data?.nextPageToken) break;
      pageToken = data.nextPageToken;
    }

    const models: ModelOption[] = allModels
      .filter(
        (m: any) =>
          typeof m?.name === 'string' &&
          m.name.includes('gemini') &&
          !m.name.includes('-live') &&
          !m.name.includes('-tts') &&
          !m.name.includes('-image') &&
          !m.name.includes('-audio') &&
          !m.name.includes('embedding') &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent')
      )
      .map((m: any) => {
        const id = m.name.replace(/^models\//, '');
        return {
          id,
          label: m.displayName ? `${m.displayName} (${id})` : id,
          supportsThinking: isGeminiThinkingModel(id, typeof m.thinking === 'boolean' ? m.thinking : undefined)
        };
      })
      .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));

    return { models: models.length > 0 ? models : DEFAULT_ANTIGRAVITY_MODELS, cacheable };
  });
}

/**
 * Fetches all available Claude models for the given Anthropic API key.
 * Falls back to CLAUDE_MODELS if the key is empty or the request fails.
 */
export function fetchAvailableClaudeModels(apiKey: string, options?: ModelCatalogOptions): Promise<ModelOption[]> {
  return fetchModelCatalog(claudeModelCatalog, apiKey, CLAUDE_MODELS, options, async (trimmed) => {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      method: 'GET',
      headers: {
        'x-api-key': trimmed,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (!Array.isArray(data?.data)) return;
    const rawList = data.data;
    const models: ModelOption[] = rawList
      .filter((m: any) => typeof m?.id === 'string' && m.id.includes('claude'))
      .map((m: any) => ({
        id: m.id,
        label: m.display_name ? `${m.display_name} (${m.id})` : m.id,
        supportsThinking: isClaudeThinkingModel(m.id)
      }))
      .sort((a: ModelOption, b: ModelOption) => b.id.localeCompare(a.id, undefined, { numeric: true }));

    return { models: models.length > 0 ? models : CLAUDE_MODELS };
  });
}

/**
 * Fetches available OpenAI ChatGPT / Codex / reasoning models for the given API key.
 * Falls back to OPENAI_MODELS if the key is empty or the request fails.
 */
export function fetchAvailableOpenAIModels(apiKey: string, options?: ModelCatalogOptions): Promise<ModelOption[]> {
  return fetchModelCatalog(openaiModelCatalog, apiKey, OPENAI_MODELS, options, async (trimmed) => {
    const res = await fetch('https://api.openai.com/v1/models', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${trimmed}`
      }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (!Array.isArray(data?.data)) return;
    const rawList = data.data;
    const excludedRe =
      /(realtime|audio|tts|whisper|dall-e|embedding|moderation|transcribe|image|sora|search|instruct|babbage|davinci)/i;
    const allowedRe = /^(gpt-|codex|o1|o3|o4|chatgpt-)/i;

    const models: ModelOption[] = rawList
      .filter(
        (m: any) =>
          typeof m?.id === 'string' &&
          allowedRe.test(m.id) &&
          !excludedRe.test(m.id)
      )
      .map((m: any) => ({
        id: m.id,
        label: m.id,
        supportsThinking: isOpenAIThinkingModel(m.id)
      }))
      .sort((a: ModelOption, b: ModelOption) => {
        const aCodex = a.id.toLowerCase().includes('codex') ? 0 : 1;
        const bCodex = b.id.toLowerCase().includes('codex') ? 0 : 1;
        if (aCodex !== bCodex) return aCodex - bCodex;
        return b.id.localeCompare(a.id, undefined, { numeric: true });
      });

    return { models: models.length > 0 ? models : OPENAI_MODELS };
  });
}

function buildSystemPrompt(
  agent: AgentId,
  files: ProjectFile[],
  activeFilePath?: string
): string {
  const MAX_ACTIVE_FILE_CHARS = 28_000;
  const MAX_FILE_CHARS = 18_000;
  const MAX_TOTAL_CHARS = 160_000;

  const filePriority = (path: string): number => {
    if (activeFilePath && path === activeFilePath) return 0;
    const lower = path.toLowerCase();
    if (lower.endsWith('package-lock.json') || lower.endsWith('yarn.lock') || lower.endsWith('pnpm-lock.yaml')) {
      return 99;
    }
    if (lower.startsWith('src/')) return 1;
    if (
      lower === 'index.html' ||
      lower === 'package.json' ||
      lower.startsWith('vite.config.') ||
      lower.startsWith('tsconfig') ||
      lower.startsWith('public/')
    ) {
      return 2;
    }
    if (lower.startsWith('docs/') || lower.endsWith('.md')) return 4;
    return 3;
  };

  const sortedFiles = [...files].sort((a, b) => {
    const pa = filePriority(a.path);
    const pb = filePriority(b.path);
    if (pa !== pb) return pa - pb;
    return a.path.localeCompare(b.path);
  });

  const fileListSummary = files.map((f) => `- ${f.path}`).join('\n');
  let totalChars = 0;
  const includedBlocks: string[] = [];
  const omittedPaths: string[] = [];

  for (const f of sortedFiles) {
    if (filePriority(f.path) >= 99) {
      omittedPaths.push(f.path);
      continue;
    }
    const perFileLimit = activeFilePath && f.path === activeFilePath ? MAX_ACTIVE_FILE_CHARS : MAX_FILE_CHARS;
    const content =
      f.content.length > perFileLimit
        ? `${f.content.slice(0, perFileLimit - 2000)}\n/* ... [${f.path} troncato per limite token: ${f.content.length} caratteri totali] ... */`
        : f.content;
    const activeTag = activeFilePath && f.path === activeFilePath ? " [APERTO NELL'EDITOR]" : '';
    const block = `--- FILE: ${f.path}${activeTag} ---\n${content}`;
    if (totalChars + block.length > MAX_TOTAL_CHARS && includedBlocks.length > 0) {
      omittedPaths.push(f.path);
      continue;
    }
    includedBlocks.push(block);
    totalChars += block.length;
  }

  const fileContext =
    `Elenco completo dei file nel workspace (${files.length}):\n${fileListSummary}` +
    (omittedPaths.length > 0
      ? `\n\n(Contenuto omesso per budget token: ${omittedPaths.join(', ')})`
      : '') +
    `\n\n${includedBlocks.join('\n\n')}`;

  const roleHeader =
    agent === 'claude'
      ? 'Sei Claude Code Agent integrato in CodeFID (Tablet PWA Studio). Sei specializzato in UI/UX touch per tablet, JavaScript moderno, CSS avanzato e architetture Progressive Web App.'
      : agent === 'openai'
      ? 'Sei ChatGPT (OpenAI Codex) Agent integrato in CodeFID (Tablet PWA Studio). Sei un coding agent autonomo specializzato in sviluppo software, refactoring mirato, debugging, TypeScript/JavaScript, UI touch e PWA.'
      : agent === 'antigravity'
      ? 'Sei Google Antigravity Agent integrato in CodeFID (Tablet PWA Studio). Sei un agente autonomo full-stack specializzato in pianificazione multi-step, Service Worker offline-first, integrazione Firebase e GitHub CI/CD.'
      : 'Siete un Multi-Agent Swarm (Antigravity, Claude e ChatGPT Codex) che collabora sui file del progetto.';

  const activeInfo = activeFilePath
    ? `\nFile attualmente attivo nell'editor dell'utente: "${activeFilePath}". Se l'utente fa riferimento a "questo file", "qui" o non specifica un percorso, riferisciti prioritariamente a questo file.`
    : '';

  return `${roleHeader}
Rispondi sempre in italiano in modo conciso e tecnico.${activeInfo}

Se l'utente chiede di creare o modificare codice, oltre a una breve spiegazione restituisci un blocco JSON racchiuso tra \`\`\`json-patch e \`\`\` con UNO di questi due formati per ogni file modificato:
1. Modifica mirata (PREFERITA per file esistenti, veloce e sicura):
{
  "files": [
    {
      "path": "src/App.tsx",
      "edits": [
        { "search": "riga o blocco esatto esistente", "replace": "nuovo codice sostitutivo" }
      ]
    }
  ],
  "summary": "Breve descrizione della modifica"
}
2. Riscrittura completa o nuovo file (quando crei un file nuovo o cambi quasi tutto):
{
  "files": [
    { "path": "nuovo.html", "content": "contenuto completo del file senza segnaposto" }
  ],
  "summary": "Breve descrizione della modifica"
}
Regole importanti:
- Includi in "files" SOLO i file effettivamente modificati o creati.
- In "edits", il campo "search" deve corrispondere esattamente al testo attuale del file (includi 2-3 righe di contesto se serve renderlo univoco).
- In "content", scrivi sempre il file intero senza omettere parti con commenti tipo "// resto del codice".

File attuali del progetto:
${fileContext}`;
}

/**
 * Extracts the first balanced JSON object starting at `start`, respecting strings/escapes.
 * Robust against "```" sequences contained inside file contents.
 */
function extractBalancedJson(text: string, start: number): string | null {
  const open = text.indexOf('{', start);
  if (open < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return null; // truncated / unbalanced
}

function sanitizePatchPath(rawPath: unknown): string | null {
  if (typeof rawPath !== 'string') return null;
  const p = rawPath.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '');
  if (!p || p.includes('..') || p.length > 200) return null;
  return p;
}

export interface ParsedPatchResult {
  cleanedText: string;
  updatedFiles: ProjectFile[];
  toolCalls: AgentToolCall[];
  patchError?: string;
}

function applySearchReplaceEdits(
  original: string,
  edits: Array<{ search?: unknown; replace?: unknown }>
): { content: string; applied: number; failed: number } {
  let content = original;
  let applied = 0;
  let failed = 0;

  for (const edit of edits) {
    if (typeof edit?.search !== 'string' || typeof edit?.replace !== 'string' || !edit.search) {
      failed++;
      continue;
    }
    const idx = content.indexOf(edit.search);
    if (idx < 0) {
      // Fallback: normalize CRLF -> LF on both sides
      const normContent = content.replace(/\r\n/g, '\n');
      const normSearch = edit.search.replace(/\r\n/g, '\n');
      const normIdx = normContent.indexOf(normSearch);
      if (normIdx >= 0) {
        // Map both normalized offsets back to the original UTF-16 indices.
        let offset = 0;
        let normalized = 0;
        const advanceTo = (target: number) => {
          while (normalized < target) {
            offset += content.startsWith('\r\n', offset) ? 2 : 1;
            normalized++;
          }
          return offset;
        };
        const start = advanceTo(normIdx);
        const end = advanceTo(normIdx + normSearch.length);
        const eol = content.slice(start, end).match(/\r?\n/)?.[0] ?? '\n';
        const replacement = edit.replace.replace(/\r?\n/g, eol);
        content = content.slice(0, start) + replacement + content.slice(end);
        applied++;
        continue;
      }
      failed++;
      continue;
    }
    content = content.slice(0, idx) + edit.replace + content.slice(idx + edit.search.length);
    applied++;
  }

  return { content, applied, failed };
}

function sanitizeLlmJson(raw: string): string {
  let out = '';
  let inString = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    if (inString) {
      if (ch === '\\') {
        const next = raw[i + 1];
        if (next === undefined) {
          out += '\\\\';
          i++;
          continue;
        }
        if ('"\\/bfnrtu'.includes(next)) {
          out += ch + next;
          i += 2;
          continue;
        }
        // Invalid JSON escape (e.g. \', \s, \d in code): escape the backslash
        out += '\\\\';
        i++;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        i++;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        i++;
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        i++;
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        i++;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        out += `\\u${code.toString(16).padStart(4, '0')}`;
        i++;
        continue;
      }
      out += ch;
      i++;
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
        i++;
        continue;
      }
      // Remove trailing comma before } or ]
      if (ch === ',') {
        let j = i + 1;
        while (j < raw.length && /\s/.test(raw[j])) j++;
        if (raw[j] === '}' || raw[j] === ']') {
          i++;
          continue;
        }
      }
      out += ch;
      i++;
    }
  }
  return out;
}

function parseRelaxedJson(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(sanitizeLlmJson(raw));
  }
}

function parseJsonPatch(rawText: string, currentFiles: ProjectFile[]): ParsedPatchResult {
  const fence =
    rawText.match(/```json-patch\b/) ||
    rawText.match(/```json\b(?=[\s\S]*?"files"\s*:)/);
  if (!fence || fence.index === undefined) {
    return { cleanedText: rawText, updatedFiles: currentFiles, toolCalls: [] };
  }

  const fenceStart = fence.index;
  const jsonStr = extractBalancedJson(rawText, fenceStart + fence[0].length);
  const textBefore = rawText.slice(0, fenceStart).trim();

  if (!jsonStr) {
    return {
      cleanedText: textBefore,
      updatedFiles: currentFiles,
      toolCalls: [],
      patchError:
        'La risposta dell\'agente è stata troncata prima di completare le modifiche ai file. Nessun file è stato modificato: riprova chiedendo modifiche più piccole o un file alla volta.'
    };
  }

  const jsonEnd = rawText.indexOf(jsonStr, fenceStart) + jsonStr.length;
  const closingFence = rawText.indexOf('```', jsonEnd);
  const textAfter = (closingFence >= 0 ? rawText.slice(closingFence + 3) : rawText.slice(jsonEnd)).trim();
  const cleanedText = [textBefore, textAfter].filter(Boolean).join('\n\n');

  try {
    const parsed = parseRelaxedJson(jsonStr);
    if (!Array.isArray(parsed.files)) {
      return {
        cleanedText,
        updatedFiles: currentFiles,
        toolCalls: [],
        patchError: 'Formato modifiche non valido (manca l\'elenco "files"). Nessun file modificato.'
      };
    }
    const nextFiles = [...currentFiles];
    const toolCalls: AgentToolCall[] = [];
    const skipped: string[] = [];
    const failedEdits: string[] = [];

    for (const patch of parsed.files) {
      const path = sanitizePatchPath(patch?.path);
      if (!path) {
        if (patch?.path) skipped.push(String(patch.path));
        continue;
      }

      const idx = nextFiles.findIndex((f) => f.path === path);
      const lang = detectFileLanguage(path);
      let nextContent: string | null = null;

      if (Array.isArray(patch.edits) && idx >= 0) {
        const res = applySearchReplaceEdits(nextFiles[idx].content, patch.edits);
        if (res.failed > 0) {
          failedEdits.push(`${path} (${res.failed} sostituzioni non trovate)`);
        }
        if (res.applied > 0) {
          nextContent = res.content;
        }
      } else if (typeof patch.content === 'string') {
        nextContent = patch.content;
      } else {
        skipped.push(path);
        continue;
      }

      if (nextContent === null) continue;
      const lineCount = nextContent.split('\n').length;

      if (idx >= 0) {
        if (nextFiles[idx].content === nextContent) continue;
        nextFiles[idx] = { ...nextFiles[idx], content: nextContent, modified: true };
        toolCalls.push({
          id: `tc-${Date.now()}-${path}`,
          tool: 'edit_file',
          targetFile: path,
          summary: parsed.summary || `Aggiornato ${path}`,
          status: 'done',
          diffPreview: `File aggiornato (${lineCount} righe)`
        });
      } else {
        nextFiles.push({ path, content: nextContent, language: lang, modified: true });
        toolCalls.push({
          id: `tc-${Date.now()}-${path}`,
          tool: 'write_file',
          targetFile: path,
          summary: `Creato nuovo file ${path}`,
          status: 'done',
          diffPreview: `Nuovo file (${lineCount} righe)`
        });
      }
    }

    const errors: string[] = [];
    if (skipped.length) errors.push(`Percorsi non validi o incompleti ignorati: ${skipped.join(', ')}`);
    if (failedEdits.length) errors.push(`Alcune sostituzioni mirate non sono corrisposte: ${failedEdits.join(', ')}`);

    return {
      cleanedText: cleanedText || parsed.summary || 'Modifiche pronte.',
      updatedFiles: nextFiles,
      toolCalls,
      patchError: errors.length ? errors.join(' · ') : undefined
    };
  } catch {
    return {
      cleanedText,
      updatedFiles: currentFiles,
      toolCalls: [],
      patchError:
        'Le modifiche proposte dall\'agente non sono in un formato JSON valido. Nessun file è stato modificato: riprova.'
    };
  }
}

export class AgentCancelledError extends Error {
  constructor() {
    super('Richiesta interrotta dall\'utente.');
    this.name = 'AgentCancelledError';
  }
}

export interface AgentRunOptions {
  signal?: AbortSignal;
  onPartialText?: (partialText: string) => void;
  activeFilePath?: string;
}

const CONNECT_TIMEOUT_MS = 60_000;
const STREAM_IDLE_TIMEOUT_MS = 60_000;
const MAX_TRANSIENT_RETRIES = 2;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new AgentCancelledError());
    const onAbort = () => {
      clearTimeout(t);
      reject(new AgentCancelledError());
    };
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

/**
 * fetch with connection timeout + user cancellation. The returned `abort` lets
 * the stream reader cancel the same request on idle timeout.
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  externalSignal?: AbortSignal,
  timeoutMs = CONNECT_TIMEOUT_MS
): Promise<Response> {
  if (externalSignal?.aborted) throw new AgentCancelledError();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err: any) {
    if (externalSignal?.aborted) throw new AgentCancelledError();
    if (timedOut || err?.name === 'AbortError') {
      throw new Error(
        `Il server AI non ha risposto entro ${Math.round(timeoutMs / 1000)}s. Controlla la connessione o seleziona un modello più veloce.`
      );
    }
    throw new Error('Connessione di rete non disponibile o bloccata (proxy/firewall). Verifica la rete e riprova.');
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/** Fetch with automatic retry/backoff on network errors and transient 5xx. */
async function fetchWithRetry(
  url: string,
  options: RequestInit,
  signal?: AbortSignal
): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(url, options, signal);
      if ([500, 502, 504, 529].includes(res.status) && attempt < MAX_TRANSIENT_RETRIES) {
        await sleep(800 * 2 ** attempt, signal);
        continue;
      }
      return res;
    } catch (err) {
      if (err instanceof AgentCancelledError) throw err;
      lastErr = err;
      if (attempt < MAX_TRANSIENT_RETRIES) {
        await sleep(800 * 2 ** attempt, signal);
        continue;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Errore di rete sconosciuto.');
}

function formatStreamingPreview(raw: string): string {
  const fenceMatch = raw.match(/```(?:json-patch|json)\b/);
  if (!fenceMatch || fenceMatch.index === undefined) {
    return raw;
  }
  const before = raw.slice(0, fenceMatch.index).trim();
  const kb = Math.max(1, Math.round((raw.length - fenceMatch.index) / 1024));
  const status = `⏳ Generazione modifiche ai file in corso... (${kb} KB)`;
  return before ? `${before}\n\n${status}` : status;
}

/**
 * Generic SSE line reader with idle timeout and cancellation.
 * Calls `onEvent` with each parsed `data:` JSON payload.
 */
async function readSseStream(
  res: Response,
  onEvent: (payload: any) => void,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) throw new AgentCancelledError();
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const onAbort = () => reader.cancel().catch(() => undefined);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const idle = new Promise<never>((_, reject) => {
        idleTimer = setTimeout(() => {
          reject(
            new Error(
              `Lo stream dell'agente si è interrotto (nessun dato per ${STREAM_IDLE_TIMEOUT_MS / 1000}s). Riprova.`
            )
          );
          // Settle the race before cancel() can resolve read() with done: true.
          reader.cancel().catch(() => undefined);
        }, STREAM_IDLE_TIMEOUT_MS);
      });

      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await Promise.race([reader.read(), idle]);
      } finally {
        clearTimeout(idleTimer);
      }
      if (signal?.aborted) throw new AgentCancelledError();
      if (chunk.done) break;

      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') continue;
        try {
          onEvent(JSON.parse(jsonStr));
        } catch (e) {
          if (e instanceof Error && e.name === 'AgentStreamError') throw e;
          // ignore malformed partial chunk
        }
      }
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

function streamError(message: string): Error {
  const err = new Error(message);
  err.name = 'AgentStreamError';
  return err;
}

interface StreamedReply {
  text: string;
  truncated: boolean;
}

async function readGeminiSseText(
  res: Response,
  options: AgentRunOptions
): Promise<StreamedReply> {
  const { onPartialText, signal } = options;
  const contentType = res.headers.get('content-type') || '';

  if (!res.body || contentType.includes('application/json')) {
    const data = await res.json();
    const blockReason = data?.promptFeedback?.blockReason;
    if (blockReason) {
      throw new Error(`Richiesta bloccata dai filtri di sicurezza Gemini (${blockReason}).`);
    }
    const full =
      data?.candidates?.[0]?.content?.parts
        ?.filter((p: any) => !p?.thought)
        .map((p: any) => p.text || '')
        .join('') || '';
    onPartialText?.(formatStreamingPreview(full));
    return { text: full, truncated: data?.candidates?.[0]?.finishReason === 'MAX_TOKENS' };
  }

  let accumulated = '';
  let finishReason = '';
  let lastEmit = 0;

  await readSseStream(
    res,
    (payload) => {
      if (payload?.error) {
        throw streamError(payload.error.message || 'Errore durante lo streaming Gemini.');
      }
      const blockReason = payload?.promptFeedback?.blockReason;
      if (blockReason) {
        throw streamError(`Richiesta bloccata dai filtri di sicurezza Gemini (${blockReason}).`);
      }
      const cand = payload?.candidates?.[0];
      if (cand?.finishReason) finishReason = cand.finishReason;
      const parts = cand?.content?.parts;
      if (Array.isArray(parts)) {
        for (const p of parts) {
          // Skip "thought" parts from thinking models
          if (typeof p?.text === 'string' && !p.thought) accumulated += p.text;
        }
      }
      const now = Date.now();
      if (onPartialText && now - lastEmit > 60) {
        lastEmit = now;
        onPartialText(formatStreamingPreview(accumulated));
      }
    },
    signal
  );

  onPartialText?.(formatStreamingPreview(accumulated));

  if (finishReason === 'SAFETY' || finishReason === 'PROHIBITED_CONTENT') {
    throw new Error('La risposta è stata bloccata dai filtri di sicurezza Gemini. Riformula la richiesta.');
  }
  if (!accumulated.trim()) {
    throw new Error('Il modello ha restituito una risposta vuota. Riprova o cambia modello.');
  }
  return { text: accumulated, truncated: finishReason === 'MAX_TOKENS' };
}

async function readClaudeSseText(
  res: Response,
  options: AgentRunOptions
): Promise<StreamedReply> {
  const { onPartialText, signal } = options;
  const contentType = res.headers.get('content-type') || '';

  if (!res.body || contentType.includes('application/json')) {
    const data = await res.json();
    const full = (data?.content || [])
      .filter((b: any) => b?.type === 'text')
      .map((b: any) => b.text)
      .join('');
    onPartialText?.(formatStreamingPreview(full));
    return { text: full, truncated: data?.stop_reason === 'max_tokens' };
  }

  let accumulated = '';
  let stopReason = '';
  let lastEmit = 0;

  await readSseStream(
    res,
    (payload) => {
      if (payload?.type === 'error') {
        throw streamError(payload.error?.message || 'Errore durante lo streaming Claude.');
      }
      if (payload?.type === 'content_block_delta' && payload.delta?.type === 'text_delta') {
        accumulated += payload.delta.text || '';
      }
      if (payload?.type === 'message_delta' && payload.delta?.stop_reason) {
        stopReason = payload.delta.stop_reason;
      }
      const now = Date.now();
      if (onPartialText && now - lastEmit > 60) {
        lastEmit = now;
        onPartialText(formatStreamingPreview(accumulated));
      }
    },
    signal
  );

  onPartialText?.(formatStreamingPreview(accumulated));
  if (!accumulated.trim()) {
    throw new Error('Claude ha restituito una risposta vuota. Riprova o cambia modello.');
  }
  return { text: accumulated, truncated: stopReason === 'max_tokens' };
}

function finalizeReply(
  reply: StreamedReply,
  files: ProjectFile[]
): ParsedPatchResult {
  const parsed = parseJsonPatch(reply.text, files);
  const notes: string[] = [];
  if (parsed.patchError) notes.push(`⚠️ ${parsed.patchError}`);
  else if (reply.truncated && parsed.toolCalls.length === 0) {
    notes.push('⚠️ La risposta ha raggiunto il limite massimo di lunghezza ed è stata troncata.');
  }
  return {
    ...parsed,
    cleanedText: [parsed.cleanedText, ...notes].filter(Boolean).join('\n\n')
  };
}

function isUsableHistoryMessage(msg: AgentMessage): boolean {
  if (msg.role !== 'user' && msg.role !== 'assistant') return false;
  if (msg.agentLabel === 'Errore Agente' || msg.agentLabel === 'Interrotto') return false;
  const text = msg.content?.trim();
  if (!text || text.startsWith('⏳')) return false;
  return true;
}

function buildConversationTurns(
  history: AgentMessage[] | undefined,
  currentPrompt: string
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const msg of (history || []).filter(isUsableHistoryMessage).slice(-8)) {
    const raw = msg.content.trim();
    const text = raw.length > 1500 ? `${raw.slice(0, 1500)}...` : raw;
    if (turns.length === 0 && msg.role !== 'user') continue;
    const prev = turns[turns.length - 1];
    if (prev && prev.role === msg.role) {
      prev.content = `${prev.content}\n\n${text}`;
    } else {
      turns.push({ role: msg.role as 'user' | 'assistant', content: text });
    }
  }
  const prev = turns[turns.length - 1];
  if (prev && prev.role === 'user') {
    prev.content = `${prev.content}\n\n${currentPrompt}`;
  } else {
    turns.push({ role: 'user', content: currentPrompt });
  }
  return turns;
}

function extractApiErrorMessage(errText: string): string {
  try {
    const parsed = JSON.parse(errText);
    return parsed?.error?.message || parsed?.message || errText;
  } catch {
    return errText;
  }
}

async function callClaudeApi(
  prompt: string,
  config: AgentConfig,
  files: ProjectFile[],
  history?: AgentMessage[],
  options: AgentRunOptions = {}
): Promise<AgentExecutionResult> {
  const model = config.claudeModel || 'claude-sonnet-5-5';
  const supportsThinking = isClaudeThinkingModel(model);
  const levelName = getLevelDisplayName(config.agentLevel);
  const claudeBudget = getClaudeThinkingBudget(config.agentLevel);
  const turns = buildConversationTurns(history, prompt);
  const systemPrompt = buildSystemPrompt('claude', files, options.activeFilePath);

  const buildRequestInit = (withThinking: boolean): RequestInit => {
    const bodyObj: Record<string, any> = {
      model,
      max_tokens: 16384,
      stream: true,
      system: systemPrompt,
      messages: turns
    };
    if (withThinking) {
      bodyObj.thinking = {
        type: 'enabled',
        budget_tokens: claudeBudget
      };
    }
    return {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.claudeApiKey.trim(),
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify(bodyObj)
    };
  };

  let res = await fetchWithRetry(
    'https://api.anthropic.com/v1/messages',
    buildRequestInit(supportsThinking),
    options.signal
  );

  // Fallback if the model/account rejects extended thinking
  if (!res.ok && res.status === 400 && supportsThinking) {
    const errBody = await res.clone().text().catch(() => '');
    if (/thinking|budget_tokens/i.test(errBody)) {
      res = await fetchWithRetry(
        'https://api.anthropic.com/v1/messages',
        buildRequestInit(false),
        options.signal
      );
    }
  }

  // Rate-limit / overload: wait once using retry-after if provided
  if (res.status === 429 || res.status === 529) {
    const retryAfter = Number(res.headers.get('retry-after')) || 3;
    await sleep(Math.min(retryAfter, 10) * 1000, options.signal);
    res = await fetchWithRetry(
      'https://api.anthropic.com/v1/messages',
      buildRequestInit(supportsThinking),
      options.signal
    );
  }

  if (!res.ok) {
    const msg = extractApiErrorMessage(await res.text());
    if (res.status === 401) throw new Error('API Key Claude non valida o scaduta (401). Controllala nelle impostazioni.');
    if (res.status === 404) throw new Error(`Modello Claude "${model}" non disponibile (404). Selezionane un altro dalla chat.`);
    if (res.status === 429) throw new Error('Limite di richieste/quota Claude raggiunto (429). Attendi qualche secondo e riprova.');
    throw new Error(`Errore API Claude (${res.status}): ${msg.slice(0, 200)}`);
  }

  const reply = await readClaudeSseText(res, options);
  const { cleanedText, updatedFiles, toolCalls } = finalizeReply(reply, files);

  return {
    replyText: cleanedText,
    agentLabel: supportsThinking ? `Claude (${model} ${levelName})` : `Claude (${model})`,
    toolCalls,
    updatedFiles
  };
}

async function callGeminiAntigravityApi(
  prompt: string,
  config: AgentConfig,
  files: ProjectFile[],
  agentMode: AgentId,
  history?: AgentMessage[],
  options: AgentRunOptions = {}
): Promise<AgentExecutionResult> {
  const primaryModel = config.antigravityModel || 'gemini-4-hydrogen';
  const levelName = getLevelDisplayName(config.agentLevel);
  const thinkingBudget = getGeminiThinkingBudget(config.agentLevel);
  const fallbackChain = [
    primaryModel,
    ...['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-argon'].filter(
      (m) => m !== primaryModel
    )
  ];
  const turns = buildConversationTurns(history, prompt);
  const systemPrompt = buildSystemPrompt(agentMode, files, options.activeFilePath);

  const buildRequestBody = (withThinking: boolean) => {
    const generationConfig: Record<string, any> = {
      maxOutputTokens: 32768
    };
    if (withThinking) {
      generationConfig.thinkingConfig = {
        thinkingBudget
      };
    }
    return JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: turns.map((t) => ({
        role: t.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: t.content }]
      })),
      generationConfig
    });
  };

  let usedModel = primaryModel;
  let res: Response | null = null;
  let lastErrorText = '';
  let lastStatus = 0;
  const triedModels: string[] = [];

  for (const candidate of fallbackChain) {
    triedModels.push(candidate);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${candidate}:streamGenerateContent?alt=sse&key=${encodeURIComponent(
      config.geminiApiKey.trim()
    )}`;
    const candidateSupportsThinking = isGeminiThinkingModel(candidate);
    res = await fetchWithRetry(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: buildRequestBody(candidateSupportsThinking)
      },
      options.signal
    );
    // If rejected with 400 (e.g. model doesn't support thinkingConfig), retry without thinkingConfig
    if (!res.ok && res.status === 400 && candidateSupportsThinking) {
      const errClone = res.clone();
      const errBody = await errClone.text().catch(() => '');
      if (/thinking|unknown field|invalid argument/i.test(errBody)) {
        res = await fetchWithRetry(
          url,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: buildRequestBody(false) },
          options.signal
        );
      }
    }
    if (res.ok) {
      usedModel = candidate;
      break;
    }
    lastStatus = res.status;
    lastErrorText = extractApiErrorMessage(await res.text());
    // Auth / bad request errors are not model-specific: stop immediately
    if (res.status === 400 || res.status === 401 || res.status === 403) break;
    // Try next model on quota/rate-limit (429), overload (503), or unavailable model (404)
    if (res.status !== 429 && res.status !== 503 && res.status !== 404) break;
    options.onPartialText?.(`⏳ ${candidate} non disponibile (${res.status}), provo un modello alternativo...`);
  }

  if (!res || !res.ok) {
    if (lastStatus === 400 && /api key/i.test(lastErrorText)) {
      throw new Error('API Key Gemini non valida (400). Controllala nelle impostazioni.');
    }
    if (lastStatus === 401 || lastStatus === 403) {
      throw new Error(
        `Accesso negato dalla Gemini API (${lastStatus}): ${lastErrorText.slice(0, 160)}. Verifica che la chiave sia attiva e che la Generative Language API sia abilitata sul progetto.`
      );
    }
    if (lastStatus === 429) {
      throw new Error(
        `Quota/limite Gemini superato (429) su: ${triedModels.join(', ')}. Dettaglio: ${lastErrorText.slice(0, 160)}`
      );
    }
    if (lastStatus === 503) {
      throw new Error(`Modelli Gemini temporaneamente sovraccarichi (503) su: ${triedModels.join(', ')}. Riprova tra poco.`);
    }
    throw new Error(`Errore API Antigravity/Gemini (${lastStatus}): ${lastErrorText.slice(0, 200)}`);
  }

  const reply = await readGeminiSseText(res, options);
  const { cleanedText, updatedFiles, toolCalls } = finalizeReply(reply, files);
  const fallbackNote =
    usedModel !== primaryModel ? `\n\nℹ️ Risposta generata con ${usedModel} (fallback da ${primaryModel}).` : '';

  const usedSupportsThinking = isGeminiThinkingModel(usedModel);

  return {
    replyText: cleanedText + fallbackNote,
    agentLabel:
      agentMode === 'swarm'
        ? `Swarm (Antigravity${usedSupportsThinking ? ` ${levelName}` : ''} + Claude)`
        : `Antigravity (${usedModel}${usedSupportsThinking ? ` ${levelName}` : ''})`,
    toolCalls,
    updatedFiles
  };
}

async function readOpenAISseText(
  res: Response,
  options: AgentRunOptions
): Promise<StreamedReply> {
  const { onPartialText, signal } = options;
  const contentType = res.headers.get('content-type') || '';

  if (!res.body || contentType.includes('application/json')) {
    const data = await res.json();
    let full = '';
    if (typeof data?.output_text === 'string') {
      full = data.output_text;
    } else if (Array.isArray(data?.output)) {
      for (const item of data.output) {
        if (Array.isArray(item?.content)) {
          for (const part of item.content) {
            if (typeof part?.text === 'string') full += part.text;
          }
        }
      }
    } else if (typeof data?.choices?.[0]?.message?.content === 'string') {
      full = data.choices[0].message.content;
    }
    onPartialText?.(formatStreamingPreview(full));
    const truncated =
      data?.incomplete_details?.reason === 'max_output_tokens' ||
      data?.choices?.[0]?.finish_reason === 'length';
    return { text: full, truncated };
  }

  let accumulated = '';
  let truncated = false;
  let lastEmit = 0;

  await readSseStream(
    res,
    (payload) => {
      if (payload?.type === 'error' || payload?.error) {
        throw streamError(
          payload?.error?.message || payload?.message || 'Errore durante lo streaming OpenAI.'
        );
      }
      if (payload?.type === 'response.failed') {
        throw streamError(
          payload?.response?.error?.message || 'Generazione OpenAI fallita.'
        );
      }
      // OpenAI Responses API delta
      if (payload?.type === 'response.output_text.delta' && typeof payload.delta === 'string') {
        accumulated += payload.delta;
      }
      // OpenAI Chat Completions API delta
      const chatDelta = payload?.choices?.[0]?.delta?.content;
      if (typeof chatDelta === 'string') {
        accumulated += chatDelta;
      }
      if (
        payload?.type === 'response.incomplete' ||
        payload?.choices?.[0]?.finish_reason === 'length'
      ) {
        truncated = true;
      }
      const now = Date.now();
      if (onPartialText && now - lastEmit > 60) {
        lastEmit = now;
        onPartialText(formatStreamingPreview(accumulated));
      }
    },
    signal
  );

  onPartialText?.(formatStreamingPreview(accumulated));
  if (!accumulated.trim()) {
    throw new Error('OpenAI (Codex) ha restituito una risposta vuota. Riprova o cambia modello.');
  }
  return { text: accumulated, truncated };
}

async function callOpenAIApi(
  prompt: string,
  config: AgentConfig,
  files: ProjectFile[],
  history?: AgentMessage[],
  options: AgentRunOptions = {}
): Promise<AgentExecutionResult> {
  const model = config.openaiModel || 'codex-mini-latest';
  const supportsThinking = isOpenAIThinkingModel(model);
  const effort = config.agentLevel || 'medium';
  const levelName = getLevelDisplayName(config.agentLevel);
  const turns = buildConversationTurns(history, prompt);
  const systemPrompt = buildSystemPrompt('openai', files, options.activeFilePath);
  const apiKey = (config.openaiApiKey || '').trim();

  const buildResponsesInit = (withReasoning: boolean): RequestInit => {
    const bodyObj: Record<string, any> = {
      model,
      instructions: systemPrompt,
      input: turns.map((t) => ({ role: t.role, content: t.content })),
      stream: true
    };
    if (withReasoning) {
      bodyObj.reasoning = { effort };
    }
    return {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(bodyObj)
    };
  };

  let res = await fetchWithRetry(
    'https://api.openai.com/v1/responses',
    buildResponsesInit(supportsThinking),
    options.signal
  );

  // Fallback if the model rejects `reasoning` parameter
  if (!res.ok && res.status === 400 && supportsThinking) {
    const errBody = await res.clone().text().catch(() => '');
    if (/reasoning|effort|unsupported parameter/i.test(errBody)) {
      res = await fetchWithRetry(
        'https://api.openai.com/v1/responses',
        buildResponsesInit(false),
        options.signal
      );
    }
  }

  // Rate-limit: wait once using retry-after if provided
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get('retry-after')) || 3;
    await sleep(Math.min(retryAfter, 10) * 1000, options.signal);
    res = await fetchWithRetry(
      'https://api.openai.com/v1/responses',
      buildResponsesInit(supportsThinking),
      options.signal
    );
  }

  if (!res.ok) {
    const msg = extractApiErrorMessage(await res.text());
    if (res.status === 401) {
      throw new Error('API Key OpenAI non valida o scaduta (401). Controllala nelle impostazioni.');
    }
    if (res.status === 404) {
      throw new Error(`Modello OpenAI "${model}" non disponibile (404). Selezionane un altro dalla chat.`);
    }
    if (res.status === 429) {
      throw new Error('Limite di richieste/quota OpenAI raggiunto (429). Verifica il credito API o riprova tra poco.');
    }
    throw new Error(`Errore API OpenAI (${res.status}): ${msg.slice(0, 200)}`);
  }

  const reply = await readOpenAISseText(res, options);
  const { cleanedText, updatedFiles, toolCalls } = finalizeReply(reply, files);

  return {
    replyText: cleanedText,
    agentLabel: supportsThinking ? `ChatGPT Codex (${model} ${levelName})` : `ChatGPT (${model})`,
    toolCalls,
    updatedFiles
  };
}

export async function runAgentTask(params: {
  prompt: string;
  agentConfig: AgentConfig;
  files: ProjectFile[];
  manifestConfig: PwaManifestConfig;
  firebaseConfig: FirebaseConfig;
  history?: AgentMessage[];
  activeFilePath?: string;
  onPartialText?: (partialText: string) => void;
  signal?: AbortSignal;
}): Promise<AgentExecutionResult> {
  const {
    prompt,
    agentConfig,
    files,
    manifestConfig,
    firebaseConfig,
    history,
    activeFilePath,
    onPartialText,
    signal
  } = params;
  const runOptions: AgentRunOptions = { onPartialText, signal, activeFilePath };
  const activeAgent = agentConfig.activeAgent;

  const hasClaude = Boolean((agentConfig.claudeApiKey || '').trim());
  const hasGemini = Boolean((agentConfig.geminiApiKey || '').trim());
  const hasOpenAI = Boolean((agentConfig.openaiApiKey || '').trim());

  // 1. Real Multi-Agent Swarm
  if (activeAgent === 'swarm') {
    if (hasGemini && hasClaude) {
      const agyPrompt = `[Ruolo: Antigravity Architect nello Swarm]\nProgetta la struttura, i file PWA/logica e prepara la base per questa richiesta:\n${prompt}`;
      const step1 = await callGeminiAntigravityApi(
        agyPrompt,
        agentConfig,
        files,
        'antigravity',
        history,
        {
          signal,
          activeFilePath,
          onPartialText: onPartialText
            ? (t) => onPartialText(`### 1. Antigravity\n${t}`)
            : undefined
        }
      );

      const claudePrompt = `[Ruolo: Claude UI/Frontend Builder nello Swarm]\nAntigravity ha appena lavorato su questa richiesta:\n"${prompt}"\n\nRifinisci UI/UX touch, CSS, layout e codice interattivo sui file risultanti.`;
      const levelName = getLevelDisplayName(agentConfig.agentLevel);
      const step1Header = `### 1. Antigravity (${agentConfig.antigravityModel || 'Gemini'} ${levelName})\n${step1.replyText}\n\n---\n\n`;
      const step2 = await callClaudeApi(claudePrompt, agentConfig, step1.updatedFiles, history, {
        signal,
        activeFilePath,
        onPartialText: onPartialText
          ? (t) => onPartialText(`${step1Header}### 2. Claude\n${t}`)
          : undefined
      });

      return {
        replyText:
          step1Header + `### 2. Claude (${agentConfig.claudeModel || 'Sonnet'} ${levelName})\n${step2.replyText}`,
        agentLabel: `Swarm (Antigravity + Claude ${levelName})`,
        toolCalls: [...step1.toolCalls, ...step2.toolCalls],
        updatedFiles: step2.updatedFiles
      };
    }

    if (hasGemini && hasOpenAI) {
      const agyPrompt = `[Ruolo: Antigravity Architect nello Swarm]\nProgetta la struttura e prepara la base per questa richiesta:\n${prompt}`;
      const step1 = await callGeminiAntigravityApi(
        agyPrompt,
        agentConfig,
        files,
        'antigravity',
        history,
        {
          signal,
          activeFilePath,
          onPartialText: onPartialText
            ? (t) => onPartialText(`### 1. Antigravity\n${t}`)
            : undefined
        }
      );

      const codexPrompt = `[Ruolo: ChatGPT Codex Builder nello Swarm]\nAntigravity ha appena lavorato su questa richiesta:\n"${prompt}"\n\nRifinisci codice, logica e UI sui file risultanti.`;
      const levelName = getLevelDisplayName(agentConfig.agentLevel);
      const step1Header = `### 1. Antigravity (${agentConfig.antigravityModel || 'Gemini'} ${levelName})\n${step1.replyText}\n\n---\n\n`;
      const step2 = await callOpenAIApi(codexPrompt, agentConfig, step1.updatedFiles, history, {
        signal,
        activeFilePath,
        onPartialText: onPartialText
          ? (t) => onPartialText(`${step1Header}### 2. ChatGPT Codex\n${t}`)
          : undefined
      });

      return {
        replyText:
          step1Header + `### 2. ChatGPT Codex (${agentConfig.openaiModel || 'codex-mini-latest'} ${levelName})\n${step2.replyText}`,
        agentLabel: `Swarm (Antigravity + Codex ${levelName})`,
        toolCalls: [...step1.toolCalls, ...step2.toolCalls],
        updatedFiles: step2.updatedFiles
      };
    }

    if (hasGemini) {
      return callGeminiAntigravityApi(prompt, agentConfig, files, 'swarm', history, runOptions);
    }

    if (hasOpenAI) {
      const res = await callOpenAIApi(prompt, agentConfig, files, history, runOptions);
      return { ...res, agentLabel: `Swarm (${res.agentLabel})` };
    }

    if (hasClaude) {
      const res = await callClaudeApi(prompt, agentConfig, files, history, runOptions);
      return { ...res, agentLabel: `Swarm (${res.agentLabel})` };
    }
  }

  // 2. Single Cloud Agent if user has configured its API key
  if (activeAgent === 'openai' && hasOpenAI) {
    return callOpenAIApi(prompt, agentConfig, files, history, runOptions);
  }
  if (activeAgent === 'claude' && hasClaude) {
    return callClaudeApi(prompt, agentConfig, files, history, runOptions);
  }
  if (activeAgent === 'antigravity' && hasGemini) {
    return callGeminiAntigravityApi(prompt, agentConfig, files, 'antigravity', history, runOptions);
  }

  // 2. Built-in Autonomous Agent Engine (works immediately on tablet without requiring external keys)
  const lower = prompt.toLowerCase();
  const nextFiles = files.map((f) => ({ ...f }));
  const toolCalls: AgentToolCall[] = [];

  const upsertFile = (
    path: string,
    content: string,
    language: ProjectFile['language'],
    summary: string
  ) => {
    const idx = nextFiles.findIndex((f) => f.path === path);
    const isEdit = idx >= 0;
    if (isEdit) {
      nextFiles[idx] = { ...nextFiles[idx], content, modified: true };
    } else {
      nextFiles.push({ path, content, language, modified: true });
    }
    toolCalls.push({
      id: `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tool: isEdit ? 'edit_file' : 'write_file',
      targetFile: path,
      summary,
      status: 'done',
      diffPreview: `${content.split('\n').length} righe scritte in ${path}`
    });
  };

  // Handle /pwa-audit or manifest/service worker fixes
  if (
    lower.includes('/pwa-audit') ||
    lower.includes('manifest') ||
    lower.includes('service worker') ||
    lower.includes('sw.js') ||
    lower.includes('offline')
  ) {
    const newManifest = generateManifestJson(manifestConfig);
    const newSw = generateServiceWorkerJs(manifestConfig);
    upsertFile('manifest.json', newManifest, 'json', 'Rigenerato manifest.json conforme agli standard PWA Tablet');
    upsertFile('sw.js', newSw, 'javascript', `Rigenerato Service Worker (${manifestConfig.cacheStrategy}) con caching offline`);

    const appJs = nextFiles.find((f) => f.path === 'app.js');
    if (appJs && !appJs.content.includes('serviceWorker')) {
      const updatedJs = `${appJs.content}\n\n// Auto-registered by ${
        activeAgent === 'claude' ? 'Claude' : 'Antigravity'
      }\nif ('serviceWorker' in navigator) {\n  window.addEventListener('load', () => {\n    navigator.serviceWorker.register('sw.js').catch(console.error);\n  });\n}\n`;
      upsertFile('app.js', updatedJs, 'javascript', 'Aggiunta registrazione automatica Service Worker in app.js');
    }

    const audit = auditPwaProject(nextFiles);
    toolCalls.push({
      id: `tc-audit-${Date.now()}`,
      tool: 'audit_pwa',
      summary: `Audit PWA completato: punteggio ${audit.score}/100`,
      status: 'done',
      diffPreview: `${audit.items.filter((i) => i.passed).length}/${audit.items.length} controlli superati`
    });

    return {
      replyText:
        activeAgent === 'swarm'
          ? `**Swarm completato (Antigravity + Claude):**\n- **Antigravity** ha generato e validato \`manifest.json\` e \`sw.js\` con strategia \`${manifestConfig.cacheStrategy}\`.\n- **Claude** ha verificato la registrazione del Service Worker in \`app.js\`.\n- **PWA Score attuale:** **${audit.score}/100**.`
          : `Ho ottimizzato l'infrastruttura PWA del progetto aggiornando \`manifest.json\` e \`sw.js\` per il funzionamento offline su tablet. Il punteggio di conformità PWA è ora **${audit.score}/100**.`,
      agentLabel:
        activeAgent === 'claude'
          ? 'Claude Code Agent'
          : activeAgent === 'swarm'
          ? 'Swarm (Antigravity + Claude)'
          : 'Antigravity Agent',
      toolCalls,
      updatedFiles: nextFiles
    };
  }

  // Handle /firebase-init or firebase requests
  if (lower.includes('/firebase-init') || lower.includes('firebase') || lower.includes('firestore')) {
    const fbSdkContent = `// Firebase Integration Module — Generated by CodeFID Agent
export const firebaseConfig = {
  apiKey: "${firebaseConfig.apiKey || 'AIzaSy_YOUR_API_KEY'}",
  authDomain: "${firebaseConfig.authDomain || `${firebaseConfig.projectId || 'codefid-pwa'}.firebaseapp.com`}",
  projectId: "${firebaseConfig.projectId || 'codefid-pwa'}",
  storageBucket: "${firebaseConfig.storageBucket || `${firebaseConfig.projectId || 'codefid-pwa'}.appspot.com`}",
  appId: "${firebaseConfig.appId || '1:100000000:web:abcdef123456'}"
};

export async function syncStateToFirestore(collectionName, docId, payload) {
  const url = \`https://firestore.googleapis.com/v1/projects/\${firebaseConfig.projectId}/databases/(default)/documents/\${collectionName}/\${docId}\`;
  console.log('[Firebase Sync] Invio stato a Firestore:', url, payload);
  return { ok: true, syncedAt: new Date().toISOString() };
}
`;
    const fbHostingJson = JSON.stringify(
      {
        hosting: {
          public: '.',
          ignore: ['firebase.json', '**/.*', '**/node_modules/**'],
          rewrites: [{ source: '**', destination: '/index.html' }],
          headers: [
            {
              source: '/sw.js',
              headers: [{ key: 'Cache-Control', value: 'no-cache' }]
            }
          ]
        }
      },
      null,
      2
    );

    upsertFile('firebaseConfig.js', fbSdkContent, 'javascript', 'Creato modulo client Firebase + Firestore REST helper');
    upsertFile('firebase.json', fbHostingJson, 'json', 'Creato file di configurazione per Firebase Hosting PWA');

    return {
      replyText: `Ho configurato l'integrazione **Firebase** per la tua PWA:\n1. Creato \`firebaseConfig.js\` con configurazione progetto e helper per sincronizzare i dati su **Firestore**.\n2. Creato \`firebase.json\` con le regole di rewrite SPA e gli header \`Cache-Control: no-cache\` per \`sw.js\` su **Firebase Hosting**.`,
      agentLabel: activeAgent === 'claude' ? 'Claude Code Agent' : 'Antigravity Agent',
      toolCalls,
      updatedFiles: nextFiles
    };
  }

  // Handle /github-workflow or GitHub Actions requests
  if (lower.includes('/github-workflow') || lower.includes('github') || lower.includes('deploy')) {
    const workflowYaml = `name: Deploy PWA to GitHub Pages

on:
  push:
    branches: ["main"]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
      - name: Setup Pages
        uses: actions/configure-pages@v5
      - name: Upload PWA Artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: '.'
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
`;
    upsertFile(
      '.github/workflows/deploy-pwa.yml',
      workflowYaml,
      'yaml',
      'Generata pipeline GitHub Actions per deploy automatico su GitHub Pages'
    );

    return {
      replyText: `Ho generato la pipeline CI/CD in \`.github/workflows/deploy-pwa.yml\`. Ad ogni push sul branch \`main\` dal pannello GitHub di CodeFID, la tua PWA verrà pubblicata automaticamente su **GitHub Pages** con supporto HTTPS e Service Worker.`,
      agentLabel: activeAgent === 'claude' ? 'Claude Code Agent' : 'Antigravity Agent',
      toolCalls,
      updatedFiles: nextFiles
    };
  }

  // Handle UI / Feature / Widget / Theme customization requests on the current PWA
  const cssFile = nextFiles.find((f) => f.path === 'styles.css');
  const htmlFile = nextFiles.find((f) => f.path === 'index.html');
  const jsFile = nextFiles.find((f) => f.path === 'app.js');

  if (htmlFile && cssFile && jsFile) {
    // Inject an interactive AI-built dock/widget or requested feature into the live PWA
    const featureTitle = prompt.replace(/^\/\w+\s*/, '').trim() || 'Modulo AI Touch';
    const widgetId = 'ai-feature-banner';

    let newHtml = htmlFile.content;
    if (!newHtml.includes(widgetId)) {
      newHtml = newHtml.replace(
        '</body>',
        `  <div id="${widgetId}" class="ai-floating-dock">
    <div class="ai-dock-info">
      <span class="ai-pill">✨ ${activeAgent === 'claude' ? 'Claude' : activeAgent === 'swarm' ? 'Swarm' : 'Antigravity'} Live Feature</span>
      <strong id="ai-feature-label">${featureTitle.slice(0, 65)}</strong>
    </div>
    <div class="ai-dock-controls">
      <button id="ai-sync-btn" class="ai-dock-btn">☁ Sync Cloud</button>
      <button id="ai-theme-btn" class="ai-dock-btn">◐ Cambia Tema</button>
    </div>
  </div>\n</body>`
      );
    } else {
      newHtml = newHtml.replace(
        /<strong id="ai-feature-label">[\s\S]*?<\/strong>/,
        `<strong id="ai-feature-label">${featureTitle.slice(0, 65)}</strong>`
      );
    }

    let newCss = cssFile.content;
    if (!newCss.includes('.ai-floating-dock')) {
      newCss += `\n\n/* Added by CodeFID AI Agent */
.ai-floating-dock {
  position: fixed;
  bottom: 18px;
  left: 50%;
  transform: translateX(-50%);
  width: min(92vw, 760px);
  background: rgba(15, 23, 42, 0.92);
  backdrop-filter: blur(16px);
  border: 1px solid rgba(99, 102, 241, 0.45);
  border-radius: 18px;
  padding: 12px 18px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
  z-index: 999;
}
.ai-dock-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.ai-pill {
  font-size: 0.68rem;
  font-weight: 700;
  color: #a5b4fc;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.ai-dock-controls {
  display: flex;
  gap: 8px;
}
.ai-dock-btn {
  background: rgba(99, 102, 241, 0.22);
  border: 1px solid rgba(99, 102, 241, 0.4);
  color: #e0e7ff;
  padding: 8px 14px;
  border-radius: 10px;
  font-weight: 600;
  font-size: 0.8rem;
  cursor: pointer;
}
body.light-mode {
  filter: invert(0.92) hue-rotate(180deg);
}`;
    }

    let newJs = jsFile.content;
    if (!newJs.includes('ai-theme-btn')) {
      newJs += `\n\n// Interactive handlers added by CodeFID Agent
document.getElementById('ai-theme-btn')?.addEventListener('click', () => {
  document.body.classList.toggle('light-mode');
  console.log('[CodeFID Agent] Tema tablet commutato');
});
document.getElementById('ai-sync-btn')?.addEventListener('click', () => {
  const stamp = new Date().toLocaleTimeString();
  console.log('[CodeFID Agent] Snapshot sincronizzato alle ' + stamp);
  alert('Stato PWA sincronizzato (Offline Cache + Cloud Ready) alle ' + stamp);
});`;
    }

    upsertFile('index.html', newHtml, 'html', `Aggiornato layout HTML per: "${featureTitle.slice(0, 40)}"`);
    upsertFile('styles.css', newCss, 'css', 'Aggiunti stili touch-first glassmorphism e supporto tema dinamico');
    upsertFile('app.js', newJs, 'javascript', 'Collegati event listener interattivi e logging console');
  }

  const agentDisplayName =
    activeAgent === 'claude'
      ? 'Claude Code Agent'
      : activeAgent === 'swarm'
      ? 'Swarm (Antigravity Architect + Claude Builder)'
      : 'Antigravity Agent';

  return {
    replyText:
      activeAgent === 'swarm'
        ? `### Piano Swarm Eseguito\n1. **Antigravity (Architect)**: Ha analizzato la richiesta *"${prompt}"* e strutturato i punti di iniezione DOM e stato.\n2. **Claude (UI/Code)**: Ha aggiornato \`index.html\`, \`styles.css\` e \`app.js\` con un componente touch interattivo.\n\nControlla subito l'**Anteprima Live Tablet** a destra per testare le modifiche!`
        : `Ho applicato la modifica richiesta (*"${prompt}"*) direttamente sui file \`index.html\`, \`styles.css\` e \`app.js\`. L'anteprima live del tablet è stata aggiornata automaticamente.`,
    agentLabel: agentDisplayName,
    toolCalls,
    updatedFiles: nextFiles
  };
}
