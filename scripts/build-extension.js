// 使用 ZIP 的 stored 格式打包小型扩展，无需新增构建依赖。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const source = path.join(__dirname, '..', 'extension');
const output = path.join(__dirname, '..', 'public', 'downloads', 'iori-nav-chrome.zip');
const versionOutput = path.join(path.dirname(output), 'iori-nav-extension.json');
const table = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ table[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}
assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
const names = fs.readdirSync(source).filter(name => /\.(js|json|html|css|md)$/.test(name)).sort();
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 3);
const versionInfo = JSON.stringify({ version: manifest.version }, null, 2) + '\n';
const local = [];
const directory = [];
let offset = 0;
for (const name of names) {
  const filename = Buffer.from(name);
  const data = fs.readFileSync(path.join(source, name));
  const crc = crc32(data);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0x5821, 12); // 固定为 2024-01-01，保证构建可复现
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(data.length, 18);
  header.writeUInt32LE(data.length, 22);
  header.writeUInt16LE(filename.length, 26);
  local.push(header, filename, data);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50, 0);
  entry.writeUInt16LE(20, 4);
  entry.writeUInt16LE(20, 6);
  entry.writeUInt16LE(0x5821, 14);
  entry.writeUInt32LE(crc, 16);
  entry.writeUInt32LE(data.length, 20);
  entry.writeUInt32LE(data.length, 24);
  entry.writeUInt16LE(filename.length, 28);
  entry.writeUInt32LE(offset, 42);
  directory.push(entry, filename);
  offset += header.length + filename.length + data.length;
}
const central = Buffer.concat(directory);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(names.length, 8);
end.writeUInt16LE(names.length, 10);
end.writeUInt32LE(central.length, 12);
end.writeUInt32LE(offset, 16);
const archive = Buffer.concat([...local, central, end]);
if (process.argv.includes('--check')) {
  assert.ok(fs.existsSync(output) && fs.readFileSync(output).equals(archive),
    '扩展下载包与源码不同步，请运行 npm run build:extension 并一并提交 ZIP');
  assert.ok(fs.existsSync(versionOutput) && fs.readFileSync(versionOutput, 'utf8') === versionInfo,
    '扩展版本信息与源码不同步，请运行 npm run build:extension 并一并提交版本 JSON');
  console.log('浏览器扩展下载包、版本信息与源码一致。');
} else {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, archive);
  fs.writeFileSync(versionOutput, versionInfo);
  console.log(`浏览器扩展 ${manifest.version} 已打包：${path.relative(path.join(__dirname, '..'), output)}`);
}
