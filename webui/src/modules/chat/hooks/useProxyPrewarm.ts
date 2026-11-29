import { useCallback, useRef } from 'react';

import { api } from '@/shared/api';

/**
 * 两次预热请求之间的最小间隔。
 * 后端在代理已运行时只做状态判断，本身是幂等且零流量的；这里节流只是避免每敲一个键都发一次 HTTP。
 */
const THROTTLE_MS = 15_000;

const noopFocus = () => {};

/**
 * 用户「开始在输入框打字或粘贴内容」时提前唤醒 Antigravity 的按需代理（Scale-to-Zero）。
 *
 * 背景：代理冷启动（进程启动 → 首个合约可用）中位 4.2s。提前到开始输入时唤醒，
 * 这段时间会被输入耗时盖住；但绝不在单纯聚焦输入框或切换标签页时误触唤醒，避免空挂烧合约。
 *
 * 触发点：
 *  - 键盘实际输入（普通单字符与中文输入法 composition `'Process'`，排除 `Backspace`/`Enter`/修饰键）
 *  - 粘贴文本
 *
 * 调用方可放心传 enabled=false：此时所有触发点都直接返回，不发任何请求。
 */
export function useProxyPrewarm(enabled: boolean): {
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: () => void;
  onFocus: () => void;
} {
  const lastSentAtRef = useRef(0);
  // 用 ref 保存最新开关，让回调保持稳定引用，不给下游 memo 添麻烦
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const fire = useCallback(() => {
    if (!enabledRef.current) return;
    const now = Date.now();
    if (now - lastSentAtRef.current < THROTTLE_MS) return;
    lastSentAtRef.current = now;
    // 预热是尽力而为：失败、超时、离线都静默，绝不打扰输入
    api.providers.prewarmAntigravityProxy().catch(() => {});
  }, []);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // 纯修饰键不算「开始输入」
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key;
      // 仅普通可打印字符或输入法组合态 'Process' 视为开始输入，避免按回车或退格误唤醒
      const isTyping = key.length === 1 || key === 'Process';
      if (!isTyping) return;
      fire();
    },
    [fire],
  );

  return { onKeyDown, onPaste: fire, onFocus: noopFocus };
}
