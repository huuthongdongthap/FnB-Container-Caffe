// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHmac } from 'node:crypto';

const REPO_ROOT = resolve(__dirname, '..');
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeExecutable(dir: string, name: string, content: string): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, content, 'utf8');
  chmodSync(filePath, 0o755);
  return filePath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('deploy and D1 restore ops scripts dry-run verification', () => {
  it('passes bash syntax checks on all deploy and restore scripts', () => {
    const scripts = [
      'scripts/deploy-fix.sh',
      'worker/scripts/deploy.sh',
      'worker/deploy-with-sha.sh',
      'worker/scripts/restore-d1.sh',
    ];
    for (const rel of scripts) {
      expect(() => execFileSync('bash', ['-n', join(REPO_ROOT, rel)], { encoding: 'utf8' })).not.toThrow();
    }
  });

  it('deploy-fix.sh keeps the newest KEEP_LATEST deployments and deletes only older ones', () => {
    const binDir = makeTempDir('deploy-fix-bin-');
    const logFile = join(binDir, 'calls.log');
    const headShort = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim().slice(0, 8);

    writeExecutable(
      binDir,
      'npx',
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${logFile}"
if [[ "$*" == *"pages deployment list"* ]]; then
  cat <<'EOF'
│ ID                                   │ Environment │ Branch │
│ aaaaaaaa-1111-1111-1111-111111111111 │ Production  │ main   │
│ bbbbbbbb-2222-2222-2222-222222222222 │ Production  │ main   │
│ cccccccc-3333-3333-3333-333333333333 │ Production  │ main   │
│ dddddddd-4444-4444-4444-444444444444 │ Production  │ main   │
│ eeeeeeee-5555-5555-5555-555555555555 │ Production  │ main   │
EOF
fi
exit 0
`,
    );
    writeExecutable(
      binDir,
      'curl',
      `#!/usr/bin/env bash
if [[ "$*" == *"-w %{http_code}"* || "$*" == *"%{http_code}"* ]]; then
  printf '200'
else
  printf '{"shortSha":"${headShort}"}'
fi
`,
    );

    execFileSync('bash', [join(REPO_ROOT, 'scripts/deploy-fix.sh'), '--skip-build'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        DEPLOY_KEEP_LATEST: '3',
        DEPLOY_VERIFY_RETRIES: '1',
        DEPLOY_VERIFY_RETRY_DELAY: '0',
      },
      encoding: 'utf8',
    });

    const calls = readFileSync(logFile, 'utf8');
    expect(calls).not.toContain('aaaaaaaa-1111-1111-1111-111111111111');
    expect(calls).not.toContain('bbbbbbbb-2222-2222-2222-222222222222');
    expect(calls).not.toContain('cccccccc-3333-3333-3333-333333333333');
    expect(calls).toContain('pages deployment delete --project-name=fnb-caffe-container --yes dddddddd-4444-4444-4444-444444444444');
    expect(calls).toContain('pages deployment delete --project-name=fnb-caffe-container --yes eeeeeeee-5555-5555-5555-555555555555');
  });

  it('restore-d1.sh verifies encrypted backup HMAC and passes --yes on dry-run execution', () => {
    const workDir = makeTempDir('restore-d1-');
    const binDir = join(workDir, 'bin');
    const logFile = join(workDir, 'npx.log');
    const sqlPath = join(workDir, 'sample.sql');
    const encPath = join(workDir, 'sample.sql.enc');
    const hmacPath = `${encPath}.hmac`;
    const key = 'test-d1-backup-secret-key';

    execFileSync('mkdir', ['-p', binDir]);
    writeFileSync(sqlPath, 'SELECT 1;\n', 'utf8');
    execFileSync('openssl', ['enc', '-aes-256-cbc', '-pbkdf2', '-iter', '600000', '-in', sqlPath, '-out', encPath, '-pass', 'env:D1_BACKUP_ENCRYPTION_KEY'], {
      env: { ...process.env, D1_BACKUP_ENCRYPTION_KEY: key },
    });
    const validHmac = createHmac('sha256', key).update(readFileSync(encPath)).digest('hex');
    writeFileSync(hmacPath, `${validHmac}  sample.sql.enc\n`, 'utf8');

    writeExecutable(
      binDir,
      'npx',
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${logFile}"
exit 0
`,
    );

    execFileSync(
      'bash',
      [join(REPO_ROOT, 'worker/scripts/restore-d1.sh'), encPath, '--local', '--target-db', 'staging-db', '--yes'],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH ?? ''}`,
          D1_BACKUP_ENCRYPTION_KEY: key,
        },
        encoding: 'utf8',
      },
    );

    const log = readFileSync(logFile, 'utf8');
    expect(log).toContain('--no-install wrangler d1 execute staging-db --local --config ');
    expect(log).toContain('/worker/wrangler.toml --file ');
    expect(log).toContain(' --yes');

    // Tampered HMAC must abort before invoking wrangler
    writeFileSync(hmacPath, `${'0'.repeat(64)}  sample.sql.enc\n`, 'utf8');
    expect(() =>
      execFileSync(
        'bash',
        [join(REPO_ROOT, 'worker/scripts/restore-d1.sh'), encPath, '--local', '--yes'],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
            D1_BACKUP_ENCRYPTION_KEY: key,
          },
          encoding: 'utf8',
          stdio: 'pipe',
        },
      ),
    ).toThrow();
  });

  it('deploy.yml VERSION_ID extraction ignores D1 binding UUIDs and selects Worker Version ID', () => {
    const deployYml = readFileSync(join(REPO_ROOT, '.github/workflows/deploy.yml'), 'utf8');
    expect(deployYml).toContain('Worker\\s+Version\\s+ID:');
    expect(deployYml).not.toMatch(/VERSION_ID=\$\(echo "\$UPLOAD_OUTPUT" \| grep -oE/);

    const sampleOutput = [
      'Binding AURA_DB (97ae7a5f-fc4d-460d-b019-8535332bd81f)',
      'Worker Version ID: 12345678-aaaa-bbbb-cccc-0123456789ab',
    ].join('\n');

    const extracted = execFileSync(
      'node',
      [
        '-e',
        `const fs = require('node:fs');
        const out = fs.readFileSync(0, 'utf8').replace(/\\x1b\\[[0-9;]*m/g, '');
        const match =
          out.match(/^\\s*Worker\\s+Version\\s+ID:\\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\b/im) ||
          out.match(/^\\s*Version\\s+ID:\\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\b/im) ||
          out.match(/^\\s*Current\\s+Version\\s+ID:\\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\b/im);
        process.stdout.write(match ? match[1] : '');`,
      ],
      { input: sampleOutput, encoding: 'utf8' },
    );

    expect(extracted).toBe('12345678-aaaa-bbbb-cccc-0123456789ab');
  });

  it('worker/deploy-with-sha.sh passes --var GIT_COMMIT_SHA without modifying wrangler.toml', () => {
    const binDir = makeTempDir('deploy-sha-bin-');
    const logFile = join(binDir, 'npx.log');
    const headFull = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
    const headShort = headFull.slice(0, 8);
    const wranglerBefore = readFileSync(join(REPO_ROOT, 'worker/wrangler.toml'), 'utf8');

    writeExecutable(binDir, 'npx', `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${logFile}"\nexit 0\n`);
    writeExecutable(binDir, 'curl', `#!/usr/bin/env bash\nprintf '{"shortSha":"${headShort}"}'\n`);

    execFileSync('bash', [join(REPO_ROOT, 'worker/deploy-with-sha.sh')], {
      cwd: REPO_ROOT,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ''}` },
      encoding: 'utf8',
    });

    const calls = readFileSync(logFile, 'utf8');
    expect(calls).toContain(`--no-install wrangler deploy --config wrangler.toml --var GIT_COMMIT_SHA:${headFull}`);
    expect(readFileSync(join(REPO_ROOT, 'worker/wrangler.toml'), 'utf8')).toBe(wranglerBefore);
  });
});
