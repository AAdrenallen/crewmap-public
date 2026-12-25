// Serves the files of one folder on localhost for adb reverse: node serve-dir.mjs DIR PORT
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';

const [dir, port] = process.argv.slice(2);
createServer((q, r) => {
  const f = join(dir, basename(decodeURIComponent(new URL(q.url, 'http://x').pathname)));
  try {
    r.writeHead(200, { 'content-length': statSync(f).size });
    createReadStream(f).pipe(r);
  } catch {
    r.writeHead(404).end();
  }
}).listen(Number(port), '127.0.0.1');
