import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const apiDirectory = path.dirname(fileURLToPath(import.meta.url));
let temporaryDirectory;
let serverProcess;
let baseUrl;

async function getFreePort() {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  const port = address.port;
  await new Promise((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function request(route, options = {}) {
  return fetch(`${baseUrl}${route}`, options);
}

async function json(route, body, token, method = 'POST') {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return request(route, { method, headers, body: JSON.stringify(body) });
}

async function createAccount(email, name = 'Test User') {
  const response = await json('/api/register', { name, email, password: 'strong-pass-123' });
  assert.equal(response.status, 201);
  return response.json();
}

async function login(email) {
  const response = await json('/api/login', { email, password: 'strong-pass-123' });
  assert.equal(response.status, 200);
  return (await response.json()).token;
}

async function addEvent(token, overrides = {}) {
  return json('/api/events', {
    title: 'Campus film night',
    date: '24 May, 18:30',
    place: 'Main hall',
    description: 'Bring a friend.',
    ...overrides
  }, token);
}

before(async () => {
  temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'event-board-test-'));
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: apiDirectory,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_PATH: path.join(temporaryDirectory, 'test.db'),
      SESSION_SECRET: 'test-secret-that-is-never-used-in-production'
    },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverOutput = '';
  serverProcess.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) throw new Error(`Test server stopped early: ${serverOutput}`);
    try {
      const response = await request('/api/health');
      if (response.ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`Test server did not start: ${serverOutput}`);
});

after(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    const exited = once(serverProcess, 'exit');
    serverProcess.kill('SIGTERM');
    await exited;
  }
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
});

test('registers safely and stores only a password hash', async () => {
  const account = await createAccount('author@example.test');
  assert.equal(account.email, 'author@example.test');
  const database = new DatabaseSync(path.join(temporaryDirectory, 'test.db'));
  const stored = database.prepare('SELECT password_hash FROM users WHERE email = ?').get('author@example.test');
  database.close();
  assert.ok(stored.password_hash.includes(':'));
  assert.notEqual(stored.password_hash, 'strong-pass-123');
});

test('requires a valid login before creating an event', async () => {
  const response = await addEvent('');
  assert.equal(response.status, 401);
  assert.match((await response.json()).error, /войдите/i);
});

test('serves the latest client script without a stale browser cache', async () => {
  const response = await request('/app.js');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.match(await response.text(), /async function deleteEvent/);
});

test('creates and reads an event, returns 404 for missing routes, preserves hostile text', async () => {
  await createAccount('reader@example.test');
  const token = await login('reader@example.test');
  const hostileText = '<img src=x onerror="alert(1)">';
  const created = await addEvent(token, { title: hostileText });
  assert.equal(created.status, 201);
  const event = await created.json();
  assert.equal(event.title, hostileText);
  assert.equal((await request(`/api/events/${event.id}`)).status, 200);
  assert.equal((await request('/api/not-a-route')).status, 404);

  const clientSource = await readFile(path.join(apiDirectory, '../site/app.js'), 'utf8');
  assert.match(clientSource, /textContent/);
  assert.doesNotMatch(clientSource, /\.innerHTML\s*=/);
});

test('validates every event field and rejects bodies larger than 10 KB', async () => {
  const token = await login('reader@example.test');
  const wrongType = await addEvent(token, { place: 17 });
  assert.equal(wrongType.status, 400);
  const tooLong = await addEvent(token, { description: 'a'.repeat(1001) });
  assert.equal(tooLong.status, 400);
  const oversized = await request('/api/events', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'A'.repeat(12000) })
  });
  assert.equal(oversized.status, 413);
});

test('only the author can delete an event and successful delete returns 204', async () => {
  await createAccount('other@example.test');
  const authorToken = await login('reader@example.test');
  const otherToken = await login('other@example.test');
  const created = await addEvent(authorToken);
  const event = await created.json();
  const forbidden = await request(`/api/events/${event.id}`, {
    method: 'DELETE', headers: { authorization: `Bearer ${otherToken}` }
  });
  assert.equal(forbidden.status, 403);
  const deleted = await request(`/api/events/${event.id}`, {
    method: 'DELETE', headers: { authorization: `Bearer ${authorToken}` }
  });
  assert.equal(deleted.status, 204);
  assert.equal((await request(`/api/events/${event.id}`)).status, 404);
});

test('rejects a wrong password and rate-limits repeated login attempts', async () => {
  const wrongPassword = await json('/api/login', { email: 'author@example.test', password: 'not-the-password' });
  assert.equal(wrongPassword.status, 401);
  let lastResponse;
  for (let attempt = 0; attempt < 11; attempt += 1) {
    lastResponse = await json('/api/login', { email: `missing${attempt}@example.test`, password: 'bad-password' });
  }
  assert.equal(lastResponse.status, 429);
});
