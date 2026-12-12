import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Settings, StyleSheet, View } from 'react-native';
import { BottomSheetModalProvider } from '@gorhom/bottom-sheet';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import {
  CHAT_ATTACHMENT_MAX_BYTES,
  CHAT_ATTACHMENT_MAX_PER_MESSAGE,
  type ChatAttachmentView,
  type ConversationArtifact,
  type Schedule,
  type SidechatSummary,
} from '@hi-harness/contracts';
import { chatAttachmentUploadPath } from '@hi-harness/client-sdk';
import { ActivityScreen } from './features/activity/ActivityScreen';
import { ArtifactPreviewScreen } from './features/artifacts/ArtifactPreviewScreen';
import type { ChatDemoMode } from './features/chat/fixtures';
import { LiveChatScreen, type PendingAttachmentChip } from './features/chat/LiveChatScreen';
import { NewSidechatSheet, SidechatActionsSheet } from './features/chat/SidechatSheets';
import { ConnectionFlowScreen } from './features/connection/ConnectionFlowScreen';
import { NavigationDrawer, type DrawerDestination } from './features/drawer/NavigationDrawer';
import { NotificationsScreen } from './features/notifications/NotificationsScreen';
import { SchedulesScreen } from './features/schedules/SchedulesScreen';
import { SettingsScreen } from './features/settings/SettingsScreen';
import { WorkScreen, type WorkTab } from './features/work/WorkScreen';
import { LocaleProvider, useLocale, type MobileLanguage } from './i18n/locale';
import { ChatCoordinatorProvider, useChatCoordinator } from './session/chat-coordinator';
import { ConnectionProvider, useConnection } from './session/connection-manager';
import { readPreference, writePreference } from './storage/profiles';
import { ThemeProvider, useTheme, type AppearancePreference } from './theme/theme';
import { UiWorkbenchScreen } from './workbench/UiWorkbenchScreen';

export interface MobileAppProps {
  readonly initialLanguage?: MobileLanguage;
  readonly initialAppearance?: AppearancePreference;
  readonly initialScreen?: 'main-chat' | 'workbench';
  readonly initialDrawerOpen?: boolean;
  readonly initialDemoMode?: ChatDemoMode;
}

type ActiveRoute =
  | { kind: 'main-chat' }
  | { kind: 'work'; tab?: WorkTab; goalId?: string | null; taskId?: string | null }
  | { kind: 'notifications' }
  | { kind: 'schedules'; schedule?: Schedule | null; returnTo?: 'main-chat' | 'work' }
  | { kind: 'settings'; subview?: 'root' | 'general' | 'account' | 'about' | 'output-rules' }
  | { kind: 'activity' }
  | { kind: 'artifact'; conversationId: string; artifact: ConversationArtifact }
  | { kind: 'workbench' };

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
  devRouteRequest,
  onClearDevRoute,
  onOpenAddRuntime,
}: {
  initialScreen?: 'main-chat' | 'workbench';
  initialDrawerOpen?: boolean;
  initialDemoMode?: ChatDemoMode;
  devRouteRequest?: string | null;
  onClearDevRoute?: () => void;
  onOpenAddRuntime(): void;
}) {
  const { session } = useConnection();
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

  const [route, setRoute] = useState<ActiveRoute>(
    initialScreen === 'workbench' ? { kind: 'workbench' } : { kind: 'main-chat' },
  );
  const [drawerOpen, setDrawerOpen] = useState(initialDrawerOpen);
  const [demoMode, setDemoMode] = useState<ChatDemoMode>(initialDemoMode);
  const [newSidechatOpen, setNewSidechatOpen] = useState(false);
  const [selectedSidechat, setSelectedSidechat] = useState<SidechatSummary | null>(null);

  // Pending chat attachments uploaded via Generic Runtime Attachment API
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachmentChip[]>([]);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);

  // Clear pending attachments when switching active scope/runtime
  useEffect(() => {
    setPendingAttachments([]);
  }, [session?.epoch, session?.agentId]);

  useEffect(() => {
    if (!devRouteRequest) return;
    if (devRouteRequest === 'main-chat') setRoute({ kind: 'main-chat' });
    else if (devRouteRequest === 'work') setRoute({ kind: 'work', tab: 'goals' });
    else if (devRouteRequest === 'work-tasks') setRoute({ kind: 'work', tab: 'tasks' });
    else if (devRouteRequest === 'work-progress') setRoute({ kind: 'work', tab: 'progress' });
    else if (devRouteRequest === 'notifications') setRoute({ kind: 'notifications' });
    else if (devRouteRequest === 'schedules')
      setRoute({ kind: 'schedules', returnTo: 'main-chat' });
    else if (devRouteRequest === 'settings') setRoute({ kind: 'settings', subview: 'root' });
    else if (devRouteRequest === 'settings-general')
      setRoute({ kind: 'settings', subview: 'general' });
    else if (devRouteRequest === 'settings-output')
      setRoute({ kind: 'settings', subview: 'output-rules' });
    else if (devRouteRequest === 'activity') setRoute({ kind: 'activity' });
    else if (devRouteRequest === 'workbench') setRoute({ kind: 'workbench' });
    onClearDevRoute?.();
  }, [devRouteRequest, onClearDevRoute]);

  const uploadLocalUri = useCallback(
    async (fileUri: string, filename: string, fileSize?: number | null) => {
      if (!session) return;
      if (pendingAttachments.length >= CHAT_ATTACHMENT_MAX_PER_MESSAGE) return;
      if (typeof fileSize === 'number' && fileSize > CHAT_ATTACHMENT_MAX_BYTES) return;
      setUploadingAttachment(true);
      try {
        const res = await session.transport.uploadFile(chatAttachmentUploadPath(filename), fileUri);
        if (res.status >= 200 && res.status < 300 && res.bodyText) {
          const uploaded = JSON.parse(res.bodyText) as ChatAttachmentView;
          setPendingAttachments((prev) => [
            ...prev,
            {
              attachmentId: uploaded.attachmentId,
              name: uploaded.name,
              kind: uploaded.kind,
            },
          ]);
        }
      } catch {
        // Upload errors are surfaced cleanly by UI/retry
      } finally {
        setUploadingAttachment(false);
      }
    },
    [pendingAttachments.length, session],
  );

  const handlePickPhoto = useCallback(async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return;
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      quality: 0.9,
    });
    if (picked.canceled || !picked.assets.length) return;
    const asset = picked.assets[0]!;
    const name = asset.fileName || `photo-${Date.now()}.jpg`;
    await uploadLocalUri(asset.uri, name, asset.fileSize);
  }, [uploadLocalUri]);

  const handlePickFile = useCallback(async () => {
    const picked = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (picked.canceled || !picked.assets.length) return;
    const asset = picked.assets[0]!;
    await uploadLocalUri(asset.uri, asset.name || 'attachment', asset.size);
  }, [uploadLocalUri]);

  const handleSelectDestination = (destination: DrawerDestination) => {
    if (destination === 'main-chat') {
      openMainChat();
      setRoute({ kind: 'main-chat' });
      return;
    }
    if (destination === 'work') {
      setRoute({ kind: 'work', tab: 'goals' });
      return;
    }
    if (destination === 'notifications') {
      setRoute({ kind: 'notifications' });
      return;
    }
    if (destination === 'settings') {
      setRoute({ kind: 'settings', subview: 'root' });
      return;
    }
    if (destination === 'workbench') {
      setRoute({ kind: 'workbench' });
      return;
    }
  };

  const openDrawer = () => {
    void refreshWorkspaceLists();
    setDrawerOpen(true);
  };

  const drawerDestination: DrawerDestination =
    route.kind === 'work'
      ? 'work'
      : route.kind === 'notifications'
        ? 'notifications'
        : route.kind === 'settings' || route.kind === 'activity'
          ? 'settings'
          : route.kind === 'workbench'
            ? 'workbench'
            : 'main-chat';

  return (
    <View style={styles.root}>
      {route.kind === 'workbench' ? (
        <UiWorkbenchScreen
          demoMode={demoMode}
          onChangeDemoMode={setDemoMode}
          onBackToChat={() => setRoute({ kind: 'main-chat' })}
        />
      ) : route.kind === 'work' ? (
        <WorkScreen
          initialTab={route.tab ?? 'goals'}
          initialGoalId={route.goalId ?? null}
          initialTaskId={route.taskId ?? null}
          onOpenDrawer={openDrawer}
          onOpenGoalChat={(goalId, title) => {
            openGoalChat(goalId, title);
            setRoute({ kind: 'main-chat' });
          }}
          onOpenSchedule={(schedule) => setRoute({ kind: 'schedules', schedule, returnTo: 'work' })}
        />
      ) : route.kind === 'notifications' ? (
        <NotificationsScreen
          onOpenDrawer={openDrawer}
          onOpenGoalChat={(goalId, title) => {
            openGoalChat(goalId, title);
            setRoute({ kind: 'main-chat' });
          }}
          onOpenConversation={(conversationId, title) => {
            openConversation(conversationId, title);
            setRoute({ kind: 'main-chat' });
          }}
          onOpenGoalDetails={(goalId) => setRoute({ kind: 'work', tab: 'goals', goalId })}
        />
      ) : route.kind === 'schedules' ? (
        <SchedulesScreen
          initialSchedule={route.schedule ?? null}
          onBack={() =>
            setRoute(
              route.returnTo === 'work' ? { kind: 'work', tab: 'goals' } : { kind: 'main-chat' },
            )
          }
          onOpenGoalDetails={(goalId) => setRoute({ kind: 'work', tab: 'goals', goalId })}
        />
      ) : route.kind === 'activity' ? (
        <ActivityScreen
          onBack={() => setRoute({ kind: 'settings', subview: 'root' })}
          onOpenGoalDetails={(goalId) => setRoute({ kind: 'work', tab: 'goals', goalId })}
        />
      ) : route.kind === 'settings' ? (
        <SettingsScreen
          initialView={route.subview ?? 'root'}
          onOpenDrawer={openDrawer}
          onOpenActivity={() => setRoute({ kind: 'activity' })}
          onOpenAddRuntime={onOpenAddRuntime}
        />
      ) : route.kind === 'artifact' ? (
        <ArtifactPreviewScreen
          conversationId={route.conversationId}
          artifact={route.artifact}
          onBack={() => setRoute({ kind: 'main-chat' })}
        />
      ) : (
        <LiveChatScreen
          onOpenDrawer={openDrawer}
          onOpenSchedules={() => setRoute({ kind: 'schedules', returnTo: 'main-chat' })}
          onOpenArtifact={(conversationId, artifact) =>
            setRoute({ kind: 'artifact', conversationId, artifact })
          }
          onPickPhoto={() => void handlePickPhoto()}
          onPickFile={() => void handlePickFile()}
          pendingAttachments={pendingAttachments}
          onRemovePendingAttachment={(id) =>
            setPendingAttachments((prev) => prev.filter((item) => item.attachmentId !== id))
          }
          uploadingAttachment={uploadingAttachment}
        />
      )}

      <NavigationDrawer
        open={drawerOpen}
        activeDestination={drawerDestination}
        activeChatTarget={target}
        goals={goals}
        sidechats={sidechats}
        unreadNotifications={unreadNotifications}
        onClose={() => setDrawerOpen(false)}
        onSelectDestination={handleSelectDestination}
        onSelectGoalChat={(goal) => {
          openGoalChat(goal.goalId, goal.title);
          setRoute({ kind: 'main-chat' });
        }}
        onSelectSidechat={(item) => {
          openConversation(item.conversationId, item.title);
          setRoute({ kind: 'main-chat' });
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
          setRoute({ kind: 'main-chat' });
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
  const [devRouteRequest, setDevRouteRequest] = useState<string | null>(null);

  useEffect(() => {
    const handleUrl = (url: string | null, isInitialLaunch: boolean) => {
      if (!url) return;
      if (url.startsWith('hhpair://')) {
        if (isInitialLaunch && readPreference('last_initial_pair_url') === url) {
          return;
        }
        writePreference('last_initial_pair_url', url);
        setAddingRuntime(false);
        setWorkbenchFromAuth(false);
        void pairWithUri(url);
        return;
      }
      if (!__DEV__) return;
      const params = parseQueryParams(url);
      if (params.pair) {
        if (isInitialLaunch && readPreference('last_initial_pair_url') === params.pair) {
          return;
        }
        writePreference('last_initial_pair_url', params.pair);
        setAddingRuntime(false);
        setWorkbenchFromAuth(false);
        void pairWithUri(params.pair);
        return;
      }
      if (params.lang === 'en' || params.lang === 'zh-CN') setLanguage(params.lang);
      if (params.theme === 'light' || params.theme === 'dark' || params.theme === 'system') {
        setPreference(params.theme);
      }
      if (params.screen === 'workbench') {
        setWorkbenchFromAuth(true);
        setDevRouteRequest('workbench');
      } else if (params.screen) {
        setWorkbenchFromAuth(false);
        setDevRouteRequest(params.screen);
      }
      if (params.mode === 'default' || params.mode === 'running' || params.mode === 'approval') {
        setDemoMode(params.mode);
      }
    };
    void Linking.getInitialURL().then((url) => handleUrl(url, true));
    if (__DEV__ && Platform.OS === 'ios') {
      const devUrl = Settings.get('hhDevUrl');
      if (typeof devUrl === 'string' && devUrl.trim()) {
        Settings.set({ hhDevUrl: '' });
        handleUrl(devUrl.trim(), false);
      }
    }
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url, false));
    return () => sub.remove();
  }, [pairWithUri, setLanguage, setPreference]);

  const isAuthenticatedShell = (phase === 'connected' && session !== null) || isOfflineBrowsing;

  if (workbenchFromAuth && !isAuthenticatedShell) {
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

  return (
    <View style={styles.root}>
      <StatusBar
        style={mode === 'dark' ? 'light' : 'dark'}
        translucent
        backgroundColor="transparent"
      />
      {isAuthenticatedShell && !addingRuntime ? (
        <ChatCoordinatorProvider>
          <AuthenticatedWorkspace
            initialScreen={initialScreen}
            initialDrawerOpen={initialDrawerOpen}
            initialDemoMode={demoMode}
            devRouteRequest={devRouteRequest}
            onClearDevRoute={() => setDevRouteRequest(null)}
            onOpenAddRuntime={() => setAddingRuntime(true)}
          />
        </ChatCoordinatorProvider>
      ) : (
        <ConnectionFlowScreen
          onCancelAdding={addingRuntime ? () => setAddingRuntime(false) : undefined}
          onOpenWorkbench={() => setWorkbenchFromAuth(true)}
        />
      )}
    </View>
  );
}

export function App({
  initialLanguage,
  initialAppearance,
  initialScreen = 'main-chat',
  initialDrawerOpen = false,
  initialDemoMode = 'default',
}: MobileAppProps) {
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

export const MobileApp = App;

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});

export default App;
