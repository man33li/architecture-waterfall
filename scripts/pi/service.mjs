import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Installed beside the host's native helper. Never resolve executables from the checkout.
const binary = fileURLToPath(new URL('../bin/aw', import.meta.url));
export function request(root, service, input, state = process.env) {
  const body = JSON.stringify(input);
  if (Buffer.byteLength(body) > 131072) throw Error('Waterfall request too large');
  const result = spawnSync(binary, ['--root', root, service], {
    env: { HOME: state.HOME, XDG_STATE_HOME: state.XDG_STATE_HOME, LC_ALL: 'C.UTF-8' },
    input: body, cwd: '/', encoding: 'utf8', timeout: 3500, maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(result.stderr.trim().slice(0, 400) || 'Waterfall service unavailable');
  return JSON.parse(result.stdout);
}

export const clean = (value, limit = 150) => [...String(value ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, limit).join('');
