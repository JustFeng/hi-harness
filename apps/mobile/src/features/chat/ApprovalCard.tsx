import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { AppBottomSheet, Button, Divider, ListRow, MobileIcon } from '../../ui';
import type { PendingApprovalItem } from './fixtures';

export function ApprovalCard({
  approval,
  onDetails,
  onDeny,
  onApproveOnce,
}: {
  approval: PendingApprovalItem;
  onDetails: () => void;
  onDeny: () => void;
  onApproveOnce: () => void;
}) {
  const { theme, monoFamily } = useTheme();
  const { t } = useLocale();

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          borderRadius: theme.radius.lg,
        },
      ]}
    >
      <View style={styles.titleRow}>
        <MobileIcon name="shield-question" size={18} color={theme.colors.warning} />
        <Text style={[theme.typography.bodyStrong, { color: theme.colors.inkStrong, flex: 1 }]}>
          {approval.title}
        </Text>
      </View>
      <Text
        numberOfLines={1}
        style={[
          theme.typography.mono,
          styles.path,
          { color: theme.colors.inkSecondary, fontFamily: monoFamily },
        ]}
      >
        {approval.summary}
      </Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          onPress={onDetails}
          hitSlop={8}
          style={({ pressed }) => [styles.detailsButton, pressed && { opacity: 0.6 }]}
        >
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted }]}>
            {t('chat.approval.details')}
          </Text>
          <MobileIcon name="chevron-right" size={13} color={theme.colors.inkMuted} />
        </Pressable>
        <View style={styles.buttons}>
          <Button
            label={t('chat.approval.deny')}
            variant="outline"
            size="pill-sm"
            onPress={onDeny}
          />
          <Button
            label={t('chat.approval.approveOnce')}
            variant="primary"
            size="pill-sm"
            onPress={onApproveOnce}
          />
        </View>
      </View>
    </View>
  );
}

export function ApprovalDetailSheet({
  visible,
  approval,
  onClose,
  onDecision,
}: {
  visible: boolean;
  approval: PendingApprovalItem | null;
  onClose: () => void;
  onDecision: (decision: 'allow' | 'allow-always' | 'deny') => void;
}) {
  const { theme, monoFamily } = useTheme();
  const { t } = useLocale();

  return (
    <AppBottomSheet visible={visible} title={approval?.title ?? ''} onClose={onClose}>
      {approval ? (
        <View>
          <Text
            style={[theme.typography.subtext, { color: theme.colors.inkMuted, marginBottom: 16 }]}
          >
            {approval.reason}
          </Text>
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted, marginBottom: 4 }]}>
            {t('chat.approval.filesToChange')}
          </Text>
          <Text
            style={[
              theme.typography.mono,
              { color: theme.colors.ink, fontFamily: monoFamily, marginBottom: 14 },
            ]}
          >
            {approval.filePath}
          </Text>
          <Text style={[theme.typography.meta, { color: theme.colors.inkMuted, marginBottom: 4 }]}>
            {t('chat.approval.directory')}
          </Text>
          <Text
            style={[
              theme.typography.mono,
              { color: theme.colors.ink, fontFamily: monoFamily, marginBottom: 16 },
            ]}
          >
            {approval.directory}
          </Text>
          <Divider />
          <ListRow
            icon="check"
            title={t('chat.approval.approveOnce')}
            showDivider
            onPress={() => onDecision('allow')}
          />
          <ListRow
            icon="reference-chat"
            title={t('chat.approval.alwaysSession')}
            showDivider
            onPress={() => onDecision('allow-always')}
          />
          <ListRow
            icon="close"
            title={t('chat.approval.deny')}
            destructive
            onPress={() => onDecision('deny')}
          />
        </View>
      ) : null}
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    marginHorizontal: 14,
    marginBottom: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  path: {
    marginLeft: 26,
    marginTop: 4,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 14,
  },
  detailsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  buttons: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
