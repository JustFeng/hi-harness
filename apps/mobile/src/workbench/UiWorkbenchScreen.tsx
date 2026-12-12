import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocale } from '../i18n/locale';
import { useTheme } from '../theme/theme';
import {
  AppBar,
  AppBottomSheet,
  Button,
  DateSeparator,
  Divider,
  HaiAvatar,
  IconButton,
  InitialAvatar,
  ListRow,
  SearchField,
  SectionHeader,
  StatusLabel,
} from '../ui';
import { ApprovalCard } from '../features/chat/ApprovalCard';
import { Composer } from '../features/chat/Composer';
import { getChatFixtures, type ChatDemoMode } from '../features/chat/fixtures';
import { AssistantMessage, UserMessageBubble } from '../features/chat/MessageItem';

/**
 * Built-in development catalog for inspecting all extracted @hi-harness/mobile UI primitives
 * and chat domain components across Light/Dark and EN/ZH states.
 */
export function UiWorkbenchScreen({
  demoMode,
  onChangeDemoMode,
  onBackToChat,
}: {
  demoMode: ChatDemoMode;
  onChangeDemoMode: (mode: ChatDemoMode) => void;
  onBackToChat: () => void;
}) {
  const { theme, mode, setPreference } = useTheme();
  const { language, setLanguage, t } = useLocale();
  const insets = useSafeAreaInsets();
  const fixtures = useMemo(() => getChatFixtures(language), [language]);

  const [searchValue, setSearchValue] = useState('');
  const [composerValue, setComposerValue] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);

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
        title={t('workbench.title')}
        left={
          <IconButton
            icon="chevron-left"
            accessibilityLabel="Back to chat"
            onPress={onBackToChat}
          />
        }
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 24) + 12 },
        ]}
      >
        <SectionHeader label={t('workbench.theme')} />
        <View style={styles.pillRow}>
          <Button
            label={t('workbench.light')}
            size="pill-sm"
            variant={mode === 'light' ? 'primary' : 'outline'}
            onPress={() => setPreference('light')}
          />
          <Button
            label={t('workbench.dark')}
            size="pill-sm"
            variant={mode === 'dark' ? 'primary' : 'outline'}
            onPress={() => setPreference('dark')}
          />
          <Button
            label="EN"
            size="pill-sm"
            variant={language === 'en' ? 'primary' : 'outline'}
            onPress={() => setLanguage('en')}
          />
          <Button
            label="中文"
            size="pill-sm"
            variant={language === 'zh-CN' ? 'primary' : 'outline'}
            onPress={() => setLanguage('zh-CN')}
          />
        </View>

        <SectionHeader label={t('workbench.demoStates')} />
        <View style={styles.column}>
          <ListRow
            title={t('workbench.stateDefault')}
            selected={demoMode === 'default'}
            showDivider
            onPress={() => {
              onChangeDemoMode('default');
              onBackToChat();
            }}
          />
          <ListRow
            title={t('workbench.stateRunning')}
            selected={demoMode === 'running'}
            showDivider
            onPress={() => {
              onChangeDemoMode('running');
              onBackToChat();
            }}
          />
          <ListRow
            title={t('workbench.stateApproval')}
            selected={demoMode === 'approval'}
            onPress={() => {
              onChangeDemoMode('approval');
              onBackToChat();
            }}
          />
        </View>

        <Divider />

        <SectionHeader label={t('workbench.primitives')} />
        <View style={styles.pillRow}>
          <Button label="Primary" variant="primary" size="pill-sm" onPress={() => undefined} />
          <Button label="Outline" variant="outline" size="pill-sm" onPress={() => undefined} />
          <Button label="Secondary" variant="secondary" size="pill-sm" onPress={() => undefined} />
          <Button label="Danger" variant="destructive" size="pill-sm" onPress={() => undefined} />
        </View>

        <View style={styles.block}>
          <Button
            label={t('workbench.openSheet')}
            variant="outline"
            fullWidth
            onPress={() => setSheetOpen(true)}
          />
        </View>

        <View style={styles.block}>
          <SearchField
            value={searchValue}
            onChangeText={setSearchValue}
            placeholder={t('chat.sheet.searchChats')}
          />
        </View>

        <View style={styles.statusGrid}>
          <StatusLabel tone="success" label={t('chat.completed')} meta="16:12" />
          <StatusLabel tone="neutral" label={t('chat.running')} />
          <StatusLabel tone="warning" label={t('chat.waitingApproval')} />
          <StatusLabel tone="danger" label={t('chat.permission.full')} />
        </View>

        <View style={styles.avatarRow}>
          <HaiAvatar size={28} />
          <InitialAvatar label="Lin" size={32} />
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
            {`${theme.mode.toUpperCase()} · ${theme.colors.canvas}`}
          </Text>
        </View>

        <ListRow icon="chat" title={t('nav.mainChat')} active compact onPress={() => undefined} />
        <ListRow
          icon="model"
          title={t('chat.sheet.model')}
          subtitle="gpt-6.1-sol"
          showChevron
          showDivider
          onPress={() => undefined}
        />
        <ListRow
          icon="bell"
          title={t('nav.notifications')}
          trailingText="2"
          showChevron
          onPress={() => undefined}
        />

        <DateSeparator label={fixtures.initialMessages[0]!.dateLabel ?? 'Wednesday, Dec 9'} />

        <SectionHeader label={t('workbench.domain')} />
        <UserMessageBubble message={fixtures.initialMessages[0]!} />
        <AssistantMessage message={fixtures.initialMessages[1]!} />

        <View style={styles.edgeToEdge}>
          <ApprovalCard
            approval={fixtures.pendingApproval}
            onDetails={() => setSheetOpen(true)}
            onDeny={() => undefined}
            onApproveOnce={() => undefined}
          />
          <Composer
            value={composerValue}
            onChangeText={setComposerValue}
            onSend={() => setComposerValue('')}
            onOpenAdd={() => setSheetOpen(true)}
            onOpenModel={() => setSheetOpen(true)}
            onOpenPermission={() => setSheetOpen(true)}
            modelLabel="gpt-6.1-sol"
            permission="auto"
          />
        </View>
      </ScrollView>

      <AppBottomSheet
        visible={sheetOpen}
        title={t('workbench.sheetSampleTitle')}
        onClose={() => setSheetOpen(false)}
      >
        <Text
          style={[theme.typography.body, { color: theme.colors.inkSecondary, marginBottom: 16 }]}
        >
          {t('workbench.sheetSampleBody')}
        </Text>
        <Button label="OK" fullWidth onPress={() => setSheetOpen(false)} />
      </AppBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 18,
    paddingTop: 6,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginVertical: 8,
  },
  column: {
    marginBottom: 12,
  },
  block: {
    marginVertical: 8,
  },
  statusGrid: {
    gap: 10,
    marginVertical: 12,
  },
  avatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginVertical: 12,
  },
  edgeToEdge: {
    marginHorizontal: -18,
    marginTop: 4,
  },
});
