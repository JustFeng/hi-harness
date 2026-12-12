import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type {
  ChatMessage,
  ConversationArtifact,
  RuntimeApproval,
  RuntimeUserInputAnswers,
  RuntimeUserInputRequest,
} from '@hi-harness/contracts';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { EmptyState, ErrorState, HaiAvatar, LoadingState, MobileIcon } from '../../ui';
import type { FailedSendItem } from '../../state/app-state';
import {
  AssistantMessage,
  FailedSendBubble,
  OptimisticUserBubble,
  StreamingAssistantBlock,
  UserMessageBubble,
  type OptimisticUserMessageItem,
} from './MessageItem';

export interface MessageListHandle {
  scrollToBottom(animated?: boolean): void;
}

/**
 * Single canonical MessageList shared by LiveChatScreen and UiWorkbenchScreen (UI-01).
 *
 * Preserves the reader's scroll position when reading earlier messages or loading older pages:
 * automatic follow-to-bottom triggers ONLY while the reader is already near the bottom (`< 120px`)
 * and not actively loading an earlier page.
 */
export function MessageList({
  listRef,
  messages,
  artifacts = [],
  optimisticSends = [],
  failedSends = [],
  assistantName,
  loading = false,
  error = null,
  onRetryLoad,
  hasEarlier = false,
  loadingEarlier = false,
  onLoadEarlier,
  isRunning = false,
  runStatus = 'running',
  streamingText = '',
  pendingApprovals = [],
  submittingApproval = false,
  onApprovalDecision,
  userInputRequests = [],
  submittingInput = false,
  onSubmitUserInput,
  onLongPressMessage,
  onCopyMessage,
  onOpenArtifact,
  onViewSteps,
  onRetryFailedSend,
  onDismissFailedSend,
}: {
  listRef?: Ref<MessageListHandle>;
  messages: readonly ChatMessage[];
  artifacts?: readonly ConversationArtifact[];
  optimisticSends?: readonly OptimisticUserMessageItem[];
  failedSends?: readonly FailedSendItem[];
  assistantName: string;
  loading?: boolean;
  error?: string | null;
  onRetryLoad?: (() => void) | undefined;
  hasEarlier?: boolean;
  loadingEarlier?: boolean;
  onLoadEarlier?: (() => void) | undefined;
  isRunning?: boolean;
  runStatus?: 'running' | 'awaiting_approval';
  streamingText?: string;
  pendingApprovals?: readonly RuntimeApproval[];
  submittingApproval?: boolean;
  onApprovalDecision?: (approvalId: string, decision: 'allow' | 'deny' | 'allow-always') => void;
  userInputRequests?: readonly (RuntimeUserInputRequest & { runId: string })[];
  submittingInput?: boolean;
  onSubmitUserInput?: (runId: string, requestId: string, answers: RuntimeUserInputAnswers) => void;
  onLongPressMessage?: ((message: ChatMessage) => void) | undefined;
  onCopyMessage?: ((message: ChatMessage) => void) | undefined;
  onOpenArtifact?: ((artifact: ConversationArtifact) => void) | undefined;
  onViewSteps?: ((runId?: string) => void) | undefined;
  onRetryFailedSend?: ((clientMessageId: string) => void) | undefined;
  onDismissFailedSend?: ((clientMessageId: string) => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const scrollRef = useRef<ScrollView>(null);
  const nearBottomRef = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);

  useImperativeHandle(listRef, () => ({
    scrollToBottom(animated = true) {
      nearBottomRef.current = true;
      setShowScrollToBottom(false);
      scrollRef.current?.scrollToEnd({ animated });
    },
  }));

  return (
    <View style={styles.flex}>
      <ScrollView
        ref={scrollRef}
        nestedScrollEnabled
        maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        style={styles.flex}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: theme.spacing.lg,
            paddingTop: theme.spacing.sm,
            paddingBottom: theme.spacing.xl,
          },
        ]}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={100}
        onScroll={(event) => {
          const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
          const distanceFromBottom =
            contentSize.height - (contentOffset.y + layoutMeasurement.height);
          nearBottomRef.current = distanceFromBottom < 120;
          setShowScrollToBottom(distanceFromBottom > 240);
        }}
        onContentSizeChange={() => {
          if (nearBottomRef.current && !loadingEarlier) {
            scrollRef.current?.scrollToEnd({ animated: false });
          }
        }}
      >
        {hasEarlier && onLoadEarlier ? (
          <Pressable
            onPress={onLoadEarlier}
            disabled={loadingEarlier}
            style={styles.loadEarlierBtn}
            accessibilityRole="button"
          >
            {loadingEarlier ? (
              <ActivityIndicator size="small" color={theme.colors.inkMuted} />
            ) : (
              <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                {t('chat.loadEarlier')}
              </Text>
            )}
          </Pressable>
        ) : null}

        {loading && messages.length === 0 ? (
          <LoadingState label={t('common.loading')} />
        ) : error && messages.length === 0 ? (
          <ErrorState message={error} onRetry={onRetryLoad} />
        ) : messages.length === 0 &&
          optimisticSends.length === 0 &&
          failedSends.length === 0 &&
          !isRunning &&
          !streamingText ? (
          <View style={styles.emptyWrap}>
            <HaiAvatar size={48} />
            <EmptyState title={t('chat.emptyMain', { assistant: assistantName })} />
          </View>
        ) : null}

        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <UserMessageBubble
                key={msg.id}
                message={msg}
                onLongPress={onLongPressMessage ? () => onLongPressMessage(msg) : undefined}
              />
            );
          }
          const msgArtifacts = artifacts.filter((art) => msg.runId && art.runId === msg.runId);
          return (
            <AssistantMessage
              key={msg.id}
              message={msg}
              assistantName={assistantName}
              artifacts={msgArtifacts}
              onOpenArtifact={onOpenArtifact}
              onViewSteps={msg.runId && onViewSteps ? () => onViewSteps(msg.runId) : undefined}
              onCopy={onCopyMessage ? () => onCopyMessage(msg) : undefined}
              onLongPress={onLongPressMessage ? () => onLongPressMessage(msg) : undefined}
            />
          );
        })}

        {optimisticSends.map((pending) => (
          <OptimisticUserBubble key={pending.clientMessageId} item={pending} />
        ))}

        {failedSends.map((failed) => (
          <FailedSendBubble
            key={failed.clientMessageId}
            item={failed}
            onRetry={() => onRetryFailedSend?.(failed.clientMessageId)}
            onDismiss={() => onDismissFailedSend?.(failed.clientMessageId)}
          />
        ))}

        {isRunning ? (
          <StreamingAssistantBlock
            assistantName={assistantName}
            status={runStatus}
            streamingText={streamingText}
            pendingApprovals={pendingApprovals}
            submittingApproval={submittingApproval}
            onApprovalDecision={onApprovalDecision}
            userInputRequests={userInputRequests}
            submittingInput={submittingInput}
            onSubmitUserInput={onSubmitUserInput}
            onViewSteps={onViewSteps ? () => onViewSteps(undefined) : undefined}
          />
        ) : null}
      </ScrollView>

      {showScrollToBottom ? (
        <Pressable
          onPress={() => {
            nearBottomRef.current = true;
            setShowScrollToBottom(false);
            scrollRef.current?.scrollToEnd({ animated: true });
          }}
          accessibilityRole="button"
          accessibilityLabel={t('common.scrollToBottom')}
          style={[
            styles.scrollBottomBtn,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.borderStrong,
              borderRadius: theme.radius.pill,
            },
          ]}
        >
          <MobileIcon name="arrow-down" size={16} color={theme.colors.inkStrong} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
  },
  loadEarlierBtn: {
    alignSelf: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 56,
  },
  scrollBottomBtn: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    width: 36,
    height: 36,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
