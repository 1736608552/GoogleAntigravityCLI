import { useTranslation } from 'react-i18next';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { CornerLeftUp } from 'lucide-react';

import type { ChatMessage,
  ToolGroupItem,
  Project,
  ProjectSession,
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition } from '@/shared/types';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import { groupAgentExecutionSteps, isToolGroupItem } from '@/modules/chat/utils/toolGrouping';
import { useLazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';
import LazyMessageRow from '@/modules/chat/transcript/LazyMessageRow';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import ProviderSelectionEmptyState from '@/modules/chat/transcript/ProviderSelectionEmptyState';
import ToolGroupContainer from '@/modules/chat/transcript/ToolGroupContainer';
import LoadAllMessagesOverlay from '@/modules/chat/transcript/LoadAllMessagesOverlay';
import ChatExportMenu from '@/modules/chat/transcript/ChatExportMenu';

/**
 * How many of the newest rows mount with real content on the first commit,
 * before the lazy-row observer has had a chance to report what is actually
 * near the viewport. Covers a bit more than one screen of typical rows.
 */
type PinnedPrompt = {
  index: number;
  preview: string;
};

const PINNED_PROMPT_MAX_LENGTH = 90;

function formatPromptPreview(message: ChatMessage): string {
  const raw = String(message.content || '').replace(/\s+/g, ' ').trim();
  if (!raw) {
    if (message.images?.length || message.files?.length) {
      return '(attached media)';
    }
    return '';
  }
  return raw.length > PINNED_PROMPT_MAX_LENGTH ? `${raw.slice(0, PINNED_PROMPT_MAX_LENGTH)}…` : raw;
}

const INITIAL_MOUNTED_TAIL_ROWS = 30;

type ChatMessagesPaneProps = {
  scrollContainerRef: RefObject<HTMLDivElement>;
  onWheel: () => void;
  onTouchMove: () => void;
  isLoadingSessionMessages: boolean;
  /** True while the viewed session has an active provider run in flight. */
  isProcessing?: boolean;
  /** True while ChatComposer's floating activity/stop tab is rendered above the input. */
  hasActivityIndicator?: boolean;
  chatMessages: ChatMessage[];
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  setProvider: (provider: LLMProvider) => void;
  textareaRef: RefObject<HTMLTextAreaElement>;
  providerModels: Record<LLMProvider, string>;
  setProviderModel: (provider: LLMProvider, model: string) => void;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerModelActions: ProviderModelActions;
  providerModelsLoading: boolean;
  tasksEnabled: boolean;
  isTaskMasterInstalled: boolean | null;
  onShowAllTasks?: (() => void) | null;
  setInput: Dispatch<SetStateAction<string>>;
  isLoadingMoreMessages: boolean;
  hasMoreMessages: boolean;
  totalMessages: number;
  sessionMessagesCount: number;
  visibleMessageCount: number;
  visibleMessages: ChatMessage[];
  loadEarlierMessages: () => void;
  loadAllMessages: () => void;
  allMessagesLoaded: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  showLoadAllOverlay: boolean;
  createDiff: any;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  showRawParameters?: boolean;
  showThinking?: boolean;
  selectedProject: Project;
  /** Loads an already-sent message back into the composer; absent when the provider cannot re-run from a point. */
  onEditMessage?: (message: ChatMessage) => void;
  /** Branches the conversation into a new session ending at a message. */
  onForkFromMessage?: (message: ChatMessage) => void;
  /** Fetches the whole transcript for an export, which otherwise only sees the loaded page. */
  onLoadFullTranscript?: () => Promise<ChatMessage[]>;
};

function checkIsEndOfTask(
  items: (ChatMessage | ToolGroupItem)[],
  index: number,
  isProcessing: boolean
): boolean {
  const current = items[index];
  if (isToolGroupItem(current)) return false;
  if (current.type !== 'assistant' || current.isThinking || current.isToolUse) return false;
  if (!(current.content || '').trim()) return false;

  // Look ahead to see if another assistant message or tool (single or group) follows in the same task/turn
  for (let i = index + 1; i < items.length; i++) {
    const next = items[i];
    if (isToolGroupItem(next) || next.isToolUse || next.isThinking) {
      // Tool call, tool group, or thinking follows in this turn
      return false;
    }
    if (next.type === 'user') {
      // Reached the next user turn without intermediate tool calls or replies
      return true;
    }
    if (next.type === 'assistant' && (next.content || '').trim()) {
      // Another assistant response follows in this task
      return false;
    }
  }

  // At the tail of the message list: it is the end of the task only if not processing and not streaming
  return !isProcessing && !current.isStreaming;
}

/**
 * Rendered by chat's ChatInterface as the scrolling transcript: the message
 * list and tool groups, the export menu, the provider empty state and the
 * load-all-history overlay.
 */
function ChatMessagesPane({
  scrollContainerRef,
  onWheel,
  onTouchMove,
  isLoadingSessionMessages,
  isProcessing = false,
  hasActivityIndicator = false,
  chatMessages,
  selectedSession,
  currentSessionId,
  provider,
  setProvider,
  textareaRef,
  providerModels,
  setProviderModel,
  providerModelCatalog,
  providerModelActions,
  providerModelsLoading,
  tasksEnabled,
  isTaskMasterInstalled,
  onShowAllTasks,
  setInput,
  isLoadingMoreMessages,
  hasMoreMessages,
  totalMessages,
  sessionMessagesCount,
  visibleMessageCount,
  visibleMessages,
  loadEarlierMessages,
  loadAllMessages,
  allMessagesLoaded,
  isLoadingAllMessages,
  loadAllJustFinished,
  showLoadAllOverlay,
  createDiff,
  onEditMessage,
  onForkFromMessage,
  onLoadFullTranscript,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  selectedProject,
}: ChatMessagesPaneProps) {
  const { t } = useTranslation('chat');
  const lazyRows = useLazyRowObserver(scrollContainerRef);
  // Tracks the nearest scrolled-past user prompt so long replies keep their question pinned at top (CLI 1.6.4 behavior).
  const [pinnedPrompt, setPinnedPrompt] = useState<PinnedPrompt | null>(null);
  const groupedVisibleMessages = useMemo(
    () => groupAgentExecutionSteps(visibleMessages, Boolean(showThinking)),
    [visibleMessages, showThinking],
  );

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || chatMessages.length === 0) {
      setPinnedPrompt(null);
      return;
    }

    let rafId = 0;
    const updatePinnedPrompt = () => {
      rafId = 0;
      const containerTop = container.getBoundingClientRect().top;
      const promptNodes = container.querySelectorAll<HTMLElement>('[data-user-prompt-index]');
      let candidate: PinnedPrompt | null = null;

      for (const node of promptNodes) {
        const rect = node.getBoundingClientRect();
        // Only pin prompts whose bottom has scrolled above the top reading edge.
        if (rect.bottom < containerTop + 8) {
          const idx = Number(node.dataset.userPromptIndex);
          const preview = node.dataset.userPromptPreview || '';
          if (Number.isFinite(idx) && preview) {
            candidate = { index: idx, preview };
          }
        } else {
          break;
        }
      }

      setPinnedPrompt((prev) => {
        if (!prev && !candidate) return prev;
        if (prev && candidate && prev.index === candidate.index && prev.preview === candidate.preview) return prev;
        return candidate;
      });
    };

    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updatePinnedPrompt);
    };

    updatePinnedPrompt();
    container.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      container.removeEventListener('scroll', onScroll);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [chatMessages.length, groupedVisibleMessages, scrollContainerRef]);

  const handleJumpToPinnedPrompt = useCallback(() => {
    if (!pinnedPrompt || !scrollContainerRef.current) return;
    const node = scrollContainerRef.current.querySelector<HTMLElement>(
      `[data-user-prompt-index="${pinnedPrompt.index}"]`,
    );
    node?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [pinnedPrompt, scrollContainerRef]);

  // Stable, deterministic keys for the messages rendered this pass.
  //
  // A server refresh can replace source records with equivalent new objects, so
  // object identity is not a durable React key across pagination or hydration.
  // Deriving keys from this render's ordered messages (intrinsic key,
  // disambiguated by occurrence index on collision) preserves existing DOM
  // nodes and component state when older history is prepended.
  const messageKeyMap = useMemo(() => {
    const keys = new WeakMap<ChatMessage, string>();
    const occurrences = new Map<string, number>();
    const assign = (message: ChatMessage) => {
      const intrinsicKey = getIntrinsicMessageKey(message) ?? 'message-generated';
      const seen = occurrences.get(intrinsicKey) ?? 0;
      occurrences.set(intrinsicKey, seen + 1);
      keys.set(message, seen === 0 ? intrinsicKey : `${intrinsicKey}__${seen}`);
    };
    for (const item of groupedVisibleMessages) {
      if (isToolGroupItem(item)) {
        item.messages.forEach(assign);
      } else {
        assign(item);
      }
    }
    return keys;
  }, [groupedVisibleMessages]);

  const getMessageKey = useCallback(
    (message: ChatMessage) =>
      messageKeyMap.get(message) ?? getIntrinsicMessageKey(message) ?? 'message-generated',
    [messageKeyMap],
  );

  return (
    <div
      ref={scrollContainerRef}
      onWheel={onWheel}
      onTouchMove={onTouchMove}
      className={`chat-messages-pane relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden pt-3 sm:pt-4 ${
        hasActivityIndicator ? 'pb-16 sm:pb-20' : 'pb-4 sm:pb-5'
      }`}
    >
      {pinnedPrompt && chatMessages.length > 0 && (
        <div className="pointer-events-none sticky top-2 z-20 mx-auto -mb-2 flex w-full max-w-[54.25rem] px-4">
          <button
            type="button"
            data-testid="pinned-prompt-header"
            onClick={handleJumpToPinnedPrompt}
            className="pointer-events-auto flex w-full items-center gap-2 rounded-xl border border-border/60 bg-background/90 px-3 py-1.5 text-left text-xs text-muted-foreground shadow-sm backdrop-blur-md transition-colors hover:border-primary/40 hover:text-foreground"
            title="点击跳回此提问"
          >
            <CornerLeftUp className="h-3.5 w-3.5 shrink-0 text-primary/80" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{pinnedPrompt.preview}</span>
          </button>
        </div>
      )}
      {chatMessages.length > 0 && (
        <div className="mx-auto flex w-full max-w-[54.25rem] justify-end px-4 pb-1 pt-0.5">
          <ChatExportMenu
            messages={chatMessages}
            sessionTitle={selectedSession?.summary || selectedSession?.title}
            provider={provider}
            selectedProject={selectedProject}
            createDiff={createDiff}
            onLoadFullTranscript={onLoadFullTranscript}
          />
        </div>
      )}
      <div className="mx-auto w-full max-w-[54.25rem] space-y-3 px-4 sm:space-y-4">
      {(isLoadingSessionMessages || isProcessing) && chatMessages.length === 0 ? (
        <div className="mt-8 text-center text-gray-500 dark:text-gray-400">
          <div className="flex items-center justify-center space-x-2">
            <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
            <p>{t('session.loading.sessionMessages')}</p>
          </div>
        </div>
      ) : chatMessages.length === 0 ? (
        <ProviderSelectionEmptyState
          selectedSession={selectedSession}
          currentSessionId={currentSessionId}
          provider={provider}
          setProvider={setProvider}
          textareaRef={textareaRef}
          providerModels={providerModels}
          setProviderModel={setProviderModel}
          providerModelCatalog={providerModelCatalog}
          providerModelActions={providerModelActions}
          providerModelsLoading={providerModelsLoading}
          tasksEnabled={tasksEnabled}
          isTaskMasterInstalled={isTaskMasterInstalled}
          onShowAllTasks={onShowAllTasks}
          setInput={setInput}
        />
      ) : (
        <>
          {/* Loading indicator for older messages (hide when load-all is active) */}
          {isLoadingMoreMessages && !isLoadingAllMessages && !allMessagesLoaded && (
            <div className="py-3 text-center text-gray-500 dark:text-gray-400">
              <div className="flex items-center justify-center space-x-2">
                <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
                <p className="text-sm">{t('session.loading.olderMessages')}</p>
              </div>
            </div>
          )}

          {/* Indicator showing there are more messages to load (hide when all loaded) */}
          {hasMoreMessages && !isLoadingMoreMessages && !allMessagesLoaded && (
            <div className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {totalMessages > 0 && (
                <span>
                  {t('session.messages.showingOf', { shown: sessionMessagesCount, total: totalMessages })}{' '}
                  <span className="text-xs">{t('session.messages.scrollToLoad')}</span>
                </span>
              )}
            </div>
          )}

          <LoadAllMessagesOverlay
            showLoadAllOverlay={showLoadAllOverlay}
            isLoadingAllMessages={isLoadingAllMessages}
            loadAllJustFinished={loadAllJustFinished}
            totalMessages={totalMessages}
            onLoadAllMessages={loadAllMessages}
          />

          {/* Legacy message count indicator (for non-paginated view) */}
          {!hasMoreMessages && chatMessages.length > visibleMessageCount && (
            <div className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {t('session.messages.showingLast', { count: visibleMessageCount, total: chatMessages.length })} |
              <button className="ml-1 text-blue-600 underline hover:text-blue-700" onClick={loadEarlierMessages}>
                {t('session.messages.loadEarlier')}
              </button>
              {' | '}
              <button
                className="text-blue-600 underline hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
                onClick={loadAllMessages}
              >
                {t('session.messages.loadAll')}
              </button>
            </div>
          )}

          {(() => {
            let prevMessage: ChatMessage | null = null;
            const rowCount = groupedVisibleMessages.length;

            // Identify the last user turn and the final tool group in that turn so older
            // conversations never revert to "running" when a new turn begins.
            let lastUserIndex = -1;
            let lastToolGroupIndex = -1;
            for (let i = 0; i < rowCount; i++) {
              const entry = groupedVisibleMessages[i];
              if (!isToolGroupItem(entry) && entry.type === 'user') {
                lastUserIndex = i;
              }
              if (isToolGroupItem(entry)) {
                lastToolGroupIndex = i;
              }
            }

            const hasFinalAssistantReplyAfterLastGroup =
              lastToolGroupIndex >= 0
              && groupedVisibleMessages.slice(lastToolGroupIndex + 1).some(
                (entry) =>
                  !isToolGroupItem(entry)
                  && entry.type === 'assistant'
                  && !entry.isThinking
                  && !entry.isToolUse
                  && !entry.isStreaming
                  && Boolean((entry.content || '').trim()),
              );

            return groupedVisibleMessages.map((item, index) => {
              // Rows near the tail mount their content on first commit so the
              // initial scroll-to-bottom measures real heights; older rows
              // start as placeholders and mount when scrolled toward.
              const initiallyNearViewport = index >= rowCount - INITIAL_MOUNTED_TAIL_ROWS;

              if (isToolGroupItem(item)) {
                const groupPrevMessage = prevMessage;
                prevMessage = item.messages[item.messages.length - 1] || prevMessage;

                const isCurrentActiveGroup =
                  Boolean(isProcessing)
                  && index === lastToolGroupIndex
                  && index > lastUserIndex
                  && !hasFinalAssistantReplyAfterLastGroup;

                return (
                  <LazyMessageRow
                    key={`tool-group-${getMessageKey(item.messages[0])}`}
                    lazyRows={lazyRows}
                    timestamp={item.timestamp}
                    initiallyNearViewport={initiallyNearViewport}
                  >
                    <ToolGroupContainer
                      group={item}
                      prevMessage={groupPrevMessage}
                      createDiff={createDiff}
                      getMessageKey={getMessageKey}
                      onFileOpen={onFileOpen}
                      onShowSettings={onShowSettings}
                      onGrantToolPermission={onGrantToolPermission}
                      showRawParameters={showRawParameters}
                      showPetPerch={
                        index ===
                        groupedVisibleMessages.reduce(
                          (lastIdx, entry, entryIdx) => (isToolGroupItem(entry) ? entryIdx : lastIdx),
                          -1,
                        )
                      }
                      showThinking={showThinking}
                      selectedProject={selectedProject}
                      provider={provider}
                      isSessionProcessing={isCurrentActiveGroup}
                    />
                  </LazyMessageRow>
                );
              }

              const messagePrevMessage = prevMessage;
              prevMessage = item;

              const isEndOfTask = checkIsEndOfTask(groupedVisibleMessages, index, Boolean(isProcessing));

              const promptPreview = item.type === 'user' ? formatPromptPreview(item) : '';

              return (
                <LazyMessageRow
                  key={getMessageKey(item)}
                  lazyRows={lazyRows}
                  timestamp={item.timestamp}
                  initiallyNearViewport={initiallyNearViewport}
                >
                  <div
                    data-user-prompt-index={item.type === 'user' && promptPreview ? index : undefined}
                    data-user-prompt-preview={item.type === 'user' && promptPreview ? promptPreview : undefined}
                  >
                    <MessageComponent
                      message={item}
                      prevMessage={messagePrevMessage}
                      createDiff={createDiff}
                      onFileOpen={onFileOpen}
                      onShowSettings={onShowSettings}
                      onGrantToolPermission={onGrantToolPermission}
                      showRawParameters={showRawParameters}
                      showThinking={showThinking}
                      selectedProject={selectedProject}
                      provider={provider}
                      isEndOfTask={isEndOfTask}
                      onEditMessage={onEditMessage}
                      onForkFromMessage={onForkFromMessage}
                    />
                  </div>
                </LazyMessageRow>
              );
            });
          })()}
        </>
      )}
      </div>
    </div>
  );
}

export default memo(ChatMessagesPane);
