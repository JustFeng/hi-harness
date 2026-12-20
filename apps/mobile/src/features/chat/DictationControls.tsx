import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { IconButton } from '../../ui';
import type { useDictation } from './useDictation';

export function DictationControls({
  phase,
  onFinish,
  onCancel,
}: {
  phase: NonNullable<ReturnType<typeof useDictation>['phase']>;
  onFinish(): void;
  onCancel(): void;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (phase !== 'listening') return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  const waiting = phase === 'preparing' || phase === 'finishing';
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  return (
    <View style={[styles.recording, { borderTopColor: theme.colors.border }]}>
      <IconButton icon="close" accessibilityLabel={t('chat.dictation.cancel')} onPress={onCancel} />
      <View style={styles.indicator}>
        {waiting ? (
          <ActivityIndicator size="small" color={theme.colors.inkSecondary} />
        ) : phase === 'listening' ? (
          <View style={[styles.dot, { backgroundColor: theme.colors.danger }]} />
        ) : null}
        <Text
          style={[
            theme.typography.subtext,
            { color: theme.colors.inkStrong, flexShrink: 1, textAlign: 'center' },
          ]}
        >
          {t(`chat.dictation.${phase}`)}
        </Text>
        {phase === 'listening' && (
          <Text style={[theme.typography.meta, styles.clock, { color: theme.colors.inkSecondary }]}>
            {time}
          </Text>
        )}
      </View>
      <View
        style={[
          styles.confirm,
          { backgroundColor: waiting ? theme.colors.sendDisabled : theme.colors.primaryButton },
        ]}
      >
        <IconButton
          icon="check"
          color={waiting ? theme.colors.inkMuted : theme.colors.primaryButtonText}
          disabled={waiting}
          accessibilityLabel={t(
            phase === 'review' ? 'chat.dictation.keep' : 'chat.dictation.finish',
          )}
          onPress={onFinish}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  recording: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
  },
  indicator: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  clock: { fontVariant: ['tabular-nums'] },
  confirm: { borderRadius: 18 },
});
