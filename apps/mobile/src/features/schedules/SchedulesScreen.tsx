import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { Schedule } from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { useChatCoordinator } from '../../session/chat-coordinator';
import {
  AppBar,
  EmptyState,
  ErrorState,
  IconButton,
  ListRow,
  LoadingState,
  Screen,
  SectionHeader,
} from '../../ui';

function formatScheduleRule(schedule: Schedule, isZh: boolean): string {
  const { rule } = schedule;
  if (rule.kind === 'cron') return rule.expression;
  if (rule.kind === 'once') {
    const d = new Date(rule.at);
    return Number.isNaN(d.getTime()) ? rule.at : d.toLocaleString();
  }
  const mins = Math.round(rule.seconds / 60);
  if (mins >= 1440 && mins % 1440 === 0) {
    const days = mins / 1440;
    return isZh ? `每 ${days} 天` : days === 1 ? 'Every day' : `Every ${days} days`;
  }
  if (mins >= 60 && mins % 60 === 0) {
    const hrs = mins / 60;
    return isZh ? `每 ${hrs} 小时` : hrs === 1 ? 'Every hour' : `Every ${hrs} hours`;
  }
  return isZh ? `每 ${Math.max(1, mins)} 分钟` : `Every ${Math.max(1, mins)} minutes`;
}

function formatNextFire(iso: string | null, isZh: boolean): string {
  if (!iso) return isZh ? '无计划执行' : 'Not scheduled';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const monthsEn = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  if (isZh) return `${date.getMonth() + 1}月${date.getDate()}日 ${hh}:${mm}`;
  return `${monthsEn[date.getMonth()]} ${date.getDate()} at ${hh}:${mm}`;
}

export function SchedulesScreen({
  initialSchedule,
  onBack,
  onOpenGoalDetails,
}: {
  initialSchedule?: Schedule | null;
  onBack(): void;
  onOpenGoalDetails(goalId: string): void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const isZh = language === 'zh-CN';
  const { client, goals } = useChatCoordinator();

  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loading, setLoading] = useState(!initialSchedule);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Schedule | null>(initialSchedule ?? null);

  const goalTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of goals) map.set(g.goalId, g.title);
    return map;
  }, [goals]);

  const loadSchedules = useCallback(
    async (isRefresh = false) => {
      if (!client) {
        setLoading(false);
        setRefreshing(false);
        setLoadError(t('common.loadError'));
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const page = await client.schedules();
        setSchedules([...page.items]);
        setHasLoaded(true);
      } catch (error) {
        setLoadError(
          error instanceof Error && error.message ? error.message : t('common.loadError'),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client, t],
  );

  useEffect(() => {
    void loadSchedules(false);
  }, [loadSchedules]);

  if (selected) {
    const lines = selected.instruction.split('\n').filter((line) => line.trim());
    const heading = lines[0] ?? selected.instruction;
    const body = lines.slice(1).join('\n') || selected.instruction;
    const goalId = selected.source.goalId;
    const goalTitle = goalId ? (goalTitles.get(goalId) ?? goalId) : undefined;
    const stateLabel =
      selected.state === 'paused'
        ? t('work.paused')
        : selected.state === 'completed'
          ? t('work.completed')
          : t('work.active');

    return (
      <Screen edges={['top', 'bottom']}>
        <AppBar
          title={t('schedules.details')}
          left={
            <IconButton
              icon="chevron-left"
              onPress={() => {
                if (initialSchedule && selected.scheduleId === initialSchedule.scheduleId) {
                  onBack();
                } else {
                  setSelected(null);
                }
              }}
              accessibilityLabel={t('common.back')}
            />
          }
        />
        <ScrollView contentContainerStyle={styles.detailScroll}>
          <Text style={[styles.detailHeading, { color: theme.colors.inkStrong }]}>{heading}</Text>
          <Text style={[styles.detailMeta, { color: theme.colors.inkMuted }]}>{stateLabel}</Text>
          <Text style={[styles.bodyCopy, { color: theme.colors.ink }]}>{body}</Text>

          <View style={styles.metaTable}>
            <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                {t('schedules.schedule')}
              </Text>
              <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]}>
                {formatScheduleRule(selected, isZh)}
              </Text>
            </View>
            <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                {t('schedules.timezone')}
              </Text>
              <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]}>
                {selected.timezone}
              </Text>
            </View>
            <View style={[styles.metaRow, { borderBottomColor: theme.colors.border }]}>
              <Text style={[styles.metaKey, { color: theme.colors.inkMuted }]}>
                {t('schedules.nextRun')}
              </Text>
              <Text style={[styles.metaVal, { color: theme.colors.inkStrong }]}>
                {formatNextFire(selected.nextFireAt, isZh)}
              </Text>
            </View>
          </View>

          {goalId ? (
            <>
              <SectionHeader label={t('work.relatedGoal')} />
              <ListRow
                title={goalTitle ?? goalId}
                icon="target"
                showChevron
                onPress={() => onOpenGoalDetails(goalId)}
              />
            </>
          ) : null}

          <View style={[styles.noteBox, { backgroundColor: theme.colors.surfaceSubtle }]}>
            <Text style={[styles.noteText, { color: theme.colors.inkMuted }]}>
              {t('schedules.readOnlyNote')}
            </Text>
          </View>
        </ScrollView>
      </Screen>
    );
  }

  const active = schedules.filter((s) => s.state === 'active');
  const paused = schedules.filter((s) => s.state === 'paused');

  return (
    <Screen edges={['top', 'bottom']}>
      <AppBar
        title={t('schedules.title')}
        left={
          <IconButton icon="chevron-left" onPress={onBack} accessibilityLabel={t('common.back')} />
        }
      />

      {loadError && hasLoaded && schedules.length > 0 ? (
        <View
          style={[
            styles.inlineBanner,
            {
              backgroundColor: theme.colors.dangerSoft,
              borderBottomColor: theme.colors.border,
              paddingHorizontal: theme.spacing.lg,
              paddingVertical: theme.spacing.sm,
            },
          ]}
        >
          <Text style={[theme.typography.meta, { color: theme.colors.danger }]}>
            {t('common.refreshError')}
          </Text>
        </View>
      ) : null}

      {loading && !hasLoaded ? (
        <LoadingState />
      ) : loadError && !hasLoaded ? (
        <ErrorState
          message={loadError}
          onRetry={() => void loadSchedules(false)}
          refreshing={refreshing}
          onRefresh={() => void loadSchedules(true)}
        />
      ) : schedules.length === 0 ? (
        <EmptyState
          icon="calendar"
          title={t('schedules.empty')}
          refreshing={refreshing}
          onRefresh={() => void loadSchedules(true)}
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.listScroll}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void loadSchedules(true)} />
          }
        >
          {active.length > 0 ? (
            <>
              <SectionHeader label={t('work.active')} />
              {active.map((sched, idx) => {
                const gName = sched.source.goalId ? goalTitles.get(sched.source.goalId) : undefined;
                const title = sched.instruction.split('\n')[0] ?? sched.instruction;
                return (
                  <ListRow
                    key={sched.scheduleId}
                    title={title}
                    subtitle={[gName, formatScheduleRule(sched, isZh)].filter(Boolean).join(' · ')}
                    showChevron
                    showDivider={idx < active.length - 1}
                    onPress={() => setSelected(sched)}
                  />
                );
              })}
            </>
          ) : null}

          {paused.length > 0 ? (
            <>
              <SectionHeader label={t('work.paused')} />
              {paused.map((sched, idx) => {
                const gName = sched.source.goalId ? goalTitles.get(sched.source.goalId) : undefined;
                const title = sched.instruction.split('\n')[0] ?? sched.instruction;
                return (
                  <ListRow
                    key={sched.scheduleId}
                    title={title}
                    subtitle={[gName, t('work.paused')].filter(Boolean).join(' · ')}
                    showChevron
                    showDivider={idx < paused.length - 1}
                    onPress={() => setSelected(sched)}
                  />
                );
              })}
            </>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  inlineBanner: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listScroll: { paddingHorizontal: 16, paddingBottom: 32 },
  detailScroll: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 40 },
  detailHeading: { fontSize: 22, fontWeight: '700', lineHeight: 28, letterSpacing: -0.3 },
  detailMeta: { fontSize: 13, marginTop: 6 },
  bodyCopy: { fontSize: 15, lineHeight: 23, marginTop: 16 },
  metaTable: { marginTop: 20 },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  metaKey: { fontSize: 14 },
  metaVal: { fontSize: 14, fontWeight: '500' },
  noteBox: { marginTop: 24, padding: 14, borderRadius: 12 },
  noteText: { fontSize: 13, lineHeight: 19 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  emptyBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingBottom: 80 },
  emptyText: { fontSize: 14 },
});
