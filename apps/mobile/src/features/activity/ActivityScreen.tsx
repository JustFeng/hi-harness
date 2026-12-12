import { useCallback, useEffect, useMemo, useState } from 'react';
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
import type { EventRecord, Page } from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useChatCoordinator } from '../../session/chat-coordinator';
import { AppBar, Divider, IconButton, ListRow, MobileIcon, SectionHeader } from '../../ui';

function eventTitleAndBody(record: EventRecord): { source: string; title: string; body: string } {
  const source = record.received.event.client?.app || 'Event';
  const rawBody = record.received.event.body as Record<string, unknown> | string | null | undefined;
  if (typeof rawBody === 'string') {
    const first = rawBody.split('\n')[0] ?? rawBody;
    return { source, title: first.slice(0, 100), body: rawBody };
  }
  if (rawBody && typeof rawBody === 'object') {
    const title =
      (typeof rawBody.title === 'string' && rawBody.title) ||
      (typeof rawBody.subject === 'string' && rawBody.subject) ||
      (typeof rawBody.summary === 'string' && rawBody.summary) ||
      (typeof rawBody.text === 'string' && rawBody.text.slice(0, 80)) ||
      source;
    const body =
      (typeof rawBody.body === 'string' && rawBody.body) ||
      (typeof rawBody.text === 'string' && rawBody.text) ||
      (typeof rawBody.message === 'string' && rawBody.message) ||
      JSON.stringify(rawBody, null, 2);
    return { source, title, body };
  }
  return { source, title: source, body: '' };
}

function decisionSummary(
  record: EventRecord,
  goalTitles: Map<string, string>,
  isZh: boolean,
): { label: string; detail: string; goalId?: string } {
  const evalState = record.evaluation;
  if (!evalState) {
    return {
      label: isZh ? '等待处理' : 'Pending',
      detail: isZh ? '尚未生成路由判定。' : 'Awaiting decision routing.',
    };
  }
  if (evalState.status === 'pending') {
    return {
      label: isZh ? '待重试' : 'Pending retry',
      detail: evalState.reason,
    };
  }
  if (evalState.status === 'discarded') {
    return {
      label: isZh ? '已忽略' : 'Discarded',
      detail: evalState.reason,
    };
  }
  const firstRouted = evalState.decisions.find((d) => d.tag === 'do' || d.tag === 'wait');
  if (!firstRouted) {
    return {
      label: isZh ? '无需路由' : 'No routing needed',
      detail: isZh ? '已记录，未触发会话执行。' : 'Recorded without routing to a goal.',
    };
  }
  const target = firstRouted.target;
  if (target.type === 'goal_session') {
    const gTitle = goalTitles.get(target.id) ?? target.id;
    return {
      label: isZh ? `已路由至 ${gTitle}` : `Routed to ${gTitle}`,
      detail: isZh ? `已发送至「${gTitle}」继续跟进。` : `Sent to "${gTitle}" for follow-up.`,
      goalId: target.id,
    };
  }
  return {
    label: isZh ? '已路由至主聊' : 'Routed to Main chat',
    detail: isZh ? '已发送至主聊处理。' : 'Sent to Main chat for review.',
  };
}

function bucketForTimestamp(iso: string): 'today' | 'yesterday' | 'earlier' {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'earlier';
  const now = new Date();
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return 'today';
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return 'yesterday';
  }
  return 'earlier';
}

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function ActivityScreen({
  onBack,
  onOpenGoalDetails,
}: {
  onBack(): void;
  onOpenGoalDetails(goalId: string): void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const isZh = language === 'zh-CN';
  const { session } = useConnection();
  const { goals } = useChatCoordinator();

  const [events, setEvents] = useState<EventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<EventRecord | null>(null);

  const goalTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of goals) {
      map.set(g.goalId, g.title);
      if (
        'goalSessionId' in g &&
        typeof (g as { goalSessionId?: string }).goalSessionId === 'string'
      ) {
        map.set((g as { goalSessionId: string }).goalSessionId, g.title);
      }
    }
    return map;
  }, [goals]);

  const loadEvents = useCallback(
    async (isRefresh = false) => {
      if (!session) {
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      try {
        const page = (await session.transport.request('/v1/events?limit=50')) as Page<EventRecord>;
        setEvents([...(page.items ?? [])]);
      } catch {
        // Keep current items
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [session],
  );

  useEffect(() => {
    void loadEvents(false);
  }, [loadEvents]);

  if (selected) {
    const parsed = eventTitleAndBody(selected);
    const decision = decisionSummary(selected, goalTitles, isZh);
    return (
      <SafeAreaView
        style={[styles.screen, { backgroundColor: theme.colors.canvas }]}
        edges={['top', 'bottom']}
      >
        <AppBar
          title={t('activity.details')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={() => setSelected(null)}
              accessibilityLabel={t('common.back')}
            />
          }
        />
        <ScrollView contentContainerStyle={styles.detailScroll}>
          <View style={styles.detailSourceRow}>
            <MobileIcon name="activity" size={20} color={theme.colors.inkStrong} />
            <View>
              <Text style={[styles.detailSource, { color: theme.colors.inkStrong }]}>
                {parsed.source}
              </Text>
              <Text style={[styles.detailTime, { color: theme.colors.inkMuted }]}>
                {formatClock(
                  selected.received.event.timestamp || selected.received.receive_timestamp,
                )}
              </Text>
            </View>
          </View>

          <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>
            {parsed.title}
          </Text>
          {parsed.body ? (
            <Text style={[styles.bodyCopy, { color: theme.colors.ink }]}>{parsed.body}</Text>
          ) : null}

          <SectionHeader label={t('activity.decision')} />
          <View style={styles.decisionBox}>
            <Text style={[styles.decisionTitle, { color: theme.colors.inkStrong }]}>
              {decision.label}
            </Text>
            <Text style={[styles.decisionDetail, { color: theme.colors.inkSecondary }]}>
              {decision.detail}
            </Text>
          </View>

          {decision.goalId ? (
            <>
              <SectionHeader label={t('work.relatedGoal')} />
              <ListRow
                title={goalTitles.get(decision.goalId) ?? decision.goalId}
                icon="target"
                showChevron
                onPress={() => onOpenGoalDetails(decision.goalId!)}
              />
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    );
  }

  const grouped = {
    today: events.filter(
      (e) =>
        bucketForTimestamp(e.received.event.timestamp || e.received.receive_timestamp) === 'today',
    ),
    yesterday: events.filter(
      (e) =>
        bucketForTimestamp(e.received.event.timestamp || e.received.receive_timestamp) ===
        'yesterday',
    ),
    earlier: events.filter(
      (e) =>
        bucketForTimestamp(e.received.event.timestamp || e.received.receive_timestamp) ===
        'earlier',
    ),
  };

  const renderGroup = (label: string, list: EventRecord[]) => {
    if (!list.length) return null;
    return (
      <View key={label}>
        <View style={styles.sectionPad}>
          <SectionHeader label={label} />
        </View>
        {list.map((ev, idx) => {
          const parsed = eventTitleAndBody(ev);
          const decision = decisionSummary(ev, goalTitles, isZh);
          return (
            <View key={ev.eventId}>
              <Pressable
                onPress={() => setSelected(ev)}
                style={({ pressed }) => [styles.eventRow, pressed && { opacity: 0.7 }]}
              >
                <View style={styles.eventHeader}>
                  <Text style={[styles.eventSource, { color: theme.colors.inkMuted }]}>
                    {parsed.source}
                  </Text>
                  <Text style={[styles.eventTime, { color: theme.colors.inkMuted }]}>
                    {formatClock(ev.received.event.timestamp || ev.received.receive_timestamp)}
                  </Text>
                </View>
                <Text
                  style={[styles.eventTitle, { color: theme.colors.inkStrong }]}
                  numberOfLines={2}
                >
                  {parsed.title}
                </Text>
                <Text style={[styles.eventDecision, { color: theme.colors.inkSecondary }]}>
                  {decision.label}
                </Text>
              </Pressable>
              {idx < list.length - 1 ? <Divider insetLeft={20} /> : null}
            </View>
          );
        })}
      </View>
    );
  };

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: theme.colors.canvas }]} edges={['top']}>
      <AppBar
        title={t('activity.title')}
        left={
          <IconButton icon="chevron-left" onPress={onBack} accessibilityLabel={t('common.back')} />
        }
      />

      {loading ? (
        <View style={styles.centered}>
          <ActivityIndicator color={theme.colors.calloutBar} />
        </View>
      ) : events.length === 0 ? (
        <View style={styles.emptyBox}>
          <MobileIcon name="activity" size={28} color={theme.colors.inkFaint} />
          <Text style={[styles.emptyText, { color: theme.colors.inkMuted }]}>
            {t('activity.empty')}
          </Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.listScroll}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void loadEvents(true)} />
          }
        >
          {renderGroup(t('activity.today'), grouped.today)}
          {renderGroup(t('activity.yesterday'), grouped.yesterday)}
          {renderGroup(t('activity.earlier'), grouped.earlier)}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  listScroll: { paddingBottom: 32 },
  sectionPad: { paddingHorizontal: 16 },
  eventRow: { paddingHorizontal: 20, paddingVertical: 14, gap: 4 },
  eventHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  eventSource: { fontSize: 12.5 },
  eventTime: { fontSize: 12 },
  eventTitle: { fontSize: 15, fontWeight: '600', lineHeight: 21 },
  eventDecision: { fontSize: 13.5 },
  detailScroll: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 40 },
  detailSourceRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 20 },
  detailSource: { fontSize: 16, fontWeight: '600' },
  detailTime: { fontSize: 12.5, marginTop: 2 },
  detailHeading: { fontSize: 20, fontWeight: '700', lineHeight: 26 },
  bodyCopy: { fontSize: 15, lineHeight: 23, marginTop: 12, marginBottom: 14 },
  decisionBox: { paddingVertical: 8, gap: 4 },
  decisionTitle: { fontSize: 15, fontWeight: '600' },
  decisionDetail: { fontSize: 14, lineHeight: 20 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingBottom: 80 },
  emptyText: { fontSize: 14 },
});
