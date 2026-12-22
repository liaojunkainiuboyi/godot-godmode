// Verify release binaries without running them or extracting the embedded ZIP to disk.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const [dist, deps, output] = process.argv.slice(2);
assert(dist && deps, 'Usage: node tests/verify_packed.mjs <dist> <build tools> [results.json]');
const source = fileURLToPath(new URL('../', import.meta.url));
const digest = content => createHash('sha256').update(content).digest('hex');
const sha = file => digest(fs.readFileSync(file));
const targets = [
  ['windows-x64.exe', 'win-x64', 'node.exe', 'PE x64'],
  ['linux-x64', 'linux-x64', 'bin/node', 'ELF x64'],
  ['macos-arm64', 'darwin-arm64', 'bin/node', 'Mach-O ARM64']
];

function inspect(data) {
  if (data.toString('ascii', 0, 2) === 'MZ') {
    const header = data.readUInt32LE(60);
    assert.equal(data.readUInt32LE(header), 0x4550);
    assert.equal(data.readUInt16LE(header + 4), 0x8664);
    assert.equal(data.readUInt16LE(header + 24), 0x20b);
    return 'PE x64';
  }
  if (data.readUInt32BE(0) === 0x7f454c46) {
    assert.equal(data[4], 2);
    assert.equal(data[5], 1);
    assert.equal(data.readUInt16LE(18), 62);
    return 'ELF x64';
  }
  assert.equal(data.readUInt32LE(0), 0xfeedfacf);
  assert.equal(data.readUInt32LE(4), 0x0100000c);
  assert.equal(data.readUInt32LE(12), 2);
  return 'Mach-O ARM64';
}

function embeddedZip(image) {
  const endSignature = Buffer.from([80, 75, 5, 6]);
  const matches = [];
  for (let end = 0; (end = image.indexOf(endSignature, end)) >= 0; end += 4) {
    if (end + 22 > image.length || image.readUInt32LE(end + 4) !== 0) continue;
    const count = image.readUInt16LE(end + 10);
    if (!count || count !== image.readUInt16LE(end + 8)) continue;
    const central = end - image.readUInt32LE(end + 12);
    const start = central - image.readUInt32LE(end + 16);
    if (start >= 0 && central > start && image.readUInt32LE(start) === 0x04034b50 &&
        image.readUInt32LE(central) === 0x02014b50) matches.push({start, central, end, count});
  }
  assert.equal(matches.length, 1, 'expected one complete Go payload');
  return matches[0];
}

// Only supports the small, single-volume archive produced by native/pack.
function verifyPayload(image, expected, nodeName, machine) {
  const {start, central, end, count} = embeddedZip(image);
  assert.equal(count, Object.keys(expected).length + 1);
  const found = Object.create(null);
  let cursor = central, manifest, nodeArch;
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const at = n => image.readUInt16LE(cursor + n);
    const size = n => image.readUInt32LE(cursor + n);
    assert.equal(size(0), 0x02014b50);
    const name = image.toString('utf8', cursor + 46, cursor + 46 + at(28));
    assert(!seen.has(name), 'duplicate ' + name);
    seen.add(name);
    assert(name === 'manifest.json' || Object.hasOwn(expected, name), 'unexpected ' + name);
    const offset = start + size(42);
    assert.equal(image.readUInt32LE(offset), 0x04034b50);
    assert.equal(at(10), image.readUInt16LE(offset + 8));
    assert.equal(at(28), image.readUInt16LE(offset + 26));
    assert.equal(name, image.toString('utf8', offset + 30, offset + 30 + at(28)));
    const begin = offset + 30 + at(28) + image.readUInt16LE(offset + 28);
    assert(begin + size(20) <= central, name);
    const raw = image.subarray(begin, begin + size(20));
    assert(at(10) === 8 || at(10) === 0);
    const bytes = at(10) === 8 ? inflateRawSync(raw, {maxOutputLength: 256 << 20}) : raw;
    assert.equal(bytes.length, size(24), name);
    if (name === 'manifest.json') manifest = JSON.parse(bytes);
    else {
      if (name === nodeName) nodeArch = inspect(bytes);
      found[name] = digest(bytes);
      assert.equal(found[name], expected[name], 'changed file ' + name);
    }
    cursor += 46 + at(28) + at(30) + at(32);
  }
  assert.equal(cursor, end);
  assert.deepEqual(manifest, {...found});
  assert.deepEqual(manifest, expected);
  assert.equal(nodeArch, machine);
  return {entries: count, nodeArch, nodeSHA256: found[nodeName], manifestMatches: true};
}

const required = {'package.json': sha(path.join(source, 'package.json'))};
function collect(folder) {
  for (const entry of fs.readdirSync(path.join(source, folder), {withFileTypes: true})) {
    assert(!entry.isSymbolicLink(), entry.name);
    if (/^\.|^(?:__pycache__|node_modules)$/.test(entry.name)) continue;
    const key = folder + '/' + entry.name;
    if (entry.isDirectory()) collect(key);
    else if (/\.(?:gd|cfg|mjs|tscn|py|json)$/.test(key) && !key.endsWith('.local.json')) {
      required[key] = sha(path.join(source, key));
    }
  }
}
for (const sub of ['addons','bin','lib','examples']) collect(sub);
const results = targets.map(([name, platform, runtime, expectedArch]) => {
  const file = 'godot-pipeline-' + name;
  const image = fs.readFileSync(path.join(dist, file));
  const arch = inspect(image);
  assert.equal(arch, expectedArch, file);
  const home = path.join(deps, 'node-v24.24.0-' + platform);
  const nodeName = 'runtime/' + path.basename(runtime);
  const inventory = {
    ...required,
    [nodeName]: sha(path.join(home, runtime)),
    'runtime/NODE-LICENSE': sha(path.join(home, 'LICENSE')),
    'runtime/GO-LICENSE': sha(path.join(deps, 'go', 'LICENSE'))
  };
  return {file, arch, bytes: image.length, sha256: digest(image),
    ...verifyPayload(image, inventory, nodeName, expectedArch)};
});
const report = {ok: true, scope: 'static package verification only', sourceFiles: Object.keys(required).length, results};
if (output) fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
