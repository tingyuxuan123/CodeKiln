import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  DesignFsEntry,
  DesignFsRequest,
  DesignFsResponse,
  DesignOpenFilesRequest,
  DesignOpenFilesResponse,
  DesignSaveAsRequest,
  DesignSaveAsResponse,
} from '@shared/types/design';
import { type BrowserWindow, dialog } from 'electron';
import { IGNORED_DIR_NAMES } from '../filesWorkspace';
import { DesignServiceError, isErrno, MAX_FILE_BYTES, MAX_LIST_FILES, tooLarge } from './errors';
import { mimeType, readBounded } from './files';
import { resolveDesignRoot } from './roots';
import {
  checkedPath,
  isFrameSourcePath,
  isNewDesignDirectory,
  isThemeSourcePath,
} from './security';

// 同一画框可能由主窗口、独立窗口经不同的 session/project 根访问。按规范文件路径排队。
const mutations = new Map<string, Promise<void>>();
async function mutateFiles<T>(
  root: string,
  rels: string[],
  mode: true | 'createOnly',
  task: (...files: string[]) => Promise<T>
): Promise<T> {
  const files = await Promise.all(rels.map((rel) => checkedPath(root, rel, mode)));
  const keys = files.map((file) =>
    process.platform === 'win32' || process.platform === 'darwin'
      ? file.normalize().toLowerCase()
      : file
  );
  const previous = keys.map((key) => mutations.get(key));
  const turn = Promise.withResolvers<void>();
  for (const key of keys) mutations.set(key, turn.promise);
  try {
    if (previous.some(Boolean)) {
      await Promise.all(previous);
      for (const [i, rel] of rels.entries()) {
        if ((await checkedPath(root, rel, mode)) !== files[i])
          throw new DesignServiceError('PERMISSION_DENIED', 'Design path changed while waiting');
      }
    }
    return await task(...files);
  } finally {
    turn.resolve();
    for (const key of keys) if (mutations.get(key) === turn.promise) mutations.delete(key);
  }
}

async function replaceSource(
  root: string,
  file: string,
  { rel, before, after }: Extract<DesignFsRequest, { op: 'replaceFrameSource' | 'replaceThemeCss' }>
): Promise<boolean> {
  if (Buffer.byteLength(before) > MAX_FILE_BYTES || Buffer.byteLength(after) > MAX_FILE_BYTES)
    tooLarge();
  const expected = Buffer.from(before);
  const temp = path.join(path.dirname(file), `.frame-${randomUUID()}.tmp`);
  let staged = false;
  try {
    const info = await lstat(file);
    if (!info.isFile()) throw new DesignServiceError('INVALID_ARGUMENT', 'Expected a frame file');
    if (info.size > MAX_FILE_BYTES) tooLarge();
    if (before !== after) {
      const handle = await open(temp, 'wx', info.mode & 0o777);
      staged = true;
      try {
        await handle.writeFile(after);
      } finally {
        await handle.close();
      }
      if ((await checkedPath(root, rel, 'createOnly')) !== file) return false;
    }
    // 不协作的外部进程仍可在比对和 rename 之间改盘；尽量缩短这个窗口。
    if (!(await readBounded(file)).equals(expected)) return false;
    if (staged) await rename(temp, file);
    staged = false;
    return true;
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return false;
    throw error;
  } finally {
    if (staged) await rm(temp, { force: true });
  }
}

export async function designFs(request: DesignFsRequest): Promise<DesignFsResponse> {
  const root = (await resolveDesignRoot(request.root)).path;
  return designFsAtRoot(root, request);
}
/** Root-injected entry for temporary-directory tests. */
export async function designFsAtRoot(
  root: string,
  request: DesignFsRequest
): Promise<DesignFsResponse> {
  if (request.op === 'rename') {
    await mutateFiles(root, [request.from, request.to], true, async (from, to) => {
      await mkdir(path.dirname(to), { recursive: true });
      await rename(from, to);
    });
    return { ok: true };
  }
  if (request.op === 'reserveDesign') {
    if (!isNewDesignDirectory(request.rel))
      throw new DesignServiceError('PERMISSION_DENIED', 'Expected a new .vetd bundle');
    const created = await mutateFiles(root, [request.rel], 'createOnly', async (directory) => {
      await mkdir(path.dirname(directory), { recursive: true });
      try {
        await mkdir(directory);
        return true;
      } catch (error) {
        if (isErrno(error, 'EEXIST')) return false;
        throw error;
      }
    });
    return { ok: true, created };
  }
  if (request.op === 'createFrameSource' || request.op === 'deleteFrameSource') {
    if (!isFrameSourcePath(request.rel, root))
      throw new DesignServiceError('PERMISSION_DENIED', 'Expected a .vetd frame source');
    const replaced = await mutateFiles(root, [request.rel], 'createOnly', async (file) => {
      if (request.op === 'createFrameSource') {
        if (Buffer.byteLength(request.after) > MAX_FILE_BYTES) tooLarge();
        try {
          await mkdir(path.dirname(file), { recursive: true });
          await writeFile(file, request.after, { flag: 'wx' });
          return true;
        } catch (error) {
          if (isErrno(error, 'EEXIST')) return false;
          throw error;
        }
      }
      if (Buffer.byteLength(request.before) > MAX_FILE_BYTES) tooLarge();
      try {
        if (
          !(await lstat(file)).isFile() ||
          !(await readBounded(file)).equals(Buffer.from(request.before))
        )
          return false;
        await unlink(file);
        return true;
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return false;
        throw error;
      }
    });
    return { ok: true, replaced };
  }
  if (request.op === 'replaceFrameSource' || request.op === 'replaceThemeCss') {
    const allowed = request.op === 'replaceFrameSource' ? isFrameSourcePath : isThemeSourcePath;
    if (!allowed(request.rel, root))
      throw new DesignServiceError('PERMISSION_DENIED', 'Expected a matching .vetd source');
    // 沿用独占新建的无别名校验，但只能替换已有普通文件。
    const replaced = await mutateFiles(root, [request.rel], 'createOnly', (file) =>
      replaceSource(root, file, request)
    );
    return { ok: true, replaced };
  }
  if (request.op === 'writeFile') {
    await mutateFiles(
      root,
      [request.rel],
      request.createOnly ? 'createOnly' : true,
      async (file) => {
        const bytes = Buffer.from(request.content, request.encoding);
        if (bytes.length > MAX_FILE_BYTES) tooLarge();
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, bytes, { flag: request.createOnly ? 'wx' : 'w' });
      }
    );
    return { ok: true };
  }
  if (request.op === 'delete') {
    await mutateFiles(root, [request.rel], true, (file) =>
      rm(file, { recursive: true, force: true })
    );
    return { ok: true };
  }
  const file = await checkedPath(root, request.rel, request.op === 'createDirectory');
  switch (request.op) {
    case 'createDirectory':
      await mkdir(file, { recursive: true });
      return { ok: true };
    case 'stat': {
      try {
        const info = await stat(file);
        return {
          ok: true,
          stat: { size: info.size, modifiedAt: info.mtimeMs, createdAt: info.birthtimeMs },
        };
      } catch (error) {
        if (isErrno(error, 'ENOENT')) return { ok: true, stat: null };
        throw error;
      }
    }
    case 'readFile': {
      const bytes = await readBounded(file);
      try {
        return {
          ok: true,
          content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
          encoding: 'utf8',
        };
      } catch {
        return { ok: true, content: bytes.toString('base64'), encoding: 'base64' };
      }
    }
    case 'readBinaryFile': {
      const bytes = await readBounded(file);
      return {
        ok: true,
        data: bytes.toString('base64'),
        mimeType: mimeType(file),
        size: bytes.length,
      };
    }
    case 'readDir': {
      const entries: DesignFsEntry[] = [];
      const children = await readdir(file, { withFileTypes: true });
      if (children.length > MAX_LIST_FILES) tooLarge();
      for (const child of children) {
        const rel = path.posix.join(request.rel, child.name);
        try {
          const target = await checkedPath(root, rel);
          const info = await stat(target);
          entries.push({
            name: child.name,
            rel,
            isDirectory: info.isDirectory(),
            size: info.size,
            modifiedAt: info.mtimeMs,
          });
        } catch (error) {
          if (!(error instanceof DesignServiceError) && !isErrno(error, 'ENOENT')) throw error;
        }
      }
      return { ok: true, entries: entries.sort((a, b) => a.name.localeCompare(b.name)) };
    }
    case 'listFilesRecursive': {
      const files: Array<{ name: string; rel: string }> = [];
      const ignored = new Set([...IGNORED_DIR_NAMES, ...(request.ignoredDirectories ?? [])]);
      const names = request.names ? new Set(request.names) : null;
      let visited = 0;
      const walk = async (dir: string, rel: string) => {
        for (const child of await readdir(dir, { withFileTypes: true })) {
          if (child.name.startsWith('.') || child.isSymbolicLink()) continue;
          if (++visited > 100000) tooLarge();
          const next = path.posix.join(rel, child.name);
          const target = await checkedPath(root, next);
          if (child.isDirectory()) {
            if (!ignored.has(child.name)) await walk(target, next);
          } else if (child.isFile() && (!names || names.has(child.name))) {
            if (files.length >= MAX_LIST_FILES) tooLarge();
            files.push({ name: child.name, rel: next });
          }
        }
      };
      await walk(file, request.rel);
      return { ok: true, files };
    }
  }
}
export async function designSaveAs(
  owner: BrowserWindow,
  request: DesignSaveAsRequest
): Promise<DesignSaveAsResponse> {
  const bytes = Buffer.from(request.content, request.encoding);
  if (bytes.length > MAX_FILE_BYTES) tooLarge();
  const result = await dialog.showSaveDialog(owner, {
    defaultPath: request.defaultFileName,
    title: request.title,
    filters: request.filters,
  });
  if (result.canceled || !result.filePath) return { ok: true, path: null };
  // The selected absolute path is never accepted back as authority by a later IPC request.
  await writeFile(result.filePath, bytes);
  return { ok: true, path: result.filePath };
}

export async function designOpenFiles(
  owner: BrowserWindow,
  request: DesignOpenFilesRequest
): Promise<DesignOpenFilesResponse> {
  const picked = await dialog.showOpenDialog(owner, {
    title: request.title,
    filters: request.filters?.length
      ? request.filters
      : [{ name: 'Design', extensions: ['vetdz', 'vetd'] }],
    properties: request.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
  });
  if (picked.canceled) return { ok: true, files: [] };
  if (picked.filePaths.length > 8) tooLarge();
  const files: Array<{ path: string; name: string; data: string }> = [];
  let total = 0;
  for (const file of picked.filePaths) {
    if (!/\.(vetdz|vetd)$/i.test(file))
      throw new DesignServiceError('INVALID_ARGUMENT', 'Only design share files can be selected');
    const bytes = await readBounded(file, request.maxBytes ?? MAX_FILE_BYTES);
    total += bytes.length;
    if (total > MAX_FILE_BYTES) tooLarge();
    files.push({ path: file, name: path.basename(file), data: bytes.toString('base64') });
  }
  return { ok: true, files };
}
