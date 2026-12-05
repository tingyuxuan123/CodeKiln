import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RemoteStore } from './store';

const dirs: string[] = [];
const secure = {
  available: () => true,
  encrypt: (value: string) => Buffer.from(Buffer.from(value).map((b) => b ^ 0xa7)),
  decrypt: (value: Buffer) =>
    Buffer.from(value)
      .map((b) => b ^ 0xa7)
      .toString(),
};
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'remote-store-'));
  dirs.push(dir);
  return path.join(dir, 'remote.json');
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('远程身份与设备持久化', () => {
  it('重启保留身份，磁盘不包含私钥或中继 access key 明文', () => {
    const file = fixture();
    const store = new RemoteStore({ file, secure, name: '测试电脑' });
    const key = `krk_${Buffer.alloc(32, 4).toString('base64url')}`;
    store.setRelay(`https://relay.example.com#key=${key}`);
    const reloaded = new RemoteStore({ file, secure, name: '另一个名字' });
    expect(reloaded.identity).toEqual(store.identity);
    expect(reloaded.noiseKey).toEqual(store.noiseKey);
    expect(reloaded.name).toBe('测试电脑');
    expect(reloaded.relay?.accessKey).toBe(key);
    const disk = readFileSync(file, 'utf8');
    expect(disk).not.toContain(key);
    expect(disk).not.toContain(Buffer.from(store.noiseKey.privateKey).toString('base64url'));
  });

  it('设备以 Noise 公钥去重，权限变更及解绑持久化', () => {
    const file = fixture();
    const store = new RemoteStore({ file, secure, name: 'Host' });
    const publicKey = Buffer.alloc(32, 9);
    const first = store.pair(publicKey, '手机', 'Pixel');
    expect(first.scope).toBe('read');
    expect(store.pair(publicKey, '重试', 'Pixel').id).toBe(first.id);
    expect(store.devices).toHaveLength(1);
    store.updateDevice(first.id, { scope: 'operate', name: '工作手机' });
    expect(new RemoteStore({ file, secure }).devices[0]).toMatchObject({
      scope: 'operate',
      name: '工作手机',
      model: 'Pixel',
      id: first.id,
    });
    store.removeDevice(first.id);
    expect(new RemoteStore({ file, secure }).devices).toHaveLength(0);
  });

  it('损坏或不可解密记录失败关闭，不覆盖原身份', () => {
    const file = fixture();
    const broken = '{"version":1,"encrypted":"invalid"}';
    writeFileSync(file, broken);
    expect(() => new RemoteStore({ file, secure })).toThrow();
    expect(readFileSync(file, 'utf8')).toBe(broken);
  });

  it('安全存储不可用时不把新身份或已有凭据写成明文', () => {
    const file = fixture();
    expect(
      () => new RemoteStore({ file, secure: { ...secure, available: () => false } })
    ).toThrow();
  });

  it('无效直连端口和设备权限在修改前被拒绝', () => {
    const store = new RemoteStore({ file: fixture(), secure });
    expect(() => store.setDirect(true, -1)).toThrow();
    expect(() => store.setDirect(true, 65536)).toThrow();
    expect(store.direct.port).toBe(8799);
    expect(() => store.updateDevice('missing', { name: 'x' })).toThrow();
  });
});
