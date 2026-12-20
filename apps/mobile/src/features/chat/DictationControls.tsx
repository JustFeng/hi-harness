import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { IconButton } from '../../ui';
import type { DictationPhase } from './useDictation';

const cancelDistance = 56;

export function DictationControls({
  phase,
  online,
  onKeyboard,
  onStart,
  onFinish,
  onCancel,
}: {
  phase: DictationPhase;
  online: boolean;
  onKeyboard(): void;
  onStart(): void;
  onFinish(): void;
  onCancel(): void;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const origin = useRef<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const listening = phase === 'listening';
  useEffect(() => {
    if (!listening) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [listening]);

  if (phase === 'review') {
    return (
      <View style={styles.row}>
        <IconButton
          icon="close"
          accessibilityLabel={t('chat.dictation.cancel')}
          onPress={onCancel}
        />
        <Text style={[styles.review, theme.typography.subtext, { color: theme.colors.inkStrong }]}>
          {t('chat.dictation.review')}
        </Text>
        <IconButton icon="check" accessibilityLabel={t('chat.dictation.keep')} onPress={onFinish} />
      </View>
    );
  }

  const waiting = phase === 'preparing' || phase === 'finishing';
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  const label = waiting
    ? t(`chat.dictation.${phase}`)
    : cancelling
      ? t('chat.dictation.cancelOnRelease')
      : listening
        ? t('chat.dictation.listening')
        : t('chat.dictation.hold');
  const color = listening ? theme.colors.primaryButtonText : theme.colors.inkStrong;

  return (
    <View style={styles.row}>
      <IconButton
        icon="keyboard"
        size={23}
        accessibilityLabel={t('chat.dictation.keyboard')}
        onPress={onKeyboard}
      />
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={listening && !cancelling ? t('chat.dictation.finish') : label}
        accessibilityHint={t('chat.dictation.accessible')}
        accessibilityState={{ disabled: waiting, busy: waiting }}
        onAccessibilityTap={listening ? onFinish : onStart}
        onStartShouldSetResponder={() => phase === 'ready'}
        onResponderGrant={(event) => {
          origin.current = event.nativeEvent.pageY;
          setCancelling(false);
          onStart();
        }}
        onResponderMove={(event) => {
          if (origin.current !== null)
            setCancelling(origin.current - event.nativeEvent.pageY >= cancelDistance);
        }}
        onResponderRelease={(event) => {
          const from = origin.current;
          origin.current = null;
          if (from === null) return;
          // Use screen coordinates: new lines in the transcript move the composer.
          if (from - event.nativeEvent.pageY >= cancelDistance) onCancel();
          else onFinish();
        }}
        onResponderTerminationRequest={() => false}
        onResponderTerminate={() => {
          if (origin.current !== null) onCancel();
          origin.current = null;
        }}
        style={[
          styles.hold,
          {
            backgroundColor: cancelling
              ? theme.colors.danger
              : listening
                ? theme.colors.primaryButton
                : theme.colors.surfaceSubtle,
            borderRadius: theme.radius.lg,
          },
        ]}
      >
        <View style={styles.center}>
          {waiting && <ActivityIndicator size="small" color={color} />}
          <Text style={[styles.label, { color }]}>{label}</Text>
          {listening && (
            <Text style={[theme.typography.meta, styles.clock, { color }]}>{time}</Text>
          )}
        </View>
        {!waiting && (
          <Text
            style={[
              theme.typography.meta,
              { textAlign: 'center', color: listening ? color : theme.colors.inkSecondary },
            ]}
          >
            {listening
              ? t(cancelling ? 'chat.dictation.resumeHint' : 'chat.dictation.hint')
              : t(online ? 'chat.dictation.online' : 'chat.dictation.local')}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  review: { flex: 1, textAlign: 'center' },
  center: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  hold: {
    flex: 1,
    minHeight: 58,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  label: { fontSize: 16, fontWeight: '600' },
  clock: { fontVariant: ['tabular-nums'] },
});
