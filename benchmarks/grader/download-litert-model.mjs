import fs from 'node:fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import crypto from 'node:crypto';
import path from 'node:path';

// Public weights only. This script never reads the private grading fixtures.
const destination = process.argv[2] ?? 'benchmarks/grader/.local/gemma-4-E4B-it.litertlm';
const url = 'https://huggingface.co/litert-community/gemma-4-E4B-it-litert-lm/resolve/2eee7ac325f20eb8c9ac1d0e972f7c84663062da/gemma-4-E4B-it.litertlm';
const expectedBytes = 3659530240;
const expectedSha256 = '0b2a8980ce155fd97673d8e820b4d29d9c7d99b8fa6806f425d969b145bd52e0';
await fs.mkdir(path.dirname(destination), { recursive: true });
const part = `${destination}.part`;
let completed = await fs.stat(part).then(s => s.size).catch(() => 0);
if (completed > expectedBytes) throw new Error('Oversized partial download');
if (completed < expectedBytes) {
  const response = await fetch(url, { headers: completed ? { Range: `bytes=${completed}-` } : {} });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  if (completed && response.status !== 206) completed = 0;
  let last = Date.now();
  const progress = new Transform({ transform(chunk, _encoding, callback) {
    completed += chunk.length;
    if (Date.now() - last > 10000) { console.log(`${Math.round(completed / expectedBytes * 100)}%`); last = Date.now(); }
    callback(null, chunk);
  } });
  await pipeline(Readable.fromWeb(response.body), progress, createWriteStream(part, { flags: completed ? 'a' : 'w' }));
}
if ((await fs.stat(part)).size !== expectedBytes) throw new Error('Incomplete download');
const hash = crypto.createHash('sha256');
for await (const chunk of createReadStream(part)) hash.update(chunk);
if (hash.digest('hex') !== expectedSha256) throw new Error('Weight checksum mismatch');
await fs.rename(part, destination);
console.log(JSON.stringify({ destination, expectedBytes, expectedSha256 }));
