// Run with the packaged executable and ELECTRON_RUN_AS_NODE=1. Copy the
// engine to a writable directory like Main does; never write into the signed app.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

function assertDesignDistribution(resources) {
  const root = path.join(resources, 'design');
  const modules = path.join(root, 'engine/node_modules');
  const archived = existsSync(`${modules}.tar`);
  if (archived)
    assert(!lstatSync(modules, { throwIfNoEntry: false }), 'Mixed design engine layouts');
  for (const file of [
    'LICENSE',
    'NOTICE',
    'UPSTREAM.md',
    'engine/package.json',
    'engine/vite.config.mjs',
    'engine/src/main.tsx',
    ...(archived
      ? ['engine/node_modules.tar', 'engine/node_modules.tar.sha256']
      : ['engine/node_modules/vite/bin/vite.js']),
    'skills/vetta-ui-design/SKILL.md',
    'agents/designer.md',
    'history-runner/runner.mjs',
    'history-runner/source/runner-entry.ts',
    'history-runner/source/archive.ts',
    'history-runner/source/isomorphic-git-join.js',
    'history-runner/source/build-tools.package.json',
    'history-runner/source/build-tools.package-lock.json',
    'history-runner/source/vite.runner.config.ts',
    'history-runner/LICENSES/fflate-MIT.txt',
    'history-runner/LICENSES/isomorphic-git-MIT.txt',
    'history-runner/LICENSES/LGPL-3.0.txt',
    'history-runner/LICENSES/GPL-3.0.txt',
  ]) {
    const stat = statSync(path.join(root, file));
    assert(stat.isFile() && stat.size > 0, `Empty distribution file: ${file}`);
  }
  return root;
}

async function smoke(resources) {
  const root = assertDesignDistribution(resources);
  // Windows TEMP may use an 8.3 alias (RUNNER~1). Vite resolves its HTML entry to
  // the long path; keep root, VETD_SRC and outDir in that same canonical tree.
  const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'enso-packaged-design-')));
  try {
    const template = path.join(root, 'engine');
    let engine = path.join(tmp, 'engine');
    if (existsSync(path.join(template, 'node_modules.tar'))) {
      // Do not silently use checkout dependencies when validating a packaged app.
      const app = path.join(resources, 'app.asar');
      let moduleUrl = '../src/main/services/design/engineArchive.mjs';
      if (existsSync(app)) {
        const main = path.join(app, 'out/main');
        const chunks = readdirSync(main).filter((name) => /^engineArchive-[\w-]+\.js$/.test(name));
        assert.equal(chunks.length, 1, 'Expected one packaged engine archive module');
        moduleUrl = pathToFileURL(path.join(main, chunks[0])).href;
        assert(
          statSync(path.join(app, 'node_modules/tar/package.json')).isFile(),
          'Missing bundled tar'
        );
      }
      const { materializeArchivedEngine } = await import(moduleUrl);
      const start = performance.now();
      const cold = await materializeArchivedEngine(template, tmp, 'smoke');
      const warm = performance.now();
      assert.deepEqual(await materializeArchivedEngine(template, tmp, 'smoke'), cold);
      const elapsed = `cold ${Math.round(warm - start)} ms, warm ${Math.round(performance.now() - warm)} ms`;
      console.log(`ok   design: archived dependencies ${elapsed}`);
      if (process.env.GITHUB_STEP_SUMMARY) {
        require('node:fs').appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          `- Design dependency preparation: ${elapsed}\n`
        );
      }
      engine = cold.root;
    } else {
      cpSync(template, engine, { recursive: true, verbatimSymlinks: true });
    }
    const design = path.join(tmp, 'example.vetd');
    const output = path.join(tmp, 'output');
    mkdirSync(path.join(design, 'frames'), { recursive: true });
    writeFileSync(path.join(design, 'theme.css'), '@theme { --color-smoke: #134e4a; }');
    writeFileSync(
      path.join(design, 'frames/index.tsx'),
      'import { Search } from "lucide-react"; export default function Page() { return <h1 className="p-8"><Search />EnsoPackagedDesignSmoke</h1>; }'
    );
    const run = (args, cwd) =>
      execFileSync(process.execPath, args, {
        cwd,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', VETD_SRC: design },
        encoding: 'utf8',
        timeout: 60_000,
      });
    run(['node_modules/vite/bin/vite.js', 'build', '--outDir', output], engine);
    const assets = path.join(output, 'assets');
    assert(
      readdirSync(assets).some(
        (file) =>
          file.endsWith('.js') &&
          readFileSync(path.join(assets, file), 'utf8').includes('EnsoPackagedDesignSmoke')
      ),
      'Packaged Vite did not compile the external design frame'
    );
    console.log('ok   design: Vite compiled the fixture with packaged dependencies');

    const history = (cmd, options = {}) => {
      const result = JSON.parse(
        run(
          [
            path.join(root, 'history-runner/runner.mjs'),
            JSON.stringify({ cmd, dir: design, ...options }),
          ],
          tmp
        )
      );
      assert.equal(result.ok, true, JSON.stringify(result));
      return result;
    };
    history('init');
    assert.equal(history('commit', { title: 'Package smoke' }).committed, true);
    console.log('ok   design: history commit and required source/license files');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { assertDesignDistribution };
if (require.main === module) {
  assert(process.argv[2], 'Pass the packaged app Resources directory');
  smoke(path.resolve(process.argv[2])).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
