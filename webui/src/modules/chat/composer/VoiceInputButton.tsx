import { useTranslation } from 'react-i18next';
import { Mic, Square, Loader2, X } from 'lucide-react';

import { PromptInputButton } from '@/modules/chat/composer/PromptInput';
import type { VoiceInputState } from '@/shared/types';

type Props = {
  state: VoiceInputState;
  onToggle: () => void;
  errorMsg?: string | null;
  onDismissError?: () => void;
  mode?: 'native' | 'backend' | null;
};

// Rendered by chat's ChatComposer next to the send button.
// Push-to-talk / live-dictation mic button aligned with official Antigravity browser view.
export default function VoiceInputButton({
  state,
  onToggle,
  errorMsg,
  onDismissError,
  mode,
}: Props) {
  const { t } = useTranslation('chat');

  const icon =
    state === 'recording' ? (
      <Square className="text-red-500" />
    ) : state === 'transcribing' ? (
      <Loader2 className="animate-spin" />
    ) : (
      <Mic />
    );

  const tooltipText =
    state === 'recording'
      ? mode === 'native'
        ? t('voice.stopRecording', { defaultValue: '停止实时听写（Ctrl+M）' })
        : t('voice.stopRecording', { defaultValue: '停止录音（Ctrl+M）' })
      : state === 'transcribing'
        ? t('voice.transcribing', { defaultValue: '转写中…' })
        : t('voice.input', { defaultValue: '语音输入（Ctrl+M）' });

  return (
    <span className="relative inline-flex">
      {errorMsg && (
        <span
          role="alert"
          className="absolute bottom-full left-0 z-30 mb-2 inline-flex w-max max-w-[min(calc(100vw-4rem),20rem)] items-start gap-1.5 rounded-lg bg-red-600 px-2.5 py-1.5 text-left text-xs leading-4 text-white shadow-lg"
        >
          <span className="min-w-0 flex-1 whitespace-normal break-words">{errorMsg}</span>
          {onDismissError && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onDismissError();
              }}
              aria-label="关闭语音错误提示"
              className="mt-0.5 shrink-0 rounded p-0.5 hover:bg-white/20"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </span>
      )}
      <PromptInputButton
        tooltip={errorMsg ? undefined : { content: tooltipText }}
        onClick={(e: { preventDefault: () => void }) => {
          e.preventDefault();
          onToggle();
        }}
      >
        {icon}
      </PromptInputButton>
    </span>
  );
}
