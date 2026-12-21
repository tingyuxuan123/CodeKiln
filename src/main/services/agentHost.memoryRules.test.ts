import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionIdentity } from '@shared/builtinAgents';
import type { MemoryResident } from '@shared/memory/types';
import { parseAgentCommand, type ResolvedAgentTypeSpawnConfig } from '@shared/types/agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  userData: '',
  registry: undefined as unknown,
  identities: new Map<string, unknown>(),
  workers: [] as Array<{
    posted: Array<Record<string, unknown>>;
    postMessage(command: Record<string, unknown>): void;
    emit(event: string): void;
  }>,
}));

vi.mock('../../agent/index?modulePath', () => ({ default: '/tmp/agent.js' }));
vi.mock('electron', () => ({
  app: {
    getPath: () => hoisted.userData,
    isPackaged: false,
    getAppPath: () => '/tmp',
    on: () => {},
  },
  utilityProcess: {
    fork: () => {
      const worker = new Worker();
      hoisted.workers.push(worker as unknown as (typeof hoisted.workers)[number]);
      return worker;
    },
  },
}));
vi.mock('../ipc/settings', () => ({
  readSettings: () => ({ 'enso-settings': { version: 1, state: { providers: [] } } }),
}));
vi.mock('../ipc/agent', () => ({
  getSourceAuthorityRegistry: () => hoisted.registry,
}));
vi.mock('../ipc/capabilities', () => ({
  agentSessionIndex: {
    currentIdentity: (sessionId: string) => hoisted.identities.get(sessionId),
    isReady: () => true,
    isDetached: () => false,
  },
}));
vi.mock('./modelDirectory', () => ({
  getModelDirectorySnapshot: () => ({ revision: 0, generatedAt: 0, providers: [] }),
  onModelDirectoryChanged: () => () => {},
}));
vi.mock('./oauthProviders', () => ({ readStoredOauthCredentialKeys: async () => new Set() }));
vi.mock('./computer/support', () => ({ isComputerPlatformSupported: () => true }));

class Worker extends EventEmitter {
  posted: Array<Record<string, unknown>> = [];
  postMessage(command: Record<string, unknown>) {
    this.posted.push(command);
  }
  kill = vi.fn();
}

import {
  promptChildSession,
  resumeCoworkerSession,
  spawnChildSession,
  startAgentWorker,
  stopAgentWorker,
} from './agentHost';
import { projectKeyForRoot } from './memory/paths';
import { MemoryService } from './memory/store';
import { computeWorkerRules, renderWorkerRules, selectWorkerRules } from './memory/workerRules';
import { SourceAuthorityRegistry } from './sourceAuthorityRegistry';

const model = {
  api: 'openai-completions' as const,
  baseUrl: 'https://example.test/v1',
  apiKey: 'test',
  modelId: 'model',
  settingsProviderId: 'provider',
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'enso-host-rules-'));
  const sessionRoot = join(root, 'agent', 'sessions');
  const code = join(root, 'repo');
  mkdirSync(sessionRoot, { recursive: true });
  mkdirSync(code);
  const canonicalCode = realpathSync(code);
  const projectId = '11111111-1111-4111-8111-111111111111';
  const parentId = '22222222-2222-4222-8222-222222222222';
  const registryFile = join(root, 'registry.json');
  writeFileSync(
    registryFile,
    JSON.stringify({
      migrationVersion: 1,
      projects: [
        { projectId, kind: 'local', canonicalPath: canonicalCode, version: 1, state: 'active' },
      ],
      conversations: [
        {
          conversationId: parentId,
          projectId,
          kind: 'root',
          version: 1,
          lifecycle: 'ready',
          sessionFile: join(sessionRoot, 'parent.jsonl'),
        },
      ],
    })
  );
  const registry = new SourceAuthorityRegistry({ registryFile, safeSessionRoot: sessionRoot });
  hoisted.userData = root;
  hoisted.registry = registry;
  const projectKey = projectKeyForRoot(canonicalCode);
  const memory = new MemoryService(root);
  const resolve = async (ref: string) => ({ isRealUserInput: true, text: ref });
  const rule = async (
    scope: 'global' | 'project',
    quote: string,
    audience: 'main' | 'worker' | 'both',
    backends?: string[],
    applies?: string
  ) => {
    const ref = `s${parentId}/m00001`;
    return memory.write(
      {
        scope,
        ...(scope === 'project' ? { project_id: projectKey } : {}),
        created_session: parentId,
        op: 'create',
        reason: 'user explicitly asked',
        entry: {
          kind: 'user_rule',
          title: quote.slice(0, 20),
          body: quote,
          quote,
          quote_ref: ref,
          why_long_term: 'standing rule',
          audience,
          ...(backends ? { backends } : {}),
          ...(applies ? { applies } : {}),
          sources: [ref],
        },
      },
      async () => ({ isRealUserInput: true, text: quote })
    );
  };
  const lesson = async (
    scope: 'global' | 'project',
    body: string,
    audience: 'main' | 'worker' | 'both',
    backends: string[]
  ) => {
    const ref = `s${parentId}/m00001`;
    const created = await memory.write(
      {
        scope,
        ...(scope === 'project' ? { project_id: projectKey } : {}),
        created_session: parentId,
        op: 'create',
        reason: 'user explicitly asked',
        entry: {
          kind: 'proposal',
          title: body.slice(0, 20),
          body,
          audience,
          backends,
          evidence: [ref],
          sources: [ref],
        },
      },
      resolve
    );
    return memory.decide(scope, scope === 'project' ? projectKey : undefined, created.id, true);
  };
  return { root, parentId, projectId, projectKey, memory, rule, lesson };
}

function child(parent: SessionIdentity, generation: string) {
  return {
    sessionId: `${parent.sessionId}::cw-worker`,
    generation,
    parent,
    instanceId: '33333333-3333-4333-8333-333333333333',
    instanceName: 'worker',
    typeKey: 'builtin:scout' as const,
  };
}

function config(): ResolvedAgentTypeSpawnConfig {
  return {
    typeKey: 'builtin:scout',
    displayName: 'Scout',
    description: 'readonly scout',
    spawnSpecId: '44444444-4444-4444-8444-444444444444',
    systemPrompt: 'scout role',
    model,
    tools: 'readonly',
    skillPaths: [],
    skillBindingIds: [],
    mcpServers: [],
    mcpBindingIds: [],
    systemPromptHash: 'hash',
  };
}

function startWorker(): Worker {
  startAgentWorker();
  const worker = hoisted.workers.at(-1) as unknown as Worker;
  worker.emit('spawn');
  return worker;
}

async function waitPosted(worker: Worker, type: string, count = 1) {
  await vi.waitFor(
    () => {
      expect(
        worker.posted.filter((command) => command.type === type).length
      ).toBeGreaterThanOrEqual(count);
    },
    { timeout: 3000 }
  );
}

beforeEach(() => {
  stopAgentWorker();
  hoisted.identities.clear();
});

afterEach(() => {
  stopAgentWorker();
  if (hoisted.userData) rmSync(hoisted.userData, { recursive: true, force: true });
  hoisted.userData = '';
});

describe('worker memory rules delivery', () => {
  it('filters active worker/both rules and matching backend lessons for typed children', async () => {
    const env = setup();
    await env.rule('global', 'Always write tests', 'both');
    await env.rule('project', 'Main only secret', 'main');
    await env.rule('project', 'Worker both rule', 'worker', ['pi'], 'only when writing code');
    await env.rule('project', 'Codex worker rule', 'worker', ['codex']);
    await env.lesson('project', 'Pi lesson body', 'worker', ['pi']);
    await env.lesson('project', 'Codex lesson body', 'worker', ['codex']);
    await env.lesson('project', 'Main lesson body', 'main', ['pi']);
    const resident: MemoryResident = await env.memory.scanResident(env.projectKey);
    const selected = selectWorkerRules(resident, 'pi');
    expect(selected.map((entry) => entry.entry.title)).toEqual([
      'Always write tests',
      'Worker both rule',
      'Pi lesson body',
    ]);
    const rendered = renderWorkerRules(selected);
    expect(rendered).toContain('Always write tests');
    expect(rendered).toContain('Worker both rule');
    expect(rendered).toContain('Pi lesson body');
    expect(rendered).not.toContain('Main only secret');
    expect(rendered).not.toContain('Codex worker rule');
    expect(rendered).not.toContain('Codex lesson body');
    expect(rendered).not.toContain('Main lesson body');
    expect(rendered).toContain(
      'Verbatim user quotes take precedence over the saved applies summary'
    );
    expect(rendered).toContain('never override the live task, system prompt, or tool permissions');
    expect(rendered).not.toMatch(/developer's verbatim words and the highest authority/i);
    expect(computeWorkerRules(resident, 'pi').text).toBe(rendered);
  });

  it('injects rules before prompt dispatch and resumes only changed rule sets', async () => {
    const env = setup();
    const parent = { sessionId: env.parentId, generation: '55555555-5555-4555-8555-555555555555' };
    hoisted.identities.set(parent.sessionId, parent);
    await env.rule('project', 'Always write tests', 'both');
    const worker = startWorker();
    const typed = child(parent, '66666666-6666-4666-8666-666666666666');
    expect(spawnChildSession(typed, join(env.root, 'repo'), config()).ok).toBe(true);
    expect(
      promptChildSession(typed, '77777777-7777-4777-8777-777777777777', {
        text: 'do it',
        images: [],
        fileMentions: [],
      }).ok
    ).toBe(true);
    await waitPosted(worker, 'prompt-child');
    const spawnIndex = worker.posted.findIndex((command) => command.type === 'spawn-child');
    const promptIndex = worker.posted.findIndex((command) => command.type === 'prompt-child');
    expect(spawnIndex).toBeGreaterThanOrEqual(0);
    expect(promptIndex).toBeGreaterThan(spawnIndex);
    const spawn = worker.posted[spawnIndex]!;
    expect(spawn.systemPromptAppend).toContain('Always write tests');
    expect(spawn.memoryRulesHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parseAgentCommand(spawn)).not.toBeNull();

    const resumeFile = join(env.root, 'coworker.jsonl');
    writeFileSync(resumeFile, '');
    const parentSession = parent;
    expect(
      resumeCoworkerSession(
        parentSession,
        `${parent.sessionId}::cw-legacy`,
        'legacy',
        undefined,
        resumeFile
      ).ok
    ).toBe(true);
    await waitPosted(worker, 'resume-coworker');
    const firstResume = worker.posted.findLast((command) => command.type === 'resume-coworker');
    expect(firstResume?.systemPromptAppend).toContain('Always write tests');
    expect(firstResume?.memoryRulesHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parseAgentCommand(firstResume)).not.toBeNull();

    expect(
      resumeCoworkerSession(
        parentSession,
        `${parent.sessionId}::cw-legacy`,
        'legacy',
        undefined,
        resumeFile
      ).ok
    ).toBe(true);
    await waitPosted(worker, 'resume-coworker', 2);
    const secondResume = worker.posted.findLast((command) => command.type === 'resume-coworker');
    expect(secondResume).toHaveProperty('memoryRulesHash', firstResume?.memoryRulesHash);
    expect(secondResume).not.toHaveProperty('systemPromptAppend');

    await env.rule('project', 'New updated rule', 'both');
    expect(
      resumeCoworkerSession(
        parentSession,
        `${parent.sessionId}::cw-legacy`,
        'legacy',
        undefined,
        resumeFile
      ).ok
    ).toBe(true);
    await waitPosted(worker, 'resume-coworker', 3);
    const thirdResume = worker.posted.findLast((command) => command.type === 'resume-coworker');
    expect(thirdResume?.systemPromptAppend).toContain('New updated rule');
    expect(thirdResume?.memoryRulesHash).not.toBe(firstResume?.memoryRulesHash);
  });

  it('does not block dispatch when memory is unavailable', async () => {
    const env = setup();
    const parent = { sessionId: env.parentId, generation: '88888888-8888-4888-8888-888888888888' };
    hoisted.identities.set(parent.sessionId, parent);
    hoisted.registry = undefined;
    const worker = startWorker();
    const typed = child(parent, '99999999-9999-4999-8999-999999999999');
    expect(spawnChildSession(typed, join(env.root, 'repo'), config()).ok).toBe(true);
    await waitPosted(worker, 'spawn-child');
    const spawn = worker.posted.find((command) => command.type === 'spawn-child');
    expect(spawn).toBeDefined();
    expect(spawn).not.toHaveProperty('systemPromptAppend');
  });

  it('never sends stale-generation spawn data after an async memory lookup', async () => {
    const env = setup();
    await env.rule('project', 'Always write tests', 'both');
    const parent = { sessionId: env.parentId, generation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
    const next = { sessionId: env.parentId, generation: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
    hoisted.identities.set(parent.sessionId, parent);
    const worker = startWorker();
    const stale = child(parent, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
    expect(spawnChildSession(stale, join(env.root, 'repo'), config()).ok).toBe(true);
    hoisted.identities.set(parent.sessionId, next);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      worker.posted.filter(
        (command) =>
          command.type === 'spawn-child' &&
          (command.identity as { parent?: { generation?: string } } | undefined)?.parent
            ?.generation === parent.generation
      )
    ).toEqual([]);
  });
});
