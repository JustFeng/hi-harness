import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { AppBottomSheet, Divider, MobileIcon, StatusLabel } from '../../ui';
import type { RunStepItem } from './fixtures';

export function RunStepsSheet({
  visible,
  title,
  timestamp,
  duration,
  steps,
  onClose,
}: {
  visible: boolean;
  title: string;
  timestamp: string;
  duration?: string | undefined;
  steps: readonly RunStepItem[];
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [expandedId, setExpandedId] = useState<string | null>(
    steps.find((item) => item.details && item.details.length > 0)?.id ?? null,
  );

  return (
    <AppBottomSheet visible={visible} title={t('chat.sheet.runDetails')} onClose={onClose}>
      <Text
        style={[
          theme.typography.sheetTitle,
          { color: theme.colors.inkStrong, fontSize: 20, marginBottom: 6 },
        ]}
      >
        {title}
      </Text>
      <View style={styles.statusRow}>
        <StatusLabel
          tone="success"
          label={t('chat.completed')}
          meta={duration ? `${timestamp}  ${duration}` : timestamp}
        />
      </View>
      <Divider />
      <Text
        style={[theme.typography.sectionLabel, styles.stepsLabel, { color: theme.colors.inkMuted }]}
      >
        {t('chat.sheet.steps')}
      </Text>

      <View style={styles.timeline}>
        {steps.map((step, index) => {
          const isLast = index === steps.length - 1;
          const hasDetails = Boolean(step.details && step.details.length > 0);
          const isExpanded = expandedId === step.id;
          return (
            <View key={step.id} style={styles.stepRow}>
              <View style={styles.rail}>
                <View style={styles.node}>
                  <MobileIcon
                    name={step.completed ? 'check-circle' : 'check'}
                    size={15}
                    color={theme.colors.inkSecondary}
                  />
                </View>
                {!isLast ? (
                  <View style={[styles.connector, { backgroundColor: theme.colors.border }]} />
                ) : null}
              </View>
              <View style={styles.stepContent}>
                <Pressable
                  disabled={!hasDetails}
                  onPress={() => setExpandedId((current) => (current === step.id ? null : step.id))}
                  style={styles.stepHeader}
                >
                  <Text style={[theme.typography.body, { color: theme.colors.ink, flex: 1 }]}>
                    {step.label}
                  </Text>
                  <View style={styles.stepTimeRow}>
                    <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                      {step.time}
                    </Text>
                    {!step.completed ? (
                      <View style={isExpanded ? styles.rotated : undefined}>
                        <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
                      </View>
                    ) : null}
                  </View>
                </Pressable>
                {hasDetails && isExpanded ? (
                  <View style={styles.detailBox}>
                    {step.details!.map((detail) => (
                      <View key={detail.key} style={styles.detailPair}>
                        <Text style={[theme.typography.meta, { color: theme.colors.inkFaint }]}>
                          {detail.key}
                        </Text>
                        <Text
                          style={[theme.typography.subtext, { color: theme.colors.inkSecondary }]}
                        >
                          {detail.value}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
              </View>
            </View>
          );
        })}
      </View>
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  statusRow: {
    marginBottom: 16,
  },
  stepsLabel: {
    marginTop: 14,
    marginBottom: 12,
  },
  timeline: {
    paddingBottom: 6,
  },
  stepRow: {
    flexDirection: 'row',
    minHeight: 40,
  },
  rail: {
    width: 24,
    alignItems: 'center',
    marginRight: 10,
  },
  node: {
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  connector: {
    width: 1,
    flex: 1,
    minHeight: 16,
    marginVertical: 3,
  },
  stepContent: {
    flex: 1,
    paddingBottom: 14,
  },
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepTimeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  rotated: {
    transform: [{ rotate: '180deg' }],
  },
  detailBox: {
    marginTop: 10,
    gap: 8,
  },
  detailPair: {
    gap: 2,
  },
});
