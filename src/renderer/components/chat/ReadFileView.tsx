import { File } from '@pierre/diffs/react';
import { stripHashlineRead } from '@shared/hashlineRead';
import { useMemo } from 'react';
import { useCodeHighlightOptions } from '@/hooks/useColorScheme';
import { diffCacheKey } from '@/lib/diffCacheKey';
import { fileLanguage } from '@/lib/fileLanguage';
import { CODE_THEME } from './codeHighlighter';

const FILE_OPTIONS = {
  theme: CODE_THEME,
  disableFileHeader: true,
  overflow: 'wrap',
  preferredHighlighter: 'shiki-js',
} as const;

/** read 工具输出：按文件名推断语言做语法高亮 + 行号渲染；Hashline 头/gutter 只在展开时剥，不进 buildTimeline 热路径 */
export function ReadFileView({ path, contents }: { path: string; contents: string }) {
  const options = useCodeHighlightOptions(FILE_OPTIONS);
  const file = useMemo(
    () => ({
      cacheKey: diffCacheKey(`read:${path}`, '', contents),
      name: path.split('/').pop() || 'file',
      contents: stripHashlineRead(contents),
      lang: fileLanguage(path),
    }),
    [path, contents]
  );

  return <File key={file.cacheKey} file={file} options={options} />;
}
