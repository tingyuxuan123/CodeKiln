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
  it('resolves execution mode with live swarm taking precedence over plan and armed state', () => {
    expect(resolveExecutionMode({ planActive: false, swarmArmed: false, swarmPhase: null })).toBe(
      'standard'
    );
    expect(resolveExecutionMode({ planActive: true, swarmArmed: false, swarmPhase: null })).toBe(
      'plan'
    );
    expect(resolveExecutionMode({ planActive: false, swarmArmed: true, swarmPhase: null })).toBe(
      'swarm'
    );
    expect(
      resolveExecutionMode({ planActive: true, swarmArmed: false, swarmPhase: 'running' })
    ).toBe('swarm');
    expect(
      resolveExecutionMode({ planActive: false, swarmArmed: false, swarmPhase: 'paused' })
    ).toBe('swarm');
    expect(
      resolveExecutionMode({ planActive: false, swarmArmed: false, swarmPhase: 'ended' })
    ).toBe('standard');
  });

  it('prepends /skill:swarm only when swarm is armed without a live swarm and input is eligible', () => {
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

    // 重选运行中的蜂群不能为结束后的下一次发送重新预备蜂群模式。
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
