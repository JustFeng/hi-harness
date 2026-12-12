import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { AttentionItem, AttentionSnapshot } from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useChatCoordinator } from '../../session/chat-coordinator';
import { AppBar, Button, Divider, IconButton, ListRow, MobileIcon, SectionHeader } from '../../ui';

function formatNotifTime(iso: string, isZh: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const timeStr = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return timeStr;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return isZh ? `昨天 ${timeStr}` : `Yesterday at ${timeStr}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${timeStr}`;
}

export function NotificationsScreen({
  onOpenDrawer,
  onOpenGoalChat,
  onOpenConversation,
  onOpenGoalDetails,
}: {
  onOpenDrawer(): void;
  onOpenGoalChat(goalId: string, title?: string): void;
  onOpenConversation(conversationId: string, title?: string): void;
  onOpenGoalDetails(goalId: string): void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const isZh = language === 'zh-CN';
  const { session } = useConnection();
  const { refreshWorkspaceLists } = useChatCoordinator();

  const [tab, setTab] = useState<'all' | 'unread'>('all');
  const [items, setItems] = useState<AttentionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<AttentionItem | null>(null);
  const [locallySeen, setLocallySeen] = useState<Record<string, true>>({});

  const loadNotifications = useCallback(
    async (isRefresh = false) => {
      if (!session) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const snap = (await session.transport.request('/v1/notifications')) as AttentionSnapshot;
        setItems([...(snap.items ?? [])]);
      } catch {
        // Keep current list on transient error
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [session],
  );

  useEffect(() => {
    void loadNotifications(false);
  }, [loadNotifications]);

  const markItemSeen = useCallback(
    async (item: AttentionItem) => {
      setLocallySeen((prev) => ({ ...prev, [item.key]: true }));
      if (!session) return;
      try {
        await session.transport.request('/v1/outputs/presence', 'POST', {
          deviceId: session.profile.deviceId,
          observedAt: Date.now(),
          foreground: true,
          active: true,
          conversationId: item.conversationId,
        });
        void refreshWorkspaceLists();
      } catch {
        // Non-blocking read receipt
      }
    },
    [refreshWorkspaceLists, session],
  );

  const openDetail = (item: AttentionItem) => {
    setSelected(item);
    if (!item.seen && !locallySeen[item.key]) {
      void markItemSeen(item);
    }
  };

  const displaySourceLabel = (item: AttentionItem): string => {
    if (item.presentation?.conversationTitle) return item.presentation.conversationTitle;
    if (item.presentation?.source === 'main' || item.sourceLabel === '主聊') {
      return t('nav.mainChat');
    }
    return item.sourceLabel;
  };

  const displayTitle = (item: AttentionItem): string => {
    if (item.title === '主聊' && item.presentation?.source === 'main') {
      return t('nav.mainChat');
    }
    return item.title;
  };

  if (selected) {
    const isGoal = Boolean(selected.goalId);
    const ctaLabel = selected.requiresAction
      ? t('notifications.reviewTask')
      : isGoal
        ? t('notifications.openGoalChat')
        : t('nav.mainChat');

    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar
          title={t('notifications.details')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={() => {
                setSelected(null);
                void loadNotifications(true);
              }}
              accessibilityLabel={t('common.back')}
            />
          }
        />
        <ScrollView contentContainerStyle={styles.detailScroll}>
          <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>
            {displayTitle(selected)}
          </Text>
          <Text style={[styles.detailMeta, { color: theme.colors.inkMuted }]}>
            {formatNotifTime(selected.createdAt, isZh)}
          </Text>
          <Text style={[styles.detailBody, { color: theme.colors.ink }]}>{selected.summary}</Text>

          <SectionHeader label={t('notifications.from')} />
          <ListRow
            title={displaySourceLabel(selected)}
            icon={isGoal ? 'target' : 'chat'}
            showChevron
            onPress={() => {
              if (selected.goalId) {
                onOpenGoalDetails(selected.goalId);
              } else {
                onOpenConversation(selected.conversationId, selected.sourceLabel);
              }
            }}
          />
        </ScrollView>

        <View style={[styles.bottomCtaBar, { borderTopColor: theme.colors.border }]}>
          <Button
            label={ctaLabel}
            variant="primary"
            fullWidth
            onPress={() => {
              if (selected.goalId) {
                onOpenGoalChat(
                  selected.goalId,
                  selected.presentation?.conversationTitle ?? selected.sourceLabel,
                );
              } else {
                onOpenConversation(
                  selected.conversationId,
                  selected.presentation?.conversationTitle ?? selected.sourceLabel,
                );
              }
            }}
          />
        </View>
      </SafeAreaView>
    );
  }

  const visible =
    tab === 'unread' ? items.filter((item) => !item.seen && !locallySeen[item.key]) : items;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.colors.canvas }]} edges={['top']}>
      <AppBar
        title={t('notifications.title')}
        left={<IconButton icon="menu" onPress={onOpenDrawer} accessibilityLabel="Menu" />}
      />

      <View style={[styles.tabBar, { borderBottomColor: theme.colors.border }]}>
        {(['all', 'unread'] as const).map((item) => {
          const active = tab === item;
          return (
            <Pressable
              key={item}
              onPress={() => setTab(item)}
              style={styles.tabItem}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
            >
              <Text
                style={[
                  styles.tabText,
                  { color: active ? theme.colors.inkStrong : theme.colors.inkMuted },
                  active && styles.tabTextActive,
                ]}
              >
                {item === 'all' ? t('notifications.all') : t('notifications.unread')}
              </Text>
              {active ? (
                <View style={[styles.tabUnderline, { backgroundColor: theme.colors.inkStrong }]} />
              ) : null}
            </Pressable>
          );
        })}
      </View>

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.calloutBar} />
        </View>
      ) : visible.length === 0 ? (
        <ScrollView
          contentContainerStyle={styles.emptyBox}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadNotifications(true)}
            />
          }
        >
          <MobileIcon name="bell" size={28} color={theme.colors.inkFaint} />
          <Text style={[styles.emptyText, { color: theme.colors.inkMuted }]}>
            {tab === 'unread' ? t('notifications.emptyUnread') : t('notifications.empty')}
          </Text>
        </ScrollView>
      ) : (
        <ScrollView
          contentContainerStyle={styles.listScroll}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadNotifications(true)}
            />
          }
        >
          {visible.map((item, idx) => {
            const isUnread = !item.seen && !locallySeen[item.key];
            return (
              <View key={item.key}>
                <Pressable
                  onPress={() => openDetail(item)}
                  style={({ pressed }) => [styles.notifRow, pressed && { opacity: 0.7 }]}
                >
                  <View style={styles.notifHeader}>
                    <View style={styles.notifSourceRow}>
                      {isUnread ? (
                        <View
                          style={[styles.unreadDot, { backgroundColor: theme.colors.calloutBar }]}
                        />
                      ) : null}
                      <Text
                        style={[styles.notifSource, { color: theme.colors.inkMuted }]}
                        numberOfLines={1}
                      >
                        {displaySourceLabel(item)}
                      </Text>
                    </View>
                    <Text style={[styles.notifTime, { color: theme.colors.inkMuted }]}>
                      {formatNotifTime(item.createdAt, isZh)}
                    </Text>
                  </View>
                  <Text style={[styles.notifTitle, { color: theme.colors.inkStrong }]}>
                    {displayTitle(item)}
                  </Text>
                  <Text
                    style={[styles.notifSummary, { color: theme.colors.inkSecondary }]}
                    numberOfLines={2}
                  >
                    {item.summary}
                  </Text>
                </Pressable>
                {idx < visible.length - 1 ? <Divider insetLeft={20} /> : null}
              </View>
            );
          })}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  tabBar: {
    flexDirection: 'row',
    paddingHorizontal: 20,
    gap: 24,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabItem: { paddingVertical: 12, position: 'relative' },
  tabText: { fontSize: 15, fontWeight: '500' },
  tabTextActive: { fontWeight: '600' },
  tabUnderline: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 2,
    borderRadius: 1,
  },
  listScroll: { paddingBottom: 32 },
  notifRow: { paddingHorizontal: 20, paddingVertical: 16, gap: 4 },
  notifHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  notifSourceRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  unreadDot: { width: 6, height: 6, borderRadius: 3 },
  notifSource: { fontSize: 12.5, flex: 1 },
  notifTime: { fontSize: 12 },
  notifTitle: { fontSize: 15, fontWeight: '600', lineHeight: 21 },
  notifSummary: { fontSize: 13.5, lineHeight: 19 },
  detailScroll: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 40 },
  detailHeading: { fontSize: 22, fontWeight: '700', lineHeight: 28, letterSpacing: -0.3 },
  detailMeta: { fontSize: 13, marginTop: 6 },
  detailBody: { fontSize: 15, lineHeight: 23, marginTop: 18, marginBottom: 14 },
  bottomCtaBar: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyBox: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 96,
    gap: 12,
  },
  emptyText: { fontSize: 14 },
});
