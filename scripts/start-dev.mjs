import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
require('@next/env').loadEnvConfig(root, true);

// A local checkout can share the office origin and private data of this installation.
// Normal development still starts from the current project.
const release = process.env.CM_LOCAL_DEV_DIRECTORY?.trim();
const releaseDirectory = release ? path.resolve(root, release) : root;
let directory = releaseDirectory;
const port = Number(process.env.CM_LOCAL_RELEASE_PORT);
if (release && Number.isInteger(port) && port >= 1024 && port <= 65535) {
  try {
    const lock = JSON.parse(await readFile(path.join(releaseDirectory, '.next/dev/lock'), 'utf8'));
    if (lock.port === port) {
      const prefix = process.env.NEXT_PUBLIC_BASE_PATH || '';
      const response = await fetch(`http://127.0.0.1:${port}${prefix}/login`, {
        method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000),
      });
      if (response.ok) directory = root;
    }
  } catch { /* A stopped checkout can be started directly at the usual address. */ }
}
const appRequire = createRequire(path.join(directory, 'package.json'));
const options = process.argv.slice(2);
if (release && directory === releaseDirectory && !options.some(option => ['--webpack', '--turbo', '--turbopack'].includes(option))) {
  options.unshift('--webpack');
}
if (release) console.log(directory === root ? 'Using the running local CM Reporting checkout at' : 'Starting the local CM Reporting checkout at', releaseDirectory);
const child = spawn(process.execPath, [
  appRequire.resolve('next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', ...options,
], { cwd: directory, windowsHide: true, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
