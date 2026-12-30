// Shared by Main and the packaged Electron smoke test. Only the bundled Windows
// engine uses this layout; never accept an archive path from a design or IPC.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Unpack } from 'tar';

// Include the implementation behind the Vite launcher and the standalone scanner.
// Warm starts must not walk or hash thousands of unrelated dependency files.
const dependencyEntries = [
  'node_modules/vite/bin/vite.js',
  'node_modules/vite/dist/node/cli.js',
  'node_modules/esbuild/lib/main.js',
];
const templateEntries = ['vite.config.mjs', 'index.html', 'src/main.tsx'];
const MAX_ARCHIVE = 192 * 1024 * 1024;
const MAX_FILE = 32 * 1024 * 1024;
const MAX_FILES = 12000;
const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

// Only regular files are emitted by afterPack. Check the effective PAX name
// before node-tar can transform it into a different path on Windows.
function acceptFile(entry, paths) {
  const name = entry.path;
  if (
    entry.type !== 'File' ||
    entry.header.path?.includes('\\') ||
    entry.linkpath ||
    !name.startsWith('node_modules/') ||
    name.length > 2048 ||
    !Number.isSafeInteger(entry.size) ||
    entry.size < 0 ||
    entry.size > MAX_FILE
  )
    return false;
  const parts = name.split('/');
  if (parts.length > 64) return false;
  let key = '';
  for (const [i, part] of parts.entries()) {
    if (!part || /[\\<>:"|?*\p{Cc}]|[ .]$/u.test(part) || reserved.test(part)) return false;
    key += `/${part.normalize('NFC').toLowerCase()}`;
    const file = i === parts.length - 1;
    if (paths.get(key) || (file && paths.has(key))) return false;
    paths.set(key, file);
  }
  return true;
}

async function extractModules(archive, destination, expected) {
  const hash = createHash('sha256');
  const paths = new Map();
  let count = 0;
  let size = 0;
  let invalid = false;
  let eof = false;
  const unpack = new Unpack({
    cwd: destination,
    strict: true,
    preserveOwner: false,
    noMtime: true,
    maxMetaEntrySize: 8192,
    filter(_name, entry) {
      size += entry.size;
      return !invalid && ++count <= MAX_FILES && size <= MAX_ARCHIVE && acceptFile(entry, paths);
    },
  });
  unpack.on('ignoredEntry', () => {
    invalid = true;
  });
  unpack.on('eof', () => {
    eof = true;
  });
  let bytes = 0;
  await pipeline(
    createReadStream(archive),
    async function* (source) {
      for await (const chunk of source) {
        // Never let the tar library auto-decompress an unexpected compressed input.
        if (
          bytes === 0 &&
          !['node_modules/', 'PaxHeader/'].some(
            (prefix) => chunk.toString('utf8', 0, prefix.length) === prefix
          )
        ) {
          throw new Error('Expected an uncompressed design dependency tar');
        }
        bytes += chunk.length;
        if (bytes > MAX_ARCHIVE) throw new Error('Design dependency archive too large');
        hash.update(chunk);
        yield chunk;
      }
    },
    unpack
  );
  if (invalid || !eof || hash.digest('hex') !== expected) {
    throw new Error('Invalid design dependency archive or checksum');
  }
}

async function smallFile(file, limit = 256) {
  const info = await lstat(file);
  if (!info.isFile() || !info.size || info.size > limit) throw new Error(`Invalid file: ${file}`);
  return readFile(file);
}

async function stamp(dir, identity, entries) {
  const contents = await Promise.all(
    entries.map((file) => smallFile(path.join(dir, file), 1024 * 1024))
  );
  const hash = createHash('sha256');
  for (const bytes of contents) hash.update(`${bytes.length}:`).update(bytes);
  return `${identity}\n${hash.digest('hex')}\n`;
}

const preparing = new Map();
// Publish only a complete tree. A stale destination is moved aside, not merged
// with fresh files. In particular never follow an old junction when repairing it.
async function ensureDirectory(target, valid, populate) {
  if (preparing.has(target)) return preparing.get(target);
  const ready = async () => {
    try {
      return (await lstat(target)).isDirectory() && (await valid(target));
    } catch {
      return false;
    }
  };
  const work = (async () => {
    if (await ready()) return;
    const scratch = await mkdtemp(path.join(path.dirname(target), '.staging-'));
    const staging = path.join(scratch, 'new');
    try {
      await mkdir(staging);
      await populate(staging);
      if (await ready()) return;
      await rename(target, path.join(scratch, 'stale')).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      await rename(staging, target).catch(async (error) => {
        if (!(await ready())) throw error;
      });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  })();
  preparing.set(target, work);
  try {
    await work;
  } finally {
    preparing.delete(target);
  }
}

export async function materializeArchivedEngine(template, base, sourceVersion) {
  const archive = path.join(template, 'node_modules.tar');
  const digest = (await smallFile(`${archive}.sha256`)).toString('utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid design dependency digest');
  const version = createHash('sha256')
    .update(`${sourceVersion}:${digest}`)
    .digest('hex')
    .slice(0, 20);
  const root = path.join(base, version);
  const deps = path.join(base, `.deps-${digest.slice(0, 24)}`);
  await mkdir(base, { recursive: true });
  await ensureDirectory(
    deps,
    async (dir) =>
      (await lstat(path.join(dir, 'node_modules'))).isDirectory() &&
      (await smallFile(path.join(dir, '.ready'))).toString() ===
        (await stamp(dir, digest, dependencyEntries)),
    async (staging) => {
      await extractModules(archive, staging, digest);
      await writeFile(
        path.join(staging, '.ready'),
        await stamp(staging, digest, dependencyEntries)
      );
    }
  );
  const modules = await realpath(path.join(deps, 'node_modules'));
  await ensureDirectory(
    root,
    async (dir) =>
      (await smallFile(path.join(dir, '.ready'))).toString() ===
        (await stamp(dir, version, templateEntries)) &&
      (await realpath(path.join(dir, 'node_modules'))) === modules,
    async (staging) => {
      await cp(template, staging, {
        recursive: true,
        filter: (file) =>
          !['node_modules', 'node_modules.tar', 'node_modules.tar.sha256'].includes(
            path.relative(template, file)
          ),
      });
      await symlink(modules, path.join(staging, 'node_modules'), 'junction');
      await writeFile(path.join(staging, '.ready'), await stamp(staging, version, templateEntries));
    }
  );
  return { root, version };
}
