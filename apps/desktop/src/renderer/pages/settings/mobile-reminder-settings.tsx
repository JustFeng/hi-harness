import { Button } from '@heroui/react/button';
import { useEffect, useState } from 'react';
import type {
  DeviceGrantView,
  MobileReminderView,
  MobileReminderSettings,
} from '@hi-harness/contracts';
import { deviceClient } from '../../host/chat-client.js';
import { t, desktopLanguage } from '../../i18n/locale.js';
import { mobileNoticeKinds } from '@hi-harness/contracts';
import { UiSelect } from '../../ui/ui-select.js';
import { UiSwitch } from '../../ui/ui-switch.js';
import { LoadingLabel } from '../../ui/loading.js';
import { SettingsFieldGroup } from './settings-field-group.js';
import { SettingsFormRow } from './settings-form-row.js';

function PhonePreferences({ device }: { device: DeviceGrantView }) {
  const kinds = device.mobileReminderKinds;
  const labels = (allowed: boolean) =>
    mobileNoticeKinds
      .filter((kind) => kinds?.includes(kind) === allowed)
      .map((kind) => t(`settings.mobilePush.${kind}`))
      .join(desktopLanguage() === 'zh-CN' ? '、' : ', ');
  const on = labels(true),
    off = labels(false);
  return (
    <>
      {t('settings.mobilePush.phone', { id: device.deviceId.slice(-6) })}
      {!kinds && (
        <>
          <br />
          {t('settings.mobilePush.unknown')}
        </>
      )}
      {on && (
        <>
          <br />
          {t('settings.mobilePush.allow', { types: on })}
        </>
      )}
      {off && (
        <>
          <br />
          {t('settings.mobilePush.mute', { types: off })}
        </>
      )}
    </>
  );
}

export function MobileReminderSettingsPanel({
  devices,
  showError,
  showNotice,
}: {
  showNotice: (message: string) => void;
  devices: DeviceGrantView[];
  showError: (message: string) => void;
}) {
  const [view, setView] = useState<MobileReminderView>();
  const [testing, setTesting] = useState<string>();
  async function testPush(id: string) {
    if (testing || busy) return;
    setTesting(id);
    try {
      const result = await deviceClient.testDevicePush(id);
      if (result.accepted !== true || !result.traceId) throw new Error('unknown_outcome');
      showNotice(t('settings.mobilePush.accepted', { trace: result.traceId.slice(0, 8) }));
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      showError(
        t(
          code === 'rate_limited'
            ? 'settings.mobilePush.wait'
            : code === 'conflict'
              ? 'settings.mobilePush.missing'
              : code === 'forbidden'
                ? 'settings.mobilePush.blocked'
                : 'settings.mobilePush.unavailable',
        ),
      );
    } finally {
      setTesting(undefined);
    }
  }
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    deviceClient.pushSettings().then(
      (result) => {
        if (alive) setView(result);
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, []);
  const phones = devices.filter((d) => d.platform === 'ios');
  const settings = view?.settings;
  async function change(patch: Partial<MobileReminderSettings>) {
    if (!settings || busy) return;
    setBusy(true);
    const deviceIds = settings.deviceIds.filter((id) => phones.some((p) => p.deviceId === id));
    try {
      setView(await deviceClient.setPushSettings({ ...settings, deviceIds, ...patch }));
    } catch {
      showError(t('settings.mobilePush.saveFailed'));
    } finally {
      setBusy(false);
    }
  }
  const modes = (['off', 'normal', 'urgent'] as const).map((value) => ({
    value,
    label: t(`settings.mobilePush.${value}`),
  }));
  const delays = [5, 15, 30, 60] as const;
  return (
    <SettingsFieldGroup
      title={t('settings.mobilePush.title')}
      description={t('settings.mobilePush.hint')}
      cardClassName="settings-rows-card"
    >
      {failed ? (
        <SettingsFormRow label={t('settings.devices.loadFailed')} />
      ) : !settings ? (
        <LoadingLabel>{t('settings.devices.loading')}</LoadingLabel>
      ) : (
        <>
          {view?.deliveryEnabled ? null : (
            <SettingsFormRow
              label={t('settings.mobilePush.paused')}
              description={t('settings.mobilePush.pausedHint')}
            />
          )}
          {mobileNoticeKinds.map((kind) => {
            const label = t(`settings.mobilePush.${kind}`);
            return (
              <SettingsFormRow
                key={kind}
                label={label}
                action={
                  <UiSelect
                    appearance="compact"
                    label={label}
                    value={settings[kind]}
                    options={modes}
                    disabled={busy}
                    onChange={(value) => {
                      const mode = modes.find((option) => option.value === value);
                      if (mode) void change({ [kind]: mode.value });
                    }}
                  />
                }
              />
            );
          })}
          <SettingsFormRow
            label={t('settings.mobilePush.delay')}
            description={t('settings.mobilePush.urgentHint')}
            action={
              <UiSelect
                appearance="compact"
                label={t('settings.mobilePush.delay')}
                value={String(settings.delaySeconds)}
                options={delays.map((n) => ({
                  value: String(n),
                  label: t('settings.mobilePush.seconds', { count: String(n) }),
                }))}
                disabled={busy}
                onChange={(value) => {
                  const delaySeconds = delays.find((n) => String(n) === value);
                  if (delaySeconds) void change({ delaySeconds });
                }}
              />
            }
          />
          {phones.length === 0 ? (
            <SettingsFormRow label={t('settings.mobilePush.empty')} />
          ) : (
            phones.map((d) => {
              const checked = settings.deviceIds.includes(d.deviceId);
              const label = d.alias || d.deviceName;
              return (
                <SettingsFormRow
                  key={d.deviceId}
                  label={label}
                  description={<PhonePreferences device={d} />}
                  action={
                    <div className="multi-device-actions">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={t('settings.mobilePush.testPhone', { name: label })}
                        isDisabled={busy || !!testing}
                        onPress={() => void testPush(d.deviceId)}
                      >
                        {t(
                          testing === d.deviceId
                            ? 'settings.mobilePush.testing'
                            : 'settings.mobilePush.test',
                        )}
                      </Button>
                      <UiSwitch
                        checked={checked}
                        aria-label={label}
                        disabled={busy}
                        onClick={() => {
                          const deviceIds = phones
                            .filter((p) =>
                              p.deviceId === d.deviceId
                                ? !checked
                                : settings.deviceIds.includes(p.deviceId),
                            )
                            .map((p) => p.deviceId);
                          void change({ deviceIds });
                        }}
                      />
                    </div>
                  }
                />
              );
            })
          )}
        </>
      )}
    </SettingsFieldGroup>
  );
}
