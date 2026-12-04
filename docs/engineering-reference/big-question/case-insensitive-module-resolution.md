# 仅大小写不同的模块名在 macOS 上被解析到错误文件

## 症状

新增 `MarkdownMedia.tsx`（组件）与已有 `markdownMedia.ts`（纯逻辑）同目录共存后，
`import { MediaUnder } from './MarkdownMedia'` 拿到的导出是 `undefined`，
渲染报 `Element type is invalid ... got: undefined`，错误指向使用处（`p` 组件）而非导入处。
typecheck 全绿（tsc 按真实文件解析），只有 vite/vitest 运行时失败。
极易误判为循环导入：两文件确实互相引用，断环后症状依旧。

## 根因

macOS 默认 APFS 大小写不敏感。Vite 解析 `./MarkdownMedia` 时按扩展名顺序
（`.mjs/.js/.mts/.ts/.jsx/.tsx/...`）逐个尝试，`.ts` 先于 `.tsx`，
于是 `MarkdownMedia.ts` 在大小写不敏感的文件系统上命中了 `markdownMedia.ts`——
一个根本不导出组件的纯逻辑模块。导入静默成功、导出为 undefined，
与循环导入下"模块求值期捕获未初始化导出"的症状完全相同，两者还会叠加。

## 修法

- 同目录禁止仅大小写不同的模块名；组件文件改名避开冲突
  （本例 `MarkdownMedia.tsx` → `MediaBlocks.tsx`）。
- 互相引用的模块间共享的 context/常量抽到第三个无环模块
  （本例 `markdownContext.ts`），双方都从它导入，原导出面用 re-export 保持兼容。
- 排查此类 undefined 导出时，先用带完整 mock 的最小测试打印 `typeof` 确认
  拿到的是哪个模块，再怀疑循环导入；注意 tsc 与 vite 的解析结果可能不一致。

## 回归防线

- `Markdown.media.test.tsx`：组件级渲染断言，导入解析错误会直接以
  `Element type is invalid` 失败，而不是静默通过。
- 命名约束靠 review：同目录新增文件时检查是否存在仅大小写不同的既有模块。

## 相关代码

- `src/renderer/components/chat/MediaBlocks.tsx`、`markdownMedia.ts`、`markdownContext.ts`
- `src/renderer/components/chat/Markdown.tsx`（re-export `MarkdownLinkContext`）