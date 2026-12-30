// Run the shipped phone state machine over a real loopback WebSocket.
// Only the native iOS APIs are substituted. No network beyond loopback or real photos.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const ts = require('../iOS/node_modules/typescript');

const data = new Map();
const bytes = Buffer.alloc(524305);
for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
data.set('file://test', bytes);
class File {
  constructor(path, name) { this.uri = name ? path + '/' + name : path; this.name = name; }
  get exists() { return data.has(this.uri); }
  get size() { return data.get(this.uri).length; }
  create() { assert(!this.exists); data.set(this.uri, Buffer.alloc(0)); }
  delete() { data.delete(this.uri); }
  bytes() { return data.get(this.uri); }
  open() {
    let pos = 0;
    return {
      close() {},
      readBytes: n => this.bytes().subarray(pos, pos += n),
      writeBytes: b => data.set(this.uri, Buffer.concat([this.bytes(), b])),
    };
  }
  digest() { return crypto.createHash('sha256').update(this.bytes()).digest('hex'); }
  moveSync(target, options) {
    assert.equal(options.overwrite, false);
    assert(!target.exists);
    data.set(target.uri, this.bytes());
    this.delete();
    this.uri = target.uri;
  }
}
const modules = {
  'expo-crypto': {
    randomUUID: crypto.randomUUID,
    AESEncryptionKey: { import: s => Buffer.from(s, 'hex') },
    AESSealedData: { fromCombined: b => b },
    aesDecryptAsync(b, key, {additionalData}) {
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      cipher.setAAD(additionalData);
      cipher.setAuthTag(b.subarray(-16));
      return Buffer.concat([cipher.update(b.subarray(12, -16)), cipher.final()]);
    },
    aesEncryptAsync(b, key, {additionalData}) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(additionalData);
      return { combined: () => Buffer.concat([iv, cipher.update(b), cipher.final(), cipher.getAuthTag()]) };
    },
  },
  'expo-file-system': {
    File, Directory: class { create() {} toString() { return 'inbox'; } },
    FileMode: {}, Paths: { cache: 'cache', availableDiskSpace: 1e9 },
  },
  'expo-media-library': {
    getPermissionsAsync: () => ({ granted: true }), AssetUriVersion: { ORIGINAL: 'original' },
    Asset: class {
      constructor(id) { this.id = id; }
      getIsInCloud() { return this.id === 'cloud'; }
      getUri(options) { assert.equal(options.version, 'original'); return 'file://test'; }
    },
  },
  'expo-image-manipulator': {
    SaveFormat: {},
    ImageManipulator: { manipulate() {
      data.set('preview', Buffer.from([255, 216, 255, 217]));
      return { renderAsync() { return this; }, saveAsync() { return { uri: 'preview' }; }, release() {} };
    } },
  },
};
function phoneModule(file) {
  const code = fs.readFileSync(__dirname + '/../iOS/' + file + '.ts', 'utf8');
  const js = ts.transpileModule(code, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const exports = {};
  new Function('exports', 'require', js)(exports, name => modules[name]);
  return exports;
}

const { Device } = phoneModule('device');
const { Link, invitation } = phoneModule('link');
const sample = ['a', 'b', 'cloud'].map(id => ({id, filename: '风景.HEIC'}));
let device, link, fault;

require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  if (line.startsWith('WFM1|')) {
    assert.equal(invitation(line), null);
    const parsed = invitation(line.replace('127.0.0.1', '192.168.1.8'));
    assert(parsed && !invitation(line.replace('127.0.0.1', '8.8.8.8')));
    parsed.url = parsed.url.replace('192.168.1.8', '127.0.0.1');
    device = new Device(() => {});
    const respond = device.respond.bind(device);
    device.respond = async (request, body) => {
      if (fault === 'revoke-on-read' && request.op === 'read' && request.offset > 0) {
        device.setPhotos(null);
        fault = null;
      }
      const answer = await respond(request, body);
      if (fault === 'bad-hash' && request.op === 'finish') {
        answer.header.sha256 = 'wrong';
        fault = null;
      }
      return answer;
    };
    link = new Link(device, () => {}, () => {});
    link.connect(parsed);
    return;
  }
  if (line === 'next') link.close();
  else if (line === 'grant') { device.setPhotos(sample); device.setReceive(true); }
  else if (line === 'revoke') device.setPhotos(null);
  else if (line === 'verify-inbox') {
    assert.deepEqual([...data.keys()].sort(), ['file://test', 'inbox/资料 (1).pdf', 'inbox/资料.pdf']);
    assert.deepEqual(data.get('inbox/资料.pdf'), bytes);
    assert.equal(data.get('inbox/资料 (1).pdf').length, 0);
  } else fault = line;
  console.log('ok');
}).on('close', () => link?.close());
