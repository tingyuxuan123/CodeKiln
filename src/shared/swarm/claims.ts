/**
 * 写入声明（共享目录或开不出工作副本时的写边界约束）：
 * 零 Node 依赖，可同时在 shared / main / agent worker / renderer 中使用。
 *
 * Adapted from Open-Vetta Swarm WriteClaims (Apache-2.0).
 */

export interface WriteClaim {
  readonly owner: string;
  /** 归一化后的 `/` 分隔相对路径；`.` 代表整个目录。 */
  readonly path: string;
}

export type ClaimResult =
  | { readonly status: 'claimed'; readonly paths: readonly string[] }
  /** 与其它成员已声明路径重叠；本次全部回滚。 */
  | { readonly status: 'taken'; readonly path: string; readonly heldBy: WriteClaim }
  /** 绝对路径或越出目录边界；本次全部回滚。 */
  | { readonly status: 'outside'; readonly path: string };

/** 纯 POSIX 路径归一化，避免在 shared 层引入 node:path。 */
function normalizePosixSegments(input: string): string | null {
  const parts = input.split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.length === 0 ? '.' : stack.join('/');
}

/** `src/./a//b/` → `src/a/b`；绝对路径、盘符路径或越界相对路径返回 null。 */
export function normalizeClaimPath(rawPath: string): string | null {
  const slashed = rawPath.replaceAll('\\', '/');
  if (slashed.startsWith('/') || /^[A-Za-z]:/.test(slashed)) return null;
  return normalizePosixSegments(slashed);
}

function contains(parent: string, child: string): boolean {
  return parent === '.' || child === parent || child.startsWith(`${parent}/`);
}

function overlaps(a: string, b: string): boolean {
  return contains(a, b) || contains(b, a);
}

export class WriteClaims {
  private claims: WriteClaim[];

  constructor(claims: readonly WriteClaim[] = []) {
    this.claims = [...claims];
  }

  /** 原子声明：全部合法且不冲突才写入，否则一条不改。 */
  claim(owner: string, paths: readonly string[]): ClaimResult {
    const normalized: string[] = [];
    for (const rawPath of paths) {
      const clean = normalizeClaimPath(rawPath);
      if (clean === null) return { status: 'outside', path: rawPath };
      const heldBy = this.claims.find(
        (claim) => claim.owner !== owner && overlaps(claim.path, clean)
      );
      if (heldBy) return { status: 'taken', path: rawPath, heldBy };
      normalized.push(clean);
    }
    for (const clean of normalized) {
      if (!this.claims.some((claim) => claim.owner === owner && claim.path === clean)) {
        this.claims.push({ owner, path: clean });
      }
    }
    return { status: 'claimed', paths: normalized };
  }

  /** 释放指定路径，未传 paths 时释放该 owner 的全部声明。 */
  release(owner: string, paths?: readonly string[]): void {
    const released = paths?.map(normalizeClaimPath);
    this.claims = this.claims.filter(
      (claim) => claim.owner !== owner || (released !== undefined && !released.includes(claim.path))
    );
  }

  /** 判断 owner 是否有权写入相对路径 targetPath。 */
  allows(owner: string, targetPath: string): boolean {
    const clean = normalizeClaimPath(targetPath);
    if (clean === null) return false;
    return this.claims.some((claim) => claim.owner === owner && contains(claim.path, clean));
  }

  /** 列出某个 owner 持有的全部归一化路径。 */
  pathsOf(owner: string): string[] {
    return this.claims.filter((claim) => claim.owner === owner).map((claim) => claim.path);
  }

  /** 持久化快照。 */
  list(): readonly WriteClaim[] {
    return [...this.claims];
  }
}
