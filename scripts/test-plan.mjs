// Vitest 的 related 只认识模块依赖，脚本、读文件和 IPC 要显式补齐。
const vitestFile = /^(?:src\/.*\.test\.tsx?|packages\/.*\.test\.ts)$/;
const nodeFile = /^(?:scripts|(?:test|examples)\/plugins)\/.*\.test\.mjs$/;
const designTests = 'src/renderer/features/design/vetta/test/';
const docs = /^(?:(?:docs|llmdoc|release-notes|\.agents)\/.*\.mdx?|[^/]+\.md)$/i;
const packaging =
  /^(?:build\/|electron-builder[.-]|scripts\/(?:after-pack|release|personal-release|personal-signing|verify-windows|prepare-design-engine)\.mjs|\.github\/workflows\/build[^/]*\.yml)/;

/** L1 同名优先；L2 叠加 Vitest 反向依赖。无法安全选测时返回触发全量的路径。 */
export function planTests({ files, paths }, check = false) {
  const node = new Set();
  const direct = new Set();
  const sources = new Set();
  const external = new Set();
  const tests = [...paths].filter((file) => vitestFile.test(file));
  let matched;
  const include = (file) => {
    if (!paths.has(file)) return;
    matched = true;
    if (file.endsWith('.test.mjs')) node.add(file);
    else direct.add(file);
  };
  let full;
  let related = false;
  for (const file of files) {
    if (docs.test(file)) continue;
    if (file.startsWith('android/')) {
      external.add('cd android && ./gradlew check');
      continue;
    }
    if (file.startsWith('packages/relay-go/')) {
      external.add('cd packages/relay-go && go test ./...');
      continue;
    }
    matched = false;
    if (
      !paths.has(file) ||
      /^scripts\/(?:run-tests|test-coordinator|test-plan|test-snapshot)\.mjs$/.test(file) ||
      /^(?:src\/shared\/types\/(?:ipc|agent|index)\.ts|src\/preload\/index\.ts)$/.test(file)
    ) {
      full ??= file;
    } else if (vitestFile.test(file) || nodeFile.test(file)) {
      include(file);
    } else if (packaging.test(file)) {
      include('scripts/release.test.mjs');
      include('scripts/prepare-design-engine.test.mjs');
      include('src/main/services/design/engine.test.ts');
      include('src/shared/design/paths.test.ts');
      for (const test of tests) if (test.startsWith('src/tooling/')) include(test);
    } else if (/^(?:test|examples)\/plugins\/(?:kdocs-tasks|llmdoc|memory)\//.test(file)) {
      const name = file.split('/')[2];
      const prefix =
        name === 'kdocs-tasks' ? 'test/plugins/kdocs-tasks/' : `examples/plugins/${name}/test/`;
      for (const test of paths)
        if (test.startsWith(prefix) && test.endsWith('.test.mjs')) include(test);
    } else if (
      file.startsWith('scripts/') &&
      paths.has(file.replace(/\.(?:ts|mjs)$/, '.test.mjs')) &&
      /\.(?:ts|mjs)$/.test(file)
    ) {
      include(file.replace(/\.(?:ts|mjs)$/, '.test.mjs'));
    } else if (file.startsWith('src/renderer/') && /\.(css|html)$/.test(file)) {
      include('scripts/lint/color-literals.test.mjs');
      include('src/tooling/dialogLayout.test.ts');
    } else if (
      /^(?:src|packages|resources\/design\/engine\/src)\/.*\.[cm]?[jt]sx?$/.test(file) &&
      !/(?:\.d\.ts|\.config\.ts)$/.test(file)
    ) {
      const prefix = file
        .replace(
          /^(?:resources\/design\/engine|src\/renderer\/features\/design\/vetta)\/src\/(?:.*\/)?/,
          designTests
        )
        .replace(/\.[^.]+$/, '.');
      const matches = tests.filter((test) => test.startsWith(prefix));
      for (const test of matches) include(test);
      if (file.startsWith('src/main/ipc/')) include('src/preload/index.test.ts');
      if (file.startsWith('packages/remote/')) {
        for (const test of tests) if (test.startsWith('packages/remote/')) include(test);
      }
      sources.add(file);
      matched = true;
      if (check || !matches.length) related = true;
    }
    if (!matched) full ??= file;
  }
  const vitest = [...direct, ...(related ? sources : [])];
  return {
    full,
    related,
    node: [...node],
    vitest,
    external: [...external],
    light: !full && !node.size && !vitest.length,
  };
}
