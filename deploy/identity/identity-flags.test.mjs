// Spawns register.mjs and set-uri.mjs the way the issue's repro does: key file
// absent, RPC unreachable, so exit 2 can only mean the arguments were refused
// (exit 1 is the missing key file — parsing accepted the arguments and the
// script went on to read the key). Nothing here can send a transaction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const REGISTER = join(DIR, 'register.mjs');
const SET_URI = join(DIR, 'set-uri.mjs');
const URI = 'https://example.com/agent.json';

function run(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, BASE_RPC_URL: 'http://127.0.0.1:9' },
  });
  return { code: r.status, err: r.stderr ?? '' };
}

test('a typoed --dry-run is refused with usage and exit 2, before the key file is read', () => {
  for (const [script, args, bad] of [
    [REGISTER, ['does-not-exist.key', URI, '--dryrun'], '--dryrun'],
    [REGISTER, ['does-not-exist.key', URI, '--dry-run=true'], '--dry-run=true'],
    [SET_URI, ['does-not-exist.key', '1', URI, '--dry-run=true'], '--dry-run=true'],
    [SET_URI, ['does-not-exist.key', '1', URI, '--again'], '--again'],
  ]) {
    const r = run(script, args);
    assert.equal(r.code, 2, `${script} ${args.join(' ')}: expected exit 2, got ${r.code}: ${r.err}`);
    assert.match(r.err, new RegExp(`unknown flag ${bad.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    assert.match(r.err, /usage:/);
  }
});

test('an extra positional argument is refused with usage and exit 2', () => {
  for (const [script, args, extra] of [
    [REGISTER, ['does-not-exist.key', URI, 'extra-word'], 'extra-word'],
    [SET_URI, ['does-not-exist.key', '1', URI, 'extra-word'], 'extra-word'],
  ]) {
    const r = run(script, args);
    assert.equal(r.code, 2, `${script} ${args.join(' ')}: expected exit 2, got ${r.code}: ${r.err}`);
    assert.match(r.err, new RegExp(`unexpected argument ${extra}`));
    assert.match(r.err, /usage:/);
  }
});

test('the documented flags still get past parsing', () => {
  // Exit 1 here is the missing key file, not a refusal: parsing accepted them.
  for (const [script, args] of [
    [REGISTER, ['does-not-exist.key', URI, '--dry-run']],
    [REGISTER, ['does-not-exist.key', URI, '--dry-run', '--again']],
    [REGISTER, ['does-not-exist.key', URI]],
    [SET_URI, ['does-not-exist.key', '1', URI, '--dry-run']],
    [SET_URI, ['does-not-exist.key', '1', URI]],
  ]) {
    const r = run(script, args);
    assert.equal(r.code, 1, `${script} ${args.join(' ')}: expected exit 1, got ${r.code}: ${r.err}`);
    assert.match(r.err, /no such file or directory/);
  }
});
