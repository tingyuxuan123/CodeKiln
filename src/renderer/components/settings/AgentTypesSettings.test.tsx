// @vitest-environment happy-dom
import type { AgentTypeEntry } from '@shared/types';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentTypeEditDialog } from './AgentTypesSettings';

const updateAgentType = vi.hoisted(() =>
  vi.fn<(id: string, patch: Partial<AgentTypeEntry>) => void>()
);
vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => ({
  useSettingsStore: (select: (state: unknown) => unknown) =>
    select({ updateAgentType, skills: [], mcpServers: [] }),
}));
vi.mock('@/stores/modelDirectory/useProviders', () => ({ useMaterializedProviders: () => [] }));
vi.mock('@/components/ui/dialog', () => {
  const wrap = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Dialog: wrap,
    DialogContent: wrap,
    DialogHeader: wrap,
    DialogTitle: wrap,
    DialogPanel: wrap,
    DialogFooter: wrap,
  };
});
vi.mock('@/components/ui/select', () => ({
  Select: ({
    items,
    value,
    onValueChange,
  }: {
    items: { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {items.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectPopup: () => null,
  SelectItem: () => null,
}));

afterEach(() => {
  updateAgentType.mockClear();
  vi.unstubAllGlobals();
});

it.each(['follow', 'agent_pick'])('从 fixed 切到 %s，浅合并保存后不再落盘旧模型', async (mode) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const entry: AgentTypeEntry = {
    id: 'custom',
    name: 'review',
    description: '',
    systemPrompt: '',
    tools: 'readonly',
    modelMode: 'fixed',
    providerId: 'old-provider',
    modelId: 'old-model',
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<AgentTypeEditDialog entry={entry} onClose={vi.fn()} />));
    const select = container.querySelector<HTMLSelectElement>('select:has(option[value="fixed"])')!;
    await act(async () => {
      select.value = mode;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const save = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Save'
    )!;
    await act(async () => save.click());
    const [id, patch] = updateAgentType.mock.calls[0];
    expect(id).toBe(entry.id);
    const saved = JSON.parse(JSON.stringify({ ...entry, ...patch }));
    expect(saved.modelMode).toBe(mode);
    expect(saved).not.toHaveProperty('providerId');
    expect(saved).not.toHaveProperty('modelId');
  } finally {
    await act(async () => root.unmount());
  }
});
