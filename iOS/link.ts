import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from 'expo-crypto';
import type { Device } from './device';

export type PairState = { stage: 'connecting' | 'confirm' | 'online'; name: string; pin?: string };
export type Command = {
  op: string; name?: string; pin?: string; revision?: number; offset?: number;
  id?: string; size?: number; sha256?: string;
};
export type Result = { header?: Record<string, unknown>; data?: Uint8Array };

const utf8 = new TextEncoder();
const decode = new TextDecoder();

export function invitation(code: string) {
  const match = /^WFM1\|(\d{1,3}(?:\.\d{1,3}){3})\|(\d{1,5})\|([a-fA-F0-9]{32})\|([a-fA-F0-9]{64})$/.exec(code);
  if (!match) return null;
  const [, host, port, route, key] = match;
  const octets = host.split('.').map(Number);
  const [a, b] = octets;
  if (octets.join('.') !== host || octets.some(n => n > 255) || +port < 1 || +port > 65535 ||
    !(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) return null;
  return { url: 'ws://' + host + ':' + port + '/v1/' + route, key };
}

export class Link {
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private sequence = 0;
  private state: PairState = { stage: 'connecting', name: '' };

  constructor(
    private device: Device,
    private changed: (state: PairState) => void,
    private ended: (reason: string) => void,
  ) {}

  async connect(pair: NonNullable<ReturnType<typeof invitation>>) {
    this.changed(this.state);
    this.watch(12000);
    try {
      const key = await AESEncryptionKey.import(pair.key, 'hex');
      if (this.stopped) return;
      const socket = this.socket = new WebSocket(pair.url);
      socket.binaryType = 'arraybuffer';
      let handling = false;
      socket.onmessage = async ({ data }) => {
        if (this.stopped) return;
        if (handling || !(data instanceof ArrayBuffer) || data.byteLength > 327712) {
          this.close('收到异常数据，连接已关闭。');
          return;
        }
        handling = true;
        this.watch(30000);
        try {
          const sealed = AESSealedData.fromCombined(new Uint8Array(data));
          const bytes = await aesDecryptAsync(sealed, key, {
            additionalData: utf8.encode('wf1:pc:' + this.sequence),
          });
          if (this.stopped) return;
          const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
          if (length < 2 || length > 65536 || length + 4 > bytes.byteLength) throw new Error();
          const command: Command = JSON.parse(decode.decode(bytes.subarray(4, length + 4)));
          const result = await this.handle(command, bytes.slice(length + 4));
          if (this.stopped) return;
          const header = utf8.encode(JSON.stringify({ ok: true, ...this.device.status(), ...result.header }));
          const reply = new Uint8Array(4 + header.length + (result.data?.length ?? 0));
          new DataView(reply.buffer).setUint32(0, header.length);
          reply.set(header, 4);
          if (result.data) reply.set(result.data, 4 + header.length);
          const encrypted = await aesEncryptAsync(reply, key, {
            additionalData: utf8.encode('wf1:ios:' + this.sequence),
          });
          const combined = await encrypted.combined('bytes');
          if (this.stopped) return;
          this.sequence++;
          socket.send(combined);
          if (command.op === 'reject') this.close('电脑拒绝了本次连接。');
          else this.watch(this.state.stage === 'confirm' ? 125000 : 12000);
        } catch {
          this.close('配对或消息验证失败，请在电脑上重新生成配对码。');
        } finally {
          handling = false;
        }
      };
      socket.onerror = () => this.close('无法连接电脑。请检查本地网络权限、配对码和专用网络防火墙。');
      socket.onclose = () => this.close('电脑已断开连接，请重新配对。');
    } catch {
      this.close('连接失败，请检查 Expo Go 版本和本地网络设置。');
    }
  }

  private async handle(c: Command, body: Uint8Array): Promise<Result> {
    if (this.state.stage === 'connecting') {
      if (c.op !== 'hello' || typeof c.name !== 'string' || c.name.length > 64 ||
          typeof c.pin !== 'string' || !/^\d{6}$/.test(c.pin)) throw new Error();
      this.state = { stage: 'confirm', name: c.name, pin: c.pin };
      this.changed(this.state);
      return {};
    }
    if (this.state.stage === 'confirm') {
      if (c.op === 'reject') return {};
      if (c.op !== 'approve') throw new Error();
      this.state = { stage: 'online', name: this.state.name };
      this.changed(this.state);
      return {};
    }
    return this.device.respond(c, body);
  }

  private watch(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.close('连接超时，请检查 Wi-Fi 并重新配对。'), ms);
  }

  close(reason = '已断开连接，照片和收件权限已关闭。') {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.device.reset();
    this.socket?.close();
    this.socket = undefined;
    this.ended(reason);
  }
}
