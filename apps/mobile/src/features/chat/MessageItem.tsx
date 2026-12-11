import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { HaiAvatar, MobileIcon, StatusLabel } from '../../ui';
import type { ChatDisplayMessage } from './fixtures';

export function UserMessageBubble({
  message,
  onLongPress,
}: {
  message: ChatDisplayMessage;
  onLongPress?: (() => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const canCollapse = Boolean(message.collapsible && message.text.length > 72);

  return (
    <View style={styles.userRow}>
      <Pressable
        onLongPress={onLongPress}
        style={({ pressed }) => [
          styles.userBubble,
          {
            backgroundColor: theme.colors.userBubble,
            borderRadius: theme.radius.lg,
          },
          pressed && onLongPress && { opacity: 0.85 },
        ]}
      >
        <Text
          numberOfLines={canCollapse && !expanded ? 3 : undefined}
          style={[theme.typography.body, { color: theme.colors.ink }]}
        >
          {message.text}
        </Text>
        {canCollapse ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((value) => !value)}
            hitSlop={6}
            style={styles.collapseToggle}
          >
            <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
              {expanded ? t('chat.showLess') : t('chat.showMore')}
            </Text>
            <View style={expanded ? styles.rotated : undefined}>
              <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
            </View>
          </Pressable>
        ) : null}
      </Pressable>
    </View>
  );
}

export function AssistantMessage({
  message,
  onViewSteps,
  onCopy,
  onLongPress,
}: {
  message: ChatDisplayMessage;
  onViewSteps?: (() => void) | undefined;
  onCopy?: (() => void) | undefined;
  onLongPress?: (() => void) | undefined;
}) {
  const { theme, editorialSerifFamily } = useTheme();
  const { language, t } = useLocale();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    onCopy?.();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const blocks = message.blocks ?? [
    { kind: 'paragraph' as const, segments: [{ text: message.text }] },
  ];

  return (
    <Pressable onLongPress={onLongPress} style={styles.assistantBlock}>
      <View style={styles.assistantHeader}>
        <HaiAvatar size={24} />
        <Text style={[theme.typography.subtext, { fontWeight: '600', color: theme.colors.ink }]}>
          {t('assistantName')}
        </Text>
        <Text style={[theme.typography.meta, { color: theme.colors.inkFaint }]}>
          {message.timestamp}
        </Text>
      </View>

      <View style={styles.assistantBody}>
        {blocks.map((block, index) => {
          if (block.kind === 'heading') {
            return (
              <Text
                key={index}
                style={[
                  theme.typography.editorialHeading,
                  styles.heading,
                  {
                    color: theme.colors.inkStrong,
                    fontFamily: language === 'en' ? editorialSerifFamily : undefined,
                  },
                ]}
              >
                {block.text}
              </Text>
            );
          }

          if (block.kind === 'callout') {
            return (
              <View
                key={index}
                style={[
                  styles.callout,
                  {
                    borderLeftColor: theme.colors.calloutBar,
                  },
                ]}
              >
                <View style={styles.calloutTopLine}>
                  <Text style={[styles.calloutTime, { color: theme.colors.inkStrong }]}>
                    {block.time}
                  </Text>
                  <Text style={[theme.typography.subtext, { color: theme.colors.inkSecondary }]}>
                    {block.cadence}
                  </Text>
                </View>
                {block.note ? (
                  <Text
                    style={[
                      theme.typography.meta,
                      styles.calloutNote,
                      { color: theme.colors.inkMuted },
                    ]}
                  >
                    {block.note}
                  </Text>
                ) : null}
              </View>
            );
          }

          return (
            <Text
              key={index}
              style={[theme.typography.body, styles.paragraph, { color: theme.colors.ink }]}
            >
              {(block.segments ?? []).map((segment, segIndex) => (
                <Text
                  key={segIndex}
                  style={
                    segment.bold ? { fontWeight: '600', color: theme.colors.inkStrong } : undefined
                  }
                >
                  {segment.text}
                </Text>
              ))}
            </Text>
          );
        })}
      </View>

      {message.steps && message.steps.length > 0 ? (
        <View style={styles.footerRow}>
          <View style={styles.footerLeft}>
            <StatusLabel tone="success" label={t('chat.completed')} />
            <Pressable
              accessibilityRole="button"
              onPress={onViewSteps}
              hitSlop={8}
              style={({ pressed }) => [styles.viewStepsButton, pressed && { opacity: 0.6 }]}
            >
              <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
                {t('chat.viewSteps')}
              </Text>
              <MobileIcon name="chevron-down" size={13} color={theme.colors.inkMuted} />
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('chat.sheet.copyText')}
            onPress={handleCopy}
            hitSlop={8}
            style={({ pressed }) => [styles.copyButton, pressed && { opacity: 0.55 }]}
          >
            {copied ? (
              <Text style={[theme.typography.meta, { color: theme.colors.success }]}>
                {t('chat.copied')}
              </Text>
            ) : (
              <MobileIcon name="copy" size={16} color={theme.colors.inkMuted} />
            )}
          </Pressable>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginBottom: 18,
  },
  userBubble: {
    maxWidth: '82%',
    paddingHorizontal: 15,
    paddingVertical: 12,
  },
  collapseToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 8,
  },
  rotated: {
    transform: [{ rotate: '180deg' }],
  },
  assistantBlock: {
    marginBottom: 22,
  },
  assistantHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  assistantBody: {
    gap: 10,
  },
  heading: {
    marginBottom: 2,
  },
  paragraph: {
    lineHeight: 24,
  },
  callout: {
    borderLeftWidth: 2.5,
    paddingLeft: 12,
    paddingVertical: 3,
    marginVertical: 4,
  },
  calloutTopLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: 8,
  },
  calloutTime: {
    fontSize: 22,
    lineHeight: 26,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  calloutNote: {
    marginTop: 3,
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
  },
  footerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  viewStepsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  copyButton: {
    minWidth: 28,
    height: 28,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
});
