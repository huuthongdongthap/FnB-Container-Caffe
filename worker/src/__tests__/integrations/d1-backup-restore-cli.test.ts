// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const source = resolve(__dirname, '../../../scripts');
const bookmark = '12345678-abcdefab-12345678-0123456789abcdef0123456789abcdef';
const target = 'isolated_db-1';
type Call = { argv: string[]; cwd: string };
let temp: string, worker: string, bin: string, config: string, input: string, log: string;
beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), 'd1-cli-boundary-')));
  worker = join(temp, 'isolated worker'); bin = join(temp, 'bin');
  mkdirSync(join(worker, 'scripts'), { recursive: true }); mkdirSync(bin);
  for (const script of ['backup', 'restore']) copyFileSync(join(source, `${script}-d1.sh`), join(worker, 'scripts', `${script}-d1.sh`));
  config = join(worker, 'wrangler.toml'); input = join(temp, 'input backup.sql'); log = join(temp, 'calls.jsonl');
  writeFileSync(config, 'name = "offline-fixture"\n'); writeFileSync(input, 'SELECT 1;\n');
  // Sealed PATH: no fallback to the host npx, Wrangler, npm, or network tools.
  for (const tool of ['dirname', 'basename', 'mkdir', 'mktemp', 'date', 'du', 'cut']) {
    const executable = [`/bin/${tool}`, `/usr/bin/${tool}`].find(existsSync);
    if (!executable) throw new Error(`Missing local utility: ${tool}`);
    symlinkSync(executable, join(bin, tool));
  }
  symlinkSync(process.execPath, join(bin, 'node'));
  writeFileSync(join(bin, 'npx'), `#!${process.execPath}
const fs = require('node:fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
const op = argv[3];
if (process.env.FAIL_OP === op) { process.stderr.write('fixture command failure'); process.exit(17); }
if (op === 'export') {
  const output = argv[argv.indexOf('--output') + 1];
  if (process.env.EXPORT_KIND !== 'missing') fs.writeFileSync(output, process.env.EXPORT_KIND === 'empty' ? '' : 'SELECT 1;\\n');
} else if (op === 'time-travel') process.stdout.write(process.env.BOOKMARK_JSON);
else if (op !== 'execute') process.exit(99);
`, { mode: 0o700 });
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));
function calls(): Call[] {
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
}
function run(script: string, args: string[], confirmation = '', env: Record<string, string> = {}) {
  const result = spawnSync('/bin/bash', [join(worker, 'scripts', `${script}-d1.sh`), ...args], {
    cwd: temp, input: confirmation, encoding: 'utf8', timeout: 5000,
    env: { PATH: bin, HOME: temp, TMPDIR: temp, CALL_LOG: log, BOOKMARK_JSON: JSON.stringify({ bookmark }), ...env },
  });
  expect(result.error).toBeUndefined();
  return result;
}
function rejected(script: string, args: string[], confirmation = '') {
  const result = run(script, args, confirmation);
  expect(result.status).not.toBe(0); expect(calls()).toEqual([]);
  expect(result.stdout).not.toMatch(/Backup Complete|SQL Import Complete/);
}
const invalidArgs = [
  ['no arguments', []], ['no mode', ['--target-db', target]], ['no target', ['--local']],
  ['unknown', ['--local', '--target-db', target, '--unknown']],
  ['duplicate mode', ['--local', '--local', '--target-db', target]],
  ['contradictory modes', ['--local', '--remote', '--target-db', target]],
  ['duplicate target', ['--local', '--target-db', target, '--target-db', target]],
  ['missing target value', ['--local', '--target-db']],
  ['empty target', ['--local', '--target-db', '']],
  ['flag as target', ['--local', '--target-db', '--remote']],
  ...['-bad', '../bad', 'bad name', 'bad;echo', 'bad/name'].map(value => [`invalid target ${value}`, ['--local', '--target-db', value]]),
] as [string, string[]][];

describe('D1 shell CLI boundaries (offline fake npx; not live D1 validation)', () => {
  for (const script of ['backup', 'restore']) {
    it.each(['--help', '-h'])(`${script}: sole %s succeeds without CLI calls`, flag => {
      const result = run(script, [flag]);
      expect(result.status, result.stderr).toBe(0); expect(result.stdout).toContain('Usage:'); expect(calls()).toEqual([]);
    });
    it.each([['--remote', '--help'], ['--help', '--remote'], ['-h', '--unknown']])(`${script}: rejects mixed help %j`, (...args) => {
      rejected(script, args);
    });
    it.each(['--help', '-h'])(`${script}: rejects help alongside valid operational arguments %s`, flag => {
      rejected(script, [...(script === 'restore' ? [input] : []), '--local', '--target-db', target, flag]);
    });
    it.each(invalidArgs)(`${script}: rejects %s without CLI calls`, (_, args) => {
      rejected(script, script === 'restore' ? [input, ...args] : args);
    });
    it(`${script}: rejects missing config without CLI calls`, () => {
      rmSync(config); rejected(script, [...(script === 'restore' ? [input] : []), '--local', '--target-db', target]);
    });
  }
  it.each(['absent', 'missing', 'empty'])('restore: rejects %s backup without CLI calls', kind => {
    if (kind === 'empty') writeFileSync(input, '');
    rejected('restore', [...(kind === 'absent' ? [] : [kind === 'missing' ? join(temp, 'missing.sql') : input]), '--local', '--target-db', target]);
  });
  it.each(['--local', '--remote'])('restore %s: requires exact mode and target approval', mode => {
    for (const confirmation of ['', 'n\n', 'y\n', `${mode} other-db\n`, `${mode === '--local' ? '--remote' : '--local'} ${target}\n`, `${mode} ${target}`]) {
      rejected('restore', [input, mode, '--target-db', target], confirmation);
    }
  });
  it.each(['--local', '--remote'])('restore %s: rejects whitespace-padded confirmation', mode => {
    rejected('restore', [input, mode, '--target-db', target], `${mode} ${target} \n`);
  });
  it.each(['--local', '--remote'])('restore %s: pins config/cwd and resolves relative SQL path', mode => {
    const result = run('restore', ['input backup.sql', mode, '--target-db', target], `${mode} ${target}\n`);
    expect(result.status, result.stderr).toBe(0);
    expect(calls()).toEqual([{ cwd: worker, argv: ['--no-install', 'wrangler', 'd1', 'execute', target, mode, '--config', config, '--file', input, '--yes'] }]);
    expect(result.stdout).toContain('SQL Import Complete');
  });
  it.each(['--local', '--remote'])('restore %s: propagates execute failure without completion marker', mode => {
    const result = run('restore', [input, mode, '--target-db', target], `${mode} ${target}\n`, { FAIL_OP: 'execute' });
    expect(result.status).toBe(17); expect(calls()).toHaveLength(1);
    expect(result.stdout).not.toContain('SQL Import Complete');
  });
  it.each(['--local', '--remote'])('backup %s: exact routing, unique private SQL and bookmark outputs', mode => {
    const outputs: string[] = [];
    for (let i = 0; i < 2; i++) {
      const result = run('backup', [mode, '--target-db', target]);
      expect(result.status, result.stderr).toBe(0); expect(result.stdout).toContain('Backup Complete');
      const invocation = calls().slice(i * (mode === '--local' ? 1 : 2));
      const output = invocation[0].argv.at(-1)!; outputs.push(output);
      expect(invocation[0]).toEqual({ cwd: worker, argv: ['--no-install', 'wrangler', 'd1', 'export', target, mode, '--config', config, '--output', output] });
      expect(output.startsWith(join(worker, 'backups', ...(mode === '--local' ? ['local'] : [])) + '/')).toBe(true);
      expect(readFileSync(output, 'utf8')).toBe('SELECT 1;\n');
      expect(statSync(output).mode & 0o777).toBe(0o600);
      expect(statSync(resolve(output, '..')).mode & 0o777).toBe(0o700);
      const bookmarkFile = output.replace(/\.sql$/, '.bookmark');
      if (mode === '--remote') {
        expect(invocation[1]).toEqual({ cwd: worker, argv: ['--no-install', 'wrangler', 'd1', 'time-travel', 'info', target, '--config', config, '--json'] });
        expect(readFileSync(bookmarkFile, 'utf8')).toBe(`${bookmark}\n`);
        expect(statSync(bookmarkFile).mode & 0o777).toBe(0o600);
      } else { expect(invocation).toHaveLength(1); expect(existsSync(bookmarkFile)).toBe(false); }
    }
    expect(new Set(outputs).size).toBe(2);
  });
  it.each([
    ['export failure', { FAIL_OP: 'export' }, 1], ['empty export', { EXPORT_KIND: 'empty' }, 1],
    ['missing export', { EXPORT_KIND: 'missing' }, 1], ['bookmark command failure', { FAIL_OP: 'time-travel' }, 2],
    ...['not json', '{}', '{"bookmark":null}', '{"bookmark":7}', '{"bookmark":""}', '{"bookmark":"bad"}'].map(json => ['invalid bookmark ' + json, { BOOKMARK_JSON: json }, 2]),
  ] as [string, Record<string, string>, number][])('remote backup: fails closed on %s', (_, env, count) => {
    const result = run('backup', ['--remote', '--target-db', target], '', env);
    expect(result.status).not.toBe(0); expect(calls()).toHaveLength(count);
    expect(result.stdout).not.toContain('Backup Complete');
    expect(existsSync(calls()[0].argv.at(-1)!.replace(/\.sql$/, '.bookmark'))).toBe(false);
  });
});
