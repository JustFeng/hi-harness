import { useState } from 'react';
import { Alert, Switch } from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useTheme } from '../../theme/theme';
import { ListRow } from '../../ui';

export function HubRelaySwitch({ showDivider = false }: { showDivider?: boolean }) {
  const { forceHubRelay, setForceHubRelay } = useConnection();
  const { theme } = useTheme();
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const title = t('connect.forceRelay');
  const hint = t('connect.forceRelayHint');
  async function change(enabled: boolean) {
    setBusy(true);
    try {
      if (!(await setForceHubRelay(enabled))) Alert.alert(t('common.saveFailed'));
    } catch {
      Alert.alert(t('connect.cleanupError'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ListRow
      title={title}
      icon="server"
      subtitle={hint}
      showDivider={showDivider}
      trailing={
        <Switch
          accessibilityLabel={title}
          accessibilityHint={hint}
          disabled={busy}
          value={forceHubRelay}
          onValueChange={(enabled) => void change(enabled)}
          trackColor={{ false: theme.colors.borderStrong, true: theme.colors.inkStrong }}
          thumbColor={theme.colors.canvas}
        />
      }
    />
  );
}
