import { parseHTML } from 'linkedom';
import { describe, expect, it, vi } from 'vitest';
import { findActionTarget } from './actions';
import {
  FIND_PAGE_REF_SOURCE,
  PAGE_ACTION_SETTLE_SCRIPT,
  PAGE_WAIT_CONTENT_SCRIPT,
  pageFindFallbackTargetScript,
  pageReadScript,
} from './readingScripts';

const read = (scope: 'viewport' | 'document', html: string) => {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  for (const el of document.querySelectorAll('*')) {
    Object.defineProperty(el, 'getBoundingClientRect', {
      value: () => ({
        x: 0,
        y: el.id === 'below' ? 900 : 0,
        top: el.id === 'below' ? 900 : 0,
        bottom: el.id === 'below' ? 920 : 20,
        left: 0,
        right: 100,
        width: 100,
        height: 20,
      }),
    });
  }
  return new Function(
    'document',
    'window',
    'innerWidth',
    'innerHeight',
    'getComputedStyle',
    `return ${pageReadScript({ scope }, 's1')}`
  )(document, window, 800, 600, () => ({ display: 'block', visibility: 'visible', opacity: '1' }));
};

it.each(['<script>boot()</script>', '<img style="display:none" src="slow.png">'])(
  '首屏忽略 %s，等可见控件挂载才结束',
  async (hidden) => {
    const { document } = parseHTML(`<html><body>${hidden}</body></html>`);
    Object.defineProperty(document.body, 'innerText', { value: '' });
    let onMutation: (() => void) | undefined;
    class Observer {
      constructor(callback: () => void) {
        onMutation = callback;
      }
      observe() {}
      disconnect() {}
    }
    vi.useFakeTimers();
    try {
      const completed = vi.fn();
      const wait = new Function(
        'document',
        'MutationObserver',
        'innerWidth',
        'innerHeight',
        `return ${PAGE_WAIT_CONTENT_SCRIPT}`
      )(document, Observer, 800, 600) as Promise<boolean>;
      void wait.then(completed);
      await Promise.resolve();
      expect(completed).not.toHaveBeenCalled();

      const button = document.createElement('button');
      button.textContent = '可用控件';
      Object.defineProperty(button, 'checkVisibility', { value: () => true });
      Object.defineProperty(button, 'getBoundingClientRect', {
        value: () => ({ width: 80, height: 20, top: 10, left: 10, bottom: 30, right: 90 }),
      });
      document.body.appendChild(button);
      onMutation?.();
      await expect(wait).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  }
);

describe('页面已加载 DOM 读取', () => {
  it('批量操作按提交按钮 value 和 aria-labelledby 定位，与快照一致', () => {
    const result = read(
      'viewport',
      '<span id="login-label">普通登录</span><input type="submit" value="登录"><button aria-labelledby="login-label"></button>'
    );
    expect(findActionTarget(result.entries, { target: '登录', role: 'button' })).toBe('es1_1');
    expect(findActionTarget(result.entries, { target: '普通登录', role: 'button' })).toBe('es1_2');
  });

  it('按输入框 name 定位，且不会把密码 value 当成控件名称', () => {
    const result = read(
      'viewport',
      '<input name="username"><input type="password" name="password" value="DO_NOT_LEAK">'
    );
    expect(findActionTarget(result.entries, { target: 'username' })).toBe('es1_1');
    expect(findActionTarget(result.entries, { target: 'password' })).toBe('es1_2');
    expect(JSON.stringify(result)).not.toContain('DO_NOT_LEAK');
  });

  it('action feedback keeps refs only on the same surviving DOM node; cloned refs are not reused', () => {
    const { document, window } = parseHTML(
      '<html><body><button aria-label="Save">Save</button><input type="password" value="DO_NOT_LEAK"></body></html>'
    );
    const run = (id: string, preserveRefs: string[] = []) => {
      for (const el of document.querySelectorAll('*'))
        Object.defineProperty(el, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            x: 0,
            y: 0,
            width: 100,
            height: 20,
            top: 0,
            bottom: 20,
            left: 0,
            right: 100,
          }),
        });
      return new Function(
        'document',
        'window',
        'innerWidth',
        'innerHeight',
        'getComputedStyle',
        `return ${pageReadScript({ scope: 'viewport' }, id, { compact: true, preserveRefs })}`
      )(document, window, 800, 600, () => ({}));
    };
    const first = run('s1');
    const refs = first.entries.map((e: { ref: string }) => e.ref);
    expect(run('s2', refs).entries[0].ref).toBe(refs[0]);
    const original = document.querySelector('button')!;
    original.replaceWith(original.cloneNode(true));
    const after = run('s3', refs);
    expect(after.entries[0].ref).not.toBe(refs[0]);
    expect(JSON.stringify(after)).not.toContain('DO_NOT_LEAK');
    expect(run('s4').entries[0].ref).not.toBe(after.entries[0].ref);
  });
  it('document 包含屏外正文但 viewport 不包含，password 当前值不读取', () => {
    const html =
      '<p>Visible</p><p id="below">Offscreen</p><input type="password" value="secret"><button>Save</button>';
    expect(read('viewport', html).text).not.toContain('Offscreen');
    const full = read('document', html);
    expect(full.text).toContain('Offscreen');
    expect(JSON.stringify(full)).not.toContain('secret');
    expect(full.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: 'button', name: 'Save', ref: 'es1_2' }),
      ])
    );
  });
  it('只读正文不覆盖网页内已有的控件引用或为新控件添加引用', () => {
    const { document, window } = parseHTML(
      '<html><body><textarea data-enso-ref="es1_1">Draft</textarea><button>Send</button><p>Reply</p></body></html>'
    );
    for (const el of document.querySelectorAll('*')) {
      Object.defineProperty(el, 'getBoundingClientRect', {
        value: () => ({ width: 100, height: 20 }),
      });
    }
    const result = new Function(
      'document',
      'window',
      'getComputedStyle',
      `return ${pageReadScript({ scope: 'document' }, 's2', { collectElements: false })}`
    )(document, window, () => ({}));
    expect(result.text).toContain('Reply');
    expect(result.text).not.toContain('Draft');
    expect(result.entries).toEqual([]);
    expect(document.querySelector('textarea')?.getAttribute('data-enso-ref')).toBe('es1_1');
    expect(document.querySelector('button')?.hasAttribute('data-enso-ref')).toBe(false);
  });
  it('开放 shadow root 里的文本与控件也有引用', () => {
    const { document, window } = parseHTML('<html><body><main></main></body></html>');
    const root = document.querySelector('main')?.attachShadow({ mode: 'open' });
    if (!root) throw new Error('missing shadow');
    root.innerHTML = '<button>Shadow</button>';
    for (const el of [document.querySelector('main'), root.querySelector('button')]) {
      if (el)
        Object.defineProperty(el, 'getBoundingClientRect', {
          value: () => ({ width: 10, height: 10, top: 0, bottom: 10, left: 0, right: 10 }),
        });
    }
    const result = new Function(
      'document',
      'window',
      'innerWidth',
      'innerHeight',
      'getComputedStyle',
      `return ${pageReadScript({ scope: 'document' }, 's2')}`
    )(document, window, 800, 600, () => ({}));
    expect(result.text).toContain('Shadow');
    expect(result.entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Shadow' })])
    );
  });

  it('读写分离：所有布局读取完成后再批量写入 data-enso-ref，避免 Layout Thrashing', () => {
    const { document, window } = parseHTML(
      '<html><body><button>One</button><button>Two</button><button>Three</button></body></html>'
    );
    const ops: string[] = [];
    for (const el of document.querySelectorAll('*')) {
      const origSet = el.setAttribute.bind(el);
      Object.defineProperty(el, 'getBoundingClientRect', {
        value: () => {
          ops.push('read');
          return { x: 0, y: 0, width: 100, height: 20, top: 0, bottom: 20, left: 0, right: 100 };
        },
      });
      el.setAttribute = (name: string, value: string) => {
        if (name === 'data-enso-ref') ops.push('write');
        return origSet(name, value);
      };
    }
    new Function(
      'document',
      'window',
      'innerWidth',
      'innerHeight',
      'getComputedStyle',
      `return ${pageReadScript({ scope: 'viewport' }, 's1')}`
    )(document, window, 800, 600, () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }));
    const firstWrite = ops.indexOf('write');
    const lastRead = ops.lastIndexOf('read');
    expect(firstWrite).toBeGreaterThan(-1);
    expect(lastRead).toBeLessThan(firstWrite);
  });

  it('隐藏子树提前剪枝，且通过 WeakRef Map 实现 O(1) ref 查找', () => {
    const { document, window } = parseHTML(
      '<html><body><div id="hidden-tree" style="display:none"><button id="nested">Hidden</button><p>Hidden text</p></div><button id="vis">Visible</button></body></html>'
    );
    const checked: string[] = [];
    for (const el of document.querySelectorAll('*')) {
      Object.defineProperty(el, 'getBoundingClientRect', {
        value: () => {
          if (el.id) checked.push(el.id);
          return { x: 0, y: 0, width: 100, height: 20, top: 0, bottom: 20, left: 0, right: 100 };
        },
      });
    }
    const result = new Function(
      'document',
      'window',
      'innerWidth',
      'innerHeight',
      'getComputedStyle',
      `return ${pageReadScript({ scope: 'viewport' }, 's1')}`
    )(document, window, 800, 600, (el: { id?: string }) => ({
      display: el.id === 'hidden-tree' ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
    }));
    expect(checked).not.toContain('nested');
    expect(result.text).not.toContain('Hidden text');
    expect(result.entries).toHaveLength(1);

    const ref = result.entries[0].ref;
    const origQuery = document.querySelector.bind(document);
    let queried = false;
    document.querySelector = ((sel: string) => {
      queried = true;
      return origQuery(sel);
    }) as typeof document.querySelector;
    const found = new Function(
      'document',
      'window',
      `${FIND_PAGE_REF_SOURCE} return findRef(${JSON.stringify(ref)});`
    )(document, window);
    expect(found?.id).toBe('vis');
    expect(queried).toBe(false);
  });

  it('PAGE_ACTION_SETTLE_SCRIPT 只监听结构/交互属性并使用短静默窗口', () => {
    expect(PAGE_ACTION_SETTLE_SCRIPT).toContain('attributeFilter');
    expect(PAGE_ACTION_SETTLE_SCRIPT).not.toContain('characterData: true');
    expect(PAGE_ACTION_SETTLE_SCRIPT).not.toContain(', 300)');
  });

  it('识别 Vue/React 点击绑定、cursor:pointer、隐藏 checkbox 的 label 以及 title 图标按钮', () => {
    const { document, window } = parseHTML(
      `<html><body>
        <div id="app-shell">
          <div id="vue-btn">同意</div>
          <span id="react-btn">账号密码登录</span>
          <div id="ptr-btn"><span id="ptr-child">忘记密码</span></div>
          <label id="agree-label"><input id="hidden-cb" type="checkbox" checked><span>同意用户协议</span></label>
          <button id="icon-close" title="关闭"><svg></svg></button>
        </div>
      </body></html>`
    );
    const vueBtn = document.getElementById('vue-btn') as any;
    vueBtn._vei = { onClick: () => {} };
    const reactBtn = document.getElementById('react-btn') as any;
    reactBtn.__reactProps$test = { onClick: () => {} };
    const appShell = document.getElementById('app-shell') as any;
    appShell._vei = { onClick: () => {} };

    for (const el of document.querySelectorAll('*')) {
      Object.defineProperty(el, 'getBoundingClientRect', {
        value: () =>
          el.id === 'app-shell'
            ? { x: 0, y: 0, width: 800, height: 600, top: 0, bottom: 600, left: 0, right: 800 }
            : el.id === 'hidden-cb'
              ? { x: 0, y: 0, width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 }
              : { x: 10, y: 10, width: 100, height: 32, top: 10, bottom: 42, left: 10, right: 110 },
      });
    }
    const result = new Function(
      'document',
      'window',
      'innerWidth',
      'innerHeight',
      'getComputedStyle',
      `return ${pageReadScript({ scope: 'viewport' }, 's1')}`
    )(document, window, 800, 600, (el: { id?: string }) => ({
      display: el.id === 'hidden-cb' ? 'none' : 'block',
      visibility: 'visible',
      opacity: '1',
      cursor: el.id === 'ptr-btn' || el.id === 'ptr-child' ? 'pointer' : 'auto',
    }));

    expect(findActionTarget(result.entries, { target: '同意', role: 'button' })).toBeTruthy();
    expect(
      findActionTarget(result.entries, { target: '账号密码登录', role: 'button' })
    ).toBeTruthy();
    expect(findActionTarget(result.entries, { target: '忘记密码' })).toBeTruthy();
    expect(findActionTarget(result.entries, { target: '关闭', role: 'button' })).toBeTruthy();
    const agreeEntry = result.entries.find((e: { name: string }) =>
      e.name.includes('同意用户协议')
    );
    expect(agreeEntry).toMatchObject({ role: 'checkbox', value: 'checked' });
    // 不把占满视口的根节点 app-shell 和指针容器内的子 span 重复当控件
    expect(result.entries.filter((e: { name: string }) => e.name === '忘记密码')).toHaveLength(1);
    expect(result.entries.some((e: { name: string }) => e.name.includes('同意 账号密码登录'))).toBe(
      false
    );
  });

  it('pageFindFallbackTargetScript 可对事件委托的纯文本按钮兜底匹配并打 ref', () => {
    const { document, window } = parseHTML(
      '<html><body><div class="modal"><div id="plain-agree">同 意</div></div></body></html>'
    );
    for (const el of document.querySelectorAll('*')) {
      Object.defineProperty(el, 'getBoundingClientRect', {
        value: () => ({
          x: 10,
          y: 10,
          width: 80,
          height: 32,
          top: 10,
          bottom: 42,
          left: 10,
          right: 90,
        }),
      });
    }
    const found = new Function(
      'document',
      'window',
      'innerWidth',
      'innerHeight',
      'getComputedStyle',
      `return ${pageFindFallbackTargetScript({ target: '同意' }, 'fb1')}`
    )(document, window, 800, 600, () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    }));
    expect(found).toMatchObject({ ref: 'efb1_1' });
    expect(document.getElementById('plain-agree')?.getAttribute('data-enso-ref')).toBe('efb1_1');
    expect(PAGE_WAIT_CONTENT_SCRIPT).toContain('MutationObserver');
  });
});
