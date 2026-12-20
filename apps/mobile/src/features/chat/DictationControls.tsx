import { useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { IconButton, MobileIcon } from '../../ui';
import { DictationOverlay, SpokenText } from './DictationOverlay';
import type { DictationPhase, LevelListener } from './useDictation';

const cancelDistance = 56;

export function DictationControls({
  phase,
  online,
  draft,
  transcript,
  meter,
  primary,
  onKeyboard,
  onStart,
  onFinish,
  onCancel,
}: {
  phase: DictationPhase;
  online: boolean;
  draft: string;
  transcript: string;
  meter: LevelListener;
  primary: ReactNode;
  onKeyboard(): void;
  onStart(): void;
  onFinish(): void;
  onCancel(): void;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const origin = useRef<number | null>(null);
  const [sliding, setSliding] = useState(false);
  const listening = phase === 'listening';
  const finishing = phase === 'finishing';
  const cancelling = listening && sliding;
  const waiting = phase === 'preparing' || finishing;

  if (phase === 'review') {
    return (
      <View style={styles.stack}>
        <SpokenText text={transcript} color={theme.colors.inkStrong} />
        <View style={styles.row}>
          <IconButton
            icon="close"
            accessibilityLabel={t('chat.dictation.cancel')}
            onPress={onCancel}
          />
          <Text
            style={[styles.review, theme.typography.subtext, { color: theme.colors.inkStrong }]}
          >
            {t('chat.dictation.review')}
          </Text>
          <IconButton
            icon="check"
            accessibilityLabel={t('chat.dictation.keep')}
            onPress={onFinish}
          />
        </View>
      </View>
    );
  }

  const label = waiting
    ? t(`chat.dictation.${phase}`)
    : cancelling
      ? t('chat.dictation.cancelOnRelease')
      : listening
        ? t('chat.dictation.finish')
        : t('chat.dictation.hold');
  const color = listening || finishing ? theme.colors.primaryButtonText : theme.colors.inkStrong;
  return (
    <View style={styles.stack}>
      {draft ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.dictation.edit', { text: draft })}
          onPress={onKeyboard}
          disabled={listening || waiting}
          style={styles.draft}
        >
          <Text
            numberOfLines={3}
            ellipsizeMode="head"
            style={[styles.flex, theme.typography.body, { color: theme.colors.inkStrong }]}
          >
            {draft}
          </Text>
          <MobileIcon name="edit" size={16} color={theme.colors.inkSecondary} />
        </Pressable>
      ) : null}
      <View style={styles.row}>
        <View style={styles.side}>
          {listening ? (
            <IconButton
              icon="close"
              accessibilityLabel={t('chat.dictation.cancel')}
              onPress={onCancel}
            />
          ) : (
            <IconButton
              icon="keyboard"
              size={23}
              disabled={finishing}
              accessibilityLabel={t('chat.dictation.keyboard')}
              onPress={onKeyboard}
            />
          )}
        </View>
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityHint={t('chat.dictation.accessible')}
          accessibilityState={{ disabled: waiting, busy: waiting }}
          onAccessibilityTap={listening ? onFinish : onStart}
          onStartShouldSetResponder={() => phase === 'ready'}
          onResponderGrant={(event) => {
            origin.current = event.nativeEvent.pageY;
            setSliding(false);
            onStart();
          }}
          onResponderMove={(event) => {
            if (origin.current !== null)
              setSliding(origin.current - event.nativeEvent.pageY >= cancelDistance);
          }}
          onResponderRelease={(event) => {
            const from = origin.current;
            origin.current = null;
            if (from === null) return;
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
              backgroundColor:
                listening || finishing ? theme.colors.primaryButton : theme.colors.secondaryButton,
              borderRadius: theme.radius.lg,
            },
          ]}
        >
          {listening ? (
            <MobileIcon name="microphone" size={22} color={color} />
          ) : waiting ? (
            <ActivityIndicator size="small" color={color} />
          ) : (
            <>
              <Text style={[styles.label, { color }]}>{label}</Text>
              <Text
                style={[
                  theme.typography.meta,
                  styles.caption,
                  { color: theme.colors.inkSecondary },
                ]}
              >
                {t(online ? 'chat.dictation.online' : 'chat.dictation.local')}
              </Text>
            </>
          )}
        </View>
        <View style={styles.side}>{primary}</View>
      </View>
      {(listening || finishing) && (
        <DictationOverlay
          meter={meter}
          transcript={transcript}
          cancelling={cancelling}
          finishing={finishing}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  side: { width: 40, alignItems: 'center', justifyContent: 'center' },
  draft: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8 },
  flex: { flex: 1 },
  review: { flex: 1, textAlign: 'center' },
  hold: {
    flex: 1,
    minHeight: 56,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 6,
    paddingVertical: 6,
  },
  label: { fontSize: 16, fontWeight: '600', textAlign: 'center' },
  caption: { textAlign: 'center' },
});
