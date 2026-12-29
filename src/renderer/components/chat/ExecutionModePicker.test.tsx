// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyExecutionModePrefix,
  ExecutionModePicker,
  resolveExecutionMode,
} from './ExecutionModePicker';

vi.mock('@/i18n', () => ({
  useI18n: () => ({ t: (k: string) => k, locale: 'en' }),
}));

describe('execution mode pure helpers', () => {
  it.each([
    { planActive: false, swarmSelected: true, expected: 'swarm', next: '/skill:swarm next' },
    { planActive: false, swarmSelected: false, expected: 'standard', next: 'next' },
    { planActive: true, swarmSelected: false, expected: 'plan', next: 'next' },
  ])(
    '蜂群只在活动期间覆盖 $expected，结束后恢复显示和实际发送方式',
    ({ planActive, swarmSelected, expected, next }) => {
      for (const swarmPhase of [null, 'running', 'paused', 'ending', 'ended', null] as const) {
        const mode = resolveExecutionMode({ planActive, swarmSelected, swarmPhase });
        const live = swarmPhase !== null && swarmPhase !== 'ended';
        expect(mode).toBe(live ? 'swarm' : expected);
        expect(applyExecutionModePrefix('next', mode, live)).toBe(live ? 'next' : next);
      }
    }
  );

  it('prepends /skill:swarm only when swarm is selected without a live swarm and input is eligible', () => {
    expect(applyExecutionModePrefix('Refactor auth', 'swarm', false)).toBe(
      '/skill:swarm Refactor auth'
    );
    expect(applyExecutionModePrefix('/skill:swarm Refactor auth', 'swarm', false)).toBe(
      '/skill:swarm Refactor auth'
    );
    expect(applyExecutionModePrefix('/skill:review Refactor auth', 'swarm', false)).toBe(
      '/skill:swarm /skill:review Refactor auth'
    );
    expect(applyExecutionModePrefix('/compact', 'swarm', false)).toBe('/compact');
    expect(applyExecutionModePrefix('/plan fix bugs', 'swarm', false)).toBe('/plan fix bugs');
    expect(applyExecutionModePrefix('   ', 'swarm', false)).toBe('   ');
    expect(applyExecutionModePrefix('Follow up', 'swarm', true)).toBe('Follow up');
    expect(applyExecutionModePrefix('Normal task', 'standard', false)).toBe('Normal task');
    expect(applyExecutionModePrefix('Plan task', 'plan', false)).toBe('Plan task');
  });
});

describe('ExecutionModePicker UI', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    container.remove();
    vi.unstubAllGlobals();
  });

  it('opens menu and switches between Standard, Plan, and Swarm', async () => {
    const onSelect = vi.fn();
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ExecutionModePicker
          mode="standard"
          planAvailable
          swarmAvailable
          swarmLive={false}
          swarmRunning={false}
          activeWorkers={0}
          onSelect={onSelect}
        />
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-slot="execution-mode-trigger"]'
    );
    expect(trigger).not.toBeNull();
    expect(trigger!.dataset.executionMode).toBe('standard');

    await act(async () => {
      trigger!.click();
    });

    const swarmOption = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Swarm')
    );
    expect(swarmOption).toBeDefined();
    await act(async () => {
      swarmOption!.click();
    });
    expect(onSelect).toHaveBeenCalledWith('swarm');

    await act(async () => root.unmount());
  });

  it('shows Open Hive shortcut and locks switching away while a Swarm is live', async () => {
    const onSelect = vi.fn();
    const onOpenHive = vi.fn();
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ExecutionModePicker
          mode="swarm"
          planAvailable
          swarmAvailable
          swarmLive
          swarmRunning
          activeWorkers={3}
          onSelect={onSelect}
          onOpenHive={onOpenHive}
        />
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-slot="execution-mode-trigger"]'
    );
    expect(trigger!.textContent).toContain('3');

    await act(async () => {
      trigger!.click();
    });

    const openHiveBtn = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Open Hive')
    );
    expect(openHiveBtn).toBeDefined();

    const planOption = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Plan')
    );
    expect(planOption?.disabled).toBe(true);

    await act(async () => openHiveBtn!.click());
    expect(onOpenHive).toHaveBeenCalledTimes(1);

    // 临时启动后点当前运行模式不应改写会话偏好。
    await act(async () => trigger!.click());
    const swarmOption = [...document.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Split parallel work')
    );
    expect(swarmOption).toBeDefined();
    await act(async () => swarmOption!.click());
    expect(onSelect).not.toHaveBeenCalled();

    await act(async () => root.unmount());
  });
});
