import { ActivityIndicator, Alert, Linking, Switch, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useLocale } from '../../i18n/locale';
import { useConnection } from '../../session/connection-manager';
import { useTheme } from '../../theme/theme';
import { mobileNoticeKinds } from '@hi-harness/contracts';
import { ListRow, SectionHeader } from '../../ui';

export function PushSettings() {
  const { iosPush } = useConnection();
  const { theme } = useTheme();
  const { t } = useLocale();
  if (!iosPush) return null;

  const { phase, fingerprint, enable, disable, sendTest, kinds, setKind } = iosPush;
  const busy = phase === 'registering' || phase === 'sending' || phase === 'disabling';
  const enabled = !['off', 'disabling', 'disableFailed'].includes(phase);
  const openSettings = () => {
    void Linking.openSettings().catch(() => Alert.alert(t('push.openFailed')));
  };
  const copy = async () => {
    if (!fingerprint) return;
    try {
      const copied = await Clipboard.setStringAsync(fingerprint);
      Alert.alert(t(copied ? 'push.copied' : 'push.copyFailed'));
    } catch {
      Alert.alert(t('push.copyFailed'));
    }
  };
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}>
          <ListRow title={t('push.manage')} icon="bell" />
        </View>
        <Switch
          accessibilityLabel={t('push.manage')}
          value={enabled}
          disabled={phase === 'disabling'}
          onValueChange={(value) => (value ? enable() : disable())}
          trackColor={{ false: theme.colors.borderStrong, true: theme.colors.inkStrong }}
          thumbColor={theme.colors.canvas}
        />
      </View>
      <Text
        accessibilityLiveRegion="polite"
        style={[
          theme.typography.meta,
          { color: theme.colors.inkMuted, marginHorizontal: 4, marginBottom: 12 },
        ]}
      >
        {t(`push.${phase}`)}
      </Text>
      {phase === 'disableFailed' && <ListRow title={t('push.retryDisable')} onPress={disable} />}
      {(phase === 'registrationFailed' || phase === 'bindingFailed') && (
        <ListRow title={t('push.retry')} onPress={enable} />
      )}
      <SectionHeader label={t('push.types')} />
      {mobileNoticeKinds.map((kind) => {
        const title = t(`push.kind.${kind}`);
        return (
          <View key={kind} style={{ flexDirection: 'row', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <ListRow title={title} showDivider={kind !== 'todo'} />
            </View>
            <Switch
              accessibilityLabel={title}
              disabled={!enabled || busy}
              value={kinds.includes(kind)}
              onValueChange={(value) => setKind(kind, value)}
              trackColor={{ false: theme.colors.borderStrong, true: theme.colors.inkStrong }}
              thumbColor={theme.colors.canvas}
            />
          </View>
        );
      })}
      <Text
        style={[
          theme.typography.meta,
          { color: theme.colors.inkMuted, marginHorizontal: 4, marginBottom: 12 },
        ]}
      >
        {t('push.typesHint')}
      </Text>
      <SectionHeader label={t('push.system')} />
      {phase === 'needsPermission' ? (
        <ListRow title={t('push.allow')} showChevron onPress={enable} />
      ) : (
        <ListRow title={t('push.settings')} showChevron onPress={openSettings} />
      )}
      {fingerprint && phase !== 'bindingFailed' && (
        <ListRow
          title={t('push.test')}
          icon="bell"
          trailing={busy ? <ActivityIndicator /> : null}
          showDivider
          onPress={busy ? undefined : sendTest}
        />
      )}
      {fingerprint && (
        <ListRow
          title={t('push.copy')}
          subtitle={fingerprint.slice(0, 12) + '…' + fingerprint.slice(-12)}
          icon="copy"
          showDivider
          onPress={() => void copy()}
        />
      )}
    </>
  );
}
