import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MemoryRequest } from '@shared/memory/rpc';
import { parseMemoryRequest, parseMemoryResult } from '@shared/memory/rpc';
import { expect, it } from 'vitest';
import { createMemoryWriteTool, MemoryClient } from '../../../agent/tools/memoryWrite';
import { SourceAuthorityRegistry } from '../sourceAuthorityRegistry';

import * as api from './host';

it('Main binds the live generation, authoritative project and quote to a registered JSONL', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-host-'));
  try {
    const sessionRoot = join(root, 'agent', 'sessions');
    mkdirSync(sessionRoot, { recursive: true });
    const code = join(root, 'repo');
    mkdirSync(code);
    const sessionId = randomUUID(),
      projectId = randomUUID();
    const registryFile = join(root, 'registry.json');
    const sessionFile = join(sessionRoot, 'history.jsonl');
    writeFileSync(
      registryFile,
      JSON.stringify({
        migrationVersion: 1,
        projects: [{ projectId, kind: 'local', canonicalPath: code, version: 1, state: 'active' }],
        conversations: [
          {
            conversationId: sessionId,
            projectId,
            kind: 'root',
            version: 1,
            lifecycle: 'ready',
            sessionFile,
          },
        ],
      })
    );
    const registry = new SourceAuthorityRegistry({ registryFile, safeSessionRoot: sessionRoot });
    const identity = { sessionId, generation: randomUUID() };
    const requestId = randomUUID();
    const host = new api.MemoryHost(
      root,
      registry,
      (current) => current.sessionId === sessionId && current.generation === identity.generation
    );
    const header = {
      type: 'session',
      id: randomUUID(),
      version: 3,
      timestamp: new Date().toISOString(),
      cwd: code,
    };
    const row = {
      type: 'message',
      id: 'aa11',
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'Please always review', timestamp: 12 },
    };
    writeFileSync(sessionFile, `${JSON.stringify(header)}\n${JSON.stringify(row)}\n`);
    const ref = `s${sessionId}/m00001`;
    const write: MemoryRequest = {
      identity,
      requestId,
      type: 'memory-write',
      request: {
        scope: 'project',
        op: 'create',
        entry: {
          kind: 'user_rule',
          title: 'rule',
          body: 'review',
          quote: 'always review',
          quote_ref: ref,
          why_long_term: 'standing request',
          audience: 'both',
          sources: [ref],
        },
        reason: 'requested',
      },
    };
    expect(
      await host.handle({ ...write, identity: { ...identity, generation: randomUUID() } })
    ).toMatchObject({ result: { ok: false, code: 'ScopeDenied' } });
    expect(
      await host.handle({ ...write, request: { ...write.request, project_id: 'b'.repeat(64) } })
    ).toMatchObject({ result: { ok: false, code: 'ScopeDenied' } });
    expect(
      await host.handle({
        ...write,
        request: { ...write.request, entry: { ...write.request.entry!, quote: 'wrong quote' } },
      })
    ).toMatchObject({ result: { ok: false } });
    const written = await host.handle(write);
    expect(written, JSON.stringify(written.result)).toMatchObject({
      result: { ok: true, value: { id: 'u0001', state: 'created' } },
    });
    const resident = await host.handle({ type: 'memory-resident', identity, requestId });
    expect(resident.result).toMatchObject({
      ok: true,
      value: { rules: [{ entry: { created_session: sessionId, quote: 'always review' } }] },
    });
    expect(JSON.stringify(resident.result)).not.toContain('registry.json');
    const read = await host.handle({
      type: 'context-remote-query',
      identity,
      requestId,
      tool: 'resolve-source',
      args: { ref },
    });
    expect(read.result).toMatchObject({
      ok: true,
      value: { isRealUserInput: true, text: 'Please always review' },
    });
    const client = new MemoryClient((event) => {
      const request = parseMemoryRequest(structuredClone(event));
      if (!request) throw new Error('Invalid RPC event');
      void host
        .handle(request)
        .then((reply) => client.resolve(parseMemoryResult(structuredClone(reply))!));
    });
    const tool = createMemoryWriteTool(identity.sessionId, (request, signal) =>
      client.call(identity, { type: 'memory-write', request }, signal)
    );
    const saved = await tool.execute(
      'c',
      tool.prepareArguments!({
        scope: 'project',
        op: 'create',
        id: null,
        entry: { kind: 'note', title: 'project setup', body: 'reviewed', sources: ['m00001'] },
      } as never),
      undefined,
      undefined,
      undefined as never
    );
    const note = JSON.parse(saved.content[0].type === 'text' ? saved.content[0].text : 'null');
    expect(note).toMatchObject({ id: 'n0001', state: 'created' });
    expect(await host.memory.preciseRead(note.ref)).toMatchObject({
      content_hash: note.content_hash,
      entry: { sources: [ref] },
    });
    const current = await host.handle({
      type: 'context-remote-query',
      identity,
      requestId,
      tool: 'read_context',
      args: { scope: 'memory', target: { kind: 'object', ref: note.ref } },
    });
    expect(current.result).toMatchObject({
      ok: true,
      value: { snapshot_revision: note.content_hash },
    });
    let live = true;
    const expires = new api.MemoryHost(root, registry, () => live);
    const pending = expires.handle({
      ...write,
      request: {
        scope: 'project',
        op: 'create',
        entry: { kind: 'note', title: 'orphan', body: 'not allowed' },
      },
    });
    live = false;
    expect((await pending).result).toMatchObject({ ok: false, code: 'ScopeDenied' });
    expect(
      (await host.memory.list('project', host.project(projectId).projectKey)).map(
        (r) => r.entry.title
      )
    ).not.toContain('orphan');
    registry.removeProject({ projectId, version: 1, requestId: randomUUID() });
    expect(() => host.project(projectId)).toThrow();
  } finally {
    rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
});

it('binds dream sessions read-only to the source project, rejects memory-write, and routes publish-wiki', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-host-dream-'));
  try {
    const sessionRoot = join(root, 'agent', 'sessions');
    mkdirSync(sessionRoot, { recursive: true });
    const code = join(root, 'repo');
    mkdirSync(code);
    const projectId = randomUUID();
    const dreamSessionId = `dream-test-${randomUUID()}`;
    const registryFile = join(root, 'registry.json');
    writeFileSync(
      registryFile,
      JSON.stringify({
        migrationVersion: 1,
        projects: [{ projectId, kind: 'local', canonicalPath: code, version: 1, state: 'active' }],
        conversations: [],
      })
    );
    const registry = new SourceAuthorityRegistry({ registryFile, safeSessionRoot: sessionRoot });
    const host = new api.MemoryHost(root, registry, () => false);
    const { projectKey } = host.project(projectId);
    const dreamIdentity = { sessionId: dreamSessionId, generation: randomUUID() };
    const reqId = randomUUID();

    // Seed a note in the source project.
    const created = await host.memory.write(
      {
        scope: 'project',
        project_id: projectKey,
        op: 'create',
        entry: { kind: 'note', title: 'Dream seed', body: 'Important rationale' },
        created_session: randomUUID(),
      },
      async () => ({ isRealUserInput: false, text: '' })
    );

    let publishedArgs: unknown;
    const fakeDream = {
      getTargetForSession: (sid: string) =>
        sid === dreamSessionId
          ? { userData: root, projectId, projectKey, runId: 'run-1', runDir: root, sessionId: sid }
          : undefined,
      publishForSession: async (_sid: string, args: unknown) => {
        publishedArgs = args;
        return { state: 'published', version: 1, content_version: 'a'.repeat(64) };
      },
    };
    host.setDreamRunner(
      fakeDream as never,
      (id) => id.sessionId === dreamSessionId && id.generation === dreamIdentity.generation
    );

    // memory-write is denied for dream sessions.
    const writeRes = await host.handle({
      type: 'memory-write',
      identity: dreamIdentity,
      requestId: reqId,
      request: {
        scope: 'project',
        op: 'create',
        entry: { kind: 'note', title: 'Bad', body: 'Nope' },
      },
    });
    expect(writeRes.result).toMatchObject({ ok: false, code: 'ScopeDenied' });

    // Read-only source query works for the source project.
    const queryRes = await host.handle({
      type: 'context-remote-query',
      identity: dreamIdentity,
      requestId: reqId,
      tool: 'resolve-source',
      args: { ref: created.ref },
    });
    expect(queryRes.result, JSON.stringify(queryRes.result)).toMatchObject({
      ok: true,
      value: { text: expect.stringContaining('Important rationale') },
    });

    // publish-wiki routes through the dream runner.
    const pubRes = await host.handle({
      type: 'publish-wiki',
      identity: dreamIdentity,
      requestId: reqId,
      consumed: [created.id],
      manifest_revision: 0,
      summary: 'Published v1',
    });
    expect(pubRes.result).toMatchObject({
      ok: true,
      value: { state: 'published', version: 1 },
    });
    expect(publishedArgs).toEqual({
      consumed: [created.id],
      manifest_revision: 0,
      summary: 'Published v1',
    });
  } finally {
    rmSync(root, { force: true, recursive: true, maxRetries: 5 });
  }
});
