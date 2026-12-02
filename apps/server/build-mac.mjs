// Builds Nuskha for Mac from the Nuskha Local build (run build.mjs first):
//   release/mac/Nuskha-Mac-AppleChip.zip   (M1, M2, M3, M4 …)
//   release/mac/Nuskha-Mac-Intel.zip       (older Macs)
// Inside each: "Nuskha for Mac/Install Nuskha.app" (double-click) and "Read me.txt".
// The installer puts Nuskha in ~/Library/Application Support/Nuskha (no admin password), the Nuskha app
// in /Applications (or ~/Applications), an icon on the Desktop, and starts Nuskha with the Mac (launchd).
// Usage: node build-mac.mjs --node-dir <folder with arm64/node and x64/node from nodejs.org>
// The Zip is written here (no zip tool on Windows keeps Mac file permissions), so the apps stay runnable.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const step = (s) => console.log(`• ${s}`);
const VERSION = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).version;
const local = path.join(here, 'release', 'Nuskha');
const nodeDir = arg('node-dir');
if (!nodeDir) throw new Error('Pass --node-dir <folder with arm64/node and x64/node>');
if (!fs.existsSync(path.join(local, 'medflow-server.mjs'))) throw new Error('Run build.mjs first (release/Nuskha is missing)');
const outDir = path.join(here, 'release', 'mac');
fs.mkdirSync(outDir, { recursive: true });

// ---- What Nuskha needs on a Mac: the same server, app and database as on Windows, minus Windows parts ----
const PROGRAM = ['medflow-server.mjs', 'public', 'sql', 'node_modules', 'version.json', 'VERSION.txt'];
for (const p of PROGRAM) if (!fs.existsSync(path.join(local, p))) throw new Error(`release/Nuskha/${p} is missing`);

// ---- The icon (.icns: PNGs in a simple container) ----
function icns() {
  const pub = path.join(root, 'apps/pos/public');
  const parts = [['ic07', 'icon-128.png'], ['ic08', 'icon-256.png'], ['ic09', 'icon-512.png']].map(([type, file]) => {
    const png = fs.readFileSync(path.join(pub, file));
    const head = Buffer.alloc(8); head.write(type, 0, 'ascii'); head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8); head.write('icns', 0, 'ascii'); head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

const plist = (id, name, exe) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleIdentifier</key><string>${id}</string>
  <key>CFBundleExecutable</key><string>${exe}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;

const macScript = (f) => fs.readFileSync(path.join(here, 'mac', f), 'utf8').replace(/\r\n/g, '\n').replace(/__VERSION__/g, VERSION);

// ---- A Zip that keeps Mac permissions (so the apps and Node can run) ----
class Zip {
  constructor() { this.parts = []; this.central = []; this.offset = 0; }
  add(name, data, mode) {
    const isDir = name.endsWith('/');
    const raw = isDir ? Buffer.alloc(0) : data;
    const deflate = raw.length > 0;
    const body = deflate ? zlib.deflateRawSync(raw, { level: 9 }) : raw;
    const crc = zlib.crc32(raw) >>> 0;
    const nameBuf = Buffer.from(name, 'utf8');
    const d = new Date(); const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE((3 << 8) | 20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(deflate ? 8 : 0, 10); cen.writeUInt16LE(time, 12); cen.writeUInt16LE(date, 14); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20); cen.writeUInt32LE(raw.length, 24); cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt16LE(0, 30); cen.writeUInt16LE(0, 32); cen.writeUInt16LE(0, 34); cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE((((isDir ? 0o040000 : 0o100000) | mode) << 16) >>> 0, 38); cen.writeUInt32LE(this.offset, 42);
    this.parts.push(local, nameBuf, body);
    this.central.push(cen, nameBuf);
    this.offset += local.length + nameBuf.length + body.length;
  }
  dir(name) { this.add(name.endsWith('/') ? name : `${name}/`, null, 0o755); }
  file(name, data, exec = false) { this.add(name, Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'), exec ? 0o755 : 0o644); }
  tree(zipBase, src) {
    this.dir(zipBase);
    for (const n of fs.readdirSync(src).sort()) {
      const p = path.join(src, n);
      if (fs.statSync(p).isDirectory()) this.tree(`${zipBase}/${n}`, p);
      else this.file(`${zipBase}/${n}`, fs.readFileSync(p));
    }
  }
  write(file) {
    const cd = Buffer.concat(this.central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(this.central.length / 2, 8); end.writeUInt16LE(this.central.length / 2, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(this.offset, 16);
    fs.writeFileSync(file, Buffer.concat([...this.parts, cd, end]));
  }
}

const icon = icns();
for (const [arch, label] of [['arm64', 'AppleChip'], ['x64', 'Intel']]) {
  step(`Nuskha for Mac (${label})`);
  const nodeBin = path.join(nodeDir, arch, 'node');
  if (!fs.existsSync(nodeBin)) throw new Error(`Missing ${nodeBin}`);
  const z = new Zip();
  const top = 'Nuskha for Mac';
  const inst = `${top}/Install Nuskha.app/Contents`;
  z.dir(top);
  z.file(`${top}/Read me.txt`, macScript('Read me.txt'));
  for (const d of ['Install Nuskha.app', 'Install Nuskha.app/Contents', 'Install Nuskha.app/Contents/MacOS', 'Install Nuskha.app/Contents/Resources',
    'Install Nuskha.app/Contents/Resources/payload']) z.dir(`${top}/${d}`);
  z.file(`${inst}/Info.plist`, plist('pk.nuskha.installer', 'Install Nuskha', 'install'));
  z.file(`${inst}/MacOS/install`, macScript('install.sh'), true);
  z.file(`${inst}/Resources/AppIcon.icns`, icon);
  // The Nuskha app the installer puts in Applications
  const app = `${inst}/Resources/payload/Nuskha.app/Contents`;
  for (const d of ['Nuskha.app', 'Nuskha.app/Contents', 'Nuskha.app/Contents/MacOS', 'Nuskha.app/Contents/Resources']) z.dir(`${inst}/Resources/payload/${d}`);
  z.file(`${app}/Info.plist`, plist('pk.nuskha.app', 'Nuskha', 'Nuskha'));
  z.file(`${app}/MacOS/Nuskha`, macScript('launch.sh'), true);
  z.file(`${app}/Resources/AppIcon.icns`, icon);
  // The program
  const prog = `${inst}/Resources/payload/program`;
  z.dir(prog);
  for (const p of PROGRAM) {
    const src = path.join(local, p);
    if (fs.statSync(src).isDirectory()) z.tree(`${prog}/${p}`, src); else z.file(`${prog}/${p}`, fs.readFileSync(src));
  }
  z.dir(`${prog}/node`);
  z.file(`${prog}/node/node`, fs.readFileSync(nodeBin), true);
  const out = path.join(outDir, `Nuskha-Mac-${label}.zip`);
  z.write(out);
  console.log(`  ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
}
