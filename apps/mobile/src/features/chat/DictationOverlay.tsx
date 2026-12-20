import { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import type { LevelListener } from './useDictation';

function Waveform({ meter, color }: { meter: LevelListener; color: string }) {
  const [levels, setLevels] = useState(() => Array<number>(23).fill(0));
  useEffect(() => {
    // Only the meter should rerender at audio cadence.
    meter.current = (level) => setLevels((previous) => [...previous.slice(1), level]);
    return () => {
      meter.current = null;
    };
  }, [meter]);
  return (
    <View style={styles.wave} accessible={false}>
      {levels.map((level, index) => (
        <View
          key={index}
          style={[styles.bar, { backgroundColor: color, height: 3 + level * 25 }]}
        />
      ))}
    </View>
  );
}

export function SpokenText({ text, color }: { text: string; color: string }) {
  const { theme } = useTheme();
  const scroll = useRef<ScrollView>(null);
  const follow = () => scroll.current?.scrollToEnd({ animated: false });
  return (
    <ScrollView
      ref={scroll}
      style={styles.preview}
      onLayout={follow}
      onContentSizeChange={follow}
      bounces={false}
    >
      <Text style={[theme.typography.body, { color }]}>{text}</Text>
    </ScrollView>
  );
}

export function DictationOverlay({
  meter,
  transcript,
  cancelling,
  finishing,
}: {
  meter: LevelListener;
  transcript: string;
  cancelling: boolean;
  finishing: boolean;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (finishing) return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [finishing]);
  const time = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  const color = cancelling ? theme.colors.dangerButtonText : theme.colors.primaryButtonText;
  const backgroundColor = cancelling ? theme.colors.dangerButton : theme.colors.primaryButton;
  return (
    <View
      pointerEvents="none"
      style={[styles.overlay, { backgroundColor, borderRadius: theme.radius.xl }]}
    >
      <View style={styles.status}>
        {!finishing && <Waveform meter={meter} color={color} />}
        <Text style={[theme.typography.bodyStrong, styles.clock, { color }]}>{time}</Text>
      </View>
      {transcript ? <SpokenText text={transcript} color={color} /> : null}
      <Text style={[theme.typography.subtext, styles.hint, { color }]}>
        {finishing
          ? t('chat.dictation.finishing')
          : cancelling
            ? t('chat.dictation.resumeHint')
            : t('chat.dictation.hint')}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    bottom: '100%',
    marginBottom: 18,
    alignSelf: 'center',
    width: '100%',
    maxWidth: 420,
    padding: 16,
    gap: 10,
  },
  preview: { maxHeight: 115, flexGrow: 0 },
  status: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 14 },
  wave: { height: 28, flexDirection: 'row', alignItems: 'center', gap: 3 },
  bar: { width: 3, borderRadius: 2 },
  clock: { fontVariant: ['tabular-nums'] },
  hint: { textAlign: 'center' },
});
