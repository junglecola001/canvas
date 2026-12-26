import { describe, expect, it } from 'vitest';
import { formatBytes, formatTime, parseListInput, shortId, basename } from '../../src/renderer/src/lib/format';
import { messages, t } from '../../src/renderer/src/i18n';

describe('格式化工具', () => {
  it('formatTime 处理同一年与跨年时间，非法值返回占位符', () => {
    const now = new Date('2026-12-26T10:00:00');
    expect(formatTime('2026-12-26T08:05:00', now)).toBe('12-26 08:05');
    expect(formatTime('2025-01-02T03:04:00', now)).toBe('2025-01-02 03:04');
    expect(formatTime(null)).toBe('—');
    expect(formatTime('not-a-date')).toBe('—');
  });

  it('formatBytes 输出可读单位', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatBytes(-1)).toBe('—');
  });

  it('parseListInput 支持换行、中英文逗号并去重', () => {
    expect(parseListInput('gpt-image-1\ngpt-image-1-mini, mock-image-1，gpt-image-1')).toEqual(['gpt-image-1', 'gpt-image-1-mini', 'mock-image-1']);
    expect(parseListInput('  , \n ')).toEqual([]);
  });

  it('shortId 与 basename', () => {
    expect(shortId('n_generator_abcdefghijklmnop', 10)).toBe('n_generato…');
    expect(shortId('short')).toBe('short');
    expect(basename('C:\\Mock\\参考图\\looks')).toBe('looks');
    expect(basename('looks/coat-01.jpg')).toBe('coat-01.jpg');
  });
});

describe('中文文案资源', () => {
  it('所有文案非空且占位符可被替换', () => {
    const entries = Object.entries(messages);
    expect(entries.length).toBeGreaterThan(200);
    for (const [key, value] of entries) {
      expect(typeof value, key).toBe('string');
      expect(value.trim().length, key).toBeGreaterThan(0);
      if (/\{\w+\}/.test(value)) {
        expect(
          t(key as keyof typeof messages, {
            name: 'X',
            count: 2,
            time: 'T',
            path: 'P',
            message: 'M',
            label: 'L',
            page: 1,
            pages: 2,
            hint: 'H',
            title: 'T',
            license: 'L',
            pack: 'P',
            n: 1,
            ok: 1,
            missing: 1,
            assets: 1,
            scanned: 1,
            deleted: 1,
            mb: 1,
            keptReferenced: 1,
            keptRecent: 1,
            total: 2,
            version: 'v',
            user: 'u',
            source: 'S',
            text: 'T'
          })
        ).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('关键状态文案存在', () => {
    expect(t('status.queued')).toBe('排队中');
    expect(t('status.interrupted')).toBe('已中断');
    expect(t('topbar.save.saved')).toBe('已保存');
    expect(t('prompts.useToGenerate')).toBe('用此提示词生成');
    expect(t('node.folder.needsAuth')).toBe('需重新授权');
  });
});
