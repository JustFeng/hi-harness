import { editProposal } from '@hi-harness/client-sdk/live-voice';
import { useRef } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { Button, IconButton, MobileIcon } from '../../ui';
import { useVoiceConversation, type VoiceProps } from './use-voice-conversation';

export function VoiceConversation(props: VoiceProps) {
  const {
    theme: { colors, typography },
  } = useTheme();
  const { t } = useLocale();
  const { height } = useWindowDimensions();
  const list = useRef<ScrollView>(null);
  const voice = useVoiceConversation(props);
  const { phase, muted, running, active, lines, editing, proposal, busy } = voice;
  const locked = busy || (running && !active);
  const hint = [typography.meta, { color: colors.inkMuted }];
  const input = [
    styles.input,
    typography.body,
    { color: colors.inkStrong, borderColor: colors.border },
  ];
  const status = phase === 'idle' ? t('voice.title') : t(`voice.${phase}`);
  if (props.hidden)
    return running ? (
      <View style={[styles.row, styles.compact]}>
        <Pressable onPress={props.show} accessibilityRole="button" style={styles.fill}>
          <Text style={[typography.body, { color: colors.inkStrong }]}>
            {t('voice.title')} · {muted ? t('voice.silent') : status}
          </Text>
        </Pressable>
        <Button
          size="pill-sm"
          variant="destructive"
          disabled={phase === 'ending'}
          label={t('voice.end')}
          onPress={() => void voice.end()}
        />
      </View>
    ) : null;
  return (
    <View
      style={[
        styles.panel,
        { maxHeight: height * 0.49, backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <View style={styles.row}>
        <MobileIcon
          name="activity"
          color={active && !muted ? colors.calloutBar : colors.inkMuted}
          size={18}
        />
        <Text
          style={[typography.body, styles.fill, { color: colors.inkStrong, fontWeight: '600' }]}
        >
          {status}
        </Text>
        <IconButton icon="chevron-down" accessibilityLabel={t('voice.hide')} onPress={props.hide} />
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={styles.scroll}
        contentContainerStyle={styles.content}
      >
        {lines.length > 0 ? (
          <ScrollView
            ref={list}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
            style={{ maxHeight: proposal || editing ? 94 : 152 }}
            contentContainerStyle={styles.messages}
            onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
          >
            {lines.slice(-100).map((line, i) => {
              const own = line.role === 'user';
              return (
                <Pressable
                  key={i}
                  disabled={!own || locked}
                  accessibilityRole={own ? 'button' : 'text'}
                  accessibilityHint={own ? t('voice.correct') : undefined}
                  onPress={() =>
                    voice.setEditing({
                      index: i + Math.max(0, lines.length - 100),
                      text: line.text,
                    })
                  }
                  style={[
                    styles.bubble,
                    {
                      alignSelf: own ? 'flex-end' : 'flex-start',
                      backgroundColor: own ? colors.userBubble : colors.surfaceSubtle,
                    },
                  ]}
                >
                  <Text style={[typography.body, { color: colors.ink }]}>{line.text}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : (
          <Text style={hint}>{t(running ? 'voice.hint' : 'voice.intro')}</Text>
        )}
        {editing ? (
          <View style={styles.content}>
            <TextInput
              autoFocus
              multiline
              editable={!locked}
              accessibilityLabel={t('voice.correct')}
              value={editing.text}
              onChangeText={(text) => voice.setEditing({ ...editing, text })}
              style={input}
            />
            <View style={styles.wrap}>
              <Button
                label={t('voice.reject')}
                size="pill-sm"
                variant="ghost"
                disabled={locked}
                onPress={() => voice.apply('')}
              />
              <Button
                label={t('voice.dismiss')}
                size="pill-sm"
                variant="secondary"
                onPress={() => voice.setEditing(undefined)}
              />
              <Button
                label={t('voice.apply')}
                size="pill-sm"
                disabled={locked || !editing.text.trim()}
                onPress={() => voice.apply(editing.text)}
              />
            </View>
          </View>
        ) : proposal ? (
          <View style={styles.content}>
            {proposal.wordCheck && (
              <>
                <Text style={hint}>{t('voice.word')}</Text>
                <View style={styles.wrap}>
                  <Button
                    size="pill-sm"
                    variant="secondary"
                    label={t('voice.use', { word: proposal.wordCheck.alternative })}
                    disabled={locked}
                    onPress={() => voice.selectWord(true)}
                  />
                  <Button
                    size="pill-sm"
                    variant="outline"
                    label={t('voice.keep', { word: proposal.wordCheck.heard })}
                    disabled={locked}
                    onPress={() => voice.selectWord(false)}
                  />
                </View>
              </>
            )}
            <TextInput
              accessibilityLabel={t('voice.draft')}
              multiline
              maxLength={16000}
              editable={!locked}
              value={proposal.text}
              placeholderTextColor={colors.inkMuted}
              placeholder={t(proposal.waitingForTool ? 'voice.reviewing' : 'voice.draft')}
              style={input}
              onChangeText={(text) => voice.change(editProposal(proposal, text))}
            />
            <Text style={hint}>
              {t(proposal.voice?.state === 'ready' ? 'voice.ready' : 'voice.only')}
            </Text>
            <View style={styles.wrap}>
              <Button
                label={t('voice.dismiss')}
                variant="ghost"
                size="pill-sm"
                disabled={busy}
                onPress={voice.dismiss}
              />
              <Button
                label={t('voice.send')}
                size="pill-sm"
                disabled={locked || !proposal.text.trim() || !!proposal.wordCheck}
                onPress={() => void voice.send()}
              />
            </View>
          </View>
        ) : (
          <>
            <View style={styles.row}>
              <Text style={[typography.meta, styles.fill, { color: colors.ink }]}>
                {t('voice.context')}
              </Text>
              <Switch
                accessibilityLabel={t('voice.context')}
                value={voice.included}
                disabled={locked || (!voice.included && !props.snapshot.messages.length)}
                onValueChange={voice.toggleContext}
              />
            </View>
            <View style={styles.row}>
              <TextInput
                placeholder={t('voice.continue')}
                accessibilityLabel={t('voice.continue')}
                placeholderTextColor={colors.inkMuted}
                value={voice.typed}
                onChangeText={voice.setTyped}
                onSubmitEditing={voice.reply}
                editable={!locked}
                style={[...input, styles.fill]}
              />
              <IconButton
                icon="arrow-up"
                accessibilityLabel={t('voice.reply')}
                disabled={locked || !voice.typed.trim()}
                onPress={voice.reply}
              />
            </View>
          </>
        )}
        <View style={styles.row}>
          <Text style={[typography.meta, styles.fill, { color: colors.ink }]}>
            {t('voice.spoken')}
          </Text>
          <Switch
            accessibilityLabel={t('voice.spoken')}
            value={voice.spoken}
            onValueChange={voice.toggleSpoken}
          />
        </View>
        {voice.notice && (
          <Text
            accessibilityLiveRegion="polite"
            style={[
              typography.meta,
              { color: voice.notice === 'voice.sent' ? colors.ink : colors.danger },
            ]}
          >
            {t(voice.notice)}
          </Text>
        )}
      </ScrollView>
      <View style={styles.wrap}>
        {!proposal && !editing && lines.length > 0 && (
          <Button
            size="pill-sm"
            variant="secondary"
            label={t('voice.review')}
            disabled={locked}
            onPress={() => void voice.review()}
          />
        )}
        {running ? (
          <>
            <Button
              size="pill-sm"
              variant="ghost"
              disabled={!active}
              label={t(muted ? 'voice.unmute' : 'voice.mute')}
              onPress={voice.toggleMuted}
            />
            <Button
              size="pill-sm"
              variant="destructive"
              disabled={phase === 'ending'}
              label={t('voice.end')}
              onPress={() => void voice.end()}
            />
          </>
        ) : (
          <Button
            size="pill-sm"
            label={t(lines.length ? 'voice.resume' : 'voice.start')}
            disabled={locked || !!editing}
            onPress={() => void voice.start()}
          />
        )}
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  compact: { paddingHorizontal: 18, paddingVertical: 6 },
  panel: {
    marginHorizontal: 12,
    marginVertical: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 20,
    gap: 6,
    flexShrink: 1,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fill: { flex: 1 },
  scroll: { flexGrow: 0 },
  content: { gap: 8 },
  messages: { gap: 6 },
  bubble: { maxWidth: '90%', paddingHorizontal: 11, paddingVertical: 7, borderRadius: 14 },
  input: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 38,
    maxHeight: 90,
  },
  wrap: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
});
