/** 只读 bash 白名单：段首程序在这里且无写副作用标志才算只读（env/xargs/tee 等能转执行或写文件的不收） */
const READ_ONLY_PROGRAMS = new Set([
  'ls',
  'tree',
  'pwd',
  'cd',
  'cat',
  'bat',
  'head',
  'tail',
  'wc',
  'nl',
  'tac',
  'less',
  'more',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'ag',
  'find',
  'fd',
  'fdfind',
  'which',
  'type',
  'file',
  'stat',
  'du',
  'df',
  'sort',
  'uniq',
  'cut',
  'tr',
  'awk',
  'sed',
  'diff',
  'jq',
  'yq',
  'echo',
  'printf',
  'basename',
  'dirname',
  'realpath',
  'readlink',
  'printenv',
  'date',
  'whoami',
  'uname',
  'column',
  'true',
  'test',
  '[',
  'git',
]);
const GIT_READ_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'grep',
  'ls-files',
  'ls-tree',
  'rev-parse',
  'describe',
  'shortlog',
  'reflog',
  'cat-file',
  'name-rev',
  'remote',
  'config',
  'branch',
  'tag',
]);
/** 各程序里会写文件 / 转执行的参数，命中即非只读 */
const WRITE_FLAGS: Record<string, RegExp> = {
  sed: /^(-[a-zA-Z]*i|--in-place)|\/[a-zA-Z]*e[a-zA-Z]*['"]?$|^['"]?e\b/,
  awk: /system\s*\(|^-(f|i|E)$|^--(file|include|exec)/,
  yq: /^(-i|--inplace)$/,
  sort: /^(-o|--output|--compress-program)/,
  find: /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fprint0|fls)$/,
  git: /^--(output|ext-diff|textconv|filters|exec-path)/,
  rg: /^--pre($|=)/,
  fd: /^(-x|-X|--exec|--exec-batch)/,
  fdfind: /^(-x|-X|--exec|--exec-batch)/,
  ag: /^--pager/,
  bat: /^--pager/,
  tree: /^-o$|^--output/,
  file: /^-[a-zA-Z]*C/,
  date: /^(-s|--set)/,
};
/** git 只读子命令里带这些参数就是写：branch -d / tag -a / config --unset / remote add … */
const GIT_WRITE_ARGS: Record<string, RegExp> = {
  branch: /^-(d|D|m|M|c|C|u|f|-delete|-move|-copy|-set-upstream-to|-unset-upstream|-force)/,
  tag: /^-(a|s|d|f|m|F|-annotate|-sign|-delete|-force|-message)/,
  config: /^(-e|--edit|--unset|--unset-all|--add|--replace-all|--rename-section|--remove-section)$/,
  remote: /^(add|remove|rm|rename|set-url|set-head|set-branches|prune|update)$/,
  reflog: /^(expire|delete)$/,
  grep: /^(-O|--open-files-in-pager)/,
};
/** 子命令前允许出现的 git 全局参数；-c / --config-env 可改 pager、diff 驱动转执行 */
const GIT_SAFE_GLOBAL_FLAGS = new Set(['--no-pager', '-P', '--no-optional-locks']);
/** 可改变程序行为的环境变量（LESSOPEN、RIPGREP_CONFIG_PATH、GIT_* …）一律不认，只放行语言/显示类 */
const SAFE_ENV =
  /^(LC_[A-Z_]+|LANG|LANGUAGE|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR(_FORCE)?|COLUMNS|TERM)=/;
/** 解释器 / 包管理器只认查版本：`node --version`、`pnpm -v` */
const VERSION_ONLY_PROGRAMS = new Set([
  'node',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'deno',
  'python',
  'python3',
  'pip',
  'pip3',
  'ruby',
  'go',
  'cargo',
  'rustc',
  'java',
  'javac',
]);
/** sed 只认纯打印脚本：`1,20p`、`/re/p` */
const SED_PRINT_SCRIPT = /^['"]?((\d+|\$)(,(\d+|\$))?|\/[^/]*\/)p['"]?$/;
const SED_SAFE_FLAGS = new Set(['-n', '-E', '-r', '--quiet', '--silent']);

function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < segment.length) {
        current += segment.slice(i, i + 2);
        i += 1;
        continue;
      }
      current += ch;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
    } else if (ch === '\\' && i + 1 < segment.length) {
      current += segment.slice(i, i + 2);
      i += 1;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function splitEnvPrefix(segment: string): { env: string[]; tokens: string[] } {
  const tokens = tokenizeShellSegment(segment);
  let i = 0;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  return { env: tokens.slice(0, i), tokens: tokens.slice(i) };
}

const HARMLESS_DEV_NULL = /^[12]?>\s*\/dev\/null(?=$|[\s|&;\n])/;

function isShellBoundary(ch: string | undefined): boolean {
  return ch === undefined || /[\s|&;\n]/.test(ch);
}

/**
 * 引号感知地拆分 shell 命令段：
 * - 单/双引号内的 | & ; > 视为字面量（如 grep -E "a|b" 的正则），不触发切段或写重定向；
 * - 未闭合引号、引号外写重定向（除 2>&1 和 [12]?>/dev/null）、引号外单 &（后台执行）一律返回 null。
 */
function splitShellSegments(command: string): string[] | null {
  const segments: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;
  let i = 0;
  while (i < command.length) {
    const ch = command[i];
    if (quote === "'") {
      current += ch;
      i += 1;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') {
        if (i + 1 >= command.length) return null;
        current += command.slice(i, i + 2);
        i += 2;
        continue;
      }
      current += ch;
      i += 1;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 >= command.length) return null;
      current += command.slice(i, i + 2);
      i += 2;
      continue;
    }
    const atTokenStart = current.length === 0 || /\s$/.test(current);
    if (atTokenStart && command.startsWith('2>&1', i) && isShellBoundary(command[i + 4])) {
      i += 4;
      continue;
    }
    if (ch === '>' || ((ch === '1' || ch === '2') && command[i + 1] === '>' && atTokenStart)) {
      const devNull = HARMLESS_DEV_NULL.exec(command.slice(i));
      if (devNull) {
        i += devNull[0].length;
        continue;
      }
      if (ch === '>') return null;
    }
    if (ch === '|' || ch === ';' || ch === '\n') {
      segments.push(current);
      current = '';
      i += ch === '|' && command[i + 1] === '|' ? 2 : 1;
      continue;
    }
    if (ch === '&') {
      if (command[i + 1] === '&') {
        segments.push(current);
        current = '';
        i += 2;
        continue;
      }
      return null;
    }
    current += ch;
    i += 1;
  }
  if (quote !== null) return null;
  segments.push(current);
  return segments;
}

/** 仅用于解释命令结果，不用于授权。拒绝管道、重定向、变量和命令替换。 */
export function isSimpleShellCommand(command: string): boolean {
  return !/[<>$`\r\n]/.test(command) && splitShellSegments(command)?.length === 1;
}

export function firstProgram(segment: string): string {
  const head = splitEnvPrefix(segment).tokens[0] ?? '';
  return head.slice(head.lastIndexOf('/') + 1);
}

/** 引号外是否不含复合连接符（&& / || / ; / 换行）：用于区分单条读/搜管道与复合 shell 命令 */
export function isSingleShellPipeline(command: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '\\') {
      i += 1;
    } else if (ch === ';' || ch === '\n') {
      return false;
    } else if (ch === '&' && command[i + 1] === '&') {
      return false;
    } else if (ch === '|' && command[i + 1] === '|') {
      return false;
    }
  }
  return quote === null;
}

function hasC0Control(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f && code !== 0x0a) return true;
  }
  return false;
}

function isReadOnlySed(args: string[]): boolean {
  const script = args.find((t) => !SED_SAFE_FLAGS.has(t));
  if (!script || !SED_PRINT_SCRIPT.test(script)) return false;
  return args.slice(0, args.indexOf(script)).every((t) => SED_SAFE_FLAGS.has(t));
}

function isReadOnlyGit(tokens: string[]): boolean {
  // `-C <dir>` 只切目录，跳过它和它的参数再找子命令
  let subIndex = 1;
  while (subIndex < tokens.length && tokens[subIndex].startsWith('-')) {
    if (tokens[subIndex] === '-C') {
      if (subIndex + 1 >= tokens.length) return false;
      subIndex += 2;
    } else if (GIT_SAFE_GLOBAL_FLAGS.has(tokens[subIndex])) subIndex += 1;
    else return false;
  }
  if (subIndex >= tokens.length) return false;
  const sub = tokens[subIndex];
  if (!GIT_READ_SUBCOMMANDS.has(sub)) return false;
  const args = tokens.slice(subIndex + 1);
  const writeArg = GIT_WRITE_ARGS[sub];
  if (writeArg && args.some((t) => writeArg.test(t))) return false;
  // git config 只读形态：--get/--list/-l；裸 `git config a b` 是写
  if (sub === 'config' && !args.some((t) => /^(--get|--get-all|--list|-l|--get-regexp)$/.test(t)))
    return false;
  // branch / tag 带位置参数是新建；只有 --list/-l 下的位置参数是过滤模式
  if (
    (sub === 'branch' || sub === 'tag') &&
    args.some((t) => !t.startsWith('-')) &&
    !args.some((t) => t === '-l' || t === '--list')
  )
    return false;
  return true;
}

/**
 * 判定一条 bash 命令是否纯只读（ls/rg/cat/git status …）。
 * 精简模式据此把命令折进探索组；Plan 模式据此决定是否免询问放行。
 * 策略保守（宁可误判为写）：重定向、命令/进程替换、后台 &、写参数、未知程序、
 * 非语言类环境前缀一律判非只读。
 */
export function isReadOnlyCommand(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed) return false;
  // 命令替换 / 进程替换 / 反引号可藏任意命令；控制字符（\r 等）可拼接隐藏命令
  if (/\$\(|<\(|`/.test(trimmed) || hasC0Control(trimmed)) return false;
  const segments = splitShellSegments(trimmed);
  if (!segments) return false;
  for (const raw of segments) {
    const segment = raw.trim();
    if (!segment) continue;
    const { env, tokens } = splitEnvPrefix(segment);
    if (env.some((e) => !SAFE_ENV.test(e))) return false;
    const program = firstProgram(segment);
    const args = tokens.slice(1);
    if (VERSION_ONLY_PROGRAMS.has(program)) {
      if (args.length !== 1 || !['--version', '-v', '-V'].includes(args[0])) return false;
      continue;
    }
    if (!READ_ONLY_PROGRAMS.has(program)) return false;
    const writeFlag = WRITE_FLAGS[program];
    if (writeFlag && args.some((t) => writeFlag.test(t))) return false;
    if (program === 'sed' && !isReadOnlySed(args)) return false;
    if (program === 'git' && !isReadOnlyGit(tokens)) return false;
    // uniq IN OUT：第二个位置参数是输出文件
    if (program === 'uniq' && args.filter((t) => !t.startsWith('-')).length > 1) return false;
  }
  return true;
}
