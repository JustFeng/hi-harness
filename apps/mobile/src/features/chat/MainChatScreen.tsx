import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import {
  AppBar,
  AppBottomSheet,
  DateSeparator,
  IconButton,
  ListRow,
  MobileIcon,
  SearchField,
  StatusLabel,
} from '../../ui';
import { ApprovalCard, ApprovalDetailSheet } from './ApprovalCard';
import { Composer } from './Composer';
import {
  AVAILABLE_HARNESSES,
  MODELS_BY_HARNESS,
  getChatFixtures,
  type ChatDemoMode,
  type ChatDisplayMessage,
  type PermissionMode,
} from './fixtures';
import { AssistantMessage, UserMessageBubble } from './MessageItem';
import { RunStepsSheet } from './RunStepsSheet';

type ActiveSheet =
  | null
  | { readonly kind: 'message-actions'; readonly message: ChatDisplayMessage }
  | { readonly kind: 'add-menu' }
  | { readonly kind: 'reference-chat' }
  | { readonly kind: 'chat-options' }
  | { readonly kind: 'select-model'; readonly fromOptions: boolean }
  | { readonly kind: 'select-harness'; readonly fromOptions: boolean }
  | { readonly kind: 'permissions' }
  | { readonly kind: 'run-details'; readonly message: ChatDisplayMessage }
  | { readonly kind: 'approval-details' };

export function MainChatScreen({
  demoMode,
  devSheet,
  onOpenDrawer,
}: {
  demoMode: ChatDemoMode;
  devSheet?: 'none' | 'chat-options' | 'run-details' | 'approval-details' | undefined;
  onOpenDrawer: () => void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const insets = useSafeAreaInsets();
  const fixtures = useMemo(() => getChatFixtures(language), [language]);

  const [showEarlier, setShowEarlier] = useState(false);
  const [extraMessages, setExtraMessages] = useState<readonly ChatDisplayMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [quoteText, setQuoteText] = useState<string | null>(null);
  const [selectedHarness, setSelectedHarness] = useState<string>('Codex');
  const [selectedModel, setSelectedModel] = useState<string>('gpt-6.1-sol');
  const [permission, setPermission] = useState<PermissionMode>(
    demoMode === 'approval' ? 'ask' : 'auto',
  );
  const [confirmingFullAccess, setConfirmingFullAccess] = useState(false);
  const [activeSheet, setActiveSheet] = useState<ActiveSheet>(null);
  const [referenceQuery, setReferenceQuery] = useState('');
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [approvalResolved, setApprovalResolved] = useState<string | null>(null);
  const [transientNotice, setTransientNotice] = useState<string | null>(null);
  const [localRunning, setLocalRunning] = useState(false);

  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    setPermission(demoMode === 'approval' ? 'ask' : 'auto');
    setApprovalResolved(null);
    if (demoMode === 'approval' || demoMode === 'running') {
      const timer = setTimeout(() => {
        scrollRef.current?.scrollToEnd({ animated: false });
      }, 60);
      return () => clearTimeout(timer);
    }
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    return undefined;
  }, [demoMode]);

  useEffect(() => {
    if (!devSheet || devSheet === 'none') {
      setActiveSheet(null);
    } else if (devSheet === 'chat-options') {
      setActiveSheet({ kind: 'chat-options' });
    } else if (devSheet === 'run-details') {
      setActiveSheet({ kind: 'run-details', message: fixtures.initialMessages[1]! });
    } else if (devSheet === 'approval-details') {
      setActiveSheet({ kind: 'approval-details' });
    }
  }, [devSheet, fixtures]);

  const isRunning = demoMode === 'running' || localRunning;
  const showPendingApproval = demoMode === 'approval' && !approvalResolved;

  const visibleMessages = useMemo(() => {
    const base: ChatDisplayMessage[] = [
      ...(showEarlier ? fixtures.earlierMessages : []),
      ...fixtures.initialMessages,
    ];
    if (demoMode === 'running') base.push(fixtures.runningUserMessage);
    if (demoMode === 'approval') base.push(fixtures.approvalUserMessage);
    return [...base, ...extraMessages];
  }, [demoMode, extraMessages, fixtures, showEarlier]);

  const latestAssistantWithSteps =
    [...visibleMessages].reverse().find((item) => item.steps && item.steps.length > 0) ??
    fixtures.initialMessages[1]!;

  const filteredReferences = fixtures.referenceableChats.filter((item) =>
    item.title.toLowerCase().includes(referenceQuery.trim().toLowerCase()),
  );

  const availableModels = MODELS_BY_HARNESS[selectedHarness] ?? MODELS_BY_HARNESS['Codex']!;

  const showToastNotice = (message: string) => {
    setTransientNotice(message);
    setTimeout(() => {
      setTransientNotice((current) => (current === message ? null : current));
    }, 2400);
  };

  const handleSend = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const time = `${hh}:${mm}`;
    const userMessage: ChatDisplayMessage = {
      id: `local-${Date.now()}`,
      role: 'user',
      timestamp: time,
      text: quoteText ? `> ${quoteText}\n\n${trimmed}` : trimmed,
    };
    setExtraMessages((current) => [...current, userMessage]);
    setDraft('');
    setQuoteText(null);
    setLocalRunning(true);
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    setTimeout(() => {
      setLocalRunning(false);
    }, 1200);
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    setShowScrollBottom(distanceFromBottom > 120);
  };

  const handleApprovalDecision = (decision: 'allow' | 'allow-always' | 'deny') => {
    setActiveSheet(null);
    setApprovalResolved(
      decision === 'deny' ? t('chat.approval.deniedNotice') : t('chat.approval.approvedNotice'),
    );
  };

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: theme.colors.canvas,
          paddingTop: insets.top,
        },
      ]}
    >
      <AppBar
        title={t('nav.mainChat')}
        titleDropdown
        onTitlePress={() => setActiveSheet({ kind: 'chat-options' })}
        left={
          <IconButton
            icon="menu"
            accessibilityLabel="Open navigation drawer"
            onPress={onOpenDrawer}
          />
        }
        right={
          <IconButton
            icon="history"
            accessibilityLabel={t('chat.sheet.runDetails')}
            onPress={() =>
              setActiveSheet({ kind: 'run-details', message: latestAssistantWithSteps })
            }
          />
        }
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={0}
      >
        <View style={styles.flex}>
          <ScrollView
            ref={scrollRef}
            onScroll={handleScroll}
            scrollEventThrottle={16}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.scrollContent}
          >
            {!showEarlier ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowEarlier(true)}
                style={({ pressed }) => [styles.loadEarlier, pressed && { opacity: 0.6 }]}
              >
                <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                  {t('chat.loadEarlier')}
                </Text>
              </Pressable>
            ) : null}

            {visibleMessages.map((message) => (
              <View key={message.id}>
                {message.dateLabel ? <DateSeparator label={message.dateLabel} /> : null}
                {message.role === 'user' ? (
                  <UserMessageBubble
                    message={message}
                    onLongPress={() => setActiveSheet({ kind: 'message-actions', message })}
                  />
                ) : (
                  <AssistantMessage
                    message={message}
                    onViewSteps={() => setActiveSheet({ kind: 'run-details', message })}
                    onLongPress={() => setActiveSheet({ kind: 'message-actions', message })}
                  />
                )}
              </View>
            ))}

            {isRunning ? (
              <View style={[styles.liveStateBlock, { borderTopColor: theme.colors.border }]}>
                <StatusLabel tone="neutral" label={t('chat.running')} />
                <Text
                  style={[theme.typography.body, styles.liveActivity, { color: theme.colors.ink }]}
                >
                  {fixtures.runningActivity}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    setActiveSheet({ kind: 'run-details', message: latestAssistantWithSteps })
                  }
                  style={({ pressed }) => [styles.inlineLink, pressed && { opacity: 0.6 }]}
                >
                  <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                    {t('chat.viewSteps')}
                  </Text>
                  <MobileIcon name="chevron-right" size={13} color={theme.colors.inkMuted} />
                </Pressable>
              </View>
            ) : null}

            {showPendingApproval ? (
              <View style={styles.approvalStatusBlock}>
                <StatusLabel tone="warning" label={t('chat.waitingApproval')} />
                <Pressable
                  accessibilityRole="button"
                  onPress={() =>
                    setActiveSheet({ kind: 'run-details', message: latestAssistantWithSteps })
                  }
                  style={({ pressed }) => [styles.inlineLink, pressed && { opacity: 0.6 }]}
                >
                  <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                    {t('chat.viewSteps')}
                  </Text>
                  <MobileIcon name="chevron-right" size={13} color={theme.colors.inkMuted} />
                </Pressable>
              </View>
            ) : null}

            {approvalResolved ? (
              <View style={styles.approvalStatusBlock}>
                <StatusLabel tone="success" label={approvalResolved} />
              </View>
            ) : null}
          </ScrollView>

          {showScrollBottom ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Scroll to bottom"
              onPress={() => scrollRef.current?.scrollToEnd({ animated: true })}
              style={({ pressed }) => [
                styles.scrollFab,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                },
                pressed && { opacity: 0.75 },
              ]}
            >
              <MobileIcon name="arrow-down" size={18} color={theme.colors.ink} />
            </Pressable>
          ) : null}
        </View>

        {transientNotice ? (
          <View
            style={[
              styles.noticePill,
              {
                backgroundColor: theme.colors.secondaryButton,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <Text style={[theme.typography.meta, { color: theme.colors.inkSecondary }]}>
              {transientNotice}
            </Text>
          </View>
        ) : null}

        {showPendingApproval ? (
          <ApprovalCard
            approval={fixtures.pendingApproval}
            onDetails={() => setActiveSheet({ kind: 'approval-details' })}
            onDeny={() => handleApprovalDecision('deny')}
            onApproveOnce={() => handleApprovalDecision('allow')}
          />
        ) : null}

        <View style={{ paddingBottom: Math.max(insets.bottom, 6) }}>
          <Composer
            value={draft}
            onChangeText={setDraft}
            onSend={handleSend}
            onStop={() => setLocalRunning(false)}
            onOpenAdd={() => setActiveSheet({ kind: 'add-menu' })}
            onOpenModel={() => setActiveSheet({ kind: 'select-model', fromOptions: false })}
            onOpenPermission={() => {
              setConfirmingFullAccess(false);
              setActiveSheet({ kind: 'permissions' });
            }}
            modelLabel={selectedModel}
            permission={permission}
            running={isRunning || showPendingApproval}
            quoteText={quoteText}
            onClearQuote={() => setQuoteText(null)}
          />
        </View>
      </KeyboardAvoidingView>

      {/* 004 Message actions */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'message-actions'}
        title={t('chat.sheet.messageActions')}
        onClose={() => setActiveSheet(null)}
      >
        {activeSheet?.kind === 'message-actions' ? (
          <View>
            <View style={[styles.sheetQuote, { borderLeftColor: theme.colors.calloutBar }]}>
              <Text
                numberOfLines={3}
                style={[theme.typography.subtext, { color: theme.colors.inkMuted }]}
              >
                {activeSheet.message.text}
              </Text>
            </View>
            <ListRow
              icon="quote"
              title={t('chat.sheet.quoteMessage')}
              showDivider
              onPress={() => {
                setQuoteText(activeSheet.message.text.slice(0, 120));
                setActiveSheet(null);
              }}
            />
            <ListRow
              icon="copy"
              title={t('chat.sheet.copyText')}
              onPress={() => {
                setActiveSheet(null);
                showToastNotice(t('chat.copied'));
              }}
            />
          </View>
        ) : null}
      </AppBottomSheet>

      {/* 005 Add to message */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'add-menu'}
        title={t('chat.sheet.addToMessage')}
        onClose={() => setActiveSheet(null)}
      >
        <ListRow
          icon="photo"
          title={t('chat.sheet.choosePhoto')}
          showChevron
          showDivider
          onPress={() => {
            setActiveSheet(null);
            showToastNotice(t('chat.attachmentPending'));
          }}
        />
        <ListRow
          icon="file"
          title={t('chat.sheet.chooseFile')}
          showChevron
          showDivider
          onPress={() => {
            setActiveSheet(null);
            showToastNotice(t('chat.attachmentPending'));
          }}
        />
        <ListRow
          icon="reference-chat"
          title={t('chat.sheet.referenceChat')}
          showChevron
          onPress={() => {
            setReferenceQuery('');
            setActiveSheet({ kind: 'reference-chat' });
          }}
        />
      </AppBottomSheet>

      {/* 006 Reference a chat */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'reference-chat'}
        title={t('chat.sheet.referenceChat')}
        onBack={() => setActiveSheet({ kind: 'add-menu' })}
        onClose={() => setActiveSheet(null)}
      >
        <SearchField
          value={referenceQuery}
          onChangeText={setReferenceQuery}
          placeholder={t('chat.sheet.searchChats')}
        />
        <Text
          style={[
            theme.typography.sectionLabel,
            { color: theme.colors.inkMuted, marginTop: 14, marginBottom: 4 },
          ]}
        >
          {selectedHarness}
        </Text>
        {filteredReferences.map((chat, index) => (
          <ListRow
            key={chat.id}
            icon="reference-chat"
            title={chat.title}
            showDivider={index < filteredReferences.length - 1}
            onPress={() => {
              setQuoteText(`${t('chat.quoting')}: ${chat.title}`);
              setActiveSheet(null);
            }}
          />
        ))}
      </AppBottomSheet>

      {/* 007 Chat options */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'chat-options'}
        title={t('chat.sheet.chatOptions')}
        onClose={() => setActiveSheet(null)}
      >
        <ListRow
          icon="model"
          title={t('chat.sheet.model')}
          subtitle={selectedModel}
          showChevron
          showDivider
          onPress={() => setActiveSheet({ kind: 'select-model', fromOptions: true })}
        />
        <ListRow
          icon="harness"
          title={t('chat.sheet.harness')}
          subtitle={selectedHarness}
          showChevron
          onPress={() => setActiveSheet({ kind: 'select-harness', fromOptions: true })}
        />
      </AppBottomSheet>

      {/* 008 Select model */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'select-model'}
        title={t('chat.sheet.selectModel')}
        onBack={
          activeSheet?.kind === 'select-model' && activeSheet.fromOptions
            ? () => setActiveSheet({ kind: 'chat-options' })
            : undefined
        }
        onClose={() => setActiveSheet(null)}
      >
        <Text style={[theme.typography.meta, { color: theme.colors.inkMuted, marginBottom: 8 }]}>
          {t('chat.sheet.availableModels', { harness: selectedHarness })}
        </Text>
        {availableModels.map((model, index) => (
          <ListRow
            key={model}
            icon="model"
            title={model}
            selected={selectedModel === model}
            showDivider={index < availableModels.length - 1}
            onPress={() => {
              setSelectedModel(model);
              setActiveSheet(null);
            }}
          />
        ))}
      </AppBottomSheet>

      {/* 009 Select Harness */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'select-harness'}
        title={t('chat.sheet.selectHarness')}
        onBack={
          activeSheet?.kind === 'select-harness' && activeSheet.fromOptions
            ? () => setActiveSheet({ kind: 'chat-options' })
            : undefined
        }
        onClose={() => setActiveSheet(null)}
      >
        {AVAILABLE_HARNESSES.map((harness, index) => (
          <ListRow
            key={harness}
            icon="harness"
            title={harness}
            selected={selectedHarness === harness}
            showDivider={index < AVAILABLE_HARNESSES.length - 1}
            onPress={() => {
              setSelectedHarness(harness);
              const nextModel = MODELS_BY_HARNESS[harness]?.[0];
              if (nextModel) setSelectedModel(nextModel);
              setActiveSheet(null);
            }}
          />
        ))}
      </AppBottomSheet>

      {/* 019–020 Permissions with two-tap Full Access confirm */}
      <AppBottomSheet
        visible={activeSheet?.kind === 'permissions'}
        title={t('chat.sheet.permission')}
        onClose={() => {
          setConfirmingFullAccess(false);
          setActiveSheet(null);
        }}
      >
        <Text style={[theme.typography.meta, { color: theme.colors.inkMuted, marginBottom: 10 }]}>
          {t('chat.permission.scopeMain')}
        </Text>
        <ListRow
          icon="shield"
          title={t('chat.permission.ask')}
          subtitle={t('chat.permission.askDesc')}
          selected={permission === 'ask'}
          showDivider
          onPress={() => {
            setPermission('ask');
            setConfirmingFullAccess(false);
            setActiveSheet(null);
          }}
        />
        <ListRow
          icon="shield-check"
          title={t('chat.permission.auto')}
          subtitle={t('chat.permission.autoDesc')}
          selected={permission === 'auto'}
          showDivider
          onPress={() => {
            setPermission('auto');
            setConfirmingFullAccess(false);
            setActiveSheet(null);
          }}
        />
        <ListRow
          icon="shield-alert"
          title={t('chat.permission.full')}
          subtitle={t('chat.permission.fullDesc')}
          destructive
          selected={permission === 'full'}
          onPress={() => {
            if (confirmingFullAccess || permission === 'full') {
              setPermission('full');
              setConfirmingFullAccess(false);
              setActiveSheet(null);
            } else {
              setConfirmingFullAccess(true);
            }
          }}
        />
        {confirmingFullAccess ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setPermission('full');
              setConfirmingFullAccess(false);
              setActiveSheet(null);
            }}
            style={[
              styles.confirmDangerBox,
              {
                backgroundColor: theme.colors.dangerSoft,
                borderColor: theme.colors.dangerBorder,
                borderRadius: theme.radius.md,
              },
            ]}
          >
            <Text
              style={[theme.typography.subtext, { color: theme.colors.danger, fontWeight: '600' }]}
            >
              {t('chat.permission.confirmFull')}
            </Text>
          </Pressable>
        ) : null}
      </AppBottomSheet>

      {/* 011–012 Run details */}
      <RunStepsSheet
        visible={activeSheet?.kind === 'run-details'}
        title={
          (activeSheet?.kind === 'run-details' ? activeSheet.message.runTitle : undefined) ??
          fixtures.initialMessages[1]!.runTitle ??
          ''
        }
        timestamp={
          (activeSheet?.kind === 'run-details' ? activeSheet.message.timestamp : undefined) ??
          '16:12'
        }
        duration={
          (activeSheet?.kind === 'run-details' ? activeSheet.message.runDuration : undefined) ??
          fixtures.initialMessages[1]!.runDuration
        }
        steps={
          (activeSheet?.kind === 'run-details' ? activeSheet.message.steps : undefined) ??
          fixtures.initialMessages[1]!.steps ??
          []
        }
        onClose={() => setActiveSheet(null)}
      />

      {/* 029 Approval details */}
      <ApprovalDetailSheet
        visible={activeSheet?.kind === 'approval-details'}
        approval={fixtures.pendingApproval}
        onClose={() => setActiveSheet(null)}
        onDecision={handleApprovalDecision}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 24,
  },
  loadEarlier: {
    alignSelf: 'center',
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  liveStateBlock: {
    borderTopWidth: 0.5,
    paddingTop: 14,
    marginTop: 4,
    gap: 8,
  },
  liveActivity: {
    marginTop: 2,
  },
  approvalStatusBlock: {
    marginTop: 4,
    gap: 8,
  },
  inlineLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    alignSelf: 'flex-start',
  },
  scrollFab: {
    position: 'absolute',
    right: 16,
    bottom: 14,
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  noticePill: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 0.5,
    alignSelf: 'center',
  },
  sheetQuote: {
    borderLeftWidth: 2.5,
    paddingLeft: 12,
    paddingVertical: 2,
    marginBottom: 14,
  },
  confirmDangerBox: {
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
});
