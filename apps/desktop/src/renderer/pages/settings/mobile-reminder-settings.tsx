import { Button } from '@heroui/react/button';
import { useEffect, useId, useState } from 'react';
import {
  mobileNoticeKinds,
  type DeviceGrantView,
  type MobileReminderView,
  type MobileReminderSettings,
} from '@hi-harness/contracts';
import { deviceClient } from '../../host/chat-client.js';
import { t, desktopLanguage } from '../../i18n/locale.js';
import { UiTooltip } from '../../ui/ui-tooltip.js';
import { UiSelect } from '../../ui/ui-select.js';
import { UiSwitch } from '../../ui/ui-switch.js';
import { LoadingLabel } from '../../ui/loading.js';
import { SettingsFieldGroup } from './settings-field-group.js';
import { SettingsFormGroup, SettingsFormRow } from './settings-form-row.js';
import './mobile-reminder-settings.css';

const revealAt = 20;
const hintAfter = 10;

function ReceiverTitle({ onReveal }: { onReveal: () => void }) {
  const [clicks, setClicks] = useState(0);
  const [showHint, setShowHint] = useState(false);
  const id = useId();
  const remaining = revealAt - clicks;
  useEffect(() => {
    if (!showHint) return;
    const timer = window.setTimeout(() => setShowHint(false), 3000);
    return () => window.clearTimeout(timer);
  }, [clicks, showHint]);
  function countClick() {
    if (!remaining) return;
    const next = clicks + 1;
    setClicks(next);
    setShowHint(next >= hintAfter && next < revealAt);
    if (next === revealAt) onReveal();
  }
  return (
    <span className="mobile-reminder-title">
      <button
        type="button"
        onClick={countClick}
        aria-describedby={showHint ? id : undefined}
        onBlur={() => setShowHint(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && showHint) {
            e.stopPropagation();
            setShowHint(false);
          }
        }}
      >
        {t('settings.mobilePush.devices')}
      </button>
      {showHint && (
        <UiTooltip id={id} role="tooltip" aria-live="polite" className="mobile-reminder-count">
          {remaining === 1
            ? t('settings.mobilePush.revealLast')
            : t('settings.mobilePush.reveal', { count: remaining })}
        </UiTooltip>
      )}
    </span>
  );
}

function PhonePreferences({ device }: { device: DeviceGrantView }) {
  const kinds = device.mobileReminderKinds;
  const labels = (allowed: boolean) =>
    mobileNoticeKinds
      .filter((kind) => kinds?.includes(kind) === allowed)
      .map((kind) => t(`settings.mobilePush.${kind}`))
      .join(desktopLanguage() === 'zh-CN' ? '、' : ', ');
  if (!kinds)
    return t(
      device.mobilePushRegistered
        ? 'settings.mobilePush.registered'
        : 'settings.mobilePush.unknown',
    );
  const on = labels(true),
    off = labels(false);
  return (
    <>
      {on && t('settings.mobilePush.allow', { types: on })}
      {on && off && <br />}
      {off && t('settings.mobilePush.mute', { types: off })}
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
  const [showTests, setShowTests] = useState(false);
  const [view, setView] = useState<MobileReminderView>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string>();
  async function testPush(id: string) {
    if (testing || busy) return;
    setTesting(id);
    try {
      const result = await deviceClient.testDevicePush(id);
      if (!result.traceId) throw new Error('unknown_outcome');
      if (result.accepted === false && result.muted) {
        showNotice(t('settings.mobilePush.filtered', { trace: result.traceId.slice(0, 8) }));
        return;
      }
      if (result.accepted !== true) throw new Error('unknown_outcome');
      showNotice(t('settings.mobilePush.accepted', { trace: result.traceId.slice(0, 8) }));
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      showError(
        t(
          code === 'unavailable'
            ? 'settings.mobilePush.serviceUnavailable'
            : code === 'rate_limited'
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
  const phones = devices.filter((d) => d.platform === 'ios');
  // Reload the selection on pairing changes, independently of token delivery.
  const paired = JSON.stringify(phones.map((d) => d.deviceId).sort());
  useEffect(() => {
    let alive = true;
    deviceClient.pushSettings().then(
      (result) => {
        if (alive) {
          setView(result);
          setFailed(false);
        }
      },
      () => {
        if (alive) setFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [paired]);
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
  const modes = (['normal', 'urgent'] as const).map((value) => ({
    value,
    label: t(`settings.mobilePush.${value}`),
  }));
  const delays = [5, 15, 30, 60] as const;
  const title = t('settings.mobilePush.title');
  if (!settings)
    return (
      <SettingsFieldGroup title={title}>
        {failed ? (
          <SettingsFormRow label={t('settings.devices.loadFailed')} />
        ) : (
          <LoadingLabel>{t('settings.devices.loading')}</LoadingLabel>
        )}
      </SettingsFieldGroup>
    );
  const normal = mobileNoticeKinds.some((kind) => settings[kind] === 'normal');
  const urgent = mobileNoticeKinds.some((kind) => settings[kind] === 'urgent');
  const name = (device: DeviceGrantView) => device.alias || device.deviceName;
  return (
    <>
      <SettingsFieldGroup
        title={title}
        description={t(
          view.deliveryEnabled ? 'settings.mobilePush.hint' : 'settings.mobilePush.paused',
        )}
        cardClassName="settings-rows-card mobile-reminder-card"
      >
        <SettingsFormGroup>
          {mobileNoticeKinds.map((kind) => {
            const label = t(`settings.mobilePush.${kind}`);
            const checked = settings[kind] !== 'off';
            return (
              <SettingsFormRow
                key={kind}
                label={label}
                action={
                  <div className="settings-inline-actions mobile-reminder-controls">
                    {checked && (
                      <UiSelect
                        appearance="compact"
                        label={t('settings.mobilePush.timing', { type: label })}
                        value={settings[kind]}
                        options={modes}
                        disabled={busy}
                        onChange={(value) => {
                          if (value === 'normal' || value === 'urgent')
                            void change({ [kind]: value });
                        }}
                      />
                    )}
                    <UiSwitch
                      aria-label={label}
                      checked={checked}
                      disabled={busy}
                      onClick={() => void change({ [kind]: checked ? 'off' : 'normal' })}
                    />
                  </div>
                }
              />
            );
          })}
          {normal && (
            <SettingsFormRow
              label={t('settings.mobilePush.delay')}
              description={t('settings.mobilePush.delayHint')}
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
          )}
          {urgent && (
            <p className="settings-form-description mobile-reminder-note">
              {t('settings.mobilePush.urgentHint')}
            </p>
          )}
        </SettingsFormGroup>
      </SettingsFieldGroup>
      <SettingsFieldGroup
        title={
          phones.length ? (
            <ReceiverTitle onReveal={() => setShowTests(true)} />
          ) : (
            t('settings.mobilePush.devices')
          )
        }
        cardClassName="settings-rows-card mobile-reminder-card"
      >
        <SettingsFormGroup>
          {!phones.length && <SettingsFormRow label={t('settings.mobilePush.empty')} />}
          {phones.map((d) => {
            const checked = settings.deviceIds.includes(d.deviceId);
            const label = phones.some((p) => p !== d && name(p) === name(d))
              ? name(d) + ' · ' + d.deviceId.slice(-6)
              : name(d);
            return (
              <SettingsFormRow
                key={d.deviceId}
                label={label}
                action={
                  <UiSwitch
                    aria-label={t('settings.mobilePush.receive', { name: label })}
                    checked={checked}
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
                }
              >
                <div className="mobile-reminder-device">
                  <span className="settings-form-description">
                    <PhonePreferences device={d} />
                  </span>
                  {showTests && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mobile-reminder-test"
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
                  )}
                </div>
              </SettingsFormRow>
            );
          })}
        </SettingsFormGroup>
      </SettingsFieldGroup>
    </>
  );
}
