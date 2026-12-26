import { translate, zhCN, type MessageKey } from './zh-CN';

export type { MessageKey };

/** 界面文案入口。首版只有简体中文；新增语言时在这里切换资源表即可。 */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return translate(key, vars);
}

export const messages = zhCN;
