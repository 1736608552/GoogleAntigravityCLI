import { useCallback, useEffect, useRef, useState } from 'react';

import { transcribeVoice } from '@/shared/api';
import type { VoiceInputState } from '@/shared/types';

// Mobile-safe recording: iOS Safari 18.4+ supports webm/opus; older iOS needs mp4.
const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

const SPEECH_STOP_FLUSH_TIMEOUT_MS = 1_500;

function pickMime(): string {
  for (const t of MIME_CANDIDATES) {
    try {
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) return t;
    } catch {
      /* isTypeSupported can throw on some iOS versions */
    }
  }
  return '';
}

type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};

type VoiceInputOptions = {
  /** Whether a server-side OpenAI-compatible STT backend is configured. */
  backendAvailable?: boolean;
  /** Changing this value (e.g. session switch) cancels active dictation and releases the mic. */
  resetKey?: string | null;
};

type VoiceCaptureMode = 'native' | 'backend' | null;

type AndroidVoiceBridge = {
  hasNativeVoice?: () => boolean;
  startNativeVoice?: (lang?: string) => void;
  stopNativeVoice?: () => void;
  cancelNativeVoice?: () => void;
};

type VoiceWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  AndroidBridge?: AndroidVoiceBridge;
  __onNativeVoiceResult?: (text: string, isFinal: boolean) => void;
  __onNativeVoiceError?: (code: string) => void;
  __onNativeVoiceEnd?: () => void;
};

function getAndroidVoiceBridge(): AndroidVoiceBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as VoiceWindow).AndroidBridge;
  if (!bridge || typeof bridge.startNativeVoice !== 'function') return null;
  try {
    if (typeof bridge.hasNativeVoice === 'function' && !bridge.hasNativeVoice()) {
      return null;
    }
  } catch {
    return null;
  }
  return bridge;
}

function getSpeechRecognitionConstructor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const win = window as VoiceWindow;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

/**
 * Dictation hook aligned with official Antigravity browser-view voice behavior:
 * - Zero-config real-time streaming dictation via browser SpeechRecognition when
 *   no STT backend is configured (live `interimText`, edit-before-send, tail-word flush).
 * - Falls back to MediaRecorder -> /api/voice/transcribe when a backend STT is configured.
 * - Cleanly releases microphone tracks on cancel, unmount, unplug, or session switch.
 */
export function useVoiceInput(
  onTranscript: (text: string, send?: boolean) => void,
  onError?: (msg: string) => void,
  options?: VoiceInputOptions,
) {
  const backendAvailable = options?.backendAvailable ?? false;
  const resetKey = options?.resetKey ?? null;

  // Tracks active capture lifecycle (`idle`, `recording`, `transcribing`).
  const [state, setState] = useState<VoiceInputState>('idle');
  // Live streaming transcript shown without overwriting existing composer text/cursor.
  const [interimText, setInterimText] = useState('');
  // Active engine (`native` streaming SpeechRecognition vs `backend` upload STT).
  const [mode, setMode] = useState<VoiceCaptureMode>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const speechRef = useRef<SpeechRecognitionLike | null>(null);
  const speechBufferRef = useRef('');
  const speechFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechCommittedRef = useRef(false);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const unmountedRef = useRef(false);
  const abortedRef = useRef(false);
  const startingRef = useRef(false);
  // Monotonic capture id so stale async callbacks from a canceled capture never corrupt a newer one.
  const captureGenRef = useRef(0);
  // Whether the in-progress stop should auto-send the transcript (vs just fill the box).
  const sendRef = useRef(false);
  const prevResetKeyRef = useRef<string | null>(resetKey);

  const clearFlushTimer = useCallback(() => {
    if (speechFlushTimerRef.current !== null) {
      clearTimeout(speechFlushTimerRef.current);
      speechFlushTimerRef.current = null;
    }
  }, []);

  const clearAndroidVoiceCallbacks = useCallback(() => {
    if (typeof window === 'undefined') return;
    const win = window as VoiceWindow;
    delete win.__onNativeVoiceResult;
    delete win.__onNativeVoiceError;
    delete win.__onNativeVoiceEnd;
  }, []);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => {
      try { t.stop(); } catch { /* ignore */ }
    });
    streamRef.current = null;
  }, []);

  const finalizeSpeech = useCallback((shouldAbort: boolean) => {
    if (speechCommittedRef.current) return;
    speechCommittedRef.current = true;
    clearFlushTimer();
    clearAndroidVoiceCallbacks();
    speechRef.current = null;

    const shouldSend = sendRef.current;
    sendRef.current = false;
    const text = speechBufferRef.current.trim();
    speechBufferRef.current = '';

    if (unmountedRef.current) return;
    setInterimText('');
    setMode(null);
    setState('idle');

    if (!shouldAbort && text) {
      onTranscript(text, shouldSend);
    }
  }, [clearAndroidVoiceCallbacks, clearFlushTimer, onTranscript]);

  const cancel = useCallback(() => {
    captureGenRef.current += 1;
    abortedRef.current = true;
    startingRef.current = false;
    sendRef.current = false;
    clearFlushTimer();
    clearAndroidVoiceCallbacks();

    const speech = speechRef.current;
    if (speech) {
      speechCommittedRef.current = true;
      speechRef.current = null;
      speechBufferRef.current = '';
      try {
        if (typeof speech.abort === 'function') speech.abort();
        else speech.stop();
      } catch { /* ignore */ }
    }

    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      recorderRef.current = null;
      try { rec.stop(); } catch { /* ignore */ }
    } else {
      recorderRef.current = null;
    }

    stopTracks();
    if (!unmountedRef.current) {
      setInterimText('');
      setMode(null);
      setState('idle');
    }
  }, [clearAndroidVoiceCallbacks, clearFlushTimer, stopTracks]);

  // Stop and release mic if the component unmounts mid-recording.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cancel();
    };
  }, [cancel]);

  // Official Remote Control fix: stop active dictation when switching sessions.
  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      if (speechRef.current || recorderRef.current || startingRef.current) {
        cancel();
      }
    }
  }, [cancel, resetKey]);

  const startAndroidBridgeSpeech = useCallback((): boolean => {
    const bridge = getAndroidVoiceBridge();
    if (!bridge || typeof window === 'undefined') {
      return false;
    }

    const win = window as VoiceWindow;
    const captureGen = ++captureGenRef.current;
    const lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'zh-CN';
    speechBufferRef.current = '';
    speechCommittedRef.current = false;
    abortedRef.current = false;
    sendRef.current = false;

    const adapter: SpeechRecognitionLike = {
      lang,
      continuous: true,
      interimResults: true,
      onresult: null,
      onerror: null,
      onend: null,
      start: () => bridge.startNativeVoice?.(lang),
      stop: () => bridge.stopNativeVoice?.(),
      abort: () => bridge.cancelNativeVoice?.(),
    };
    speechRef.current = adapter;

    win.__onNativeVoiceResult = (text) => {
      if (unmountedRef.current || abortedRef.current || captureGenRef.current !== captureGen) return;
      const trimmed = String(text || '').trim();
      speechBufferRef.current = trimmed;
      setInterimText(trimmed);
    };

    win.__onNativeVoiceError = (code) => {
      if (unmountedRef.current || abortedRef.current || captureGenRef.current !== captureGen) return;
      const normalized = String(code || 'unknown');
      if (normalized === 'aborted' || normalized === 'no-speech') {
        finalizeSpeech(normalized === 'aborted');
        return;
      }
      const friendly =
        normalized === 'not-allowed'
          ? '请先在手机系统设置中允许 App 使用麦克风权限'
          : normalized === 'recognition-service-denied'
            ? 'App 已获麦克风权限，但系统语音识别服务被拒（请检查默认语音服务/小爱/Google 语音的录音权限）'
            : normalized === 'service-not-allowed'
            ? '当前手机系统未启用语音识别服务'
            : normalized === 'audio-capture'
              ? '未检测到可用麦克风设备'
              : normalized === 'network'
                ? '原生语音识别网络异常，请检查网络后重试'
                : normalized === 'busy'
                  ? '语音识别正在忙，请稍后重试'
                  : `语音识别异常: ${normalized}`;
      onError?.(friendly);
      finalizeSpeech(true);
    };

    win.__onNativeVoiceEnd = () => {
      if (captureGenRef.current !== captureGen) return;
      finalizeSpeech(abortedRef.current);
    };

    try {
      bridge.startNativeVoice?.(lang);
      setMode('native');
      setInterimText('');
      setState('recording');
      return true;
    } catch {
      clearAndroidVoiceCallbacks();
      speechRef.current = null;
      return false;
    }
  }, [clearAndroidVoiceCallbacks, finalizeSpeech, onError]);

  const startNativeSpeech = useCallback((): boolean => {
    if (startAndroidBridgeSpeech()) {
      return true;
    }

    const SpeechCtor = getSpeechRecognitionConstructor();
    if (!SpeechCtor) {
      return false;
    }

    try {
      const captureGen = ++captureGenRef.current;
      const recognition = new SpeechCtor();
      recognition.lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'zh-CN';
      recognition.continuous = true;
      recognition.interimResults = true;
      speechBufferRef.current = '';
      speechCommittedRef.current = false;
      abortedRef.current = false;
      sendRef.current = false;
      speechRef.current = recognition;

      recognition.onresult = (event) => {
        if (unmountedRef.current || abortedRef.current || captureGenRef.current !== captureGen) return;
        let combined = '';
        for (let i = 0; i < event.results.length; i += 1) {
          const item = event.results[i];
          if (item && item[0]?.transcript) {
            combined += item[0].transcript;
          }
        }
        const trimmed = combined.trim();
        speechBufferRef.current = trimmed;
        setInterimText(trimmed);
      };

      recognition.onerror = (ev) => {
        if (unmountedRef.current || abortedRef.current || captureGenRef.current !== captureGen) return;
        const code = ev?.error || 'unknown';
        // Benign silence / manual abort should not surface a loud error banner.
        if (code === 'aborted' || code === 'no-speech') {
          finalizeSpeech(code === 'aborted');
          return;
        }
        const isInsecureHttp = typeof window !== 'undefined' && !window.isSecureContext;
        const friendly =
          code === 'not-allowed'
            ? isInsecureHttp
              ? '当前为 HTTP 非安全连接，浏览器已拦截麦克风；请改用 HTTPS 访问，或临时用手机输入法语音键'
              : '麦克风未授权（请在系统/App 权限中允许录音后重试）'
            : code === 'service-not-allowed'
              ? '当前 WebView/浏览器禁止原生语音识别服务（请在设置中配置语音后端，或改用系统 Chrome）'
              : code === 'audio-capture'
                ? '未检测到可用麦克风设备'
                : `语音识别异常: ${code}`;
        onError?.(friendly);
        finalizeSpeech(true);
      };

      recognition.onend = () => {
        if (captureGenRef.current !== captureGen) return;
        finalizeSpeech(abortedRef.current);
      };

      recognition.start();
      setMode('native');
      setInterimText('');
      setState('recording');
      return true;
    } catch {
      speechRef.current = null;
      return false;
    }
  }, [finalizeSpeech, onError, startAndroidBridgeSpeech]);

  const start = useCallback(async () => {
    if (
      startingRef.current
      || speechRef.current
      || (recorderRef.current && recorderRef.current.state !== 'inactive')
    ) {
      return;
    }
    abortedRef.current = false;

    // When no custom STT backend is configured, use native streaming dictation directly
    // instead of recording a blob and failing with HTTP 503.
    if (!backendAvailable) {
      if (startNativeSpeech()) {
        return;
      }
      onError?.('当前浏览器不支持免配置实时听写，请在设置中配置语音转写服务');
      setState('idle');
      return;
    }

    startingRef.current = true;
    const captureGen = ++captureGenRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (unmountedRef.current || abortedRef.current || captureGenRef.current !== captureGen) {
        stream.getTracks().forEach((t) => {
          try { t.stop(); } catch { /* ignore */ }
        });
        return;
      }
      streamRef.current = stream;

      // Official fix: stop cleanly when a microphone is unplugged or revoked mid-recording.
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (captureGenRef.current !== captureGen) return;
          const rec = recorderRef.current;
          if (rec && rec.state !== 'inactive') {
            try { rec.stop(); } catch { /* ignore */ }
          }
        }, { once: true });
      }

      const mimeType = pickMime();
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = rec;
      chunksRef.current = [];
      sendRef.current = false;

      rec.ondataavailable = (e) => {
        if (captureGenRef.current !== captureGen) return;
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      rec.onstop = async () => {
        if (captureGenRef.current !== captureGen) return;
        recorderRef.current = null;
        stopTracks();
        if (unmountedRef.current || abortedRef.current) {
          setInterimText('');
          setMode(null);
          setState('idle');
          return;
        }
        // Capture and clear the send intent for this stop before any async work.
        const shouldSend = sendRef.current;
        sendRef.current = false;
        const type = rec.mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type });
        if (blob.size < 800) {
          setMode(null);
          setState('idle');
          onError?.('录音时间太短');
          return;
        }
        setState('transcribing');
        try {
          const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
          const res = await transcribeVoice(blob, `recording.${ext}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          if (unmountedRef.current || abortedRef.current || captureGenRef.current !== captureGen) return;
          const text = String(data?.text || '').trim();
          if (text) onTranscript(text, shouldSend);
          else onError?.('未检测到语音内容');
        } catch (e) {
          if (!unmountedRef.current && !abortedRef.current && captureGenRef.current === captureGen) {
            onError?.(`语音转写失败: ${e instanceof Error ? e.message : String(e)}`);
          }
        } finally {
          if (!unmountedRef.current && captureGenRef.current === captureGen) {
            setInterimText('');
            setMode(null);
            setState('idle');
          }
        }
      };

      rec.start();
      setMode('backend');
      setInterimText('');
      setState('recording');
    } catch (e) {
      if (captureGenRef.current !== captureGen) return;
      recorderRef.current = null;
      stopTracks();
      if (unmountedRef.current || abortedRef.current) return;

      // Fall back to native streaming dictation if MediaRecorder fails.
      if (startNativeSpeech()) {
        return;
      }

      const err = e as { name?: string; message?: string };
      let msg = `麦克风错误: ${err?.message || e}`;
      if (err?.name === 'NotAllowedError') msg = '请先允许麦克风权限';
      else if (err?.name === 'NotFoundError') msg = '未检测到麦克风设备';
      onError?.(msg);
      setMode(null);
      setState('idle');
    } finally {
      startingRef.current = false;
    }
  }, [backendAvailable, onError, onTranscript, startNativeSpeech, stopTracks]);

  // Stop recording and wait for final words before committing/sending (tail-word protection).
  const stop = useCallback((opts?: { send?: boolean }) => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      sendRef.current = opts?.send ?? false;
      try { rec.stop(); } catch { /* ignore */ }
      return;
    }
    const speech = speechRef.current;
    if (speech) {
      sendRef.current = opts?.send ?? false;
      setState('transcribing');
      clearFlushTimer();
      speechFlushTimerRef.current = setTimeout(() => {
        finalizeSpeech(false);
      }, SPEECH_STOP_FLUSH_TIMEOUT_MS);
      try { speech.stop(); } catch {
        finalizeSpeech(false);
      }
    }
  }, [clearFlushTimer, finalizeSpeech]);

  const toggle = useCallback(() => {
    if (state === 'recording') stop();
    else if (state === 'idle') void start();
  }, [state, start, stop]);

  return { state, toggle, stop, cancel, interimText, mode };
}
