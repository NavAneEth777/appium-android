// Checks what the host `adb` binary really sends to the device for ADB#shell(), without a device.
// A fake adb server speaks the smart-socket protocol and records the `shell:<command>` service string.
//   ADB_BIN=<path to adb(.exe)> node argv-roundtrip.mjs <repo root>
import {spawn} from 'node:child_process';
import net from 'node:net';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.resolve(process.argv[2] ?? '.');
const adbBin = process.env.ADB_BIN;
if (!adbBin) {
  throw new Error('ADB_BIN is required');
}
const load = (rel) => import(pathToFileURL(path.join(root, rel)).href);
const {ADB} = await load('packages/adb/build/lib/adb.js');
const {util} = await import(pathToFileURL(path.join(root, 'node_modules/@appium/support/build/lib/index.js')).href);

// ---- fake adb server ---------------------------------------------------------------------------
const hex4 = (n) => n.toString(16).padStart(4, '0');
const okay = (p) => `OKAY${hex4(Buffer.byteLength(p))}${p}`;
let captured = [];
const server = net.createServer((sock) => {
  let buf = Buffer.alloc(0);
  sock.on('error', () => {});
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4) {
      const len = parseInt(buf.subarray(0, 4).toString(), 16);
      if (buf.length < 4 + len) {
        return;
      }
      const req = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);
      if (req === 'host:version') {
        sock.end(okay('0029'));
      } else if (req.startsWith('host:tport:')) {
        sock.write(Buffer.concat([Buffer.from('OKAY'), Buffer.alloc(8)]));
      } else if (req.startsWith('host:transport')) {
        sock.write('OKAY');
      } else if (req.endsWith(':features') || req === 'host:features') {
        sock.end(okay('stat_v2'));
      } else if (req.startsWith('shell:')) {
        captured.push(req.slice('shell:'.length));
        sock.write('OKAY');
        sock.end('device-output\n');
      } else {
        const m = `unsupported ${req}`;
        sock.end(`FAIL${hex4(m.length)}${m}`);
      }
    }
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const adb = new ADB({adbPort: port, adbExecTimeout: 30000});
adb.executable.path = adbBin;
adb.setDeviceId('fakedev');

// ---- device shell model: parse a command line with a POSIX shell, script passed through stdin -----
const posixSh = process.env.POSIX_SH ?? 'sh';
function parseWithSh(cmd) {
  return new Promise((resolve, reject) => {
    const p = spawn(posixSh, [], {stdio: ['pipe', 'pipe', 'pipe']});
    const out = [];
    p.stdout.on('data', (d) => out.push(d));
    p.on('error', reject);
    p.on('close', () => resolve(Buffer.concat(out).toString('utf8').split('\0').slice(0, -1)));
    p.stdin.end(`set -- ${cmd}\nprintf '%s\\0' "$@"\n`);
  });
}

// ---- cases ---------------------------------------------------------------------------------------
const INPUT_TEXTS = [
  'hello', 'a b c', "it's", 'say "hi"', 'a&b', 'a|b', 'a;b', 'a<b>c', '(x)', 'a*b', 'a~b', 'a^b', '$HOME', '`id`',
  'a\\b', '100%', 'a%20b', 'a#b', 'a!b', '{[]}', "()<>|;&*\\~^\"'$`", "'some text' -& wi`th $pecial+chars\"",
  'x;touch /data/local/tmp/INJ', '$(touch /data/local/tmp/INJ2)',
];
const EDGE = [
  '', ' ', '\t', 'a\nb', 'a\r\nb', 'trailing backslash\\', 'two trailing\\\\', 'a\\"b', '\\"', '"', '""', "'", "''", `'"'`, `"'"`,
  '%PATH%', '%1', '^&|<>', '!VAR!', '*', '?', '[a-z]', '~', '-', '--', '-n', '-e', 'héllo ☃ 日本語 😀', 'a'.repeat(900),
  'tab\there', 'multiple   spaces', 'ends with space ', ' starts with space', "mix ' and \" and \\ and $ and `",
  'C:\\Users\\x y\\file.txt', '/sdcard/it\'s; $(setprop x 1) dir/a b.txt', '\\\\server\\share\\x y',
];
const cases = [
  ...INPUT_TEXTS.map((t) => ({name: `input text ${JSON.stringify(t)}`, run: () => adb.inputText(t), args: ['input', 'text', t.replace(/ /g, '%s')]})),
  ...EDGE.map((t) => ({name: `echo ${JSON.stringify(t).slice(0, 40)}`, run: () => adb.shell(['echo', t]), args: ['echo', t]})),
  {name: 'multiple args', run: () => adb.shell(['am', 'start', '-n', 'a/b', '--es', 'k', 'v w', '--ez', 'f', 'true']), args: ['am', 'start', '-n', 'a/b', '--es', 'k', 'v w', '--ez', 'f', 'true']},
  {name: 'mkdir helper', run: () => adb.mkdir(`/sdcard/it's; x dir`), args: ['mkdir', '-p', '--', `/sdcard/it's; x dir`]},
  {name: 'fileExists helper', run: () => adb.fileExists(`/sdcard/it's; x`), args: ['sh', '-c', '[ -e "$1" ] && echo __PASS__', 'sh', `/sdcard/it's; x`]},
  {name: 'shellChunks', run: () => adb.shellChunks((v) => ['echo', v], ['a b', "c'd"]), raw: true, expected: ["echo 'a b' ; echo \"c'd\" ;"]},
  {name: 'privileged (not root)', run: () => adb.shell(['echo', "a b'c"], {privileged: true}), expectedStartsWith: 'su root '},
  {name: 'raw string (quoteArgs: false)', run: () => adb.shell('echo "a b" | cat >/dev/null', {quoteArgs: false}), raw: true, expected: ['echo "a b" | cat >/dev/null']},
];

let failures = 0;
const rows = [];
for (const c of cases) {
  captured = [];
  try {
    await c.run();
  } catch (e) {
    rows.push({name: c.name, ok: false, why: `adb call failed: ${String(e.message).split('\n')[0].slice(0, 120)}`});
    failures++;
    continue;
  }
  const last = captured.at(-1);
  let ok = true;
  let why = '';
  if (c.expected) {
    ok = captured.length >= 1 && c.expected.every((e, i) => captured[i] === e);
    why = ok ? '' : `captured ${JSON.stringify(captured)}`;
  } else if (c.expectedStartsWith) {
    ok = last?.startsWith(c.expectedStartsWith);
    why = ok ? '' : `captured ${JSON.stringify(last)}`;
  } else {
    const want = util.quote(c.args);
    if (last !== want) {
      ok = false;
      why = `sent ${JSON.stringify(last)} want ${JSON.stringify(want)}`;
    } else if (!c.skipParse && !(process.platform === 'win32' && c.args.some((a) => a.includes('\r')))) {
      // (Git's sh on Windows reads stdin in text mode and folds CRLF; the exact-string check above covers that case)
      const parsed = await parseWithSh(last);
      if (JSON.stringify(parsed) !== JSON.stringify(c.args)) {
        ok = false;
        why = `sh parsed ${JSON.stringify(parsed).slice(0, 100)}`;
      }
    }
  }
  if (!ok) {
    failures++;
  }
  rows.push({name: c.name, ok, why});
}
server.close();
console.log(`platform=${process.platform} node=${process.version} adb=${adbBin}`);
for (const r of rows) {
  if (!r.ok) {
    console.log(`FAIL ${r.name}: ${r.why}`);
  }
}
console.log(`${rows.length - failures}/${rows.length} cases passed`);
process.exit(failures ? 1 : 0);
