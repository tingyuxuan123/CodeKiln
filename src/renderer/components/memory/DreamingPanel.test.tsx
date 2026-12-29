// @vitest-environment happy-dom
import type { DreamStatusView } from '@shared/contextMemoryIpc';
import { VIRTUAL_PROVIDER_ID } from '@shared/virtualModels';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DreamingPanel } from './DreamingPanel';

const settingsHarness = vi.hoisted(() => ({
  dreamModel: null as { providerId: string; modelId: string } | null,
  setDreamModel: vi.fn(),
  dreamReasoning: { reasoningEnabled: true, thinkingLevel: 'high' },
  setDreamReasoning: vi.fn((next: { reasoningEnabled: boolean; thinkingLevel: string }) => {
    settingsHarness.dreamReasoning = next;
  }),
  defaultModel: null as { providerId: string; modelId: string } | null,
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        ...settingsHarness,
        virtualModels: [
          {
            id: 'auto',
            enabled: true,
            primary: { providerId: 'p1', modelId: 'm1' },
            fast: { providerId: 'p1', modelId: 'fast' },
          },
        ],
      }),
    { getState: () => settingsHarness }
  ),
}));
vi.mock('@/stores/modelDirectory/useProviders', () => ({
  useUsableProviders: () => [
    {
      id: 'p1',
      name: 'Provider',
      api: 'openai-completions',
      apiKey: 'k',
      baseUrl: 'https://example.test/v1',
      enabled: true,
      models: [
        { id: 'm1', label: 'Model One' },
        { id: 'fast', label: 'Fast' },
      ],
    },
  ],
}));
vi.mock('@/components/chat/ModelPicker', () => ({
  MODEL_PICKER_FORM_TRIGGER_CLASS: 'trigger',
  ModelPicker: ({
    modelId,
    triggerLabel,
    reasoningEnabled,
    thinkingLevel,
    showReasoningControls = true,
    onReasoningChange,
    onThinkingChange,
    onReasoningNormalize = onReasoningChange,
    onThinkingNormalize = onThinkingChange,
  }: React.ComponentProps<typeof import('@/components/chat/ModelPicker').ModelPicker>) => (
    <div data-slot="dream-model-picker" data-effective-model={modelId} data-label={triggerLabel}>
      {showReasoningControls && (
        <>
          <button
            type="button"
            data-normalize
            onClick={() => {
              onReasoningNormalize(false);
              onThinkingNormalize('low');
            }}
          >
            Normalize
          </button>
          <button type="button" data-toggle onClick={() => onReasoningChange(!reasoningEnabled)}>
            {String(reasoningEnabled)}
          </button>
          <button type="button" data-level onClick={() => onThinkingChange('xhigh')}>
            {thinkingLevel}
          </button>
        </>
      )}
    </div>
  ),
}));
vi.mock('@/components/ui/select', () => {
  const Wrap = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: ({
      value,
      onValueChange,
      children,
    }: {
      value?: string;
      onValueChange?: (v: string) => void;
      children?: ReactNode;
    }) => (
      <div
        role="group"
        data-mock-select={value}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          const next = target.getAttribute('data-option');
          if (next) onValueChange?.(next);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          const target = e.target as HTMLElement;
          const next = target.getAttribute('data-option');
          if (next) onValueChange?.(next);
        }}
      >
        {children}
      </div>
    ),
    SelectTrigger: Wrap,
    SelectValue: ({ placeholder }: { placeholder?: string }) => <span>{placeholder ?? ''}</span>,
    SelectPopup: Wrap,
    SelectItem: ({ value, children }: { value: string; children?: ReactNode }) => (
      <button type="button" data-option={value}>
        {children}
      </button>
    ),
  };
});

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const sampleStatus: DreamStatusView = {
  projectId: 'proj-1',
  projectKey: 'pk-1234',
  isGitRepo: true,
  config: { strategy: 'notes_and_branch', branch: 'refs/heads/main' },
  state: {
    pending: { manual: true, auto: false },
    last_run_id: 'run-42',
    last_auto_finished: '2026-12-19T08:00:00Z',
    last_result: { kind: 'published', version: 3 },
  },
  branchCandidates: { candidates: ['refs/heads/main', 'refs/heads/dev'], reliable: false },
  runningGlobal: false,
  inCooldown: true,
  cooldownRemainingMs: 90 * 60 * 1000,
};

describe('DreamingPanel', () => {
  beforeEach(() => {
    settingsHarness.dreamModel = null;
    settingsHarness.defaultModel = null;
    settingsHarness.dreamReasoning = { reasoningEnabled: true, thinkingLevel: 'high' };
    settingsHarness.setDreamReasoning.mockClear();
  });

  it.each([null, { providerId: 'oauth', modelId: 'pending' }, { providerId: 'p1', modelId: 'm1' }])(
    '模型能力归一化不改写独立的做梦偏好 %j',
    async (model) => {
      settingsHarness.dreamModel = model;
      vi.stubGlobal('electronAPI', {
        dreaming: {
          status: async () => ({ ok: true, status: sampleStatus }),
          branches: async () => ({ ok: true, branches: sampleStatus.branchCandidates }),
          onChanged: () => () => {},
        },
      });
      const host = document.createElement('div');
      const root = createRoot(host);
      try {
        await act(async () => root.render(<DreamingPanel projectId="proj-1" />));
        const picker = host.querySelector<HTMLElement>('[data-slot="dream-model-picker"]')!;
        expect(picker.dataset.effectiveModel).toBe('m1');
        await act(async () => picker.querySelector<HTMLButtonElement>('[data-normalize]')!.click());
        expect(settingsHarness.setDreamReasoning).not.toHaveBeenCalled();
        expect(settingsHarness.dreamReasoning).toEqual({
          reasoningEnabled: true,
          thinkingLevel: 'high',
        });
      } finally {
        await act(async () => root.unmount());
      }
    }
  );

  it('renders status, cooldown, last outcome, branch reliability and calls configure/run', async () => {
    const statusFn = vi.fn(async () => ({ ok: true as const, status: sampleStatus }));
    const branchesFn = vi.fn(async () => ({
      ok: true as const,
      branches: sampleStatus.branchCandidates,
    }));
    const configureFn = vi.fn(async () => ({
      ok: true as const,
      config: { strategy: 'notes_and_branch' as const, branch: 'refs/heads/main' },
    }));
    const runFn = vi.fn(async () => ({
      ok: true as const,
      state: 'started' as const,
      runId: 'run-43',
    }));
    const off = vi.fn();

    vi.stubGlobal('electronAPI', {
      dreaming: {
        status: statusFn,
        branches: branchesFn,
        configure: configureFn,
        run: runFn,
        onChanged: vi.fn(() => off),
      },
    });

    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => {
      root.render(<DreamingPanel projectId="proj-1" />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const text = host.textContent ?? '';
    expect(text).toContain('pk-1234');
    expect(text).toContain('run-42');
    expect(text).toContain('Published v3');
    expect(text).toContain('Cooldown');
    expect(text).toContain('Unreliable branch detection — confirm branch manually');
    expect(host.querySelector('[data-slot="dream-model-picker"]')).not.toBeNull();
    const picker = host.querySelector<HTMLElement>('[data-slot="dream-model-picker"]')!;
    expect(picker.dataset.effectiveModel).toBe('m1');
    expect(picker.dataset.label).toBe('Follows the default model');
    settingsHarness.defaultModel = { providerId: VIRTUAL_PROVIDER_ID, modelId: 'auto' };
    await act(async () => root.render(<DreamingPanel projectId="proj-1" />));
    expect(picker.dataset.effectiveModel).toBe('fast');
    expect(picker.dataset.label).toBe('Follows the default model');
    const toggle = host.querySelector<HTMLButtonElement>('[data-toggle]');
    const level = host.querySelector<HTMLButtonElement>('[data-level]');
    expect(toggle?.textContent).toBe('true');
    expect(level?.textContent).toBe('high');
    await act(async () => {
      level?.click();
      toggle?.click();
    });
    expect(settingsHarness.setDreamReasoning).toHaveBeenCalledWith({
      reasoningEnabled: true,
      thinkingLevel: 'xhigh',
    });
    expect(settingsHarness.setDreamReasoning).toHaveBeenLastCalledWith({
      reasoningEnabled: false,
      thinkingLevel: 'xhigh',
    });
    expect(settingsHarness.setDreamModel).not.toHaveBeenCalled();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-slot="dream-save-config"]')?.click();
    });
    expect(configureFn).toHaveBeenCalledWith({
      projectId: 'proj-1',
      strategy: 'notes_and_branch',
      branch: 'refs/heads/main',
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-slot="dream-run-now"]')?.click();
    });
    expect(runFn).toHaveBeenCalledWith('proj-1');
    expect(host.textContent).toContain('run-43');

    await act(async () => {
      root.unmount();
    });
    expect(off).toHaveBeenCalled();
  });
});
