import { useEffect, useState } from 'react';
import { Linking, Platform, Settings, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ChatDemoMode } from './features/chat/fixtures';
import { MainChatScreen } from './features/chat/MainChatScreen';
import { ConnectionFlowScreen } from './features/connection/ConnectionFlowScreen';
import { NavigationDrawer, type DrawerDestination } from './features/drawer/NavigationDrawer';
import { LocaleProvider, useLocale, type MobileLanguage } from './i18n/locale';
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
  const { language, setLanguage, t } = useLocale();
  const { phase, session, profiles, isOfflineBrowsing, pairWithUri, switchProfile, signOut } =
    useConnection();

  const [screen, setScreen] = useState<'main-chat' | 'workbench'>(initialScreen);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [devSheet, setDevSheet] = useState<
    'none' | 'chat-options' | 'run-details' | 'approval-details'
  >('none');
  const [quickSettingsOpen, setQuickSettingsOpen] = useState(false);
  const [addingRuntime, setAddingRuntime] = useState(false);

  // Support hhpair://v1?d=... deep links in both dev and release, plus __DEV__ test helpers
  useEffect(() => {
    const handleUrl = (url: string | null) => {
      if (!url) return;
      if (url.startsWith('hhpair://')) {
        setAddingRuntime(false);
        void pairWithUri(url);
        return;
      }
      if (!__DEV__) return;
      const params = parseQueryParams(url);
      if (params.pair) {
        setAddingRuntime(false);
        void pairWithUri(params.pair);
        return;
      }
      if (params.lang === 'en' || params.lang === 'zh-CN') setLanguage(params.lang);
      if (params.theme === 'light' || params.theme === 'dark' || params.theme === 'system') {
        setPreference(params.theme);
      }
      if (params.screen === 'main-chat' || params.screen === 'workbench') setScreen(params.screen);
      if (params.drawer === '1' || params.drawer === 'true') setDrawerOpen(true);
      if (params.drawer === '0' || params.drawer === 'false') setDrawerOpen(false);
      if (params.mode === 'default' || params.mode === 'running' || params.mode === 'approval') {
        setDemoMode(params.mode);
      }
      if (
        params.sheet === 'none' ||
        params.sheet === 'chat-options' ||
        params.sheet === 'run-details' ||
        params.sheet === 'approval-details'
      ) {
        setDevSheet(params.sheet);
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

  const handleSelectDestination = (destination: DrawerDestination) => {
    if (destination === 'workbench') {
      setScreen('workbench');
      return;
    }
    if (destination === 'settings') {
      setQuickSettingsOpen(true);
      return;
    }
    setScreen('main-chat');
  };

  const isAuthenticatedShell = (phase === 'connected' && session !== null) || isOfflineBrowsing;

  if (screen === 'workbench') {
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
          onBackToChat={() => setScreen('main-chat')}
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
          onOpenWorkbench={__DEV__ ? () => setScreen('workbench') : undefined}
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
      <MainChatScreen
        demoMode={demoMode}
        devSheet={devSheet}
        onOpenDrawer={() => setDrawerOpen(true)}
      />

      <NavigationDrawer
        open={drawerOpen}
        activeDestination={screen}
        onClose={() => setDrawerOpen(false)}
        onSelectDestination={handleSelectDestination}
        onSelectConversation={() => setScreen('main-chat')}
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
        {profiles.length > 1
          ? profiles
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
            setAddingRuntime(true);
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
