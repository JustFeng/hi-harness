import { t } from '../../i18n/locale.js';
import { IconButton } from '../../ui/components.js';
import { editProposal, type Proposal } from '@hi-harness/client-sdk/live-voice';

export type Action = 'save' | 'send' | 'remember';

export function LiveReview({
  proposal,
  setProposal,
  selectWord,
  busy,
  inCall,
  voiceEnabled,
  confirm,
  onDraft,
}: {
  proposal: Proposal;
  selectWord(alternative: boolean): void;
  setProposal(value: Proposal | null): void;
  busy: boolean;
  inCall: boolean;
  voiceEnabled: boolean;
  confirm(action: Action): void;
  onDraft(text: string): void;
}) {
  const disabled = !proposal.text.trim() || busy || Boolean(proposal.wordCheck);
  return (
    <div className="live-review">
      <strong>{t(`desktop.live.${proposal.kind}`)}</strong>
      {proposal.wordCheck && (
        <div className="live-word-choice">
          <small>{t('desktop.live.checkWord')}</small>
          <button type="button" disabled={busy} onClick={() => selectWord(true)}>
            {t('desktop.live.useWord', { word: proposal.wordCheck.alternative })}
          </button>
          <button type="button" disabled={busy} onClick={() => selectWord(false)}>
            {t('desktop.live.keepWord', { word: proposal.wordCheck.heard })}
          </button>
        </div>
      )}
      <div className="live-review-editor">
        <textarea
          aria-label={t('desktop.live.preview')}
          placeholder={t(
            proposal.waitingForTool ? 'desktop.live.summaryPending' : 'desktop.live.writeHandoff',
          )}
          rows={2}
          value={proposal.text}
          disabled={busy}
          maxLength={16000}
          onChange={(e) => setProposal(editProposal(proposal, e.currentTarget.value))}
        />
        <div className="live-review-actions">
          <small role="status">
            {t(
              inCall &&
                voiceEnabled &&
                !proposal.wordCheck &&
                !proposal.waitingForTool &&
                proposal.kind === 'task'
                ? proposal.voice?.state === 'ready'
                  ? 'desktop.live.sayYes'
                  : proposal.voice?.state === 'reading'
                    ? 'desktop.live.reading'
                    : 'desktop.live.clickOnly'
                : 'desktop.live.review',
            )}
          </small>
          <IconButton
            icon="close"
            label={t('desktop.live.skip')}
            title={t('desktop.live.skip')}
            disabled={busy}
            onClick={() => setProposal(null)}
          />
          {proposal.kind === 'task' && (
            <IconButton
              icon="edit"
              label={t('desktop.live.draft')}
              disabled={disabled}
              onClick={() => onDraft(proposal.text.trim())}
            />
          )}
          {proposal.kind === 'memory' ? (
            <IconButton
              className="live-confirm"
              icon="memory"
              label={t('desktop.live.remember')}
              disabled={disabled}
              onClick={() => confirm('remember')}
            />
          ) : (
            <>
              <IconButton
                icon="file-check"
                label={t('desktop.live.save')}
                disabled={disabled}
                onClick={() => confirm('save')}
              />
              <button
                type="button"
                className="live-confirm live-send-main"
                aria-label={t(
                  inCall && proposal.kind === 'task'
                    ? 'desktop.live.confirmTask'
                    : 'desktop.live.send',
                )}
                disabled={disabled}
                onClick={() => confirm('send')}
              >
                {t('desktop.live.confirmSend')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function CaptionCorrection({
  text,
  original,
  disabled,
  onChange,
  cancel,
  apply,
}: {
  text: string;
  original: string;
  disabled: boolean;
  onChange(text: string): void;
  cancel(): void;
  apply(text: string): void;
}) {
  return (
    <div className="live-correction">
      <textarea
        autoFocus
        rows={2}
        aria-label={t('desktop.live.correct')}
        value={text}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            cancel();
          }
        }}
      />
      <div>
        <button type="button" disabled={disabled} onClick={() => apply('')}>
          {t('desktop.live.rejectCaption')}
        </button>
        <button type="button" onClick={() => cancel()}>
          {t('desktop.live.cancelCorrection')}
        </button>
        <button
          type="button"
          disabled={disabled || !text.trim() || text.trim() === original.trim()}
          onClick={() => apply(text)}
        >
          {t('desktop.live.applyCorrection')}
        </button>
      </div>
    </div>
  );
}
