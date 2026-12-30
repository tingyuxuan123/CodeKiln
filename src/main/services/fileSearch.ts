import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import { promisify } from 'node:util';

export interface FileSearchResult {
  /** 相对 root 的路径 */
  relativePath: string;
  name: string;
}

/** 扫描时跳过的目录：依赖、构建产物、版本库 */
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  'target',
]);

const JUNK_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const MAX_DEPTH = 32;
const MAX_FILES = 20_000;
const BATCH_SIZE = 1024;
const TTL_MS = 3000;
const MAX_ROOTS = 8;

function isJunkFile(name: string): boolean {
  return JUNK_FILES.has(name);
}

function hasIgnoredDir(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).some((part) => IGNORED_DIRS.has(part));
}

function toPosix(relativePath: string): string {
  return relativePath.replaceAll('\\', '/');
}

/** 从文件路径合成祖先目录，目录相对路径统一 posix 且带尾 / */
async function ancestorDirectories(files: readonly string[]): Promise<string[]> {
  const dirs = new Set<string>();
  for (let index = 0; index < files.length; index++) {
    if (index && index % BATCH_SIZE === 0) await yieldToLoop();
    const parts = toPosix(files[index]).split('/');
    for (let i = 1; i < parts.length; i++) {
      dirs.add(`${parts.slice(0, i).join('/')}/`);
    }
  }
  return [...dirs];
}

function entryName(relativePath: string): string {
  const trimmed = toPosix(relativePath).replace(/\/+$/, '');
  return trimmed.split('/').at(-1) || trimmed;
}

const run = promisify(execFile);
async function runGit(root: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: 3000,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

async function listGitFiles(root: string, git: typeof runGit): Promise<string[] | null> {
  try {
    const inside = await git(root, ['--no-optional-locks', 'rev-parse', '--is-inside-work-tree']);
    if (inside.trim() !== 'true') return null;
    const raw = await git(root, [
      '--no-optional-locks',
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      '.',
    ]);
    const files: string[] = [];
    let count = 0;
    for (let start = 0; start < raw.length; ) {
      const end = raw.indexOf('\0', start);
      if (end < 0) break;
      const rel = path.normalize(raw.slice(start, end));
      if (end > start && !hasIgnoredDir(rel) && !isJunkFile(path.basename(rel))) files.push(rel);
      start = end + 1;
      if (++count % BATCH_SIZE === 0) await yieldToLoop();
    }
    return files;
  } catch {
    return null;
  }
}

async function walkFiles(root: string): Promise<string[]> {
  const results: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || results.length >= MAX_FILES) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    let count = 0;
    for (const entry of entries) {
      if (++count % BATCH_SIZE === 0) await yieldToLoop();
      if (results.length >= MAX_FILES) return;
      if (entry.name.startsWith('.') && entry.isDirectory()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        await walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        if (isJunkFile(entry.name)) continue;
        results.push(path.relative(root, path.join(dir, entry.name)));
      }
    }
  };
  await walk(root, 0);
  return results;
}

interface FileIndex {
  files: string[];
  directories: string[];
  fetchedAt: number;
}

export function createFileSearch({ now = Date.now, git = runGit } = {}) {
  const cache = new Map<string, FileIndex>();
  const inFlight = new Map<string, Promise<FileIndex>>();

  async function load(root: string): Promise<FileIndex> {
    const files = (await listGitFiles(root, git)) ?? (await walkFiles(root));
    const directories = await ancestorDirectories(files);
    const index = { files, directories, fetchedAt: now() };
    cache.delete(root);
    cache.set(root, index);
    if (cache.size > MAX_ROOTS) cache.delete(cache.keys().next().value!);
    return index;
  }

  function refresh(root: string) {
    let pending = inFlight.get(root);
    if (!pending) {
      pending = load(root).finally(() => inFlight.delete(root));
      inFlight.set(root, pending);
    }
    return pending;
  }

  // Map 插入顺序即 LRU。冷读等同根在途任务，热读直接用旧索引，过期才后台刷新。
  function lookup(root: string) {
    const index = cache.get(root);
    if (!index) return refresh(root);
    cache.delete(root);
    cache.set(root, index);
    if (now() - index.fetchedAt >= TTL_MS) void refresh(root).catch(() => {});
    return index;
  }

  return {
    async listFiles(root: string): Promise<string[]> {
      return (await lookup(root)).files;
    },
    async searchFiles(root: string, query: string, maxResults = 10): Promise<FileSearchResult[]> {
      return rankFiles(await lookup(root), query.trim(), maxResults);
    },
  };
}

export const { listFiles, searchFiles } = createFileSearch();

/**
 * 子序列模糊评分：query 的字符须按序出现在 target 中，否则 0。
 * 连续命中与分隔符后命中加分，越靠前越高。
 */
export function fuzzyScore(query: string, target: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  let score = 0;
  let ti = 0;
  let lastHit = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const idx = t.indexOf(q[qi], ti);
    if (idx === -1) return 0;
    score += idx === lastHit + 1 ? 4 : 1;
    if (idx === 0 || t[idx - 1] === '/' || t[idx - 1] === '.' || t[idx - 1] === '-') score += 1;
    lastHit = idx;
    ti = idx + 1;
  }
  return score / (1 + t.length / 100);
}

/** 目录优先参与稳定排序。大仓按批保留前 N 名，避免整表打分和排序占住 Main。 */
async function rankFiles({ directories, files }: FileIndex, query: string, maxResults: number) {
  type Hit = FileSearchResult & { score: number };
  const hits: Hit[] = [];
  const needle = query.toLowerCase();
  const compare = query
    ? (a: Hit, b: Hit) => b.score - a.score
    : (a: Hit, b: Hit) =>
        a.relativePath.length - b.relativePath.length ||
        a.relativePath.localeCompare(b.relativePath);
  const total = directories.length + files.length;
  for (let start = 0; start < total; start += BATCH_SIZE) {
    if (start) await yieldToLoop();
    const end = Math.min(total, start + BATCH_SIZE);
    for (let i = start; i < end; i++) {
      const dir = i < directories.length;
      const relativePath = dir ? directories[i] : files[i - directories.length];
      const name = dir ? entryName(relativePath) : path.basename(relativePath);
      let score = Math.max(fuzzyScore(query, name) * 2, fuzzyScore(query, relativePath));
      if (name.toLowerCase() === needle) score += 1000;
      if (score > 0) hits.push({ relativePath, name, score });
    }
    hits.sort(compare);
    if (Number.isInteger(maxResults) && maxResults >= 0 && hits.length > maxResults)
      hits.length = maxResults;
  }
  return hits.slice(0, maxResults).map(({ relativePath, name }) => ({ relativePath, name }));
}
