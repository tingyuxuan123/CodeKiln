import { Editor, type EditorOptions } from '@pierre/diffs/edit';
import { EditProvider, File, useWorkerPool, Virtualizer } from '@pierre/diffs/react';
import * as React from 'react';
import { CODE_THEME } from '@/components/chat/codeHighlighter';
import { DiffWorkerPool } from '@/components/chat/DiffWorkerPool';
import { useCodeHighlightOptions } from '@/hooks/useColorScheme';
import { diffCacheKey } from '@/lib/diffCacheKey';
import { cn } from '@/lib/utils';

const FILE_OPTIONS = {
  theme: CODE_THEME,
  disableFileHeader: true,
  overflow: 'scroll',
  preferredHighlighter: 'shiki-js',
} as const;

function createEditor<A>(options: EditorOptions<A>) {
  return new Editor(options);
}

type Props = {
  fileName: string;
  value: string;
  epoch: number | string;
  onChange: (value: string) => void;
  className: string;
  loading: React.ReactNode;
};

export function CodeEditorContent(props: Props) {
  const pool = useWorkerPool();
  const editor = <EditorDocument key={`${props.fileName}:${props.epoch}`} {...props} />;
  // 独立设置窗没有 index.tsx 的根 provider。
  return pool ? editor : <DiffWorkerPool>{editor}</DiffWorkerPool>;
}

function EditorDocument({ fileName, value, onChange, className }: Props) {
  const pool = useWorkerPool();
  // 编辑器按 epoch 重建。不要用输入回显替换正在编辑的文档（尤其在 IME 组合中）。
  const [file] = React.useState(() => ({
    name: fileName,
    contents: value,
    cacheKey: diffCacheKey(fileName, '', value),
  }));
  const [ready, setReady] = React.useState(
    () => !pool?.isWorkingPool() || !!pool.getFileResultCache(file)
  );
  React.useEffect(() => {
    // pierre 进入编辑态后不再接收池结果，先让只读视图与预热请求共享同一任务。
    if (ready || !pool) return;
    let alive = true;
    const finish = () => {
      if (alive) setReady(true);
    };
    void pool.primeFileHighlightCache(file).then(finish, finish);
    return () => {
      alive = false;
    };
  }, [pool, file, ready]);
  const options = useCodeHighlightOptions(FILE_OPTIONS);
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;
  const editOptions = React.useMemo<EditorOptions<undefined>>(
    () => ({
      onChange(file) {
        onChangeRef.current(file.contents);
      },
    }),
    []
  );

  return (
    <div className={cn('w-full overflow-hidden rounded-[6px] border border-input', className)}>
      <EditProvider createEditor={createEditor}>
        <Virtualizer style={{ height: '100%', overflow: 'auto' }}>
          <File file={file} edit={ready} editorOptions={editOptions} options={options} />
        </Virtualizer>
      </EditProvider>
    </div>
  );
}
