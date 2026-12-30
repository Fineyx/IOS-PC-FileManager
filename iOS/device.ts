import { randomUUID } from 'expo-crypto';
import { Directory, File, FileHandle, FileMode, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import {
  Asset, AssetField, AssetMetadata, AssetUriVersion, getPermissionsAsync, MediaType, Query,
} from 'expo-media-library';
import type { Command, Result } from './link';

const CHUNK = 256 * 1024;
const LIMIT = 2 * 1024 ** 3;
const PAGE = 16;
const inbox = new Directory(Paths.document, 'Inbox');
type Transfer = {
  kind: 'get' | 'put'; file: File; handle: FileHandle; name: string; size: number; offset: number;
};
export type Scope = AssetMetadata[] | 'library' | null;
class Notice extends Error {}

export function photos(offset: number, limit: number) {
  return new Query().eq(AssetField.MEDIA_TYPE, MediaType.IMAGE)
    .orderBy({ key: AssetField.CREATION_TIME, ascending: false })
    .offset(offset).limit(limit).exeForMetadata();
}

export function receivedFiles() {
  if (!inbox.exists) return [];
  return inbox.list().filter((item): item is File => item instanceof File)
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0));
}

function validate(name?: string): asserts name is string {
  if (!name || name.length > 180 || name !== name.trim() || name.startsWith('.') || name.endsWith('.') ||
      /[\\/:*?"<>|%#\u0000-\u001f\u007f]/.test(name)) throw new Notice('文件名无效，请重命名后发送。');
}

function commit(temp: File, name: string) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 0; n < 10000; n++) {
    const target = new File(inbox, n ? stem + ' (' + n + ')' + ext : name);
    if (!target.exists) {
      temp.moveSync(target, { overwrite: false });
      return target.name;
    }
  }
  throw new Notice('同名文件过多，请重命名后再试。');
}

async function photoFile(meta: AssetMetadata) {
  const asset = new Asset(meta.id);
  if (await asset.getIsInCloud()) throw new Notice('请先在 iPhone 下载 iCloud 原件。');
  const uri = await asset.getUri({ version: AssetUriVersion.ORIGINAL });
  if (!uri.startsWith('file://')) throw new Notice('原件暂不可用。');
  const file = new File(uri);
  if (!file.exists) throw new Notice('没有原件读取权限，请重新授权。');
  return file;
}

async function thumbnail(file: File) {
  const context = ImageManipulator.manipulate(file.uri, { maxWidth: 360, maxHeight: 360 });
  try {
    const image = await context.renderAsync();
    try {
      const preview = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.75 });
      const jpeg = new File(preview.uri);
      try {
        if (jpeg.size > CHUNK) throw new Notice('缩略图过大。');
        return await jpeg.bytes();
      } finally { jpeg.delete(); }
    } finally { image.release(); }
  } finally { context.release(); }
}

export class Device {
  private scope: Scope = null;
  private revision = 0;
  private receive = false;
  private visible = new Map<string, AssetMetadata>();
  private current?: Transfer;
  private closed = false;
  activity = '';

  constructor(private changed: () => void) {}

  status() {
    return { shared: !!this.scope, revision: this.revision, receive: this.receive };
  }

  get selection() { return this.scope; }

  setPhotos(value: Scope) {
    if (this.closed) return;
    this.scope = value;
    this.revision++;
    this.visible.clear();
    if (this.current?.kind === 'get') this.abort();
    this.changed();
  }

  setReceive(value: boolean) {
    if (this.closed) return;
    this.receive = value;
    if (!value && this.current?.kind === 'put') this.abort();
    this.changed();
  }

  reset() {
    this.closed = true;
    this.scope = null;
    this.revision++;
    this.receive = false;
    this.visible.clear();
    this.abort();
  }

  private abort() {
    const item = this.current;
    this.current = undefined;
    if (!item) return;
    try { item.handle.close(); } catch { /* Already closed during final verification. */ }
    if (item.kind === 'put') {
      try { if (item.file.exists) item.file.delete(); } catch { /* Cache is also purged by iOS. */ }
    }
    this.activity = '';
    if (!this.closed) this.changed();
  }

  private check(job: Transfer) {
    if (this.closed || this.current !== job) throw new Notice('操作已取消。');
  }

  private progress(job: Transfer) {
    this.activity = (job.kind === 'put' ? '接收 ' : '导出 ') + job.name + ' · ' +
      Math.floor(100 * job.offset / Math.max(1, job.size)) + '%';
    this.changed();
  }

  async respond(c: Command, body: Uint8Array): Promise<Result> {
    try {
      if (this.closed) throw new Notice('连接已关闭。');
      if (c.op === 'status') return {};
      if (c.op === 'abort') { this.abort(); return {}; }
      if (['list', 'thumb', 'get'].includes(c.op)) return await this.photo(c);
      if (c.op === 'put') {
        if (!this.receive || this.current) throw new Notice('请在手机上允许接收文件。');
        validate(c.name);
        if (typeof c.size !== 'number' || !Number.isSafeInteger(c.size) || c.size < 0 || c.size > LIMIT)
          throw new Notice('单个文件最多 2 GiB。');
        if (Paths.availableDiskSpace < c.size + 1024 * 1024) throw new Notice('手机存储空间不足。');
        inbox.create({ idempotent: true, intermediates: true });
        const file = new File(Paths.cache, 'wireless-' + randomUUID() + '.part');
        file.create();
        try {
          this.current = { kind: 'put', file, name: c.name, size: c.size, offset: 0,
            handle: file.open(FileMode.WriteOnly) };
        } catch (e) { file.delete(); throw e; }
        this.progress(this.current);
        return {};
      }

      const job = this.current;
      if (!job) throw new Notice('权限已关闭或任务已取消。');
      if (c.op === 'commit' || c.op === 'finish') {
        if ((c.op === 'commit') !== (job.kind === 'put') || job.offset !== job.size)
          throw new Notice('文件不完整，未保存。');
        job.handle.close();
        if (job.file.size !== job.size) throw new Notice('文件大小发生变化。');
        const sha256 = await job.file.digest('SHA-256');
        this.check(job);
        if (job.kind === 'put') {
          if (!this.receive || sha256 !== c.sha256?.toLowerCase()) throw new Notice('文件校验失败，未保存。');
          job.name = commit(job.file, job.name);
        }
        this.current = undefined;
        this.activity = '';
        this.changed();
        return { header: { sha256, name: job.name } };
      }
      if (c.offset !== job.offset || job.offset >= job.size) throw new Notice('传输位置不正确。');
      const length = Math.min(CHUNK, job.size - job.offset);
      let data: Uint8Array | undefined;
      if (c.op === 'write' && job.kind === 'put' && this.receive && body.length === length) {
        await job.handle.writeBytes(body);
      } else if (c.op === 'read' && job.kind === 'get' && this.scope) {
        data = await job.handle.readBytes(length);
        if (data.length !== length) throw new Notice('读取的照片不完整。');
      } else throw new Notice('请求与当前任务不符。');
      this.check(job);
      job.offset += length;
      this.progress(job);
      return { data };
    } catch (e) {
      if (c.op !== 'thumb' && c.op !== 'list') this.abort();
      return { header: { ok: false, error: e instanceof Notice ? e.message : '手机读写失败，请检查权限和存储空间。' } };
    }
  }

  private async photo(c: Command): Promise<Result> {
    const revision = this.revision;
    const allowed = () => {
      if (revision !== this.revision || !this.scope || this.closed) throw new Notice('照片授权已更新，请刷新。');
    };
    allowed();
    if (!(await getPermissionsAsync()).granted) {
      this.setPhotos(null);
      throw new Notice('手机没有照片访问权限。');
    }
    allowed();
    if (c.op === 'list') {
      if (c.revision !== revision || typeof c.offset !== 'number' || !Number.isSafeInteger(c.offset) ||
          c.offset < 0 || c.offset > 10000000) throw new Notice('无效的页码或授权已改变。');
      const page = this.scope === 'library' ? await photos(c.offset, PAGE + 1) :
        this.scope!.slice(c.offset, c.offset + PAGE + 1);
      allowed();
      this.visible.clear();
      const items = page.slice(0, PAGE).map((meta, i) => {
        const id = randomUUID();
        this.visible.set(id, meta);
        return { id, name: meta.filename || 'photo-' + (c.offset! + i + 1) + '.jpg' };
      });
      return { header: { items, more: page.length > PAGE } };
    }
    const meta = c.id && this.visible.get(c.id);
    if (!meta) throw new Notice('照片已不在可访问范围内。');
    const file = await photoFile(meta);
    allowed();
    if (c.op === 'thumb') {
      const data = await thumbnail(file);
      allowed();
      return { data };
    }
    if (this.current) throw new Notice('请等待当前传输结束。');
    const size = file.size;
    if (size < 1 || size > LIMIT) throw new Notice('照片大小超出范围。');
    this.current = { kind: 'get', name: meta.filename || '照片', file, size, offset: 0,
      handle: file.open(FileMode.ReadOnly) };
    this.progress(this.current);
    return { header: { size } };
  }
}
