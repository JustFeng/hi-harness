import { t } from '../../i18n/locale.js';
import { IconButton } from '../../ui/components.js';
import type { Proposal } from './speech-discussion.js';

export type Action = 'save' | 'send' | 'remember';

export function LiveReview({
  proposal,
  setProposal,
  busy,
  inCall,
  voiceEnabled,
  confirm,
  onDraft,
}: {
  proposal: Proposal;
  setProposal(value: Proposal | null): void;
  busy: boolean;
  inCall: boolean;
  voiceEnabled: boolean;
  confirm(action: Action): void;
  onDraft(text: string): void;
}) {
  const disabled = !proposal.text.trim() || busy;
  return (
    <div className="live-review">
      <strong>{t(`desktop.live.${proposal.kind}`)}</strong>
      <div className="live-review-editor">
        <textarea
          aria-label={t('desktop.live.preview')}
          rows={2}
          value={proposal.text}
          disabled={busy}
          maxLength={16000}
          onChange={(e) => setProposal({ kind: proposal.kind, text: e.currentTarget.value })}
        />
        <div className="live-review-actions">
          <small role="status">
            {t(
              inCall && voiceEnabled && proposal.kind === 'task'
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
              <IconButton
                className="live-confirm"
                icon="chat"
                label={t(
                  inCall && proposal.kind === 'task'
                    ? 'desktop.live.confirmTask'
                    : 'desktop.live.send',
                )}
                disabled={disabled}
                onClick={() => confirm('send')}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
