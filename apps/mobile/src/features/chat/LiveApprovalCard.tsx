import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type {
  RuntimeApproval,
  RuntimeUserInputAnswers,
  RuntimeUserInputRequest,
} from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { AppBottomSheet, Button, MobileIcon } from '../../ui';
import { formatRuntimeApproval } from './chat-projection';

export function LiveApprovalCard({
  approval,
  submitting,
  onDecision,
}: {
  approval: RuntimeApproval;
  submitting: boolean;
  onDecision(decision: 'allow' | 'deny' | 'allow-always'): void;
}) {
  const { theme, monoFamily } = useTheme();
  const { t } = useLocale();
  const [detailsOpen, setDetailsOpen] = useState(false);

  const formatted = formatRuntimeApproval(approval);

  return (
    <>
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.borderStrong,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <View style={styles.titleWrap}>
            <MobileIcon name="shield-question" size={18} color={theme.colors.warning} />
            <Text style={[styles.title, { color: theme.colors.inkStrong }]}>{formatted.title}</Text>
          </View>
          <Pressable
            onPress={() => setDetailsOpen(true)}
            accessibilityRole="button"
            style={styles.detailsBtn}
          >
            <Text style={[styles.detailsLabel, { color: theme.colors.inkMuted }]}>
              {t('chat.approval.details')}
            </Text>
            <MobileIcon name="chevron-right" size={14} color={theme.colors.inkMuted} />
          </Pressable>
        </View>

        <Text
          numberOfLines={3}
          style={[
            styles.summary,
            {
              color: theme.colors.inkSecondary,
              fontFamily: formatted.command ? monoFamily : undefined,
            },
          ]}
        >
          {formatted.summary}
        </Text>

        {formatted.targetPath ? (
          <Text
            numberOfLines={1}
            style={[styles.pathHint, { color: theme.colors.inkMuted, fontFamily: monoFamily }]}
          >
            {formatted.targetPath}
          </Text>
        ) : null}

        <View style={styles.actionsRow}>
          <View style={styles.actionHalf}>
            <Button
              label={t('chat.approval.deny')}
              variant="secondary"
              disabled={submitting}
              fullWidth
              onPress={() => onDecision('deny')}
            />
          </View>
          <View style={styles.actionHalf}>
            <Button
              label={t('chat.approval.approveOnce')}
              variant="primary"
              disabled={submitting}
              fullWidth
              onPress={() => onDecision('allow')}
            />
          </View>
        </View>

        {formatted.canAllowAlways ? (
          <Pressable
            disabled={submitting}
            onPress={() => onDecision('allow-always')}
            style={styles.alwaysRow}
            accessibilityRole="button"
          >
            <Text style={[styles.alwaysLabel, { color: theme.colors.inkSecondary }]}>
              {t('chat.approval.alwaysSession')}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <AppBottomSheet
        visible={detailsOpen}
        title={formatted.title}
        onClose={() => setDetailsOpen(false)}
      >
        <ScrollView style={styles.detailScroll} contentContainerStyle={styles.detailContent}>
          {formatted.command ? (
            <View style={styles.detailSection}>
              <Text style={[styles.detailLabel, { color: theme.colors.inkMuted }]}>Command</Text>
              <Text
                selectable
                style={[
                  styles.codeBlock,
                  {
                    backgroundColor: theme.colors.surfaceSubtle,
                    color: theme.colors.inkStrong,
                    fontFamily: monoFamily,
                  },
                ]}
              >
                {formatted.command}
              </Text>
            </View>
          ) : null}

          {formatted.files?.length ? (
            <View style={styles.detailSection}>
              <Text style={[styles.detailLabel, { color: theme.colors.inkMuted }]}>
                {t('chat.approval.filesToChange')}
              </Text>
              {formatted.files.map((file, idx) => (
                <Text
                  key={idx}
                  selectable
                  style={[styles.fileLine, { color: theme.colors.ink, fontFamily: monoFamily }]}
                >
                  {file}
                </Text>
              ))}
            </View>
          ) : null}

          {formatted.targetPath ? (
            <View style={styles.detailSection}>
              <Text style={[styles.detailLabel, { color: theme.colors.inkMuted }]}>
                {t('chat.approval.directory')}
              </Text>
              <Text
                selectable
                style={[styles.fileLine, { color: theme.colors.ink, fontFamily: monoFamily }]}
              >
                {formatted.targetPath}
              </Text>
            </View>
          ) : null}

          <View style={styles.detailSection}>
            <Text style={[styles.detailLabel, { color: theme.colors.inkMuted }]}>
              {t('chat.approval.details')}
            </Text>
            <Text
              selectable
              style={[
                styles.codeBlock,
                {
                  backgroundColor: theme.colors.surfaceSubtle,
                  color: theme.colors.inkSecondary,
                  fontFamily: monoFamily,
                },
              ]}
            >
              {formatted.rawDetails}
            </Text>
          </View>

          <View style={[styles.actionsRow, { marginTop: 8 }]}>
            <View style={styles.actionHalf}>
              <Button
                label={t('chat.approval.deny')}
                variant="secondary"
                disabled={submitting}
                fullWidth
                onPress={() => {
                  setDetailsOpen(false);
                  onDecision('deny');
                }}
              />
            </View>
            <View style={styles.actionHalf}>
              <Button
                label={t('chat.approval.approveOnce')}
                variant="primary"
                disabled={submitting}
                fullWidth
                onPress={() => {
                  setDetailsOpen(false);
                  onDecision('allow');
                }}
              />
            </View>
          </View>
        </ScrollView>
      </AppBottomSheet>
    </>
  );
}

export function LiveUserInputCard({
  request,
  submitting,
  onSubmit,
}: {
  request: RuntimeUserInputRequest & { runId: string };
  submitting: boolean;
  onSubmit(answers: RuntimeUserInputAnswers): void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [freeText, setFreeText] = useState<Record<string, string>>({});

  const canSubmit = request.questions.every((q) => {
    const val = (selected[q.id] || freeText[q.id] || '').trim();
    return Boolean(val);
  });

  const handleSend = () => {
    if (!canSubmit) return;
    const answers: RuntimeUserInputAnswers = {};
    for (const q of request.questions) {
      const value = (selected[q.id] || freeText[q.id] || '').trim();
      answers[q.id] = { answers: [value] };
    }
    onSubmit(answers);
  };

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.borderStrong,
        },
      ]}
    >
      <View style={styles.titleWrap}>
        <MobileIcon name="chat" size={17} color={theme.colors.calloutBar} />
        <Text style={[styles.title, { color: theme.colors.inkStrong }]}>
          {t('chat.userInput.title')}
        </Text>
      </View>

      {request.questions.map((q) => (
        <View key={q.id} style={styles.questionBlock}>
          {q.header ? (
            <Text style={[styles.questionHeader, { color: theme.colors.inkMuted }]}>
              {q.header}
            </Text>
          ) : null}
          <Text style={[styles.questionText, { color: theme.colors.inkStrong }]}>{q.question}</Text>
          {q.options?.length ? (
            <View style={styles.optionsList}>
              {q.options.map((opt) => {
                const isPicked = selected[q.id] === opt.label;
                return (
                  <Pressable
                    key={opt.label}
                    onPress={() => {
                      setSelected((prev) => ({ ...prev, [q.id]: opt.label }));
                      setFreeText((prev) => ({ ...prev, [q.id]: '' }));
                    }}
                    style={[
                      styles.optionRow,
                      {
                        borderColor: isPicked ? theme.colors.inkStrong : theme.colors.border,
                        backgroundColor: isPicked
                          ? theme.colors.drawerActive
                          : theme.colors.surfaceSubtle,
                      },
                    ]}
                  >
                    <Text style={[styles.optionLabel, { color: theme.colors.inkStrong }]}>
                      {opt.label}
                    </Text>
                    {opt.description ? (
                      <Text style={[styles.optionDesc, { color: theme.colors.inkMuted }]}>
                        {opt.description}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <TextInput
            value={freeText[q.id] ?? ''}
            onChangeText={(value) => {
              setFreeText((prev) => ({ ...prev, [q.id]: value }));
              if (value.trim()) {
                setSelected((prev) => {
                  const next = { ...prev };
                  delete next[q.id];
                  return next;
                });
              }
            }}
            placeholder={t('chat.userInput.submit')}
            placeholderTextColor={theme.colors.inkFaint}
            style={[
              styles.answerInput,
              {
                color: theme.colors.ink,
                backgroundColor: theme.colors.surfaceSubtle,
                borderColor: theme.colors.border,
              },
            ]}
          />
        </View>
      ))}

      <Button
        label={t('chat.userInput.submit')}
        variant="primary"
        fullWidth
        disabled={!canSubmit || submitting}
        onPress={handleSend}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    gap: 12,
    marginVertical: 8,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  titleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
  },
  detailsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingVertical: 2,
  },
  detailsLabel: {
    fontSize: 13,
  },
  summary: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  pathHint: {
    fontSize: 12,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  actionHalf: {
    flex: 1,
  },
  alwaysRow: {
    alignItems: 'center',
    paddingVertical: 4,
  },
  alwaysLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  detailScroll: {
    maxHeight: 420,
  },
  detailContent: {
    paddingHorizontal: 20,
    paddingBottom: 16,
    gap: 14,
  },
  detailSection: {
    gap: 6,
  },
  detailLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  codeBlock: {
    fontSize: 12,
    lineHeight: 18,
    padding: 12,
    borderRadius: 10,
  },
  fileLine: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  questionBlock: {
    gap: 8,
  },
  questionHeader: {
    fontSize: 12,
    fontWeight: '600',
  },
  questionText: {
    fontSize: 14.5,
    lineHeight: 21,
  },
  optionsList: {
    gap: 6,
  },
  optionRow: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 2,
  },
  optionLabel: {
    fontSize: 14,
    fontWeight: '500',
  },
  optionDesc: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  answerInput: {
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
  },
});
