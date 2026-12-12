import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import type {
  ChatMessage,
  ConversationArtifact,
  ConversationRun,
  MessageQuoteInput,
  MessageReference,
  RuntimePermission,
} from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useChatCoordinator } from '../../session/chat-coordinator';
import {
  AppBar,
  AppBottomSheet,
  HaiAvatar,
  IconButton,
  ListRow,
  MobileIcon,
  StatusLabel,
} from '../../ui';
import { MarkdownView } from '../../ui/MarkdownView';
import { LiveApprovalCard, LiveUserInputCard } from './LiveApprovalCard';
import { MessageAttachmentsRow } from './AttachmentView';
import { ReferenceChatSheet } from './SidechatSheets';
import {
  derivePendingApprovals,
  deriveRunSteps,
  deriveStreamingText,
  formatShortTime,
  visibleChatMessages,
} from './chat-projection';

export interface PendingAttachmentChip {
  readonly attachmentId: string;
  readonly name: string;
  readonly kind: 'image' | 'file';
}

export function LiveChatScreen({
  onOpenDrawer,
  onOpenSchedules,
  onOpenArtifact,
  onPickPhoto,
  onPickFile,
  pendingAttachments = [],
  onRemovePendingAttachment,
  uploadingAttachment = false,
}: {
  onOpenDrawer(): void;
  onOpenSchedules?(): void;
  onOpenArtifact?(conversationId: string, artifact: ConversationArtifact): void;
  onPickPhoto?(): void;
  onPickFile?(): void;
  pendingAttachments?: readonly PendingAttachmentChip[];
  onRemovePendingAttachment?(attachmentId: string): void;
  uploadingAttachment?: boolean;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const { session, isOfflineBrowsing, isNetworkOnline, retryLastConnection } = useConnection();
  const {
    target,
    snapshot,
    loading,
    loadingEarlier,
    syncState,
    chatError,
    profiles,
    models,
    draft,
    optimisticSends,
    failedSends,
    setDraft,
    refreshCurrentChat,
    loadEarlierMessages,
    sendMessage,
    retryFailedSend,
    dismissFailedSend,
    steerRun,
    interruptRun,
    respondApproval,
    respondUserInput,
    selectRuntime,
    fetchRunDetail,
    loadReferenceSources,
    listReferenceSessions,
    prepareReference,
  } = useChatCoordinator();

  const scrollRef = useRef<ScrollView | null>(null);
  const nearBottomRef = useRef(true);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [expandedUserIds, setExpandedUserIds] = useState<Record<string, boolean>>({});
  const [actionMessage, setActionMessage] = useState<ChatMessage | null>(null);
  const [activeQuote, setActiveQuote] = useState<{
    input: MessageQuoteInput;
    previewText: string;
  } | null>(null);
  const [references, setReferences] = useState<MessageReference[]>([]);

  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [refSheetOpen, setRefSheetOpen] = useState(false);
  const [optionsSheetOpen, setOptionsSheetOpen] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [harnessSheetOpen, setHarnessSheetOpen] = useState(false);
  const [permissionSheetOpen, setPermissionSheetOpen] = useState(false);
  const [confirmFullTap, setConfirmFullTap] = useState(false);
  const [artifactsSheetOpen, setArtifactsSheetOpen] = useState(false);

  const [stepsSheetOpen, setStepsSheetOpen] = useState(false);
  const [stepsRunId, setStepsRunId] = useState<string | undefined>(undefined);
  const [runDetail, setRunDetail] = useState<ConversationRun | null>(null);
  const [loadingRunDetail, setLoadingRunDetail] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});

  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [submittingInput, setSubmittingInput] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 2200);
  }, []);

  const visibleMessages = useMemo(() => visibleChatMessages(snapshot), [snapshot]);
  const pendingApprovals = useMemo(() => derivePendingApprovals(snapshot), [snapshot]);
  const streamingText = useMemo(() => deriveStreamingText(snapshot), [snapshot]);
  const isRunning = Boolean(
    snapshot && ['queued', 'starting', 'running', 'awaiting_approval'].includes(snapshot.status),
  );

  const activeAgent = useMemo(
    () => session?.agents.find((a) => a.agentId === session.agentId),
    [session],
  );
  const assistantDisplayName = activeAgent?.name || t('assistantName');

  const headerTitle = useMemo(() => {
    if (target.kind === 'main') return t('nav.mainChat');
    if (target.kind === 'goal') return target.title || snapshot?.title || t('nav.goalChats');
    return snapshot?.title || target.title || t('nav.sideChats');
  }, [snapshot?.title, t, target]);

  const activePermission: RuntimePermission = snapshot?.permission ?? 'auto';
  const activeModelLabel = snapshot?.model?.id || snapshot?.kind || 'default';
  const activeProfileKind = snapshot?.kind ?? profiles[0]?.kind ?? 'codex';

  const openRunSteps = useCallback(
    (runId?: string) => {
      const rid = runId ?? snapshot?.runId ?? snapshot?.runs?.[snapshot.runs.length - 1]?.runId;
      setStepsRunId(rid);
      setRunDetail(null);
      setExpandedSteps({});
      setStepsSheetOpen(true);
      if (rid) {
        setLoadingRunDetail(true);
        void fetchRunDetail(rid)
          .then((detail) => setRunDetail(detail))
          .finally(() => setLoadingRunDetail(false));
      }
    },
    [fetchRunDetail, snapshot?.runId, snapshot?.runs],
  );

  const derivedSteps = useMemo(
    () => deriveRunSteps(snapshot, runDetail, stepsRunId),
    [runDetail, snapshot, stepsRunId],
  );

  useEffect(() => {
    if (visibleMessages.length > 0 || streamingText) {
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 80);
    }
  }, [visibleMessages.length, streamingText, pendingApprovals.length]);

  const handleSubmitComposer = async () => {
    const trimmed = draft.trim();
    if (isRunning && !trimmed && !pendingAttachments.length) {
      await interruptRun();
      return;
    }
    if (!trimmed && !pendingAttachments.length) return;

    if (isRunning && trimmed && !pendingAttachments.length) {
      const ok = await steerRun(trimmed);
      if (ok) setDraft('');
      return;
    }

    const attachmentIds = pendingAttachments.map((a) => a.attachmentId);
    const prevDraft = draft;
    const prevQuote = activeQuote;
    const prevRefs = references;

    setDraft('');
    setActiveQuote(null);
    setReferences([]);
    for (const att of pendingAttachments) {
      onRemovePendingAttachment?.(att.attachmentId);
    }

    const ok = await sendMessage({
      text: trimmed,
      quote: prevQuote?.input,
      quotePreviewText: prevQuote?.previewText,
      references: prevRefs.length ? prevRefs : undefined,
      attachmentIds: attachmentIds.length ? attachmentIds : undefined,
    });
    if (!ok) {
      showToast(t('chat.sendFailed'));
      // Keep original text accessible via the failed retry bubble (no duplicate draft overwrite)
      void prevDraft;
    }
  };

  const handlePermissionPick = async (permission: RuntimePermission) => {
    if (!snapshot) return;
    if (permission === 'full' && !confirmFullTap) {
      setConfirmFullTap(true);
      return;
    }
    setConfirmFullTap(false);
    setPermissionSheetOpen(false);
    try {
      await selectRuntime({
        profileId: snapshot.profileId,
        model: snapshot.model ?? null,
        permission,
      });
    } catch {
      showToast(t('connect.failedGeneric'));
    }
  };

  const permissionLabel =
    activePermission === 'ask'
      ? t('chat.permission.ask')
      : activePermission === 'full'
        ? t('chat.permission.full')
        : t('chat.permission.auto');

  const permissionIcon =
    activePermission === 'full'
      ? 'shield-alert'
      : activePermission === 'ask'
        ? 'shield'
        : 'shield-check';

  const canPressSend = Boolean(
    !isOfflineBrowsing &&
      !uploadingAttachment &&
      (draft.trim() || pendingAttachments.length > 0 || isRunning),
  );

  return (
    <SafeAreaView
      edges={['top', 'bottom']}
      style={[styles.root, { backgroundColor: theme.colors.canvas }]}
    >
      <AppBar
        title={headerTitle}
        titleDropdown
        onTitlePress={() => setOptionsSheetOpen(true)}
        left={<IconButton icon="menu" accessibilityLabel="Menu" onPress={onOpenDrawer} />}
        right={
          <IconButton
            icon="history"
            accessibilityLabel={t('chat.viewSteps')}
            onPress={() => openRunSteps()}
          />
        }
      />

      {isOfflineBrowsing || (!isNetworkOnline && syncState !== 'connected') ? (
        <View style={[styles.banner, { backgroundColor: theme.colors.drawerActive }]}>
          <MobileIcon name="wifi-off" size={14} color={theme.colors.calloutBar} />
          <Text style={[styles.bannerText, styles.flex, { color: theme.colors.inkSecondary }]}>
            {t('connect.offlineBanner')}
          </Text>
          {isNetworkOnline && isOfflineBrowsing ? (
            <Pressable
              onPress={() => void retryLastConnection()}
              style={({ pressed }) => [styles.bannerRetryBtn, pressed && { opacity: 0.7 }]}
            >
              <Text style={[styles.bannerRetryText, { color: theme.colors.inkStrong }]}>
                {t('common.retry')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : syncState === 'reconnecting' ? (
        <View style={[styles.banner, { backgroundColor: theme.colors.surfaceSubtle }]}>
          <ActivityIndicator size="small" color={theme.colors.inkMuted} />
          <Text style={[styles.bannerText, { color: theme.colors.inkMuted }]}>
            {t('connect.reconnectingBanner')}
          </Text>
        </View>
      ) : null}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
        <View style={styles.flex}>
          <ScrollView
            ref={scrollRef}
            style={styles.flex}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={100}
            onScroll={(e) => {
              const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
              const distanceFromBottom =
                contentSize.height - (contentOffset.y + layoutMeasurement.height);
              const isNear = distanceFromBottom < 120;
              nearBottomRef.current = isNear;
              setShowScrollToBottom(distanceFromBottom > 240);
            }}
            onContentSizeChange={() => {
              if (nearBottomRef.current && !loadingEarlier) {
                scrollRef.current?.scrollToEnd({ animated: false });
              }
            }}
          >
            {snapshot?.hasEarlier ? (
              <Pressable
                onPress={() => void loadEarlierMessages()}
                disabled={loadingEarlier}
                style={styles.loadEarlierBtn}
                accessibilityRole="button"
              >
                {loadingEarlier ? (
                  <ActivityIndicator size="small" color={theme.colors.inkMuted} />
                ) : (
                  <Text style={[styles.loadEarlierText, { color: theme.colors.inkMuted }]}>
                    {t('chat.loadEarlier')}
                  </Text>
                )}
              </Pressable>
            ) : null}

            {loading && visibleMessages.length === 0 ? (
              <View style={styles.emptyState}>
                <ActivityIndicator size="small" color={theme.colors.inkMuted} />
              </View>
            ) : chatError && visibleMessages.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptySubtitle, { color: theme.colors.danger }]}>
                  {chatError}
                </Text>
                <Pressable onPress={() => void refreshCurrentChat()} style={styles.retryInline}>
                  <Text style={[styles.retryInlineText, { color: theme.colors.inkStrong }]}>
                    {t('common.retry')}
                  </Text>
                </Pressable>
              </View>
            ) : visibleMessages.length === 0 && optimisticSends.length === 0 && !streamingText ? (
              <View style={styles.emptyState}>
                <HaiAvatar size={48} />
                <Text style={[styles.emptySubtitle, { color: theme.colors.inkMuted }]}>
                  {t('chat.emptyMain', { assistant: assistantDisplayName })}
                </Text>
              </View>
            ) : null}

            {visibleMessages.map((msg) => {
              if (msg.role === 'user') {
                const isLong = msg.text.length > 220;
                const expanded = Boolean(expandedUserIds[msg.id]);
                return (
                  <View key={msg.id} style={styles.userRow}>
                    <Pressable
                      onLongPress={() => setActionMessage(msg)}
                      style={[styles.userBubble, { backgroundColor: theme.colors.userBubble }]}
                    >
                      {msg.quote ? (
                        <View
                          style={[
                            styles.quoteInsideBubble,
                            { borderLeftColor: theme.colors.calloutBar },
                          ]}
                        >
                          <Text
                            numberOfLines={2}
                            style={[styles.quoteText, { color: theme.colors.inkMuted }]}
                          >
                            {msg.quote.text}
                          </Text>
                        </View>
                      ) : null}
                      {msg.references?.length ? (
                        <View style={styles.refChipsRow}>
                          {msg.references.map((ref, idx) => (
                            <View
                              key={idx}
                              style={[
                                styles.refChip,
                                {
                                  backgroundColor: theme.colors.surface,
                                  borderColor: theme.colors.border,
                                },
                              ]}
                            >
                              <MobileIcon
                                name="reference-chat"
                                size={12}
                                color={theme.colors.inkMuted}
                              />
                              <Text
                                numberOfLines={1}
                                style={[styles.refChipText, { color: theme.colors.inkSecondary }]}
                              >
                                {ref.title}
                              </Text>
                            </View>
                          ))}
                        </View>
                      ) : null}
                      {msg.attachments?.length ? (
                        <MessageAttachmentsRow attachments={msg.attachments} />
                      ) : null}
                      {msg.text ? (
                        <Text
                          numberOfLines={isLong && !expanded ? 4 : undefined}
                          style={[styles.userText, { color: theme.colors.inkStrong }]}
                        >
                          {msg.text}
                        </Text>
                      ) : null}
                      {isLong ? (
                        <Pressable
                          onPress={() =>
                            setExpandedUserIds((prev) => ({ ...prev, [msg.id]: !expanded }))
                          }
                          style={styles.showMoreBtn}
                        >
                          <Text style={[styles.showMoreText, { color: theme.colors.inkMuted }]}>
                            {expanded ? t('chat.showLess') : t('chat.showMore')}
                          </Text>
                          <MobileIcon name="chevron-down" size={12} color={theme.colors.inkMuted} />
                        </Pressable>
                      ) : null}
                    </Pressable>
                  </View>
                );
              }

              const msgArtifacts =
                snapshot?.artifacts?.filter((art) => msg.runId && art.runId === msg.runId) ?? [];

              return (
                <Pressable
                  key={msg.id}
                  onLongPress={() => setActionMessage(msg)}
                  style={styles.assistantBlock}
                >
                  <View style={styles.assistantMeta}>
                    <HaiAvatar size={22} />
                    <Text style={[styles.assistantName, { color: theme.colors.inkStrong }]}>
                      {assistantDisplayName}
                    </Text>
                    <Text style={[styles.assistantTime, { color: theme.colors.inkFaint }]}>
                      {formatShortTime(msg.createdAt)}
                    </Text>
                  </View>

                  <MarkdownView content={msg.text} />

                  {msgArtifacts.length > 0 ? (
                    <View style={styles.artifactList}>
                      {msgArtifacts.map((artifact) => (
                        <Pressable
                          key={artifact.id}
                          onPress={() =>
                            snapshot && onOpenArtifact?.(snapshot.conversationId, artifact)
                          }
                          style={[
                            styles.artifactCard,
                            {
                              backgroundColor: theme.colors.surfaceSubtle,
                              borderColor: theme.colors.border,
                            },
                          ]}
                        >
                          <MobileIcon name="file" size={16} color={theme.colors.calloutBar} />
                          <View style={styles.flex}>
                            <Text
                              numberOfLines={1}
                              style={[styles.artifactTitle, { color: theme.colors.inkStrong }]}
                            >
                              {artifact.title}
                            </Text>
                            {artifact.summary ? (
                              <Text
                                numberOfLines={1}
                                style={[styles.artifactSummary, { color: theme.colors.inkMuted }]}
                              >
                                {artifact.summary}
                              </Text>
                            ) : null}
                          </View>
                          <MobileIcon
                            name="chevron-right"
                            size={15}
                            color={theme.colors.inkMuted}
                          />
                        </Pressable>
                      ))}
                    </View>
                  ) : null}

                  <View style={styles.assistantFooter}>
                    <View style={styles.assistantFooterLeft}>
                      <StatusLabel tone="success" label={t('chat.completed')} />
                      {msg.runId ? (
                        <Pressable
                          onPress={() => openRunSteps(msg.runId)}
                          style={styles.viewStepsBtn}
                          accessibilityRole="button"
                        >
                          <Text style={[styles.viewStepsLabel, { color: theme.colors.inkMuted }]}>
                            {t('chat.viewSteps')}
                          </Text>
                          <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
                        </Pressable>
                      ) : null}
                    </View>
                    <IconButton
                      icon="copy"
                      size={16}
                      color={theme.colors.inkMuted}
                      accessibilityLabel={t('chat.sheet.copyText')}
                      onPress={() => {
                        void Clipboard.setStringAsync(msg.text);
                        showToast(t('chat.copied'));
                      }}
                    />
                  </View>
                </Pressable>
              );
            })}

            {optimisticSends.map((pending) => (
              <View key={pending.clientMessageId} style={styles.userRow}>
                <View
                  style={[
                    styles.userBubble,
                    { backgroundColor: theme.colors.userBubble, opacity: 0.72 },
                  ]}
                >
                  <Text style={[styles.userText, { color: theme.colors.inkStrong }]}>
                    {pending.text}
                  </Text>
                </View>
              </View>
            ))}

            {failedSends.map((failed) => (
              <View key={failed.clientMessageId} style={styles.userRow}>
                <View
                  style={[
                    styles.userBubble,
                    {
                      backgroundColor: theme.colors.dangerSoft,
                      borderWidth: 1,
                      borderColor: theme.colors.dangerBorder,
                    },
                  ]}
                >
                  <Text style={[styles.userText, { color: theme.colors.inkStrong }]}>
                    {failed.text}
                  </Text>
                  <View style={styles.failedActions}>
                    <Pressable
                      onPress={() => void retryFailedSend(failed.clientMessageId)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.failedRetry, { color: theme.colors.danger }]}>
                        {t('chat.retry')}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => dismissFailedSend(failed.clientMessageId)}
                      accessibilityRole="button"
                    >
                      <Text style={[styles.failedDismiss, { color: theme.colors.inkMuted }]}>
                        {t('common.delete')}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              </View>
            ))}

            {isRunning ? (
              <View style={styles.assistantBlock}>
                <View style={styles.assistantMeta}>
                  <HaiAvatar size={22} />
                  <Text style={[styles.assistantName, { color: theme.colors.inkStrong }]}>
                    {assistantDisplayName}
                  </Text>
                  <StatusLabel
                    tone={snapshot?.status === 'awaiting_approval' ? 'warning' : 'neutral'}
                    label={
                      snapshot?.status === 'awaiting_approval'
                        ? t('chat.waitingApproval')
                        : t('chat.running')
                    }
                  />
                </View>

                {streamingText ? <MarkdownView content={streamingText} /> : null}

                {pendingApprovals.map((approval) => (
                  <LiveApprovalCard
                    key={approval.id}
                    approval={approval}
                    submitting={submittingApproval}
                    onDecision={(decision) => {
                      setSubmittingApproval(true);
                      void respondApproval(approval.id, decision)
                        .then(() =>
                          showToast(
                            decision === 'deny'
                              ? t('chat.approval.deniedNotice')
                              : t('chat.approval.approvedNotice'),
                          ),
                        )
                        .finally(() => setSubmittingApproval(false));
                    }}
                  />
                ))}

                {snapshot?.userInputRequests?.slice(0, 1).map((req) => (
                  <LiveUserInputCard
                    key={req.id}
                    request={req}
                    submitting={submittingInput}
                    onSubmit={(answers) => {
                      setSubmittingInput(true);
                      void respondUserInput(req.runId, req.id, answers).finally(() =>
                        setSubmittingInput(false),
                      );
                    }}
                  />
                ))}

                <Pressable
                  onPress={() => openRunSteps(snapshot?.runId)}
                  style={styles.viewStepsBtn}
                >
                  <Text style={[styles.viewStepsLabel, { color: theme.colors.inkMuted }]}>
                    {t('chat.viewSteps')}
                  </Text>
                  <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
                </Pressable>
              </View>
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
              accessibilityLabel="Scroll to bottom"
              style={[
                styles.scrollBottomBtn,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.borderStrong,
                },
              ]}
            >
              <MobileIcon name="arrow-down" size={16} color={theme.colors.inkStrong} />
            </Pressable>
          ) : null}
        </View>

        {toast ? (
          <View style={[styles.toastPill, { backgroundColor: theme.colors.primaryButton }]}>
            <Text style={[styles.toastText, { color: theme.colors.primaryButtonText }]}>
              {toast}
            </Text>
          </View>
        ) : null}

        <View style={[styles.composerOuter, { backgroundColor: theme.colors.canvas }]}>
          {activeQuote ? (
            <View
              style={[
                styles.quoteBar,
                { backgroundColor: theme.colors.surfaceSubtle, borderColor: theme.colors.border },
              ]}
            >
              <View style={styles.flex}>
                <Text style={[styles.quoteBarLabel, { color: theme.colors.inkMuted }]}>
                  {t('chat.quoting')}
                </Text>
                <Text
                  numberOfLines={1}
                  style={[styles.quoteBarText, { color: theme.colors.inkSecondary }]}
                >
                  {activeQuote.previewText}
                </Text>
              </View>
              <IconButton
                icon="close"
                size={15}
                accessibilityLabel={t('common.close')}
                onPress={() => setActiveQuote(null)}
              />
            </View>
          ) : null}

          {references.length > 0 || pendingAttachments.length > 0 || uploadingAttachment ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.chipsScroll}
            >
              {uploadingAttachment ? (
                <View
                  style={[
                    styles.composerChip,
                    {
                      backgroundColor: theme.colors.surfaceSubtle,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <ActivityIndicator size="small" color={theme.colors.inkMuted} />
                  <Text style={[styles.composerChipText, { color: theme.colors.inkMuted }]}>
                    {t('chat.uploading')}
                  </Text>
                </View>
              ) : null}
              {pendingAttachments.map((att) => (
                <View
                  key={att.attachmentId}
                  style={[
                    styles.composerChip,
                    {
                      backgroundColor: theme.colors.surfaceSubtle,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <MobileIcon
                    name={att.kind === 'image' ? 'photo' : 'file'}
                    size={13}
                    color={theme.colors.inkSecondary}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.composerChipText, { color: theme.colors.ink }]}
                  >
                    {att.name}
                  </Text>
                  <Pressable onPress={() => onRemovePendingAttachment?.(att.attachmentId)}>
                    <MobileIcon name="close" size={12} color={theme.colors.inkMuted} />
                  </Pressable>
                </View>
              ))}
              {references.map((ref, idx) => (
                <View
                  key={`${ref.sourceId}-${ref.id}-${idx}`}
                  style={[
                    styles.composerChip,
                    {
                      backgroundColor: theme.colors.surfaceSubtle,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <MobileIcon name="reference-chat" size={13} color={theme.colors.inkSecondary} />
                  <Text
                    numberOfLines={1}
                    style={[styles.composerChipText, { color: theme.colors.ink }]}
                  >
                    {ref.title}
                  </Text>
                  <Pressable
                    onPress={() => setReferences((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <MobileIcon name="close" size={12} color={theme.colors.inkMuted} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}

          <View
            style={[
              styles.composerCard,
              {
                backgroundColor: theme.colors.composer,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <View style={styles.composerTopRow}>
              <IconButton
                icon="plus"
                size={20}
                color={theme.colors.ink}
                accessibilityLabel={t('chat.sheet.addToMessage')}
                disabled={isOfflineBrowsing}
                onPress={() => setAddSheetOpen(true)}
              />
              <TextInput
                value={draft}
                onChangeText={setDraft}
                placeholder={isRunning ? t('chat.steerPlaceholder') : t('chat.messagePlaceholder')}
                placeholderTextColor={theme.colors.inkFaint}
                multiline
                editable={!isOfflineBrowsing}
                style={[styles.composerInput, { color: theme.colors.inkStrong }]}
              />
              <Pressable
                disabled={!canPressSend}
                onPress={() => void handleSubmitComposer()}
                accessibilityRole="button"
                accessibilityLabel={isRunning && !draft.trim() ? 'Stop' : 'Send'}
                style={[
                  styles.sendBtn,
                  {
                    backgroundColor: canPressSend
                      ? theme.colors.primaryButton
                      : theme.colors.sendDisabled,
                  },
                ]}
              >
                <MobileIcon
                  name={isRunning && !draft.trim() ? 'stop' : 'arrow-up'}
                  size={17}
                  color={canPressSend ? theme.colors.primaryButtonText : theme.colors.inkMuted}
                />
              </Pressable>
            </View>

            <View style={styles.composerMetaRow}>
              <Pressable
                onPress={() => setModelSheetOpen(true)}
                style={styles.metaChip}
                accessibilityRole="button"
              >
                <Text
                  numberOfLines={1}
                  style={[styles.metaChipText, { color: theme.colors.inkSecondary }]}
                >
                  {activeModelLabel}
                </Text>
                <MobileIcon name="chevron-down" size={12} color={theme.colors.inkMuted} />
              </Pressable>
              <Pressable
                onPress={() => {
                  setConfirmFullTap(false);
                  setPermissionSheetOpen(true);
                }}
                style={styles.metaChip}
                accessibilityRole="button"
              >
                <MobileIcon
                  name={permissionIcon}
                  size={14}
                  color={
                    activePermission === 'full' ? theme.colors.danger : theme.colors.inkSecondary
                  }
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.metaChipText,
                    {
                      color:
                        activePermission === 'full'
                          ? theme.colors.danger
                          : theme.colors.inkSecondary,
                    },
                  ]}
                >
                  {permissionLabel}
                </Text>
                <MobileIcon name="chevron-down" size={12} color={theme.colors.inkMuted} />
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* Message Long-press Sheet */}
      <AppBottomSheet
        visible={Boolean(actionMessage)}
        title={t('chat.sheet.messageActions')}
        onClose={() => setActionMessage(null)}
      >
        <ListRow
          title={t('chat.sheet.quoteMessage')}
          icon="quote"
          showDivider
          onPress={() => {
            if (actionMessage) {
              setActiveQuote({
                input: { mode: 'message', messageId: actionMessage.id },
                previewText: actionMessage.text.slice(0, 120),
              });
            }
            setActionMessage(null);
          }}
        />
        <ListRow
          title={t('chat.sheet.copyText')}
          icon="copy"
          onPress={() => {
            if (actionMessage) {
              void Clipboard.setStringAsync(actionMessage.text);
              showToast(t('chat.copied'));
            }
            setActionMessage(null);
          }}
        />
      </AppBottomSheet>

      {/* Composer + Add Sheet */}
      <AppBottomSheet
        visible={addSheetOpen}
        title={t('chat.sheet.addToMessage')}
        onClose={() => setAddSheetOpen(false)}
      >
        <ListRow
          title={t('chat.sheet.choosePhoto')}
          icon="photo"
          showDivider
          onPress={() => {
            setAddSheetOpen(false);
            if (onPickPhoto) onPickPhoto();
            else showToast(t('chat.attachmentPending'));
          }}
        />
        <ListRow
          title={t('chat.sheet.chooseFile')}
          icon="file"
          showDivider
          onPress={() => {
            setAddSheetOpen(false);
            if (onPickFile) onPickFile();
            else showToast(t('chat.attachmentPending'));
          }}
        />
        <ListRow
          title={t('chat.sheet.referenceChat')}
          icon="reference-chat"
          showChevron
          onPress={() => {
            setAddSheetOpen(false);
            setRefSheetOpen(true);
          }}
        />
      </AppBottomSheet>

      {/* Reference a Chat Sheet */}
      <ReferenceChatSheet
        visible={refSheetOpen}
        onClose={() => setRefSheetOpen(false)}
        loadSources={loadReferenceSources}
        listSessions={listReferenceSessions}
        prepareReference={prepareReference}
        onPickReference={(ref) => setReferences((prev) => [...prev, ref])}
      />

      {/* Chat Options Header Sheet */}
      <AppBottomSheet
        visible={optionsSheetOpen}
        title={t('chat.sheet.chatOptions')}
        onClose={() => setOptionsSheetOpen(false)}
      >
        <ListRow
          title={t('chat.sheet.model')}
          subtitle={activeModelLabel}
          icon="model"
          showChevron
          showDivider
          onPress={() => {
            setOptionsSheetOpen(false);
            setModelSheetOpen(true);
          }}
        />
        <ListRow
          title={t('chat.sheet.harness')}
          subtitle={activeProfileKind}
          icon="harness"
          showChevron
          showDivider
          onPress={() => {
            setOptionsSheetOpen(false);
            setHarnessSheetOpen(true);
          }}
        />
        <ListRow
          title={t('chat.sheet.artifacts')}
          trailingText={String(snapshot?.artifacts?.length ?? 0)}
          icon="file"
          showChevron
          showDivider={Boolean(onOpenSchedules)}
          onPress={() => {
            setOptionsSheetOpen(false);
            setArtifactsSheetOpen(true);
          }}
        />
        {onOpenSchedules ? (
          <ListRow
            title={t('chat.sheet.schedules')}
            icon="calendar"
            showChevron
            onPress={() => {
              setOptionsSheetOpen(false);
              onOpenSchedules();
            }}
          />
        ) : null}
      </AppBottomSheet>

      {/* Artifacts Sheet */}
      <AppBottomSheet
        visible={artifactsSheetOpen}
        title={t('chat.sheet.artifacts')}
        onClose={() => setArtifactsSheetOpen(false)}
      >
        {snapshot?.artifacts?.length ? (
          snapshot.artifacts.map((art, idx) => (
            <ListRow
              key={art.id}
              title={art.title}
              subtitle={art.summary || art.type}
              icon="file"
              showChevron
              showDivider={idx < (snapshot.artifacts?.length ?? 0) - 1}
              onPress={() => {
                setArtifactsSheetOpen(false);
                onOpenArtifact?.(snapshot.conversationId, art);
              }}
            />
          ))
        ) : (
          <Text style={[styles.emptySheetText, { color: theme.colors.inkMuted }]}>
            {t('chat.artifactsEmpty')}
          </Text>
        )}
      </AppBottomSheet>

      {/* Model Picker Sheet */}
      <AppBottomSheet
        visible={modelSheetOpen}
        title={t('chat.sheet.selectModel')}
        onClose={() => setModelSheetOpen(false)}
      >
        {models.length === 0 ? (
          <Text style={[styles.emptySheetText, { color: theme.colors.inkMuted }]}>
            {activeModelLabel}
          </Text>
        ) : (
          models.map((m, idx) => (
            <ListRow
              key={`${m.provider ?? ''}:${m.id}`}
              title={m.name || m.id}
              subtitle={m.provider}
              selected={snapshot?.model?.id === m.id}
              showDivider={idx < models.length - 1}
              onPress={() => {
                if (!snapshot) return;
                setModelSheetOpen(false);
                void selectRuntime({
                  profileId: snapshot.profileId,
                  model: {
                    id: m.id,
                    ...(m.provider ? { provider: m.provider } : {}),
                  },
                  permission: snapshot.permission ?? null,
                });
              }}
            />
          ))
        )}
      </AppBottomSheet>

      {/* Harness Picker Sheet */}
      <AppBottomSheet
        visible={harnessSheetOpen}
        title={t('chat.sheet.selectHarness')}
        onClose={() => setHarnessSheetOpen(false)}
      >
        {profiles.map((prof, idx) => (
          <ListRow
            key={prof.profileId}
            title={prof.kind}
            subtitle={prof.availability === 'ready' ? prof.profileId : prof.unavailableReason}
            icon="harness"
            selected={snapshot?.profileId === prof.profileId}
            showDivider={idx < profiles.length - 1}
            onPress={() => {
              setHarnessSheetOpen(false);
              void selectRuntime({
                profileId: prof.profileId,
                permission: snapshot?.permission ?? null,
              });
            }}
          />
        ))}
      </AppBottomSheet>

      {/* Permission Picker Sheet (Screens 019-021) */}
      <AppBottomSheet
        visible={permissionSheetOpen}
        title={t('chat.sheet.permission')}
        onClose={() => {
          setConfirmFullTap(false);
          setPermissionSheetOpen(false);
        }}
      >
        <Text style={[styles.permissionScopeHint, { color: theme.colors.inkMuted }]}>
          {`${activeProfileKind}  |  ${
            target.kind === 'conversation'
              ? t('chat.permission.scopeSidechat')
              : t('chat.permission.scopeMain')
          }`}
        </Text>
        <ListRow
          title={t('chat.permission.ask')}
          subtitle={t('chat.permission.askDesc')}
          icon="shield"
          selected={activePermission === 'ask'}
          showDivider
          onPress={() => void handlePermissionPick('ask')}
        />
        <ListRow
          title={t('chat.permission.auto')}
          subtitle={t('chat.permission.autoDesc')}
          icon="shield-check"
          selected={activePermission === 'auto'}
          showDivider
          onPress={() => void handlePermissionPick('auto')}
        />
        <Pressable
          onPress={() => void handlePermissionPick('full')}
          style={[
            styles.fullAccessRow,
            confirmFullTap && {
              backgroundColor: theme.colors.dangerSoft,
              borderRadius: 12,
              marginHorizontal: 14,
              marginVertical: 6,
            },
          ]}
          accessibilityRole="button"
        >
          <MobileIcon name="shield-alert" size={20} color={theme.colors.danger} />
          <View style={styles.flex}>
            <Text style={[styles.fullAccessTitle, { color: theme.colors.danger }]}>
              {confirmFullTap ? t('chat.permission.confirmFull') : t('chat.permission.full')}
            </Text>
            <Text
              style={[
                styles.fullAccessDesc,
                { color: confirmFullTap ? theme.colors.danger : theme.colors.inkMuted },
              ]}
            >
              {confirmFullTap
                ? t('chat.permission.confirmFullDesc')
                : t('chat.permission.fullDesc')}
            </Text>
          </View>
          {activePermission === 'full' ? (
            <MobileIcon name="check" size={16} color={theme.colors.danger} />
          ) : null}
        </Pressable>
      </AppBottomSheet>

      {/* Real Run Details BottomSheet */}
      <AppBottomSheet
        visible={stepsSheetOpen}
        title={t('chat.sheet.runDetails')}
        onClose={() => setStepsSheetOpen(false)}
      >
        <ScrollView style={styles.stepsScroll} contentContainerStyle={styles.stepsContent}>
          <Text style={[styles.stepsHeading, { color: theme.colors.inkStrong }]}>
            {headerTitle}
          </Text>
          {loadingRunDetail ? (
            <ActivityIndicator size="small" color={theme.colors.inkMuted} />
          ) : derivedSteps.length === 0 ? (
            <Text style={[styles.emptySheetText, { color: theme.colors.inkMuted }]}>
              {t('common.empty')}
            </Text>
          ) : (
            derivedSteps.map((step) => {
              const hasDetails = Boolean(step.detail || step.output);
              const open = Boolean(expandedSteps[step.id]);
              return (
                <Pressable
                  key={step.id}
                  onPress={() =>
                    hasDetails && setExpandedSteps((prev) => ({ ...prev, [step.id]: !open }))
                  }
                  style={styles.stepItem}
                >
                  <View style={styles.stepRow}>
                    <MobileIcon
                      name={
                        step.status === 'failed'
                          ? 'shield-alert'
                          : step.status === 'running'
                            ? 'spinner'
                            : 'check'
                      }
                      size={15}
                      color={
                        step.status === 'failed'
                          ? theme.colors.danger
                          : step.status === 'running'
                            ? theme.colors.calloutBar
                            : theme.colors.ink
                      }
                    />
                    <Text style={[styles.stepTitle, { color: theme.colors.inkStrong }]}>
                      {step.title}
                    </Text>
                    {step.time ? (
                      <Text style={[styles.stepTime, { color: theme.colors.inkMuted }]}>
                        {step.time}
                      </Text>
                    ) : null}
                    {hasDetails ? (
                      <MobileIcon
                        name={open ? 'chevron-down' : 'chevron-right'}
                        size={13}
                        color={theme.colors.inkMuted}
                      />
                    ) : null}
                  </View>
                  {open && hasDetails ? (
                    <View
                      style={[
                        styles.stepDetailBox,
                        {
                          borderLeftColor: theme.colors.borderStrong,
                          backgroundColor: theme.colors.surfaceSubtle,
                        },
                      ]}
                    >
                      {step.detail ? (
                        <Text
                          selectable
                          style={[styles.stepDetailText, { color: theme.colors.inkSecondary }]}
                        >
                          {step.detail}
                        </Text>
                      ) : null}
                      {step.output ? (
                        <Text
                          selectable
                          style={[styles.stepDetailText, { color: theme.colors.inkMuted }]}
                        >
                          {step.output.slice(0, 800)}
                        </Text>
                      ) : null}
                    </View>
                  ) : null}
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </AppBottomSheet>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 7,
    paddingHorizontal: 14,
  },
  bannerText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  bannerRetryBtn: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  bannerRetryText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  scrollBottomBtn: {
    position: 'absolute',
    right: 16,
    bottom: 12,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 16,
  },
  loadEarlierBtn: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  loadEarlierText: {
    fontSize: 13,
  },
  emptyState: {
    paddingVertical: 72,
    alignItems: 'center',
    gap: 12,
  },
  emptySubtitle: {
    fontSize: 15,
    textAlign: 'center',
  },
  retryInline: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  retryInlineText: {
    fontSize: 14,
    fontWeight: '600',
  },
  userRow: {
    alignItems: 'flex-end',
  },
  userBubble: {
    maxWidth: '84%',
    borderRadius: 18,
    paddingHorizontal: 15,
    paddingVertical: 11,
    gap: 6,
  },
  userText: {
    fontSize: 15,
    lineHeight: 22,
  },
  quoteInsideBubble: {
    borderLeftWidth: 2,
    paddingLeft: 8,
    marginBottom: 2,
  },
  quoteText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  refChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  refChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    maxWidth: '100%',
  },
  refChipText: {
    fontSize: 12,
  },
  showMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  showMoreText: {
    fontSize: 13,
  },
  failedActions: {
    flexDirection: 'row',
    gap: 14,
    marginTop: 4,
  },
  failedRetry: {
    fontSize: 13,
    fontWeight: '600',
  },
  failedDismiss: {
    fontSize: 13,
  },
  assistantBlock: {
    gap: 10,
  },
  assistantMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  assistantName: {
    fontSize: 14,
    fontWeight: '600',
  },
  assistantTime: {
    fontSize: 12.5,
  },
  assistantFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  assistantFooterLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  viewStepsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
  },
  viewStepsLabel: {
    fontSize: 13,
  },
  artifactList: {
    gap: 8,
    marginTop: 4,
  },
  artifactCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  artifactTitle: {
    fontSize: 14,
    fontWeight: '500',
  },
  artifactSummary: {
    fontSize: 12.5,
  },
  toastPill: {
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    marginBottom: 8,
  },
  toastText: {
    fontSize: 13,
    fontWeight: '500',
  },
  composerOuter: {
    paddingHorizontal: 14,
    paddingBottom: 10,
    paddingTop: 4,
    gap: 6,
  },
  quoteBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 6,
  },
  quoteBarLabel: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  quoteBarText: {
    fontSize: 13,
  },
  chipsScroll: {
    gap: 8,
    paddingBottom: 2,
  },
  composerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
    maxWidth: 200,
  },
  composerChipText: {
    fontSize: 12.5,
  },
  composerCard: {
    borderRadius: 22,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 8,
    gap: 6,
  },
  composerTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
  },
  composerInput: {
    flex: 1,
    fontSize: 15,
    lineHeight: 21,
    maxHeight: 112,
    paddingVertical: 8,
  },
  sendBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 3,
  },
  composerMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 8,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 2,
    maxWidth: 180,
  },
  metaChipText: {
    fontSize: 13,
  },
  emptySheetText: {
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 22,
    paddingHorizontal: 20,
  },
  permissionScopeHint: {
    fontSize: 12.5,
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  fullAccessRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  fullAccessTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  fullAccessDesc: {
    fontSize: 13,
    lineHeight: 19,
    marginTop: 2,
  },
  stepsScroll: {
    maxHeight: 420,
  },
  stepsContent: {
    paddingHorizontal: 20,
    paddingBottom: 18,
    gap: 12,
  },
  stepsHeading: {
    fontSize: 16,
    fontWeight: '600',
  },
  stepItem: {
    gap: 6,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepTitle: {
    flex: 1,
    fontSize: 14.5,
  },
  stepTime: {
    fontSize: 12.5,
  },
  stepDetailBox: {
    marginLeft: 24,
    borderLeftWidth: 2,
    paddingLeft: 10,
    paddingVertical: 8,
    paddingRight: 10,
    borderRadius: 8,
    gap: 6,
  },
  stepDetailText: {
    fontSize: 12.5,
    lineHeight: 18,
  },
});
