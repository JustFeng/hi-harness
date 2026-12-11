import { useEffect, useState } from 'react';
import { Linking, Platform, Settings, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { SidechatSummary } from '@hh/contracts';
import type { ChatDemoMode } from './features/chat/fixtures';
import { LiveChatScreen } from './features/chat/LiveChatScreen';
import { NewSidechatSheet, SidechatActionsSheet } from './features/chat/SidechatSheets';
import { ConnectionFlowScreen } from './features/connection/ConnectionFlowScreen';
import { NavigationDrawer, type DrawerDestination } from './features/drawer/NavigationDrawer';
import { LocaleProvider, useLocale, type MobileLanguage } from './i18n/locale';
import { ChatCoordinatorProvider, useChatCoordinator } from './session/chat-coordinator';
import { ConnectionProvider, useConnection } from './session/connection-manager';
import { ThemeProvider, useTheme, type AppearancePreference } from './theme/theme';
import { AppBottomSheet, ListRow } from './ui';
import { UiWorkbenchScreen } from './workbench/UiWorkbenchScreen';

export interface MobileAppProps {
  readonly initialLanguage?: MobileLanguage;
  readonly initialAppearance?: AppearancePreference;
  readonly initialScreen?: 'main-chat' | 'workbench';
  readonly initialDrawerOpen?: boolean;
  readonly initialDemoMode?: ChatDemoMode;
}

function parseQueryParams(url: string): Readonly<Record<string, string>> {
  const queryIndex = url.indexOf('?');
  if (queryIndex < 0) return {};
  const result: Record<string, string> = {};
  for (const entry of url.slice(queryIndex + 1).split('&')) {
    const [rawKey, rawValue = ''] = entry.split('=');
    if (!rawKey) continue;
    try {
      result[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue);
    } catch {
      // Ignore malformed query pairs.
    }
  }
  return result;
}

function AuthenticatedWorkspace({
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
  onOpenAddRuntime,
}: {
  initialScreen?: 'main-chat' | 'workbench';
  initialDrawerOpen?: boolean;
  initialDemoMode?: ChatDemoMode;
  onOpenAddRuntime(): void;
}) {
  const { mode, setPreference } = useTheme();
  const { language, setLanguage, t } = useLocale();
  const { session, profiles: savedProfiles, switchProfile, selectAgent, signOut } = useConnection();
  const {
    target,
    profiles: harnessProfiles,
    sidechats,
    goals,
    unreadNotifications,
    openMainChat,
    openGoalChat,
    openConversation,
    createSidechat,
    manageSidechats,
    refreshWorkspaceLists,
  } = useChatCoordinator();

  const [screen, setScreen] = useState<DrawerDestination>(initialScreen);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [quickSettingsOpen, setQuickSettingsOpen] = useState(false);
  const [newSidechatOpen, setNewSidechatOpen] = useState(false);
  const [selectedSidechat, setSelectedSidechat] = useState<SidechatSummary | null>(null);

  const handleSelectDestination = (destination: DrawerDestination) => {
    if (destination === 'main-chat') {
      openMainChat();
      setScreen('main-chat');
      return;
    }
    if (destination === 'workbench') {
      setScreen('workbench');
      return;
    }
    if (destination === 'settings') {
      setQuickSettingsOpen(true);
      return;
    }
    setScreen(destination);
  };

  if (screen === 'workbench') {
    return (
      <UiWorkbenchScreen
        demoMode={demoMode}
        onChangeDemoMode={setDemoMode}
        onBackToChat={() => setScreen('main-chat')}
      />
    );
  }

  return (
    <View style={styles.root}>
      <LiveChatScreen
        onOpenDrawer={() => {
          void refreshWorkspaceLists();
          setDrawerOpen(true);
        }}
      />

      <NavigationDrawer
        open={drawerOpen}
        activeDestination={screen}
        activeChatTarget={target}
        goals={goals}
        sidechats={sidechats}
        unreadNotifications={unreadNotifications}
        onClose={() => setDrawerOpen(false)}
        onSelectDestination={handleSelectDestination}
        onSelectGoalChat={(goal) => {
          openGoalChat(goal.goalId, goal.title);
          setScreen('main-chat');
        }}
        onSelectSidechat={(item) => {
          openConversation(item.conversationId, item.title);
          setScreen('main-chat');
        }}
        onNewSidechat={() => setNewSidechatOpen(true)}
        onOpenSidechatActions={(item) => setSelectedSidechat(item)}
      />

      <NewSidechatSheet
        visible={newSidechatOpen}
        profiles={harnessProfiles}
        onClose={() => setNewSidechatOpen(false)}
        onCreate={async (profileId) => {
          await createSidechat(profileId);
          setScreen('main-chat');
        }}
      />

      <SidechatActionsSheet
        session={selectedSidechat}
        folders={sidechats?.folders ?? []}
        onClose={() => setSelectedSidechat(null)}
        onRename={async (conversationId, name) => {
          await manageSidechats({ action: 'rename', conversationId, name });
        }}
        onMoveToFolder={async (conversationId, folderId) => {
          await manageSidechats({ action: 'move', conversationId, folderId });
        }}
        onToggleArchive={async (conversationId, archived) => {
          await manageSidechats({ action: 'archive', conversationId, archived });
        }}
      />

      <AppBottomSheet
        visible={quickSettingsOpen}
        title={t('nav.settings')}
        onClose={() => setQuickSettingsOpen(false)}
      >
        {session ? (
          <ListRow
            title={session.profile.hostName}
            subtitle={`${session.profile.accountEmail} · ${session.profile.endpoint}`}
            icon="server"
            showDivider
          />
        ) : null}
        {session && session.agents.length > 1
          ? session.agents.map((agent) => (
              <ListRow
                key={agent.agentId}
                title={agent.name}
                subtitle={t('settings.currentAssistant')}
                selected={agent.agentId === session.agentId}
                showDivider
                onPress={() => {
                  setQuickSettingsOpen(false);
                  void selectAgent(agent.agentId);
                }}
              />
            ))
          : null}
        {savedProfiles.length > 1
          ? savedProfiles
              .filter((p) => p.profileId !== session?.profile.profileId)
              .map((p) => (
                <ListRow
                  key={p.profileId}
                  title={`${t('connect.switchRuntime')}: ${p.hostName}`}
                  subtitle={p.endpoint}
                  icon="server"
                  showChevron
                  showDivider
                  onPress={() => {
                    setQuickSettingsOpen(false);
                    void switchProfile(p.profileId);
                  }}
                />
              ))
          : null}
        <ListRow
          title={t('connect.addRuntime')}
          icon="plus"
          showChevron
          showDivider
          onPress={() => {
            setQuickSettingsOpen(false);
            onOpenAddRuntime();
          }}
        />
        <ListRow
          title={t('workbench.light')}
          selected={mode === 'light'}
          showDivider
          onPress={() => setPreference('light')}
        />
        <ListRow
          title={t('workbench.dark')}
          selected={mode === 'dark'}
          showDivider
          onPress={() => setPreference('dark')}
        />
        <ListRow
          title="English"
          selected={language === 'en'}
          showDivider
          onPress={() => setLanguage('en')}
        />
        <ListRow
          title="简体中文"
          selected={language === 'zh-CN'}
          showDivider
          onPress={() => setLanguage('zh-CN')}
        />
        <ListRow
          title={t('settings.signOut')}
          destructive
          onPress={() => {
            setQuickSettingsOpen(false);
            void signOut();
          }}
        />
      </AppBottomSheet>
    </View>
  );
}

function MobileShell({
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
}: {
  initialScreen?: 'main-chat' | 'workbench';
  initialDrawerOpen?: boolean;
  initialDemoMode?: ChatDemoMode;
}) {
  const { mode, setPreference } = useTheme();
  const { setLanguage } = useLocale();
  const { phase, session, isOfflineBrowsing, pairWithUri } = useConnection();

  const [workbenchFromAuth, setWorkbenchFromAuth] = useState(initialScreen === 'workbench');
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [addingRuntime, setAddingRuntime] = useState(false);

  useEffect(() => {
    const handleUrl = (url: string | null) => {
      if (!url) return;
      if (url.startsWith('hhpair://')) {
        setAddingRuntime(false);
        setWorkbenchFromAuth(false);
        void pairWithUri(url);
        return;
      }
      if (!__DEV__) return;
      const params = parseQueryParams(url);
      if (params.pair) {
        setAddingRuntime(false);
        setWorkbenchFromAuth(false);
        void pairWithUri(params.pair);
        return;
      }
      if (params.lang === 'en' || params.lang === 'zh-CN') setLanguage(params.lang);
      if (params.theme === 'light' || params.theme === 'dark' || params.theme === 'system') {
        setPreference(params.theme);
      }
      if (params.screen === 'workbench') setWorkbenchFromAuth(true);
      if (params.screen === 'main-chat') setWorkbenchFromAuth(false);
      if (params.mode === 'default' || params.mode === 'running' || params.mode === 'approval') {
        setDemoMode(params.mode);
      }
    };
    void Linking.getInitialURL().then(handleUrl);
    if (__DEV__ && Platform.OS === 'ios') {
      const devUrl = Settings.get('hhDevUrl');
      if (typeof devUrl === 'string' && devUrl.trim()) {
        Settings.set({ hhDevUrl: '' });
        handleUrl(devUrl.trim());
      }
    }
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url));
    return () => sub.remove();
  }, [pairWithUri, setLanguage, setPreference]);

  const isAuthenticatedShell = (phase === 'connected' && session !== null) || isOfflineBrowsing;

  if (workbenchFromAuth) {
    return (
      <View style={styles.root}>
        <StatusBar
          style={mode === 'dark' ? 'light' : 'dark'}
          translucent
          backgroundColor="transparent"
        />
        <UiWorkbenchScreen
          demoMode={demoMode}
          onChangeDemoMode={setDemoMode}
          onBackToChat={() => setWorkbenchFromAuth(false)}
        />
      </View>
    );
  }

  if (!isAuthenticatedShell || addingRuntime) {
    return (
      <View style={styles.root}>
        <StatusBar
          style={mode === 'dark' ? 'light' : 'dark'}
          translucent
          backgroundColor="transparent"
        />
        <ConnectionFlowScreen
          onOpenWorkbench={__DEV__ ? () => setWorkbenchFromAuth(true) : undefined}
          onCancelAdding={addingRuntime ? () => setAddingRuntime(false) : undefined}
        />
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <StatusBar
        style={mode === 'dark' ? 'light' : 'dark'}
        translucent
        backgroundColor="transparent"
      />
      <ChatCoordinatorProvider>
        <AuthenticatedWorkspace
          initialScreen={initialScreen}
          initialDrawerOpen={initialDrawerOpen}
          initialDemoMode={demoMode}
          onOpenAddRuntime={() => setAddingRuntime(true)}
        />
      </ChatCoordinatorProvider>
    </View>
  );
}

export function App({
  initialLanguage,
  initialAppearance,
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
}: MobileAppProps = {}) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ThemeProvider {...(initialAppearance ? { initialPreference: initialAppearance } : {})}>
          <LocaleProvider {...(initialLanguage ? { initialLanguage } : {})}>
            <ConnectionProvider>
              <BottomSheetModalProvider>
                <MobileShell
                  initialScreen={initialScreen}
                  initialDrawerOpen={initialDrawerOpen}
                  initialDemoMode={initialDemoMode}
                />
              </BottomSheetModalProvider>
            </ConnectionProvider>
          </LocaleProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
