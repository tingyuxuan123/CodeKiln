import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface, type Interface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  type CatalogProject,
  type ConnectionConfig,
  catalogChoices,
  parseConnection,
  parseProjectSelection,
} from './config';
import { connectHost, createHostRequester, pairLocal } from './host';
import { createCodeKilnMcp } from './mcp';

const configPath = resolve(
  process.env.CODEKILN_MCP_CONFIG || join(homedir(), '.config', 'codekiln-mcp', 'connection.json')
);

async function load() {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(configPath);
  } catch {
    throw new Error('尚未读取到 CodeKiln 配对配置，请先在终端运行 pair。');
  }
  if (!info.isFile() || info.size > 16_384 || (process.platform !== 'win32' && info.mode & 0o077))
    throw new Error('CodeKiln 配对文件无效或权限过宽（须仅自己可读写）。');
  try {
    return parseConnection(JSON.parse(await readFile(configPath, 'utf8')));
  } catch {
    throw new Error('CodeKiln 配对配置无效，请检查或重新配对。');
  }
}

async function selectProjects(rl: Interface, projects: CatalogProject[]) {
  stdout.write(
    `\n选择可派发任务的项目（输入 all 允许全部本机项目，或输入编号如 1,2）：\n${projects
      .map((item, index) => `  ${index + 1}. ${item.label}`)
      .join('\n')}\n`
  );
  const answer = await rl.question('请输入 all 或编号：');
  return parseProjectSelection(answer, projects);
}

function printAntigravityConfig(): void {
  stdout.write(
    `${JSON.stringify(
      {
        mcpServers: {
          codekiln: {
            command: process.execPath,
            args: [fileURLToPath(import.meta.url)],
            timeoutSeconds: 600,
            tools: {
              codekiln_list_models: { eager: true },
              codekiln_run_tests: { eager: true, background: 'off' },
              codekiln_task_status: { eager: true },
              codekiln_cancel_task: { eager: true },
            },
            ...(process.env.CODEKILN_MCP_CONFIG
              ? { env: { CODEKILN_MCP_CONFIG: configPath } }
              : {}),
          },
        },
      },
      null,
      2
    )}\n`
  );
}

async function pair(): Promise<void> {
  try {
    await stat(configPath);
    throw new Error('已有配对配置。若要替换，请先在 CodeKiln 撤销旧设备并移开旧配置。');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
  }
  if (!stdin.isTTY) throw new Error('请在本机终端运行 pair，不要把邀请码交给 MCP 客户端。');
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const invite = await rl.question('粘贴 CodeKiln 直连配对码（不要分享给模型）：');
    const endpoint = await pairLocal(invite, (code) => {
      stdout.write(`核验码：${code}。请在 CodeKiln 核对并确认「CodeKiln MCP」。\n`);
    });
    const host = await connectHost(endpoint);
    const choices = await (async () => {
      try {
        return catalogChoices(await host.request('catalog.get', {}));
      } finally {
        host.close();
      }
    })();
    if (!choices.projects.length)
      throw new Error('CodeKiln 没有发布可用的本机项目。请配置后撤销本次设备并重新配对。');
    const projectIds = await selectProjects(rl, choices.projects);
    const connection: ConnectionConfig = {
      endpoint,
      target: { projectIds },
    };
    await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
    await writeFile(configPath, `${JSON.stringify(connection)}\n`, { mode: 0o600, flag: 'wx' });
    stdout.write(
      '请在 CodeKiln 把此设备改为「可操作」，并开启「允许子代理指定模型」。然后将以下条目合入 Antigravity 的 MCP 配置：\n'
    );
    printAntigravityConfig();
  } finally {
    rl.close();
  }
}

async function serve(): Promise<void> {
  const config = await load();
  const requester = createHostRequester(() => connectHost(config.endpoint));
  const server = createCodeKilnMcp(config.target, requester.request);
  server.onclose = () => requester.close();
  await server.connect(new StdioServerTransport());
}

const args = process.argv.slice(2);
try {
  if (args.length === 0) await serve();
  else if (args.length === 1 && args[0] === 'pair') await pair();
  else if (args.length === 1 && args[0] === 'config') {
    await load();
    printAntigravityConfig();
  } else throw new Error('用法：node bridge.mjs [pair|config]');
} catch (error) {
  process.stderr.write(`CodeKiln MCP: ${error instanceof Error ? error.message : '启动失败'}\n`);
  process.exitCode = 1;
}
