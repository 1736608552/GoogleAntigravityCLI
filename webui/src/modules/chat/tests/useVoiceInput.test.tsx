import assert from 'node:assert/strict';

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

const transcribeVoiceMock = vi.fn();

vi.mock('@/shared/api', () => ({
  transcribeVoice: (...args: unknown[]) => transcribeVoiceMock(...args),
}));

import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';

class MockSpeechRecognition {
  static instances: MockSpeechRecognition[] = [];

  lang = '';
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null = null;
  onerror: ((event: { error?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    MockSpeechRecognition.instances.push(this);
  }
}

beforeEach(() => {
  MockSpeechRecognition.instances = [];
  transcribeVoiceMock.mockReset();
  (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition = MockSpeechRecognition;
});

afterEach(() => {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
});

test('uses native streaming SpeechRecognition when no STT backend is configured', async () => {
  const onTranscript = vi.fn();
  const onError = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput(onTranscript, onError, { backendAvailable: false, resetKey: 's1' }),
  );

  await act(async () => {
    result.current.toggle();
  });

  assert.equal(MockSpeechRecognition.instances.length, 1);
  const instance = MockSpeechRecognition.instances[0];
  assert.equal(result.current.state, 'recording');
  assert.equal(result.current.mode, 'native');
  assert.equal(transcribeVoiceMock.mock.calls.length, 0);

  await act(async () => {
    instance.onresult?.({ results: [[{ transcript: '你好' }]] });
  });
  assert.equal(result.current.interimText, '你好');
  assert.equal(onTranscript.mock.calls.length, 0);

  // Stop with send=true waits for onend flush so tail words are not cut off.
  await act(async () => {
    result.current.stop({ send: true });
  });
  assert.equal(result.current.state, 'transcribing');
  assert.equal(instance.stop.mock.calls.length, 1);
  assert.equal(onTranscript.mock.calls.length, 0);

  await act(async () => {
    instance.onresult?.({ results: [[{ transcript: '你好世界' }]] });
    instance.onend?.();
  });
  assert.equal(result.current.state, 'idle');
  assert.equal(result.current.interimText, '');
  assert.deepEqual(onTranscript.mock.calls, [['你好世界', true]]);
});

test('cancels active dictation cleanly on session switch without committing stale transcript', async () => {
  const onTranscript = vi.fn();
  const { result, rerender } = renderHook(
    ({ key }) => useVoiceInput(onTranscript, undefined, { backendAvailable: false, resetKey: key }),
    { initialProps: { key: 'session-1' } },
  );

  await act(async () => {
    result.current.toggle();
  });
  const instance = MockSpeechRecognition.instances[0];
  await act(async () => {
    instance.onresult?.({ results: [[{ transcript: '未完成的草稿' }]] });
  });
  assert.equal(result.current.interimText, '未完成的草稿');

  await act(async () => {
    rerender({ key: 'session-2' });
  });
  assert.equal(instance.abort.mock.calls.length, 1);
  assert.equal(result.current.state, 'idle');
  assert.equal(result.current.interimText, '');
  assert.equal(onTranscript.mock.calls.length, 0);
});

test('ignores stale callbacks from a canceled capture after starting a new dictation', async () => {
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput(onTranscript, undefined, { backendAvailable: false, resetKey: 's1' }),
  );

  await act(async () => {
    result.current.toggle();
  });
  const first = MockSpeechRecognition.instances[0];
  await act(async () => {
    first.onresult?.({ results: [[{ transcript: '旧录音' }]] });
    result.current.cancel();
  });
  await act(async () => {
    result.current.toggle();
  });
  const second = MockSpeechRecognition.instances[1];
  assert.equal(result.current.state, 'recording');

  // Late events from the canceled first instance must not overwrite or stop the second.
  await act(async () => {
    first.onresult?.({ results: [[{ transcript: '迟到的旧内容' }]] });
    first.onend?.();
  });
  assert.equal(result.current.state, 'recording');
  assert.equal(result.current.interimText, '');

  await act(async () => {
    second.onresult?.({ results: [[{ transcript: '新录音' }]] });
    result.current.stop({ send: false });
    second.onend?.();
  });
  assert.deepEqual(onTranscript.mock.calls, [['新录音', false]]);
});

test('uses AndroidBridge native SpeechRecognizer over plain HTTP when browser SpeechRecognition is unavailable', async () => {
  delete (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition;
  const startNativeVoice = vi.fn();
  const stopNativeVoice = vi.fn();
  const cancelNativeVoice = vi.fn();
  const win = window as unknown as {
    AndroidBridge?: {
      hasNativeVoice: () => boolean;
      startNativeVoice: (lang?: string) => void;
      stopNativeVoice: () => void;
      cancelNativeVoice: () => void;
    };
    __onNativeVoiceResult?: (text: string, isFinal: boolean) => void;
    __onNativeVoiceError?: (code: string) => void;
    __onNativeVoiceEnd?: () => void;
  };
  win.AndroidBridge = {
    hasNativeVoice: () => true,
    startNativeVoice,
    stopNativeVoice,
    cancelNativeVoice,
  };

  try {
    const onTranscript = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useVoiceInput(onTranscript, onError, { backendAvailable: false, resetKey: 's1' }),
    );

    await act(async () => {
      result.current.toggle();
    });
    assert.equal(startNativeVoice.mock.calls.length, 1);
    assert.equal(result.current.state, 'recording');
    assert.equal(result.current.mode, 'native');

    await act(async () => {
      win.__onNativeVoiceResult?.('手机原生识别', false);
    });
    assert.equal(result.current.interimText, '手机原生识别');

    await act(async () => {
      result.current.stop({ send: true });
    });
    assert.equal(stopNativeVoice.mock.calls.length, 1);

    await act(async () => {
      win.__onNativeVoiceResult?.('手机原生识别完成', true);
      win.__onNativeVoiceEnd?.();
    });
    assert.equal(result.current.state, 'idle');
    assert.equal(result.current.interimText, '');
    assert.deepEqual(onTranscript.mock.calls, [['手机原生识别完成', true]]);
    assert.equal(onError.mock.calls.length, 0);
  } finally {
    delete win.AndroidBridge;
    delete win.__onNativeVoiceResult;
    delete win.__onNativeVoiceError;
    delete win.__onNativeVoiceEnd;
  }
});
