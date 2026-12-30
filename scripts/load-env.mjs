import { existsSync } from 'node:fs';

// Preloaded by the dev API process. Do not replace this with Node's `--env-file*` flags:
// combined with `--watch-path`, they make Node restart on any change under the repo root,
// including `.git`.
if (existsSync('.env')) {
  process.loadEnvFile('.env');
}
