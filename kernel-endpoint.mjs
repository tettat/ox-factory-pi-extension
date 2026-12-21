import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

function withEndpointLock(file, fn) {
  const lockFile = `${file}.lock`;
  mkdirSync(dirname(lockFile), { recursive: true });
  let fd = null;
  const deadline = Date.now() + 2000;
  while (fd == null) {
    try {
      fd = openSync(lockFile, 'wx');
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      try { if (Date.now() - statSync(lockFile).mtimeMs > 15_000) unlinkSync(lockFile); } catch {}
      if (Date.now() >= deadline) throw new Error('端点文件锁争用超时');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
  try { return fn(); }
  finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(lockFile); } catch {}
  }
}

export function registerUnifiedEndpoint(workersDir, { port, ownerInstanceId }) {
  const file = join(resolve(workersDir), 'unified-kernel-endpoint.json');
  return withEndpointLock(file, () => {
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, JSON.stringify({
      version: 2,
      port,
      pid: process.pid,
      ownerInstanceId,
      startedAt: new Date().toISOString(),
    }), { flag: 'wx' });
    renameSync(tmp, file);
    return file;
  });
}

export function clearUnifiedEndpoint(workersDir, ownerInstanceId) {
  const file = join(resolve(workersDir), 'unified-kernel-endpoint.json');
  try {
    withEndpointLock(file, () => {
      try {
        const cur = JSON.parse(readFileSync(file, 'utf8'));
        if (!ownerInstanceId || cur.ownerInstanceId === ownerInstanceId) unlinkSync(file);
      } catch {}
    });
  } catch {}
}
