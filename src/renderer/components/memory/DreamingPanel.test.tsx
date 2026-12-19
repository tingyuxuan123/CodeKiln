// @vitest-environment happy-dom
import type { DreamStatusView } from '@shared/contextMemoryIpc';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { DreamingPanel } from './DreamingPanel';

const settingsHarness = vi.hoisted(() => ({
  dreamModel: null as { providerId: string; modelId: string } | null,
  setDreamModel: vi.fn(),
}));

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      dreamModel: settingsHarness.dreamModel,
      setDreamModel: settingsHarness.setDreamModel,
    }),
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
      models: [{ id: 'm1', label: 'Model One' }],
    },
  ],
}));
vi.mock('@/components/chat/ModelPicker', () => ({
  MODEL_PICKER_FORM_TRIGGER_CLASS: 'trigger',
  ModelPicker: () => <div data-slot="dream-model-picker" />,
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
