import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { MobileIcon } from '../../ui';
import type { PermissionMode } from './fixtures';

export function Composer({
  value,
  onChangeText,
  onSend,
  onStop,
  onOpenAdd,
  onOpenModel,
  onOpenPermission,
  modelLabel,
  permission,
  running = false,
  quoteText,
  onClearQuote,
}: {
  value: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  onStop?: (() => void) | undefined;
  onOpenAdd: () => void;
  onOpenModel: () => void;
  onOpenPermission: () => void;
  modelLabel: string;
  permission: PermissionMode;
  running?: boolean;
  quoteText?: string | null | undefined;
  onClearQuote?: (() => void) | undefined;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const hasText = value.trim().length > 0;

  const permissionIcon =
    permission === 'full' ? 'shield-alert' : permission === 'auto' ? 'shield-check' : 'shield';

  const permissionLabel =
    permission === 'full'
      ? t('chat.permission.full')
      : permission === 'auto'
        ? t('chat.permission.auto')
        : t('chat.permission.ask');

  const permissionColor = permission === 'full' ? theme.colors.danger : theme.colors.inkMuted;

  return (
    <View
      style={[
        styles.shell,
        {
          backgroundColor: theme.colors.composer,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.xl,
        },
      ]}
    >
      {quoteText ? (
        <View
          style={[
            styles.quoteStrip,
            {
              borderLeftColor: theme.colors.calloutBar,
              borderBottomColor: theme.colors.border,
            },
          ]}
        >
          <Text
            numberOfLines={1}
            style={[theme.typography.meta, { color: theme.colors.inkMuted, flex: 1 }]}
          >
            {quoteText}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear quote"
            onPress={onClearQuote}
            hitSlop={8}
          >
            <MobileIcon name="close" size={14} color={theme.colors.inkMuted} />
          </Pressable>
        </View>
      ) : null}

      <View style={styles.inputRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.sheet.addToMessage')}
          onPress={onOpenAdd}
          hitSlop={8}
          style={({ pressed }) => [styles.plusButton, pressed && { opacity: 0.55 }]}
        >
          <MobileIcon name="plus" size={20} color={theme.colors.inkSecondary} />
        </Pressable>

        <TextInput
          value={value}
          onChangeText={onChangeText}
          placeholder={t('chat.messagePlaceholder')}
          placeholderTextColor={theme.colors.inkFaint}
          multiline
          maxLength={4000}
          style={[theme.typography.body, styles.input, { color: theme.colors.ink }]}
        />

        {running ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Stop run"
            onPress={onStop}
            style={({ pressed }) => [
              styles.actionCircle,
              { backgroundColor: theme.colors.primaryButton },
              pressed && { opacity: 0.8 },
            ]}
          >
            <MobileIcon name="stop" size={15} color={theme.colors.primaryButtonText} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Send message"
            disabled={!hasText}
            onPress={onSend}
            style={({ pressed }) => [
              styles.actionCircle,
              {
                backgroundColor: hasText ? theme.colors.primaryButton : theme.colors.sendDisabled,
              },
              pressed && hasText && { opacity: 0.8 },
            ]}
          >
            <MobileIcon
              name="arrow-up"
              size={16}
              color={hasText ? theme.colors.primaryButtonText : theme.colors.inkMuted}
            />
          </Pressable>
        )}
      </View>

      <View style={styles.controlsRow}>
        <Pressable
          accessibilityRole="button"
          onPress={onOpenModel}
          hitSlop={6}
          style={({ pressed }) => [styles.controlTrigger, pressed && { opacity: 0.6 }]}
        >
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
            {modelLabel}
          </Text>
          <MobileIcon name="chevron-down" size={12} color={theme.colors.inkFaint} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={onOpenPermission}
          hitSlop={6}
          style={({ pressed }) => [styles.controlTrigger, pressed && { opacity: 0.6 }]}
        >
          <MobileIcon name={permissionIcon} size={14} color={permissionColor} />
          <Text style={[theme.typography.meta, { color: permissionColor }]}>{permissionLabel}</Text>
          <MobileIcon name="chevron-down" size={12} color={theme.colors.inkFaint} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    marginHorizontal: 14,
    marginBottom: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 10,
  },
  quoteStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderLeftWidth: 2,
    paddingLeft: 8,
    paddingBottom: 8,
    marginBottom: 6,
    borderBottomWidth: 0.5,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 36,
  },
  plusButton: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    flex: 1,
    maxHeight: 110,
    paddingTop: 4,
    paddingBottom: 4,
  },
  actionCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginTop: 8,
    paddingLeft: 4,
  },
  controlTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
});
