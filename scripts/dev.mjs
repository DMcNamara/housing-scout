import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import readline from 'node:readline';

const initialBuild = spawnSync(
  'pnpm',
  [
    '--filter',
    '@housing-scout/shared',
    '--filter',
    '@housing-scout/db',
    '--filter',
    '@housing-scout/pipeline',
    '--filter',
    '@housing-scout/api',
    'build',
  ],
  { stdio: 'inherit' },
);

if (initialBuild.status !== 0) {
  process.exit(initialBuild.status ?? 1);
}

console.log('\nStarting Housing Scout dev servers...');
console.log('  Web (HMR): http://localhost:5173');
console.log('  API:       http://localhost:3000\n');

const apiNodeArgs = [
  '--watch-preserve-output',
  '--watch-path=apps/api/dist',
  ...(existsSync('.env') ? ['--watch-path=.env'] : []),
  '--import',
  './scripts/load-env.mjs',
  '--import',
  './apps/api/dist/instrument.js',
  './apps/api/dist/server.js',
];

const processes = [
  {
    name: 'api:tsc',
    command: 'pnpm',
    args: [
      '--filter',
      '@housing-scout/api',
      'exec',
      'tsc',
      '-p',
      'tsconfig.json',
      '--watch',
      '--preserveWatchOutput',
    ],
  },
  {
    name: 'api',
    command: process.execPath,
    args: apiNodeArgs,
  },
  {
    name: 'web',
    command: 'pnpm',
    args: ['--filter', '@housing-scout/web', 'dev'],
  },
];

let shuttingDown = false;
const children = [];

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const child of children) {
    if (child.exitCode === null && !child.killed) {
      child.kill(signal);
    }
  }

  setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
    }
    process.exit(exitCode);
  }, 3000).unref();
}

function prefixStream(stream, label, writer) {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream });
  rl.on('line', (line) => {
    writer.write(`[${label}] ${line}\n`);
  });
}

for (const spec of processes) {
  const child = spawn(spec.command, spec.args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, FORCE_COLOR: '1' },
  });
  children.push(child);

  prefixStream(child.stdout, spec.name, process.stdout);
  prefixStream(child.stderr, spec.name, process.stderr);

  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(
        `[${spec.name}] exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
      );
      shutdown('SIGTERM', code && code !== 0 ? code : 1);
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
