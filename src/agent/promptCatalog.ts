import type { InlineExtension, ToolInfo } from '@earendil-works/pi-coding-agent';
import { designWorkflowRouting } from './designRouting';
import { imageGenerationRouting } from './imageGenerationRouting';
import { oneLine } from './mcpNames';

export type CatalogTool = Pick<ToolInfo, 'name' | 'description' | 'namespace'>;

const TOOL_LINE_MAX = 160;
const SUMMARY_MAX = 300;
const CATALOG_MAX = 7600;
const BUILT_IN = 'built-in';
const BCE_SEARCH = 'mcp__bce__search_context';
const INTRO = [
  'Tool discovery index, grouped by source (enabled tools without a prompt snippet).',
  'Use this index only for discovery; tool schemas, prompt guidelines and model-selection guidance remain authoritative.',
].join('\n');

function codeNavigation(tools: ReadonlySet<string>): string | undefined {
  const routes: string[] = [];
  if (tools.has('read')) routes.push('known path → read');
  if (tools.has('grep')) routes.push('exact symbol → grep');
  // 内置搜索已有自己的 first-choice 规则；不能同时推荐两个首选，也不能猜测其他 MCP 的用途。
  if (tools.has('code_search')) routes.push('unknown behavior → code_search');
  const lines = routes.length ? [`Code navigation: ${routes.join('; ')}.`] : [];
  if (!tools.has('code_search') && tools.has(BCE_SEARCH)) {
    lines.push(
      `For unfamiliar code or cross-file workflows (pages, API calls, state changes), call ${BCE_SEARCH} first unless the user requests local-only search. Business terms and UI labels are not exact code symbols.`,
      'Make it the ONLY tool call in that batch. Wait for its result before listing directories, running shell commands or searching files for the same question.',
      'Pass the absolute workspace cwd as project_root_path and describe the behavior in query. Verify hits locally; fall back to local search if the call fails or finds little.'
    );
  }
  return lines.length ? lines.join('\n') : undefined;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function firstSentence(text: string): string {
  const line = oneLine(text, 1000);
  const end = line.search(/[。！？]|[.!?](?=\s|$)/);
  return end < 0 ? line : line.slice(0, end + 1);
}

/** 仅补充无 snippet 的已激活工具；整个段（含省略汇总）有界，来源和工具排序稳定。 */
export function renderToolCatalogSection(tools: readonly CatalogTool[]): string | undefined {
  if (tools.length === 0) return undefined;
  const groups = new Map<string, CatalogTool[]>();
  for (const item of tools) {
    const key = item.namespace?.name ?? BUILT_IN;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  const keys = [...groups.keys()].sort((a, b) =>
    a === b ? 0 : a === BUILT_IN ? 1 : b === BUILT_IN ? -1 : compare(a, b)
  );
  let section = INTRO;
  const skipped: string[] = [];
  for (const key of keys) {
    const group = groups.get(key)!;
    const summary = group.map((item) => item.namespace?.description ?? '').sort(compare)[0];
    const header = oneLine(
      `${key}${summary && summary !== key ? ` — ${summary}` : ''}`,
      TOOL_LINE_MAX
    );
    let headed = false;
    for (const item of [...group].sort((a, b) => compare(a.name, b.name))) {
      const row = oneLine(
        `- ${oneLine(item.name, 64)}: ${firstSentence(item.description)}`,
        TOOL_LINE_MAX
      );
      const addition = headed ? `\n${row}` : `\n\n${header}\n${row}`;
      // 预留一行汇总，不能在超预算后才追加导致总量越界。
      if (skipped.length > 0 || section.length + addition.length > CATALOG_MAX - SUMMARY_MAX - 1) {
        skipped.push(oneLine(item.name, 64));
        continue;
      }
      section += addition;
      headed = true;
    }
  }
  if (skipped.length > 0) {
    section += `\n${oneLine(`+${skipped.length} more: ${skipped.join(', ')}`, SUMMARY_MAX)}`;
  }
  return section;
}

export const promptCatalogExtension = {
  name: 'prompt-catalog',
  hidden: true,
  factory: (pi) => {
    pi.on('before_agent_start', (event) => {
      const options = event.systemPromptOptions;
      const active = new Set(options.selectedTools);
      const imageRouting = imageGenerationRouting(active);
      if (imageRouting) options.sections.image_generation_routing = imageRouting;
      else delete options.sections.image_generation_routing;
      const designRouting = designWorkflowRouting(active);
      if (designRouting) options.sections.design_routing = designRouting;
      else delete options.sections.design_routing;
      // 有 snippet 的工具（如 code_search）也参与分流，但 SDK 隐藏的声明不能直接调用。
      const declared = pi
        .getAllTools()
        .filter(({ name }) => active.has(name) && !options.hiddenTools.includes(name));
      const navigation = codeNavigation(new Set(declared.map((item) => item.name)));
      if (navigation) options.sections.code_navigation = navigation;
      else delete options.sections.code_navigation;
      const extra = declared.filter((item) => !Object.hasOwn(options.toolSnippets, item.name));
      const catalog = renderToolCatalogSection(extra);
      if (catalog) options.sections.tool_catalog = catalog;
      else delete options.sections.tool_catalog;
    });
  },
} satisfies InlineExtension;
