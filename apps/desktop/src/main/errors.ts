import { DocumentValidationError, PromptPackValidationError } from '@canvas/canvas-core';
import type { AppErrorShape } from '../shared/api';

/** 业务错误：带稳定的错误码，经 IPC 信封返回给渲染进程。 */
export class AppError extends Error {
  readonly code: string;
  readonly detail?: string;

  constructor(code: string, message: string, detail?: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.detail = detail;
  }
}

export function toAppErrorShape(error: unknown): AppErrorShape {
  if (error instanceof AppError) {
    return error.detail ? { code: error.code, message: error.message, detail: error.detail } : { code: error.code, message: error.message };
  }
  if (error instanceof DocumentValidationError) {
    return { code: 'document_invalid', message: error.message, detail: error.issues.slice(0, 5).join('\n') };
  }
  if (error instanceof PromptPackValidationError) {
    return { code: 'prompt_pack_invalid', message: error.message, detail: error.issues.slice(0, 5).join('\n') };
  }
  if (error && typeof error === 'object' && 'issues' in error) {
    // ZodError
    const issues = (error as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues;
    if (Array.isArray(issues)) {
      const detail = issues
        .slice(0, 5)
        .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
        .join('\n');
      return { code: 'validation_error', message: '请求参数校验失败', detail };
    }
  }
  if (error instanceof Error) {
    return { code: 'internal_error', message: error.message || '内部错误' };
  }
  return { code: 'internal_error', message: '未知错误' };
}
