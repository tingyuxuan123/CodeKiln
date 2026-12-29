/**
 * Swarm 协调者与核实者的命令只读判定（fail-closed 白名单，零 Node 依赖）。
 *
 * Adapted from Open-Vetta plan-mode-command-policy (Apache-2.0).
 */

export type ReadOnlyCommandVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

const ALLOWED: ReadOnlyCommandVerdict = Object.freeze({ allowed: true });

const READ_ONLY_PROGRAMS = new Set([
  'basename',
  'cat',
  'cd',
  'column',
  'cut',
  'df',
  'diff',
  'dir',
  'dirname',
  'du',
  'echo',
  'egrep',
  'false',
  'fgrep',
  'file',
  'get-childitem',
  'get-content',
  'get-item',
  'get-location',
  'grep',
  'head',
  'id',
  'jq',
  'less',
  'ls',
  'more',
  'nl',
  'printenv',
  'printf',
  'ps',
  'pwd',
  'readlink',
  'realpath',
  'select-string',
  'stat',
  'tail',
  'test',
  'tr',
  'true',
  'type',
  'uname',
  'wc',
  'where',
  'whereis',
  'which',
  'whoami',
]);

const READ_ONLY_SUBCOMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    git: new Set([
      'blame',
      'cat-file',
      'describe',
      'diff',
      'grep',
      'log',
      'ls-files',
      'ls-remote',
      'ls-tree',
      'merge-base',
      'rev-list',
      'rev-parse',
      'shortlog',
      'show',
      'status',
    ]),
    npm: new Set(['ls', 'list', 'outdated', 'view', 'why']),
    pnpm: new Set(['ls', 'list', 'outdated', 'why']),
    yarn: new Set(['list', 'why', 'info']),
    cargo: new Set(['tree', 'metadata']),
    go: new Set(['list', 'version', 'env']),
  })
);

const VERSION_ONLY_PROGRAMS = new Set([
  'node',
  'python',
  'python3',
  'deno',
  'ruby',
  'java',
  'rustc',
  'tsc',
]);
const VERSION_FLAGS = new Set(['--version', '-v', '-V', '--help', '-h', 'version']);

const MUTATING_ARGUMENT_PREFIXES: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    find: ['-delete', '-exec', '-ok', '-fprint', '-fls'],
    fd: ['-x', '-X', '--exec'],
    rg: ['--pre'],
    sort: ['-o', '--output'],
    tree: ['-o'],
    date: ['-s', '--set'],
    git: ['-c', '--config-env', '--exec-path', '--output', '-O', '--open-files-in-pager'],
    go: ['-w', '-u'],
  })
);

const POSITIONAL_LIMITS: ReadonlyMap<string, number> = new Map([
  ['uniq', 1],
  ['hostname', 0],
]);

function deny(reason: string): ReadOnlyCommandVerdict {
  return { allowed: false, reason };
}

export function classifyReadOnlyCommand(command: string): ReadOnlyCommandVerdict {
  if (!command.trim()) return deny('the command is empty');
  const scan = scanCommand(command);
  if ('violation' in scan) return deny(scan.violation);
  for (const words of scan.segments) {
    const verdict = classifySegment(words);
    if (!verdict.allowed) return verdict;
  }
  return ALLOWED;
}

type CommandScan =
  | { readonly segments: readonly (readonly string[])[] }
  | { readonly violation: string };

function scanCommand(source: string): CommandScan {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let hasWord = false;
  let quote: "'" | '"' | undefined;

  const endWord = (): void => {
    if (hasWord) words.push(word);
    word = '';
    hasWord = false;
  };
  const endSegment = (): void => {
    endWord();
    if (words.length > 0) segments.push(words);
    words = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];
    if (quote === "'") {
      if (char === "'") quote = undefined;
      else word += char;
      continue;
    }
    if (char === '`' || (char === '$' && next === '(')) {
      return { violation: 'command substitution can hide arbitrary programs' };
    }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === '\\' && next !== undefined) {
        word += next;
        index += 1;
      } else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      hasWord = true;
      continue;
    }
    if (char === '\\' && next !== undefined) {
      word += next;
      hasWord = true;
      index += 1;
      continue;
    }
    if (char === '>' || char === '<') {
      if (next === '(') return { violation: 'process substitution can hide arbitrary programs' };
      if (char === '<') {
        if (next === '<') return { violation: 'here-documents are not allowed' };
        endWord();
        continue;
      }
      const harmless = /^>(&\d|\s*\/dev\/null(?![\w./-]))/.exec(source.slice(index));
      if (!harmless) return { violation: 'output redirection writes to the filesystem' };
      if (/^\d+$/.test(word)) {
        word = '';
        hasWord = false;
      }
      endWord();
      index += harmless[0].length - 1;
      continue;
    }
    if (char === ';' || char === '\n' || char === '|' || char === '&') {
      endSegment();
      if ((char === '|' || char === '&') && next === char) index += 1;
      continue;
    }
    if (/\s/.test(char)) {
      endWord();
      continue;
    }
    word += char;
    hasWord = true;
  }
  if (quote) return { violation: 'the command has an unterminated quote' };
  endSegment();
  return { segments };
}

function normalizeProgram(raw: string | undefined): string {
  if (!raw) return '';
  const base = raw.replaceAll('\\', '/').split('/').pop() ?? raw;
  return base.replace(/\.exe$/i, '').toLowerCase();
}

function classifySegment(segmentWords: readonly string[]): ReadOnlyCommandVerdict {
  const firstProgramIndex = segmentWords.findIndex(
    (word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)
  );
  if (firstProgramIndex < 0) return ALLOWED;
  const program = normalizeProgram(segmentWords[firstProgramIndex]);
  if (!program) return ALLOWED;
  const args = segmentWords.slice(firstProgramIndex + 1);

  const mutating = args.find((arg) =>
    MUTATING_ARGUMENT_PREFIXES.get(program)?.some((prefix) => arg.startsWith(prefix))
  );
  if (mutating) return deny(`${program} ${mutating} can write files or execute programs`);
  const positionalLimit = POSITIONAL_LIMITS.get(program);
  if (positionalLimit !== undefined) {
    return args.filter((arg) => !arg.startsWith('-')).length <= positionalLimit
      ? ALLOWED
      : deny(`${program} with extra arguments can write`);
  }
  const subcommands = READ_ONLY_SUBCOMMANDS.get(program);
  if (
    !subcommands &&
    (READ_ONLY_PROGRAMS.has(program) || MUTATING_ARGUMENT_PREFIXES.has(program))
  ) {
    return ALLOWED;
  }
  if (program === 'sed') {
    return args.includes('-n') && !args.some((arg) => /^-[a-zA-Z]*i|^--in-place/.test(arg))
      ? ALLOWED
      : deny('sed is only allowed as a read-only filter (sed -n, without -i)');
  }
  if (subcommands) {
    const subcommand = args.find((arg) => !arg.startsWith('-'));
    return subcommand && subcommands.has(subcommand)
      ? ALLOWED
      : deny(`${[program, subcommand].filter(Boolean).join(' ')} is not a read-only subcommand`);
  }
  if (VERSION_ONLY_PROGRAMS.has(program)) {
    return args.length > 0 && args.every((arg) => VERSION_FLAGS.has(arg))
      ? ALLOWED
      : deny(`${program} is only allowed for version/help inspection in read-only mode`);
  }
  return deny(`"${program}" is not on the read-only command allowlist`);
}

function normalizeDirPath(raw: string): string | null {
  const slashed = raw.replaceAll('\\', '/').replace(/\/+$/, '');
  if (!slashed) return null;
  const parts = slashed.split('/');
  if (parts.includes('..')) return null;
  return slashed;
}

/**
 * 判定核实者命令是否以 `cd <某工蜂副本路径> && ...` 开头。
 * 拒绝任何含 `..` 的路径或同前缀兄弟目录。
 */
export function isCommandInsideCopy(command: string, allowedCopyPaths: readonly string[]): boolean {
  if (allowedCopyPaths.length === 0) return false;
  const match = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&/.exec(command);
  const rawTarget = match?.[1] ?? match?.[2] ?? match?.[3];
  if (!rawTarget) return false;
  const target = normalizeDirPath(rawTarget);
  if (!target) return false;
  return allowedCopyPaths.some((allowed) => {
    const clean = normalizeDirPath(allowed);
    return clean !== null && (target === clean || target.startsWith(`${clean}/`));
  });
}
