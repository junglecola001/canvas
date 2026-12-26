import type { Plugin } from 'vite';

/**
 * 生产构建时向 index.html 注入严格的 CSP（开发模式不注入，避免阻断 Vite HMR）。
 * 只允许本地资源与 asset: 协议图片，禁止远程脚本与内联脚本。
 */
export const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' asset: data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-src 'none'"
].join('; ');

export function cspPlugin(): Plugin {
  return {
    name: 'canvas-inject-csp',
    apply: 'build',
    transformIndexHtml(html) {
      const meta = `<meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`;
      return html.replace('<!-- csp-placeholder -->', meta);
    }
  };
}
