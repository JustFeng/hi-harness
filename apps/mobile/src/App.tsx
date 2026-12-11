import { useEffect, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { ChatDemoMode } from './features/chat/fixtures';
import { MainChatScreen } from './features/chat/MainChatScreen';
import { NavigationDrawer, type DrawerDestination } from './features/drawer/NavigationDrawer';
import { LocaleProvider, useLocale, type MobileLanguage } from './i18n/locale';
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
  const [screen, setScreen] = useState<'main-chat' | 'workbench'>(initialScreen);
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [devSheet, setDevSheet] = useState<
    'none' | 'chat-options' | 'run-details' | 'approval-details'
  >('none');
  const [quickSettingsOpen, setQuickSettingsOpen] = useState(false);

  useEffect(() => {
    if (!__DEV__) return undefined;
    const applyDevUrl = (url: string | null) => {
      if (!url) return;
      const params = parseQueryParams(url);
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
    void Linking.getInitialURL().then(applyDevUrl);
    const sub = Linking.addEventListener('url', ({ url }) => applyDevUrl(url));
    return () => sub.remove();
  }, [setLanguage, setPreference]);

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

  return (
    <View style={styles.root}>
      <StatusBar
        style={mode === 'dark' ? 'light' : 'dark'}
        translucent
        backgroundColor="transparent"
      />
      {screen === 'workbench' ? (
        <UiWorkbenchScreen
          demoMode={demoMode}
          onChangeDemoMode={setDemoMode}
          onBackToChat={() => setScreen('main-chat')}
        />
      ) : (
        <MainChatScreen
          demoMode={demoMode}
          devSheet={devSheet}
          onOpenDrawer={() => setDrawerOpen(true)}
        />
      )}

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
          onPress={() => setLanguage('zh-CN')}
        />
      </AppBottomSheet>
    </View>
  );
}

export function App({
  initialLanguage = 'en',
  initialAppearance = 'light',
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
}: MobileAppProps = {}) {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ThemeProvider initialPreference={initialAppearance}>
          <LocaleProvider initialLanguage={initialLanguage}>
            <BottomSheetModalProvider>
              <MobileShell
                initialScreen={initialScreen}
                initialDrawerOpen={initialDrawerOpen}
                initialDemoMode={initialDemoMode}
              />
            </BottomSheetModalProvider>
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
