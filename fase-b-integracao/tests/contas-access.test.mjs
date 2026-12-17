import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes, randomUUID, scryptSync} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

test('Contas: só o usuário autorizado recebe o inventário', {timeout: 15000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'worbita-contas-test-'));
  let child;
  let closed;
  t.after(async () => {
    if (child) {
      child.kill();
      await closed;
    }
    await rm(dir, {recursive: true, force: true});
  });

  const users = ['titular@example.test', 'outra-conta@example.test'].map(user => ({
    user,
    owner: randomUUID(),
    salt: randomBytes(32).toString('hex'),
    password: randomBytes(32).toString('hex'),
  }));
  const accountsFile = join(dir, 'accounts.json');
  const accounts = users.map(({password, ...account}) => ({
    ...account,
    hash: scryptSync(password, account.salt, 32).toString('hex'),
  }));
  await writeFile(accountsFile, JSON.stringify(accounts), {mode: 0o600});

  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const {port} = reservation.address();
  reservation.close();
  await once(reservation, 'close');

  child = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: {
      TRACKER_B_PORT: String(port),
      TRACKER_B_DATA: join(dir, 'db'),
      TRACKER_B_ACCOUNTS_FILE: accountsFile,
      TRACKER_B_META_OVERVIEW_OWNER: users[0].owner,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  closed = once(child, 'close');
  await Promise.race([
    once(child.stdout, 'data', {signal: AbortSignal.timeout(10000)}),
    closed.then(([code]) => assert.fail(`A prévia encerrou durante a inicialização (${code})`)),
  ]);

  const origin = `http://127.0.0.1:${port}`;
  async function login({user, password}) {
    const response = await fetch(origin + '/login', {
      method: 'POST',
      headers: {origin, 'content-type': 'application/json'},
      body: JSON.stringify({user, password}),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie, 'Login de teste deve abrir uma sessão');
    const session = await fetch(origin + '/api/me', {headers: {cookie}});
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), {user});
    return cookie;
  }

  const route = origin + '/api/meta-overview';
  const anonymous = await fetch(route);
  assert.equal(anonymous.status, 401);
  const allowed = await fetch(route, {headers: {cookie: await login(users[0])}});
  assert.equal(allowed.status, 200);
  const evidence = new URL('../evidence/contas-e-pixels-20261207.json', import.meta.url);
  assert.deepEqual(await allowed.json(), JSON.parse(await readFile(evidence, 'utf8')));
  const denied = await fetch(route, {headers: {cookie: await login(users[1])}});
  assert.equal(denied.status, 404);
  assert.deepEqual(await denied.json(), {error: 'nao_encontrado'});
});
