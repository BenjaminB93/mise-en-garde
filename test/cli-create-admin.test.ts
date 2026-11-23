import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.ts';
import { createApp } from '../src/http/app.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli', 'create-admin.ts');

function run(dbPath: string, args: string[], opts: { password?: string; input?: string } = {}) {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, DB_PATH: dbPath, NODE_ENV: 'test' };
  if (opts.password !== undefined) env.ADMIN_PASSWORD = opts.password;
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', input: opts.input ?? '' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('CLI create-admin : crée le compte, puis change son mot de passe et ferme ses sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'create-admin-'));
  const dbPath = join(dir, 'app.sqlite');
  try {
    const first = run(dbPath, ['Organisateur'], { password: 'premier mot de passe' });
    assert.equal(first.code, 0, first.err);
    assert.match(first.out, /Compte « Organisateur » créé/);

    const loginWith = async (password: string) => {
      const db = openDb(dbPath);
      try {
        const res = await createApp({ db }).request('/api/auth/login', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'organisateur', password }),
        });
        return res.status;
      } finally {
        db.close();
      }
    };
    assert.equal(await loginWith('premier mot de passe'), 200);

    // Mot de passe lu sur l'entrée standard (première ligne) quand elle n'est pas un terminal.
    const again = run(dbPath, ['ORGANISATEUR'], { input: 'second mot de passe\nignoré\n' });
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /Mot de passe de « Organisateur » changé, sessions fermées/);
    const db = openDb(dbPath);
    const counts = db.prepare('SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM sessions) AS sessions').get();
    db.close();
    assert.deepEqual({ ...counts }, { users: 1, sessions: 0 });
    assert.equal(await loginWith('premier mot de passe'), 401);
    assert.equal(await loginWith('second mot de passe'), 200);

    assert.equal(run(dbPath, ['Organisateur'], { password: 'court' }).code, 2);
    assert.equal(run(dbPath, ['Organisateur']).code, 2, 'entrée vide');
    assert.equal(await loginWith('second mot de passe'), 200, 'rien modifié');
    assert.equal(run(dbPath, [], { password: 'mot de passe solide' }).code, 2);
    assert.equal(run(dbPath, ['a b'], { password: 'mot de passe solide' }).code, 2);
    assert.equal(run(dbPath, ['un', 'deux'], { password: 'mot de passe solide' }).code, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
