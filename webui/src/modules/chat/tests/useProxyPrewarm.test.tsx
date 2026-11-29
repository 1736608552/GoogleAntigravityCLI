import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useProxyPrewarm } from '@/modules/chat/hooks/useProxyPrewarm';
import { api } from '@/shared/api';

vi.mock('@/shared/api', () => ({
  api: {
    providers: {
      prewarmAntigravityProxy: vi.fn(() => Promise.resolve(new Response('{}', { status: 200 }))),
    },
  },
}));

describe('useProxyPrewarm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not trigger prewarm on focus, visibilitychange, Enter, or Backspace', () => {
    const { result } = renderHook(() => useProxyPrewarm(true));

    act(() => {
      result.current.onFocus();
      document.dispatchEvent(new Event('visibilitychange'));
      result.current.onKeyDown({
        key: 'Enter',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      } as React.KeyboardEvent<HTMLTextAreaElement>);
      result.current.onKeyDown({
        key: 'Backspace',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      } as React.KeyboardEvent<HTMLTextAreaElement>);
    });

    expect(api.providers.prewarmAntigravityProxy).not.toHaveBeenCalled();
  });

  it('triggers prewarm on printable key or paste when enabled', () => {
    const { result } = renderHook(() => useProxyPrewarm(true));

    act(() => {
      result.current.onKeyDown({
        key: 'a',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      } as React.KeyboardEvent<HTMLTextAreaElement>);
    });

    expect(api.providers.prewarmAntigravityProxy).toHaveBeenCalledTimes(1);
  });

  it('does not trigger prewarm when disabled', () => {
    const { result } = renderHook(() => useProxyPrewarm(false));

    act(() => {
      result.current.onPaste();
      result.current.onKeyDown({
        key: 'Process',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
      } as React.KeyboardEvent<HTMLTextAreaElement>);
    });

    expect(api.providers.prewarmAntigravityProxy).not.toHaveBeenCalled();
  });
});
