import assert from 'node:assert/strict';

import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import { Reasoning, ReasoningContent, ReasoningTrigger } from '@/modules/chat/transcript/Reasoning';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-26T09:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

test('ActivityIndicator resets phase timer when statusText changes while retaining total elapsed hint', () => {
  const startedAt = Date.now();
  const { rerender } = render(
    <ActivityIndicator
      activity={{ startedAt, statusText: 'Thinking', canInterrupt: true }}
    />,
  );

  expect(screen.getByText('思考中…')).toBeTruthy();
  expect(screen.getByText('0秒')).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(10_000);
  });
  expect(screen.getByText('10秒')).toBeTruthy();

  // Switching from Thinking to a tool step restarts the phase timer at 0s while keeping total elapsed.
  rerender(
    <ActivityIndicator
      activity={{ startedAt, statusText: '运行命令', canInterrupt: true }}
    />,
  );
  expect(screen.getByText('运行命令…')).toBeTruthy();
  expect(screen.getByText('0秒')).toBeTruthy();
  expect(screen.getByText('总 10秒')).toBeTruthy();

  act(() => {
    vi.advanceTimersByTime(4_000);
  });
  expect(screen.getByText('4秒')).toBeTruthy();
  expect(screen.getByText('总 14秒')).toBeTruthy();
});

test('Reasoning applies breathing margin below collapsed block', () => {
  const { container } = render(
    <Reasoning defaultOpen={false} duration={5}>
      <ReasoningTrigger />
      <ReasoningContent>hidden thought body</ReasoningContent>
    </Reasoning>,
  );

  const root = container.firstElementChild;
  assert.ok(root);
  assert.ok(root.className.includes('mb-2.5'));
  expect(screen.getByText(/思考了 5 秒/)).toBeTruthy();
  expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('false');
});
