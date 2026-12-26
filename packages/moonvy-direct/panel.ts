import { type Board, createHandoff } from './handoff';
import { checkReceiver, sendHandoff } from './transport';

interface Selection {
  docmentId: number;
  layerIds: number[];
  onlyDoc: boolean;
}
interface Visibility {
  captureInitialState(): Promise<void>;
  restoreAll(): Promise<void>;
}
interface Moonvy {
  api: { getSelectionArtboards(): { id: number; name: string; visible?: boolean }[] };
  ps: { app: { activeDocument?: { id: number; name: string } } };
  app: { ram: { designRatio: number } };
  SliceVisibilityManager: new (doc: object) => Visibility;
  sortArtboardsForUpload(id: number, layers: number[]): Promise<number[]>;
  genPackage(
    doc: number,
    layer: number,
    context: object,
    onlyDoc: boolean
  ): Promise<{
    package: {
      name?: string;
      meta?: object;
      bounds: { left: number; top: number; right: number; bottom: number };
    };
  }>;
  genGenome(pkg: object): Promise<{ genome: Board['genome'] }>;
  ref<T>(value: T): { value: T };
  createVNode(component: unknown, props?: object | null, children?: unknown): unknown;
  createApp(root: object): { mount(target: string): void };
  updateTheme(): void;
}

function debounce(fn: () => void, delay: number) {
  let timer: ReturnType<typeof setTimeout>;
  function refresh() {
    clearTimeout(timer);
    timer = setTimeout(fn, delay);
  }
  refresh.cancel = () => clearTimeout(timer);
  return refresh;
}

export function connect(host: Moonvy) {
  const { ref, createVNode: h, ps, api } = host;
  const busy = ref(false),
    failed = ref(false),
    tab = ref('上传标注');
  const status = ref('在 PS 中选中画板或其中的图层。');
  const scale = ref(2);
  // Deliberately session-only. Neither PSD paths nor bearer tokens belong in preferences.
  let connection = '';
  async function run(work: () => Promise<void>) {
    if (busy.value) return;
    busy.value = true;
    failed.value = false;
    try {
      await work();
    } catch (error) {
      failed.value = true;
      status.value = String(
        (error as { message?: string })?.message || error || '操作失败，请重新连接'
      );
    } finally {
      busy.value = false;
    }
  }
  async function startUpSpec({ docmentId: docId, layerIds, onlyDoc }: Selection) {
    await run(async () => {
      const address = connection;
      status.value = '正在检查接收端…';
      await checkReceiver(address);
      const doc = ps.app.activeDocument;
      const selected = api.getSelectionArtboards();
      if (
        !doc ||
        doc.id !== docId ||
        selected.length !== layerIds.length ||
        selected.some((a) => !layerIds.includes(a.id))
      ) {
        throw new Error('选区发生变化，请重新选择画板再发送');
      }
      const hidden = selected.find((a) => a.visible === false);
      if (hidden) throw new Error(`请先在 PS 中显示「${hidden.name}」，或取消选中它`);
      if (selected.length > 50) throw new Error('每次最多发送 50 张画板');
      const ids =
        onlyDoc || selected.length === 1
          ? layerIds
          : await host.sortArtboardsForUpload(docId, layerIds);
      const boards: Board[] = [];
      const name = doc.name.replace(/\.ps[bd]$/i, '');
      const manager = new host.SliceVisibilityManager(doc);
      const ctx = {
        allCount: ids.length,
        doneCount: 0,
        progress: 0,
        smartObjectMaxDepth: 0,
        sliceVisibilityManager: manager,
      };
      host.app.ram.designRatio = scale.value;
      await manager.captureInitialState();
      try {
        for (const layerId of ids) {
          if (ps.app.activeDocument?.id !== docId) throw new Error('文档已切换，已停止发送');
          const title = selected.find((a) => a.id === layerId)!.name;
          status.value = `[${ctx.doneCount + 1}/${ids.length}] 正在导出「${title}」的标注和切图…`;
          const { package: pkg } = await host.genPackage(docId, layerId, ctx, onlyDoc);
          pkg.meta = { filename: doc.name };
          pkg.name = title;
          const { genome } = await host.genGenome(pkg);
          const { left, top, right, bottom } = pkg.bounds;
          boards.push({
            title,
            x: left,
            y: top,
            width: Math.round(right - left),
            height: Math.round(bottom - top),
            genome,
          });
          ctx.doneCount++;
        }
      } finally {
        await manager.restoreAll();
      }
      const { bytes, sliceCount } = createHandoff({ name, scale: scale.value, boards });
      status.value = `正在发送 ${boards.length} 张画板、${sliceCount} 处切图…`;
      const result = await sendHandoff(address, bytes);
      if (result.boardCount !== boards.length)
        throw new Error('接收数量不一致，请检查 CodeKiln 画板清单');
      status.value = `CodeKiln 已接收 ${result.boardCount} 张画板、${sliceCount} 处切图。请在接收窗口确认导入；需要重构时发送会话草稿。`;
    });
  }
  const DirectControls = {
    props: ['onSend', 'selected'],
    setup(props: { onSend: () => void; selected: number }) {
      return () =>
        h('div', { class: 'direct' }, [
          h('div', { class: 'line' }, [
            h('span', null, '设计倍率'),
            ...[1, 2, 3].map((n) =>
              h(
                'button',
                {
                  class: `button small ${n === scale.value ? 'main' : ''}`,
                  disabled: busy.value,
                  onClick: () => {
                    scale.value = n;
                  },
                },
                `@${n}x`
              )
            ),
          ]),
          h(
            'div',
            { class: 'caption' },
            '从 CodeKiln「设计画廊 → 从 PS 导入」复制连接信息。跨电脑请用局域网地址。'
          ),
          h('input', {
            id: 'connection',
            type: 'text',
            value: connection,
            disabled: busy.value,
            placeholder: 'http://地址:端口#配对码',
            onInput: (e: Event) => {
              connection = (e.target as HTMLInputElement).value;
            },
          }),
          h('div', { class: 'line' }, [
            h(
              'button',
              {
                class: 'button small',
                disabled: busy.value,
                onClick: () =>
                  run(async () => {
                    status.value = '正在检查接收端…';
                    await checkReceiver(connection);
                    status.value = 'CodeKiln 接收端在线，请保持接收窗口打开。';
                  }),
              },
              '测试连接'
            ),
            h('span', { class: 'caption' }, '仅发送所选画板，不传 PSD'),
          ]),
          h(
            'div',
            { class: failed.value ? 'status error' : 'status', role: 'status' },
            status.value
          ),
          h(
            'button',
            {
              class: `button main ${busy.value || !props.selected ? 'disabled' : ''}`,
              disabled: busy.value || !props.selected,
              onClick: props.onSend,
            },
            busy.value ? '正在处理…' : '发送到 CodeKiln'
          ),
        ]);
    },
  };
  function mount(upload: object, slice: object) {
    host.updateTheme();
    host
      .createApp({
        setup: () => () =>
          h('main', null, [
            h(
              'div',
              { class: 'tabs-headers' },
              ['上传标注', '切图'].map((label) =>
                h(
                  'div',
                  {
                    class: `tab-head ${tab.value === label ? 'active' : ''}`,
                    onClick: () => {
                      if (!busy.value) tab.value = label;
                    },
                  },
                  label
                )
              )
            ),
            h(tab.value === '上传标注' ? upload : slice),
          ]),
      })
      .mount('#app');
  }
  return { DirectControls, startUpSpec, debounce, mount };
}
