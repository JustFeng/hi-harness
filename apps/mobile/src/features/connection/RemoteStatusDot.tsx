import type { SyncState } from '@hi-harness/client-sdk';
import { View } from 'react-native';
import { useLocale } from '../../i18n/locale';
import type { MobileHubPath } from '../../session/connection-manager';
import { useTheme } from '../../theme/theme';

export function remoteStatusKey(state?: SyncState) {
  if (!state) return 'connect.inactive';
  if (state === 'connected') return 'connect.online';
  if (state === 'disconnected') return 'connect.offline';
  return 'connect.reconnecting';
}

export function hubPathKey(state: SyncState | undefined, path: MobileHubPath) {
  if (!state || state === 'disconnected') return 'connect.path.idle';
  if (state !== 'connected') return 'connect.reconnecting';
  return `connect.path.${path}` as const;
}

export function RemoteStatusDot({
  state,
  path,
}: {
  state: SyncState | undefined;
  path?: MobileHubPath | undefined;
}) {
  const {
    theme: { colors },
    mode,
  } = useTheme();
  const { t } = useLocale();
  const color =
    state === 'connected'
      ? path === 'probing' || path === 'quality' || path === 'fallback'
        ? colors.warning
        : path === 'relay' || path === 'forced' || path === 'remoteForced'
          ? mode === 'dark'
            ? '#82B7FF'
            : '#3472BD'
          : colors.success
      : state === 'connecting' || state === 'reconnecting'
        ? colors.warning
        : colors.inkMuted;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={t(path ? hubPathKey(state, path) : remoteStatusKey(state))}
      style={{
        width: 8,
        height: 8,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: color,
        backgroundColor: state ? color : 'transparent',
      }}
    />
  );
}
