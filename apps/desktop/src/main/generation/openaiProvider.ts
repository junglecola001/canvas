import { sanitizeUpstreamMessage } from '../logger';
import type { GenerationErrorCategory, GenerationParams } from '../../shared/api';

export interface ProviderReferenceInput {
  bytes: Uint8Array;
  mime: string;
  fileName: string;
}

export interface ProviderRequest {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  params: GenerationParams;
  references: ProviderReferenceInput[];
  onPhase?: (phase: 'submitting' | 'running' | 'downloading') => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ProviderImageResult {
  bytes: Uint8Array;
  revisedPrompt?: string;
}

export class ProviderError extends Error {
  readonly category: GenerationErrorCategory;
  readonly status?: number;
  readonly detail?: string;

  constructor(category: GenerationErrorCategory, message: string, opts?: { status?: number; detail?: string }) {
    super(message);
    this.name = 'ProviderError';
    this.category = category;
    this.status = opts?.status;
    this.detail = opts?.detail;
  }
}

export const GENERATION_TIMEOUT_MS = 300_000;
export const DOWNLOAD_TIMEOUT_MS = 60_000;
export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
export const MAX_RESULT_IMAGES = 8;
const MAX_ERROR_BODY_BYTES = 8192;

async function readTextLimited(response: Response, limit: number): Promise<string> {
  try {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.byteLength;
        if (total >= limit) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    }
    const merged = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    return merged.subarray(0, limit).toString('utf8');
  } catch {
    return '';
  }
}

function extractUpstreamMessage(body: string): string {
  if (!body) return '';
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.error === 'string') return sanitizeUpstreamMessage(parsed.error, 300);
      if (parsed.error && typeof parsed.error === 'object' && parsed.error.message) return sanitizeUpstreamMessage(String(parsed.error.message), 300);
      if (parsed.message) return sanitizeUpstreamMessage(String(parsed.message), 300);
    }
  } catch {
    // 非 JSON 错误体：按纯文本清洗
  }
  return sanitizeUpstreamMessage(body, 300);
}

function mapHttpStatus(status: number): GenerationErrorCategory {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  return 'upstream';
}

function makeAbortClassifier(controller: AbortController, externalSignal: AbortSignal | undefined, getTimedOut: () => boolean, totalTimeoutMs: number) {
  return (error: unknown): ProviderError => {
    if (externalSignal?.aborted) return new ProviderError('canceled', '任务已取消');
    if (getTimedOut()) return new ProviderError('timeout', `模型渠道在 ${Math.round(totalTimeoutMs / 1000)} 秒内没有完成响应`);
    if (error instanceof ProviderError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new ProviderError('network', `连接模型渠道失败：${sanitizeUpstreamMessage(message, 160)}`);
  };
}

async function downloadImage(
  urlString: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  classify: (error: unknown) => ProviderError
): Promise<Uint8Array> {
  let current: URL;
  try {
    current = new URL(urlString);
  } catch {
    throw new ProviderError('result_parse', '渠道返回的结果 URL 无效');
  }
  for (let hop = 0; hop <= 3; hop += 1) {
    if (current.protocol !== 'http:' && current.protocol !== 'https:') {
      throw new ProviderError('result_parse', '渠道返回的结果 URL 协议不受支持');
    }
    let response: Response;
    try {
      response = await fetchImpl(current.toString(), { method: 'GET', redirect: 'manual', signal });
    } catch (error) {
      throw classify(error);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new ProviderError('result_parse', '结果图片重定向缺少目标地址');
      if (hop === 3) throw new ProviderError('result_parse', '结果图片重定向次数过多');
      try {
        current = new URL(location, current);
      } catch {
        throw new ProviderError('result_parse', '结果图片重定向地址无效');
      }
      continue;
    }
    if (!response.ok) {
      const body = await readTextLimited(response, 1024);
      throw new ProviderError('upstream', `下载结果图片失败（HTTP ${response.status}）${body ? '' : ''}`, {
        status: response.status,
        detail: extractUpstreamMessage(body) || undefined
      });
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
      throw new ProviderError('result_parse', '结果图片超过 50 MiB 大小上限');
    }
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch (error) {
      throw classify(error);
    }
    if (buffer.byteLength === 0) throw new ProviderError('result_parse', '结果图片为空');
    if (buffer.byteLength > MAX_DOWNLOAD_BYTES) throw new ProviderError('result_parse', '结果图片超过 50 MiB 大小上限');
    return new Uint8Array(buffer);
  }
  throw new ProviderError('result_parse', '结果图片重定向次数过多');
}

/**
 * OpenAI 兼容 Images API 实现：
 * - 无参考图：POST {baseUrl}/images/generations（JSON）
 * - 有参考图：POST {baseUrl}/images/edits（multipart/form-data；单图字段名 image，多图 image[]）
 * - 兼容 data[].b64_json 与 data[].url 两种响应；URL 下载由主进程完成，带超时、重定向与大小上限。
 */
export async function generateWithOpenAiCompatible(req: ProviderRequest): Promise<ProviderImageResult[]> {
  const fetchImpl = req.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const timeoutMs = req.timeoutMs ?? GENERATION_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (req.signal) {
    if (req.signal.aborted) controller.abort();
    else req.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const classify = makeAbortClassifier(controller, req.signal, () => timedOut, timeoutMs);
  const baseUrl = req.baseUrl.replace(/\/+$/, '');
  const hasReferences = req.references.length > 0;
  const n = Math.max(1, Math.min(MAX_RESULT_IMAGES, Math.floor(req.params.n ?? 1)));

  try {
    req.onPhase?.('submitting');
    const headers: Record<string, string> = { Authorization: `Bearer ${req.apiKey}`, Accept: 'application/json' };
    let url: string;
    let init: RequestInit;
    if (!hasReferences) {
      url = `${baseUrl}/images/generations`;
      const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n };
      if (req.params.size) body.size = req.params.size;
      if (req.params.quality) body.quality = req.params.quality;
      headers['Content-Type'] = 'application/json';
      init = { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal };
    } else {
      url = `${baseUrl}/images/edits`;
      const form = new FormData();
      form.append('model', req.model);
      form.append('prompt', req.prompt);
      form.append('n', String(n));
      if (req.params.size) form.append('size', req.params.size);
      if (req.params.quality) form.append('quality', req.params.quality);
      const fieldName = req.references.length === 1 ? 'image' : 'image[]';
      for (const reference of req.references) {
        const blob = new Blob([new Uint8Array(reference.bytes)], { type: reference.mime });
        form.append(fieldName, blob, reference.fileName);
      }
      init = { method: 'POST', headers, body: form, signal: controller.signal };
    }

    req.onPhase?.('running');
    let response: Response;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      throw classify(error);
    }
    if (!response.ok) {
      const body = await readTextLimited(response, MAX_ERROR_BODY_BYTES).catch(() => '');
      const detail = extractUpstreamMessage(body);
      const category = mapHttpStatus(response.status);
      const prefix = category === 'auth' ? '渠道认证失败' : category === 'rate_limit' ? '渠道限流（429）' : '渠道拒绝了请求';
      throw new ProviderError(category, `${prefix}（HTTP ${response.status}）${detail ? `：${detail}` : ''}`, {
        status: response.status,
        detail: detail || undefined
      });
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (controller.signal.aborted) throw classify(error);
      throw new ProviderError('result_parse', '渠道返回的不是合法 JSON');
    }
    if (payload && typeof payload === 'object' && 'error' in payload) {
      const err = (payload as { error?: unknown }).error;
      if (err) {
        const detail = extractUpstreamMessage(JSON.stringify(payload));
        throw new ProviderError('upstream', `渠道返回错误：${detail || '未知错误'}`);
      }
    }
    const data = payload && typeof payload === 'object' ? (payload as { data?: unknown }).data : undefined;
    if (!Array.isArray(data) || data.length === 0) {
      throw new ProviderError('result_parse', '渠道响应中没有图片结果（缺少 data 数组）');
    }
    const results: ProviderImageResult[] = [];
    for (const item of data.slice(0, MAX_RESULT_IMAGES)) {
      if (!item || typeof item !== 'object') throw new ProviderError('result_parse', '渠道响应条目格式无效');
      const entry = item as { b64_json?: unknown; url?: unknown; revised_prompt?: unknown };
      let bytes: Uint8Array;
      if (typeof entry.b64_json === 'string' && entry.b64_json.trim()) {
        bytes = new Uint8Array(Buffer.from(entry.b64_json, 'base64'));
        if (bytes.byteLength === 0) throw new ProviderError('result_parse', '渠道返回的 base64 图片为空');
        if (bytes.byteLength > MAX_DOWNLOAD_BYTES) throw new ProviderError('result_parse', '结果图片超过 50 MiB 大小上限');
      } else if (typeof entry.url === 'string' && entry.url.trim()) {
        req.onPhase?.('downloading');
        bytes = await downloadImage(entry.url, fetchImpl, controller.signal, classify);
      } else {
        throw new ProviderError('result_parse', '渠道响应条目既没有 b64_json 也没有 url');
      }
      const result: ProviderImageResult = { bytes };
      if (typeof entry.revised_prompt === 'string') result.revisedPrompt = entry.revised_prompt;
      results.push(result);
    }
    if (results.length === 0) throw new ProviderError('result_parse', '渠道没有返回任何图片');
    return results;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw classify(error);
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener('abort', onExternalAbort);
  }
}
