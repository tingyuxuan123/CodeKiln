// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleDraftRequest } from '@/plugins/draftBridge';
import { Composer } from './Composer';
import { composerDrafts, createComposerDrafts } from './composerDraft';
import {
  insertComposerImage,
  insertComposerMention,
  insertComposerText,
  insertUiElementMention,
  insertUiElementMentions,
} from './composerMentionBridge';
import { routeComposerPayload } from './composerRouting';
import { requestOpenChatModelPicker } from './ModelPicker';
import type { ComposerPayload } from './mentionComposer';

vi.mock('@/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@/stores/settings', () => {
  const state = { keybindings: { 'switch-model': 'alt+m', 'send-message': 'enter' } };
  return {
    useSettingsStore: Object.assign((select: (s: typeof state) => unknown) => select(state), {
      getState: () => state,
    }),
  };
});
// 该 hook 每次执行 Composer 函数调用一次，不包含子组件自己的渲染。
const composerRender = vi.hoisted(() => vi.fn());
// Mutate this set without notifying React to exercise handlers from the last unlocked render.
const pending = vi.hoisted(() => new Set<string>());
vi.mock('@/stores/deviceAccess', () => ({
  usePendingDeviceAccess: (id: string) => {
    composerRender();
    return pending.has(id);
  },
  hasPendingDeviceAccess: (id: string) => pending.has(id),
}));
vi.mock('@/hooks/useMentionSearch', () => ({
  useMentionSearch: () => ({ agents: [], chats: [], files: [] }),
  flattenMentionRoot: () => [],
}));
vi.mock('../../plugins/slots', () => ({ PluginComposerSlots: () => null }));
vi.mock('../../plugins/triggers', () => ({
  usePluginTriggerCandidates: () => [],
  extractTriggerQuery: () => null,
}));
vi.mock('./ModelPicker', () => ({ requestOpenChatModelPicker: vi.fn() }));

function readDisk(id: string) {
  const drafts = createComposerDrafts(() => localStorage);
  const draft = drafts.get(id);
  drafts.dispose();
  return draft;
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  pending.clear();
  vi.mocked(requestOpenChatModelPicker).mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const key of ['draft-a', 'draft-b', 'draft-send']) composerDrafts.delete(key);
});

const render = (
  focusKey: string,
  onSend: NonNullable<ComponentProps<typeof Composer>['onSend']> = vi.fn(() => true),
  props: Partial<ComponentProps<typeof Composer>> = {}
) =>
  act(async () => {
    root.render(
      <Composer
        focusKey={focusKey}
        autoFocus={false}
        commands={[]}
        running={false}
        busy={false}
        onSend={onSend}
        onAbort={() => {}}
        {...props}
      />
    );
  });
async function type(text: string, placeCaret = false) {
  const editor = container.querySelector<HTMLElement>('[contenteditable]');
  if (!editor) throw new Error('Missing editor');
  await act(async () => {
    editor.textContent = text;
    if (placeCaret && editor.firstChild) {
      editor.focus();
      window.getSelection()?.collapse(editor.firstChild, text.length);
    }
    editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}

describe('工蜂收件人选择与草稿', () => {
  const swarmWorkers = [{ swarmId: 'A', name: 'alice', colorIndex: 0, activity: 'working' }];
  const editor = () => container.querySelector<HTMLElement>('[contenteditable]')!;

  it.each([true, false])(
    '选中的工蜂不能跨轮投递（新轮同名：%s），编辑收件人解除绑定',
    async (sameName) => {
      await render('draft-a', undefined, { swarmWorkers });
      await type('@al', true);
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Swarm workers"] button')?.click()
      );
      await act(async () => {
        insertComposerText('hello');
      });
      await render('draft-b');
      const swarm = {
        swarmId: 'B',
        phase: 'running' as const,
        workers: [{ name: sameName ? 'alice' : 'bob', retired: false }],
        directMessage: vi.fn(),
        reject: vi.fn(),
      };
      const sendCoding = vi.fn();
      const send = () =>
        act(async () =>
          container
            .querySelector<HTMLButtonElement>('[data-composer-action-button="send"]')
            ?.click()
        );
      await render(
        'draft-a',
        (payload) =>
          routeComposerPayload(payload, { swarm, sendCoding, dispatchAgent: vi.fn() }) !==
          'blocked',
        {
          swarmWorkers: [{ ...swarmWorkers[0], swarmId: 'B', name: swarm.workers[0].name }],
        }
      );
      await type('@alice edited');
      await send();
      expect(sendCoding).not.toHaveBeenCalled();
      expect(swarm.directMessage).not.toHaveBeenCalled();
      expect(swarm.reject).toHaveBeenCalledWith('unavailable');
      expect(editor().textContent).toBe('@alice edited');
      await type(sameName ? 'edited' : '@bob edited');
      await send();
      if (sameName) expect(sendCoding).toHaveBeenCalledWith('edited', []);
      else expect(swarm.directMessage).toHaveBeenCalledWith('bob', 'edited');
      expect(editor().textContent).toBe('');
    }
  );

  it('只在开头提供直发候选，键盘选中后补全收件人而不发送', async () => {
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { swarmWorkers });
    await type('@al', true);
    await act(async () => {
      editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(editor().textContent).toBe('@alice ');
    expect(onSend).not.toHaveBeenCalled();
    await type('ask @al', true);
    expect(container.querySelector('[aria-label="Swarm workers"]')).toBeNull();
  });

  it.each(['running', 'paused'] as const)(
    '%s 时选中工蜂，发送受限仍保留原文和图片',
    async (phase) => {
      const swarm = {
        swarmId: 'A',
        phase,
        workers: [{ name: 'alice', retired: false }],
        directMessage: vi.fn(),
        reject: vi.fn(),
      };
      const sendCoding = vi.fn();
      await render(
        'draft-a',
        (payload) =>
          routeComposerPayload(payload, { swarm, sendCoding, dispatchAgent: vi.fn() }) !==
          'blocked',
        { swarmWorkers }
      );
      await type('@al', true);
      const option = container.querySelector<HTMLButtonElement>(
        '[aria-label="Swarm workers"] button'
      );
      await act(async () => option?.click());
      expect(editor().textContent).toBe('@alice ');
      const image = { data: 'YQ==', mimeType: 'image/png' };
      await act(async () => {
        insertComposerText('hello');
        if (phase === 'running') insertComposerImage(image);
      });
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-composer-action-button="send"]')?.click()
      );
      expect(sendCoding).not.toHaveBeenCalled();
      expect(swarm.directMessage).not.toHaveBeenCalled();
      expect(swarm.reject).toHaveBeenCalledWith(phase === 'running' ? 'images' : 'paused');
      expect(editor().textContent).toBe('@alice hello');
      expect(composerDrafts.get('draft-a')?.images).toEqual(phase === 'running' ? [image] : []);
    }
  );
});

describe('design style on the first prompt', () => {
  type Style = NonNullable<ComponentProps<typeof Composer>['designStyle']>;
  const stylePicker = (prepare: Style['prepare']): Style => ({
    prepare,
    render: ({ selectedId, onSelect, disabled }) => (
      <button
        type="button"
        data-test-style
        aria-pressed={selectedId === 'linear'}
        disabled={disabled}
        onClick={() => onSelect('linear')}
      >
        Linear
      </button>
    ),
  });
  const pick = () =>
    act(async () => container.querySelector<HTMLButtonElement>('[data-test-style]')?.click());
  const send = () =>
    act(async () =>
      container.querySelector<HTMLButtonElement>('[data-composer-action-button="send"]')?.click()
    );

  it('unlocks the opt-in picker with the design skill and attaches only the prepared pack', async () => {
    let finish!: (instruction: string) => void;
    const prepare = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        })
    );
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { designStyle: stylePicker(prepare) });
    expect(container.querySelector('[data-test-style]')).toBeNull();
    await type('/skill:vetta-ui-design Make a calendar', true);
    expect(container.querySelector('[data-test-style]')).not.toBeNull();
    await pick();
    expect(prepare).not.toHaveBeenCalled();
    await send();
    expect(prepare).toHaveBeenCalledWith('linear', expect.any(Function));
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => finish('Read design-resources/linear/INDEX.md first.'));
    expect(onSend).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        text: '/skill:vetta-ui-design Make a calendar\n\nRead design-resources/linear/INDEX.md first.',
      })
    );
    expect(container.querySelector('[data-test-style]')).toBeNull();
  });

  it('keeps the selection on failure, but never sends after switching drafts mid-preparation', async () => {
    let finish!: (instruction: string) => void;
    let stillCurrent!: () => boolean;
    const prepare = vi
      .fn<Style['prepare']>()
      .mockRejectedValueOnce(new Error('write failed'))
      .mockImplementationOnce(
        (_, current) =>
          new Promise((resolve) => {
            finish = resolve;
            stillCurrent = current;
          })
      );
    const onSend = vi.fn(() => true);
    const props = { designStyle: stylePicker(prepare) };
    await render('draft-a', onSend, props);
    await type('/skill:vetta-ui-design A calendar', true);
    await pick();
    await send();
    expect(onSend).not.toHaveBeenCalled();
    expect(container.querySelector('[contenteditable]')?.textContent).toContain('A calendar');
    expect(container.querySelector('[data-test-style]')?.getAttribute('aria-pressed')).toBe('true');
    await send();
    expect(stillCurrent()).toBe(true);
    await render('draft-b', onSend, props);
    await type('Different draft');
    expect(stillCurrent()).toBe(false);
    await act(async () => finish('Old reference'));
    expect(onSend).not.toHaveBeenCalled();
    await send();
    expect(onSend).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: 'Different draft' })
    );
  });

  it('restores the selected style on first mount and uses it upon send', async () => {
    composerDrafts.set('draft-a', {
      segments: [{ type: 'text', text: 'Restored request' }],
      images: [],
      slash: '/skill:vetta-ui-design',
      designStyleId: 'linear',
    });
    const prepare = vi.fn(async () => 'Restored style reference.');
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { designStyle: stylePicker(prepare) });
    expect(container.querySelector('[data-test-style]')?.getAttribute('aria-pressed')).toBe('true');
    await send();
    expect(prepare).toHaveBeenCalledWith('linear', expect.any(Function));
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('Restored style reference.') })
    );
  });
});

describe('desktop slash command tray', () => {
  const commands: NonNullable<ComponentProps<typeof Composer>['commands']> = [
    { name: '/goal', description: 'Set a session goal' },
    { name: '/skill:review', description: 'Review code' },
    { name: '/skill:vetta-ui-design', description: 'Design canvas', bundled: true },
  ];
  const editor = () => container.querySelector<HTMLElement>('[role="combobox"]')!;
  const panel = () => container.querySelector('[data-slot="composer-command-tray"]');
  const key = (value: string) =>
    act(async () => {
      editor().dispatchEvent(
        new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })
      );
    });

  it('shows built-ins first; pressing Enter keeps the same icon and sends nothing', async () => {
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { commands });
    await type('/', true);
    const active = document.getElementById(editor().getAttribute('aria-activedescendant') ?? '');
    const picture = active?.querySelector('img')?.getAttribute('src');
    expect(active?.textContent).toContain('Vetta Design');
    expect(picture).toBeTruthy();
    await key('Enter');
    expect(panel()).toBeNull();
    const chip = container.querySelector('[data-slot="composer-command-chip"]');
    expect(chip?.querySelector('img')?.getAttribute('src')).toBe(picture);
    expect(chip?.textContent).toBe('Vetta Design');
    expect(onSend).not.toHaveBeenCalled();
    await type('Make a mockup', true);
    await key('Enter');
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ text: '/skill:vetta-ui-design Make a mockup' })
    );
  });

  it('previews a toolbar action and fills plain text without running it', async () => {
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { commands, commandPrompts: ['image'] });
    await type('/', true);
    const action = [
      ...(panel()?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []),
    ].find((option) => option.textContent?.includes('Image generation'));
    await act(async () => action?.click());
    expect(panel()?.querySelector('[data-command-preview]')?.textContent).toContain(
      'Image generation'
    );
    await key('Enter');
    expect(panel()).toBeNull();
    expect(container.querySelector('[data-slot="composer-command-chip"]')?.textContent).toContain(
      'Image generation'
    );
    expect(editor().textContent).not.toContain('Generate an image');
    await type('a red fox', true);
    await key('Enter');
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringMatching(/^Generate an image: ?a red fox/) })
    );
  });

  it('does not send the capability before the user confirms', async () => {
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { commands, commandPrompts: ['image'] });
    await type('/', true);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('confirms a row with one click when the narrow tray hides its preview', async () => {
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend, { commands, commandPrompts: ['image'] });
    await type('/', true);
    // happy-dom does not apply Tailwind container queries; exercise the hidden layout state.
    const preview = panel()?.querySelector<HTMLElement>('[data-command-preview]');
    expect(preview).not.toBeNull();
    preview!.style.display = 'none';
    const option = [
      ...(panel()?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []),
    ].find((row) => row.textContent?.includes('Image generation'));
    expect(option).toBeDefined();
    await act(async () => option!.click());
    expect(panel()).toBeNull();
    expect(container.querySelector('[data-slot="composer-command-chip"]')?.textContent).toContain(
      'Image generation'
    );
    expect(onSend).not.toHaveBeenCalled();
  });

  it('allows Escape to dismiss the derived goal options', async () => {
    await render('draft-a', undefined, { commands });
    await type('/goal', true);
    await key('Tab');
    expect(panel()?.textContent).toContain('pause');
    await key('Escape');
    expect(panel()).toBeNull();
    await type('res', true);
    expect(panel()?.textContent).toContain('resume');
  });

  it('keeps the legacy picker on phones', async () => {
    await render('draft-a', undefined, { commands, appearance: 'phone' });
    await type('/', true);
    expect(panel()).toBeNull();
    expect(container.querySelector('[role="listbox"]')?.firstElementChild?.textContent).toContain(
      '/goal'
    );
    expect(container.querySelector('[data-composer-command-toggle]')).toBeNull();
  });
});

describe('Composer pending device access', () => {
  // The plugin/draft target can have a different key from the session requesting access.
  const focusKey = 'draft-a';
  const deviceAccessSessionId = 'device-session';
  const props = { deviceAccessSessionId };
  const editor = () => container.querySelector<HTMLElement>('[role="combobox"]')!;
  const send = () =>
    container.querySelector<HTMLButtonElement>('[data-composer-action-button="send"]')!;
  const keydown = (key: string, init?: KeyboardEventInit) =>
    editor().dispatchEvent(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: key, key, ...init })
    );

  it('locks only the requested session and preserves its existing draft on unlock', async () => {
    const onSend = vi.fn(() => false);
    pending.add(focusKey);
    await render(focusKey, onSend, props);
    await type('keep this draft');
    expect(editor().getAttribute('contenteditable')).toBe('true');
    expect(send().disabled).toBe(false);

    pending.add(deviceAccessSessionId);
    await render(focusKey, onSend, props);
    expect(editor().getAttribute('contenteditable')).toBe('false');
    expect(send().disabled).toBe(true);
    expect(
      container.querySelector<HTMLButtonElement>('[aria-label="Attach image"]')!.disabled
    ).toBe(true);

    pending.delete(deviceAccessSessionId);
    await render(focusKey, onSend, props);
    await act(async () => send().click());
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ text: 'keep this draft' }));
  });

  it('checks current access for Send, Enter and switch-model before React rerenders', async () => {
    const onSend = vi.fn(() => false);
    await render(focusKey, onSend, props);
    await type('do not submit yet');
    const shortcuts = () => {
      keydown('Enter');
      keydown('m', { code: 'KeyM', altKey: true });
    };
    await act(async () => shortcuts());
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ text: 'do not submit yet' }));
    expect(requestOpenChatModelPicker).toHaveBeenCalledOnce();
    onSend.mockClear();
    vi.mocked(requestOpenChatModelPicker).mockClear();
    pending.add(deviceAccessSessionId);
    expect(send().disabled).toBe(false);
    await act(async () => {
      send().click();
      shortcuts();
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(requestOpenChatModelPicker).not.toHaveBeenCalled();
  });

  it('does not steer the queued message with Enter during the pre-render gap', async () => {
    const onSteerQueued = vi.fn();
    await render(focusKey, undefined, { ...props, running: true, queuedCount: 1, onSteerQueued });
    pending.add(deviceAccessSessionId);
    await act(async () => {
      keydown('Enter');
    });
    expect(onSteerQueued).not.toHaveBeenCalled();
    pending.delete(deviceAccessSessionId);
    await act(async () => {
      keydown('Enter');
    });
    expect(onSteerQueued).toHaveBeenCalledOnce();
  });

  it('rejects external inserts without changing the draft or images before rerender', async () => {
    const onSend = vi.fn(() => false);
    await render(focusKey, onSend, props);
    await type('original');
    const candidate = {
      kind: 'ui-element' as const,
      id: 'save',
      label: 'Save',
      path: '#save',
      text: 'Save',
      imageId: 'image-1',
    };
    const image = { data: 'YQ==', mimeType: 'image/png' };
    pending.add(deviceAccessSessionId);
    await act(async () => {
      insertComposerText('injected');
      insertComposerMention({ kind: 'file', id: 'a.ts', relativePath: 'a.ts', label: 'a.ts' });
      insertComposerImage(image);
      insertUiElementMention(candidate, image);
      expect(insertUiElementMentions([{ candidate, image }], focusKey)).toBe(false);
    });
    pending.delete(deviceAccessSessionId);
    await render(focusKey, onSend, props);
    await act(async () => send().click());
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'original', images: [], mentions: [] })
    );
  });

  it('rejects a valid plugin draft edit while pending, without invalidating its revision', async () => {
    await render(focusKey, undefined, props);
    const read = handleDraftRequest({ sessionId: focusKey, op: 'readDraft', payload: {} });
    if (!read.ok) throw new Error(read.error);
    const { generation, rev } = read.value as { generation: number; rev: number };
    const insert = () =>
      handleDraftRequest({
        sessionId: focusKey,
        op: 'insertText',
        payload: { text: 'from plugin', expect: { generation, rev } },
      });
    pending.add(deviceAccessSessionId);
    await act(async () => {
      expect(insert().ok).toBe(false);
    });
    expect(editor().textContent).toBe('');
    pending.delete(deviceAccessSessionId);
    await act(async () => {
      expect(insert().ok).toBe(true);
    });
    expect(editor().textContent).toBe('from plugin');
  });

  it('defers injected draft and initial recipient until resolved, then consumes each once', async () => {
    const recipient = {
      kind: 'agent-type',
      typeKey: 'agent:enso',
      id: 'agent:enso',
      label: 'Enso',
      displayName: 'Enso',
      description: 'System agent',
      source: 'system',
      locked: true,
      canDisable: false,
      canEdit: false,
    } as const;
    const onSend = vi.fn(() => false);
    const inject = {
      ...props,
      injectedDraft: 'reply later',
      initialRecipient: recipient,
      onDraftConsumed: vi.fn(),
      onInitialRecipientConsumed: vi.fn(),
    };
    pending.add(deviceAccessSessionId);
    await render(focusKey, onSend, inject);
    expect(editor().textContent).toBe('');
    expect(container.textContent).not.toContain(recipient.displayName);
    expect(inject.onDraftConsumed).not.toHaveBeenCalled();
    expect(inject.onInitialRecipientConsumed).not.toHaveBeenCalled();

    pending.delete(deviceAccessSessionId);
    await render(focusKey, onSend, inject);
    await act(async () => send().click());
    expect(inject.onDraftConsumed).toHaveBeenCalledOnce();
    expect(inject.onInitialRecipientConsumed).toHaveBeenCalledOnce();
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'reply later', recipient })
    );
  });

  it('discards an image whose read completes after access becomes pending', async () => {
    let finish!: () => void;
    const readAsDataURL = vi.fn(function (this: FileReader) {
      finish = () => {
        Object.defineProperty(this, 'result', { value: 'data:image/png;base64,YQ==' });
        this.dispatchEvent(new ProgressEvent('load'));
      };
    });
    const reader = vi
      .spyOn(FileReader.prototype, 'readAsDataURL')
      .mockImplementation(readAsDataURL);
    try {
      const onSend = vi.fn(() => false);
      await render(focusKey, onSend, props);
      await type('keep text');
      const file = new File(['a'], 'a.png', { type: 'image/png' });
      const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
      Object.defineProperty(input, 'files', { value: [file] });
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(reader).toHaveBeenCalledWith(file);
      pending.add(deviceAccessSessionId);
      await act(async () => finish());
      pending.delete(deviceAccessSessionId);
      await render(focusKey, onSend, props);
      await act(async () => send().click());
      expect(onSend).toHaveBeenCalledWith(
        expect.objectContaining({ text: 'keep text', images: [] })
      );
    } finally {
      reader.mockRestore();
    }
  });
});

describe('Composer draft lifecycle', () => {
  it('appends browser picks after the draft as an ordered batch with their own attachments', async () => {
    const onSend = vi.fn((_payload: ComposerPayload) => false);
    await render('draft-send', onSend);
    await type('Original draft');
    const items = ['Save', 'Cancel'].map((label, i) => ({
      candidate: {
        kind: 'ui-element' as const,
        id: label,
        label,
        path: `#${label}`,
        text: label,
        imageId: `img-${i}`,
      },
      image: { data: ['YQ==', 'Yg=='][i], mimeType: 'image/png' },
      note: `Note ${i + 1}`,
    }));
    expect(insertUiElementMentions(items, 'draft-a')).toBe(false);
    await act(async () => {
      expect(insertUiElementMentions(items, 'draft-send')).toBe(true);
    });
    expect(onSend).not.toHaveBeenCalled();
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click()
    );
    const payload = onSend.mock.calls[0]?.[0];
    expect(payload?.text).toMatch(
      /Original draft[\s\S]*Selected UI element "Save"[\s\S]*Note 1[\s\S]*Selected UI element "Cancel"[\s\S]*Note 2/
    );
    expect(payload?.images).toEqual(items.map((item) => item.image));
  });
  it('直接输入或粘贴完整前缀链产生多个chips且不吞任务正文', async () => {
    const onSend = vi.fn((_payload: ComposerPayload) => false);
    await render('draft-send', onSend);
    await type('/skill:a /skill:中文 任务 /skill:not-leading');
    expect(container.querySelectorAll('[data-slot="composer-command-chip"]')).toHaveLength(2);
    expect(container.querySelector('[contenteditable]')?.textContent).toBe(
      '任务 /skill:not-leading'
    );
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click()
    );
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({
      text: '/skill:a /skill:中文 任务 /skill:not-leading',
    });
  });
  it.each(['rejected', 'throws'])(
    '多技能chips首挂载、失败%s保留、单独删除并重试仍发送原命令',
    async (mode) => {
      composerDrafts.set('draft-send', {
        segments: [{ type: 'text', text: '任务' }],
        images: [],
        slash: '/skill:a /skill:b',
      });
      const onSend = vi.fn((_payload: ComposerPayload) => {
        if (mode === 'throws') throw new Error('transport failed');
        return false;
      });
      await render('draft-send', onSend);
      expect(container.querySelectorAll('[data-slot="composer-command-chip"]')).toHaveLength(2);
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click()
      );
      expect(onSend.mock.calls[0]?.[0]).toMatchObject({ text: '/skill:a /skill:b 任务' });
      composerDrafts.flush();
      expect(readDisk('draft-send')?.slash).toBe('/skill:a /skill:b');
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-slot="composer-command-chip"]')!.click()
      );
      expect(container.querySelectorAll('[data-slot="composer-command-chip"]')).toHaveLength(1);
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click()
      );
      expect(onSend.mock.calls[1]?.[0]).toMatchObject({ text: '/skill:b 任务' });
    }
  );
  it('restores on first mount, writes while editing, and isolates focusKey switches', async () => {
    composerDrafts.set('draft-a', {
      segments: [{ type: 'text', text: '原草稿😀' }],
      images: [],
      slash: null,
    });
    await render('draft-a');
    expect(container.textContent).toContain('原草稿😀');
    await type('中文 👩‍💻');
    await render('draft-b');
    expect(readDisk('draft-a')?.segments).toEqual([{ type: 'text', text: '中文 👩‍💻' }]);
    expect(container.textContent).not.toContain('中文 👩‍💻');
    await type('另一个');
    await render('draft-a');
    expect(container.textContent).toContain('中文 👩‍💻');
    await act(async () => root.unmount());
    root = createRoot(container);
    await render('draft-a');
    expect(container.textContent).toContain('中文 👩‍💻');
  });

  it('keeps rejected asynchronous sends, blocks duplicates, clears only after acceptance', async () => {
    let finish!: (ok: boolean) => void;
    const onSend = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
    );
    await act(async () =>
      root.render(
        <Composer
          focusKey="draft-send"
          autoFocus={false}
          commands={[]}
          running={false}
          busy={false}
          onSend={onSend}
          onAbort={() => {}}
        />
      )
    );
    await type('不要丢失😀');
    const send = () => container.querySelector<HTMLButtonElement>('[aria-label="Send"]')!.click();
    await act(async () => {
      send();
      send();
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('不要丢失😀');
    await act(async () => finish(false));
    composerDrafts.flush();
    expect(readDisk('draft-send')?.segments).toEqual([{ type: 'text', text: '不要丢失😀' }]);
    await act(async () => send());
    await act(async () => finish(true));
    expect(container.querySelector('[contenteditable]')?.textContent).toBe('');
    expect(readDisk('draft-send')).toBeUndefined();
  });

  it('does not recreate a deleted session draft while switching away', async () => {
    await render('draft-a');
    await type('deleted draft');
    composerDrafts.delete('draft-a');
    await render('draft-b');
    expect(readDisk('draft-a')).toBeUndefined();
  });

  it('keeps the bottom toolbar single-row so narrow panes collapse controls instead of wrapping', async () => {
    await render('toolbar-single-row');
    const toolbar = container.querySelector<HTMLElement>('[data-composer-toolbar]');
    const tools = container.querySelector<HTMLElement>('[data-composer-tools]');
    expect(toolbar?.classList.contains('items-center')).toBe(true);
    expect(tools?.classList.contains('flex-nowrap')).toBe(true);
    expect(tools?.classList.contains('flex-wrap')).toBe(false);
  });
});

describe('正文、选区和候选独立更新', () => {
  const editor = () => container.querySelector<HTMLElement>('[contenteditable]')!;
  const key = (key: string, event = 'keyup') =>
    editor().dispatchEvent(new KeyboardEvent(event, { key, bubbles: true, cancelable: true }));

  it('已非空时连续输入不执行 Composer，Enter 发送最后一个字符并取消待写', async () => {
    vi.useFakeTimers();
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend);
    await type('x', true);
    composerRender.mockClear();
    const text = 'abcdefghijklmnopqrst';
    for (let i = 1; i <= text.length; i++) {
      await type(text.slice(0, i), true);
      await act(async () => {
        key(text[i - 1]);
      });
    }
    expect(composerRender).not.toHaveBeenCalled();
    expect(composerDrafts.get('draft-a')?.segments).toEqual([{ type: 'text', text }]);
    vi.advanceTimersByTime(200);
    expect(JSON.parse(localStorage.getItem('enso-composer-draft:draft-a')!).segments).toEqual([
      { type: 'text', text },
    ]);
    await act(async () => {
      key('Enter', 'keydown');
    });
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ text }));
    expect(editor().textContent).toBe('');
    expect(container.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.disabled).toBe(true);
    vi.advanceTimersByTime(500);
    expect(composerDrafts.get('draft-a')).toBeUndefined();
  });

  it('运行时同一轮输入和 Enter 使用最新内容，不误发送队首或复活草稿', async () => {
    vi.useFakeTimers();
    const onSend = vi.fn(() => true);
    const onSteerQueued = vi.fn();
    await render('draft-a', onSend, { running: true, busy: true, queuedCount: 1, onSteerQueued });
    await act(async () => {
      editor().textContent = 'latest';
      editor().dispatchEvent(new InputEvent('input', { bubbles: true }));
      key('Enter', 'keydown');
    });
    expect(onSteerQueued).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ text: 'latest' }));
    vi.advanceTimersByTime(1000);
    expect(readDisk('draft-a')).toBeUndefined();
    await act(async () => {
      key('Enter', 'keydown');
    });
    expect(onSteerQueued).toHaveBeenCalledOnce();
  });

  it('连续筛选 @ 工蜂仅刷新已有候选弹层', async () => {
    const swarmWorkers = [{ swarmId: 'A', name: 'alice', colorIndex: 0, activity: 'working' }];
    await render('draft-a', undefined, { swarmWorkers });
    await type('@a', true);
    expect(editor().getAttribute('aria-expanded')).toBe('true');
    composerRender.mockClear();
    await type('@al', true);
    await type('@ali', true);
    expect(composerRender).not.toHaveBeenCalled();
    expect(editor().getAttribute('aria-expanded')).toBe('true');
  });

  it('input 与 keyup 只保存一次，光标移动更新 @ 候选但不保存正文', async () => {
    const swarmWorkers = [{ swarmId: 'A', name: 'alice', colorIndex: 0, activity: 'working' }];
    const onActivate = vi.fn();
    await render('draft-a', undefined, { swarmWorkers, onActivate });
    const writes = vi.spyOn(composerDrafts, 'set');
    await type('@al', true);
    await act(async () => {
      key('l');
    });
    expect(writes).toHaveBeenCalledOnce();
    expect(editor().getAttribute('aria-expanded')).toBe('true');
    writes.mockClear();
    onActivate.mockClear();
    await act(async () => {
      window.getSelection()?.collapse(editor().firstChild, 2);
      key('ArrowLeft');
    });
    expect(editor().getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      window.getSelection()?.collapse(editor().firstChild, 3);
      key('ArrowRight');
    });
    expect(editor().getAttribute('aria-expanded')).toBe('true');
    await act(async () => {
      window.getSelection()?.collapse(editor().firstChild, 0);
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(editor().getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      editor().dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    expect(writes).not.toHaveBeenCalled();
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('拼音组合中不发送或保存中间值，compositionend 和尾随 input 只提交一次', async () => {
    const onSend = vi.fn(() => true);
    await render('draft-a', onSend);
    const writes = vi.spyOn(composerDrafts, 'set');
    const compose = (name: string, data: string) =>
      editor().dispatchEvent(new CompositionEvent(name, { bubbles: true, data }));
    await act(async () => {
      compose('compositionstart', '');
      compose('compositionupdate', 'zhong');
    });
    await type('zhong', true);
    await act(async () => {
      key('Enter', 'keydown');
    });
    expect(onSend).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    await type('中', true);
    await act(async () => {
      compose('compositionend', '中');
      editor().dispatchEvent(new InputEvent('input', { bubbles: true }));
      key('Enter');
    });
    expect(writes).toHaveBeenCalledOnce();
    expect(composerDrafts.get('draft-a')?.segments).toEqual([{ type: 'text', text: '中' }]);
    expect(editor().textContent).toBe('中');
  });

  it('提及 chip 可整块退格删除，撤回追加的正文切会话仍可恢复', async () => {
    await render('draft-a');
    await type('first', true);
    await act(async () => {
      insertComposerMention({ kind: 'file', id: 'a', relativePath: 'a.ts', label: 'a.ts' });
    });
    expect(editor().querySelector('[data-mention-kind="file"]')).not.toBeNull();
    await act(async () => {
      key('Backspace', 'keydown');
    });
    expect(editor().querySelector('[data-mention-kind="file"]')).toBeNull();
    await render('draft-a', undefined, { injectedDraft: 'withdrawn', injectedDraftAppend: true });
    await render('draft-b');
    await render('draft-a');
    expect(editor().textContent).toBe('first\n\nwithdrawn');
  });
});
