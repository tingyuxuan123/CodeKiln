import { AUTO_RETRY_LIMIT_OPTIONS, UNLIMITED_AUTO_RETRY } from '@shared/autoRetry';
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/i18n';
import { GENERATION_STALL_TIMEOUT_MINUTES } from '@/stores/sessions/stallTimeout';
import { useSettingsStore } from '@/stores/settings';
import {
  AUTO_ARCHIVE_IDLE_DAYS,
  AUTO_DELETE_ARCHIVED_DAYS,
} from '@/stores/settings/autoArchiveIdleDays';
import { CompactReserveTokensSection } from './CompactReserveTokensSection';
import { NewSessionBadge } from './NewSessionBadge';
import {
  SETTINGS_CARD_CLASS,
  SETTINGS_PANEL_CARD_CLASS,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from './SettingsLayout';
import { SmartCompactPicker } from './SmartCompactPicker';

function dayLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  value: number
): string {
  if (value === 0) return t('Never');
  if (value === 1) return t('{{count}} day', { count: value });
  return t('{{count}} days', { count: value });
}

export function ChatSettings() {
  const { t } = useI18n();

  return (
    <div className="space-y-[24px]" data-slot="settings-page">
      <SettingsPageHeader
        rowId="chat.root"
        title={t('Conversations')}
        description={t(
          'Timeline display, context compaction, execution resilience and auto-archiving'
        )}
      />

      <TimelineDisplaySection />
      <ContextCompactionSection />
      <ExecutionResilienceSection />
      <AutoArchiveSection />
    </div>
  );
}

function TimelineDisplaySection() {
  const { t } = useI18n();
  const openChangesOnFileEdit = useSettingsStore((s) => s.openChangesOnFileEdit);
  const setOpenChangesOnFileEdit = useSettingsStore((s) => s.setOpenChangesOnFileEdit);
  const compactReadOnlyTools = useSettingsStore((s) => s.compactReadOnlyTools);
  const setCompactReadOnlyTools = useSettingsStore((s) => s.setCompactReadOnlyTools);
  const expandLiveEdits = useSettingsStore((s) => s.expandLiveEdits);
  const setExpandLiveEdits = useSettingsStore((s) => s.setExpandLiveEdits);
  const expandLiveReasoning = useSettingsStore((s) => s.expandLiveReasoning);
  const setExpandLiveReasoning = useSettingsStore((s) => s.setExpandLiveReasoning);
  const autoCollapseTurns = useSettingsStore((s) => s.autoCollapseTurns);
  const setAutoCollapseTurns = useSettingsStore((s) => s.setAutoCollapseTurns);
  const collapseCompletedActivity = useSettingsStore((s) => s.collapseCompletedActivity);
  const setCollapseCompletedActivity = useSettingsStore((s) => s.setCollapseCompletedActivity);
  const pinUnfinishedTodos = useSettingsStore((s) => s.pinUnfinishedTodos);
  const setPinUnfinishedTodos = useSettingsStore((s) => s.setPinUnfinishedTodos);

  return (
    <SettingsSection title={t('Timeline & display')} card>
      <SettingsRow
        rowId="general.openChangesOnFileEdit"
        title={t('Open Changes when files are edited')}
        description={t(
          'Automatically show the side panel Changes tab after the agent edits a file'
        )}
        control={
          <Switch
            aria-label={t('Open Changes when files are edited')}
            checked={openChangesOnFileEdit}
            onCheckedChange={(value) => setOpenChangesOnFileEdit(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.compactReadOnlyTools"
        title={t('Compact read-only tool calls')}
        description={t(
          'Show read/grep/find/ls as one-line rows and fold consecutive tool calls while the agent is still running'
        )}
        control={
          <Switch
            aria-label={t('Compact read-only tool calls')}
            checked={compactReadOnlyTools}
            onCheckedChange={(value) => setCompactReadOnlyTools(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.expandLiveEdits"
        title={t('Expand file edits while running')}
        description={t(
          'Automatically unfold diffs or written content from file modification tools while the agent is still running'
        )}
        control={
          <Switch
            aria-label={t('Expand file edits while running')}
            checked={expandLiveEdits}
            onCheckedChange={(value) => setExpandLiveEdits(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.expandLiveReasoning"
        title={t('Expand reasoning while streaming')}
        description={t(
          'Automatically unfold the thinking block while the model is still reasoning. It collapses again when reasoning ends.'
        )}
        control={
          <Switch
            aria-label={t('Expand reasoning while streaming')}
            checked={expandLiveReasoning}
            onCheckedChange={(value) => setExpandLiveReasoning(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.autoCollapseTurns"
        title={t('Auto-collapse previous turns')}
        description={t(
          'After you send a new message, fold earlier turns down to the question, timestamp and duration; the latest turn stays expanded'
        )}
        control={
          <Switch
            aria-label={t('Auto-collapse previous turns')}
            checked={autoCollapseTurns}
            onCheckedChange={(value) => setAutoCollapseTurns(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.collapseCompletedActivity"
        title={t('Collapse activity after reply')}
        description={t(
          'Fold everything before the final answer (thinking, tool calls and interim notes) under one "Worked for" header; running, stopped and failed turns stay expanded'
        )}
        control={
          <Switch
            aria-label={t('Collapse activity after reply')}
            checked={collapseCompletedActivity}
            onCheckedChange={(value) => setCollapseCompletedActivity(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.pinUnfinishedTodos"
        title={t('Pin unfinished todos')}
        description={t(
          'Keep the latest todo list above the input while it has unfinished items, so it does not scroll away with the timeline'
        )}
        control={
          <Switch
            aria-label={t('Pin unfinished todos')}
            checked={pinUnfinishedTodos}
            onCheckedChange={(value) => setPinUnfinishedTodos(value === true)}
          />
        }
      />
    </SettingsSection>
  );
}

function ContextCompactionSection() {
  const { t } = useI18n();
  const exploreFoldEnabled = useSettingsStore((s) => s.exploreFoldEnabled);
  const setExploreFoldEnabled = useSettingsStore((s) => s.setExploreFoldEnabled);
  const rtkEnabled = useSettingsStore((s) => s.rtkEnabled);
  const setRtkEnabled = useSettingsStore((s) => s.setRtkEnabled);

  return (
    <SettingsSection title={t('Context & compaction')}>
      <div className={`${SETTINGS_PANEL_CARD_CLASS} space-y-[16px] p-[16px]`}>
        <SmartCompactPicker />
        <CompactReserveTokensSection />
      </div>
      <div className={SETTINGS_CARD_CLASS}>
        <SettingsRow
          rowId="tools.exploreFold"
          title={
            <>
              {t('Explore fold')}
              <NewSessionBadge />
            </>
          }
          description={t(
            'Let the agent mark exploratory reads and keep only a short report in later model context. Timeline stays intact.'
          )}
          control={
            <Switch
              aria-label={t('Explore fold')}
              checked={exploreFoldEnabled}
              onCheckedChange={(value) => setExploreFoldEnabled(value === true)}
            />
          }
        />
        <SettingsRow
          rowId="tools.rtkEnabled"
          title={
            <>
              {t('RTK command compression')}
              <NewSessionBadge />
            </>
          }
          description={t(
            'Compress supported command output before it enters the model context. Takes effect on new conversations.'
          )}
          control={
            <Switch
              aria-label={t('RTK command compression')}
              checked={rtkEnabled}
              onCheckedChange={(value) => setRtkEnabled(value === true)}
            />
          }
        />
      </div>
    </SettingsSection>
  );
}

function ExecutionResilienceSection() {
  const { t } = useI18n();
  const generationStallTimeoutMin = useSettingsStore((s) => s.generationStallTimeoutMin);
  const setGenerationStallTimeoutMin = useSettingsStore((s) => s.setGenerationStallTimeoutMin);
  const autoRetryLimit = useSettingsStore((s) => s.autoRetryLimit);
  const setAutoRetryLimit = useSettingsStore((s) => s.setAutoRetryLimit);
  const autoRetryOptions = AUTO_RETRY_LIMIT_OPTIONS.some((value) => value === autoRetryLimit)
    ? [...AUTO_RETRY_LIMIT_OPTIONS]
    : [...AUTO_RETRY_LIMIT_OPTIONS, autoRetryLimit].sort((a, b) =>
        a === UNLIMITED_AUTO_RETRY ? 1 : b === UNLIMITED_AUTO_RETRY ? -1 : a - b
      );
  const autoRetryLabel = (value: number) =>
    value === 0
      ? t('Off')
      : value === UNLIMITED_AUTO_RETRY
        ? t('Unlimited')
        : t('{{count}} times', { count: value });

  return (
    <SettingsSection title={t('Execution & resilience')} card>
      <SettingsRow
        rowId="general.generationStallTimeout"
        title={t('Stop if no output')}
        description={t(
          'Abort and retry the run when no tokens or tool results arrive for this long. Thinking counts as output.'
        )}
        control={
          <Select
            items={Object.fromEntries(
              GENERATION_STALL_TIMEOUT_MINUTES.map((value) => [
                String(value),
                value === 0 ? t('Never') : t('{{count}} min', { count: value }),
              ])
            )}
            value={String(generationStallTimeoutMin)}
            onValueChange={(value) => setGenerationStallTimeoutMin(Number(value))}
          >
            <SelectTrigger aria-label={t('Stop if no output')} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {GENERATION_STALL_TIMEOUT_MINUTES.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {value === 0 ? t('Never') : t('{{count}} min', { count: value })}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        rowId="general.autoRetryLimit"
        title={t('Auto-retry on transient errors')}
        description={t(
          'Retry with backoff (up to 60s apart) after 429, 5xx or network errors. Quota and billing errors are never retried. Unlimited keeps retrying until you cancel.'
        )}
        control={
          <Select
            items={Object.fromEntries(
              autoRetryOptions.map((value) => [String(value), autoRetryLabel(value)])
            )}
            value={String(autoRetryLimit)}
            onValueChange={(value) => setAutoRetryLimit(Number(value))}
          >
            <SelectTrigger aria-label={t('Auto-retry on transient errors')} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {autoRetryOptions.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {autoRetryLabel(value)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

function AutoArchiveSection() {
  const { t } = useI18n();
  const autoArchiveIdleDays = useSettingsStore((s) => s.autoArchiveIdleDays);
  const setAutoArchiveIdleDays = useSettingsStore((s) => s.setAutoArchiveIdleDays);
  const autoArchiveMergedWorktrees = useSettingsStore((s) => s.autoArchiveMergedWorktrees);
  const setAutoArchiveMergedWorktrees = useSettingsStore((s) => s.setAutoArchiveMergedWorktrees);
  const autoDeleteArchivedDays = useSettingsStore((s) => s.autoDeleteArchivedDays);
  const setAutoDeleteArchivedDays = useSettingsStore((s) => s.setAutoDeleteArchivedDays);

  return (
    <SettingsSection title={t('Conversation archiving')} card>
      <SettingsRow
        rowId="general.autoArchiveIdleDays"
        title={t('Archive idle conversations')}
        description={t(
          'Move conversations that have been idle this long into Archived. Does not delete them.'
        )}
        control={
          <Select
            items={Object.fromEntries(
              AUTO_ARCHIVE_IDLE_DAYS.map((value) => [String(value), dayLabel(t, value)])
            )}
            value={String(autoArchiveIdleDays)}
            onValueChange={(value) => setAutoArchiveIdleDays(Number(value))}
          >
            <SelectTrigger aria-label={t('Archive idle conversations')} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {AUTO_ARCHIVE_IDLE_DAYS.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {dayLabel(t, value)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        rowId="general.autoArchiveMergedWorktrees"
        title={t('Clean up merged worktrees')}
        description={t(
          'When archiving idle conversations, also remove isolated worktrees that are merged and clean.'
        )}
        control={
          <Switch
            aria-label={t('Clean up merged worktrees')}
            checked={autoArchiveMergedWorktrees}
            onCheckedChange={(value) => setAutoArchiveMergedWorktrees(value === true)}
          />
        }
      />
      <SettingsRow
        rowId="general.autoDeleteArchivedDays"
        title={t('Delete archived conversations after')}
        description={t(
          'Permanently delete conversations that have been archived longer than this. This cannot be undone. Choosing a positive value deletes already-overdue archived conversations immediately.'
        )}
        control={
          <Select
            items={Object.fromEntries(
              AUTO_DELETE_ARCHIVED_DAYS.map((value) => [String(value), dayLabel(t, value)])
            )}
            value={String(autoDeleteArchivedDays)}
            onValueChange={(value) => setAutoDeleteArchivedDays(Number(value))}
          >
            <SelectTrigger aria-label={t('Delete archived conversations after')} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {AUTO_DELETE_ARCHIVED_DAYS.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {dayLabel(t, value)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}
