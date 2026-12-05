import type { Channel, Priority } from './channel';

export class Standby {
  private current: Channel;
  private backup?: Channel;
  private closed = false;
  private off: (() => void)[] = [];
  constructor(private options: { active: Channel; standby?: Channel; onPromote?: () => void }) {
    this.current = options.active;
    this.backup = options.standby;
    this.off.push(
      this.current.onClose(() => {
        if (!this.closed) this.promote();
      })
    );
    if (this.backup) {
      const backup = this.backup;
      this.off.push(
        backup.onJson((value) => {
          if (
            value &&
            typeof value === 'object' &&
            'type' in value &&
            value.type === 'standby.promote' &&
            !this.closed &&
            this.backup === backup
          )
            this.activateBackup(false);
        })
      );
    }
  }
  get active(): Channel {
    return this.current;
  }
  sendJson(value: unknown, priority?: Priority): void {
    if (this.closed) throw new Error('Closed standby');
    this.current.sendJson(value, priority);
  }
  sendBytes(streamId: number, data: Uint8Array, final?: boolean): void {
    if (this.closed) throw new Error('Closed standby');
    this.current.sendBytes(streamId, data, final);
  }
  promote(): void {
    this.activateBackup(true);
  }
  private activateBackup(notify: boolean): void {
    if (this.closed || !this.backup) return;
    const backup = this.backup;
    if (notify) backup.sendJson({ type: 'standby.promote' }, 'high');
    this.backup = undefined;
    const previous = this.current;
    this.current = backup;
    previous.close();
    this.options.onPromote?.();
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const off of this.off) off();
    this.current.close();
    this.backup?.close();
  }
}
