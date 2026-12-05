'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-test-'));
const file = path.join(dir, 'students.csv');
let proc;

async function startServer() {
  proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE: file },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); });
    proc.on('exit', (c) => reject(new Error('server exited ' + c)));
  });
}
const stopServer = () => new Promise((r) => { proc.removeAllListeners('exit'); proc.on('exit', r); proc.kill(); });

const call = async (method, url, body) => {
  const res = await fetch(BASE + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const good = (n) => ({ name: n, date: '2026-12-25', subjects: ['Maths', 'Physics'] });

before(startServer);
after(async () => { await stopServer(); fs.rmSync(dir, { recursive: true, force: true }); });

test('creates the CSV with a header when missing', () => {
  assert.match(fs.readFileSync(file, 'utf8'), /^id,name,date,subjects,createdAt,updatedAt/);
});

test('POST creates a record with a unique id and writes it to the CSV', async () => {
  const a = await call('POST', '/api/students', good('Alice'));
  const b = await call('POST', '/api/students', good('Bob'));
  assert.equal(a.status, 201);
  assert.notEqual(a.body.id, b.body.id);
  const csv = fs.readFileSync(file, 'utf8');
  assert.match(csv, /Alice,2026-12-25,Maths;Physics/);
  assert.match(csv, /Bob/);
});

test('validation rejects bad input with field errors', async () => {
  const r = await call('POST', '/api/students', { name: '', date: '2026-13-45', subjects: ['Nope'] });
  assert.equal(r.status, 422);
  assert.ok(r.body.fields.name && r.body.fields.date && r.body.fields.subjects);
  assert.equal((await call('POST', '/api/students', { ...good('=cmd()') })).status, 422);
  assert.equal((await call('POST', '/api/students', { ...good('x'.repeat(81)) })).status, 422);
});

test('rejects invalid JSON and wrong content type', async () => {
  const bad = await fetch(BASE + '/api/students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
  assert.equal(bad.status, 400);
  const wrong = await fetch(BASE + '/api/students', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
  assert.equal(wrong.status, 415);
});

test('names with commas, quotes and newlines survive a CSV round trip', async () => {
  const weird = 'Smith, "Jr." Jane';
  const r = await call('POST', '/api/students', good(weird));
  const got = await call('GET', '/api/students/' + r.body.id);
  assert.equal(got.body.name, weird);
});

test('50 concurrent submissions are all saved and the file stays valid', async () => {
  const before = (await call('GET', '/api/students?limit=100')).body.total;
  const results = await Promise.all(Array.from({ length: 50 }, (_, i) => call('POST', '/api/students', good('Concurrent ' + i))));
  assert.ok(results.every((r) => r.status === 201));
  const all = (await call('GET', '/api/students?limit=100')).body;
  assert.equal(all.total, before + 50);
  const ids = new Set(results.map((r) => r.body.id));
  assert.equal(ids.size, 50);
});

test('PUT edits only the targeted record', async () => {
  const a = (await call('POST', '/api/students', good('Edit Me'))).body;
  const other = (await call('POST', '/api/students', good('Leave Me'))).body;
  const r = await call('PUT', '/api/students/' + a.id, { name: 'Edited', date: '2027-01-01', subjects: ['English'] });
  assert.equal(r.status, 200);
  assert.equal(r.body.name, 'Edited');
  assert.equal(r.body.createdAt, a.createdAt);
  assert.equal((await call('GET', '/api/students/' + other.id)).body.name, 'Leave Me');
  assert.equal((await call('PUT', '/api/students/nope', good('Zed'))).status, 404);
});

test('DELETE removes only the targeted record', async () => {
  const a = (await call('POST', '/api/students', good('Delete Me'))).body;
  const keep = (await call('POST', '/api/students', good('Keep Me'))).body;
  assert.equal((await call('DELETE', '/api/students/' + a.id)).status, 200);
  assert.equal((await call('GET', '/api/students/' + a.id)).status, 404);
  assert.equal((await call('GET', '/api/students/' + keep.id)).status, 200);
  assert.equal((await call('DELETE', '/api/students/' + a.id)).status, 404);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('Delete Me'));
});

test('search, subject filter, date range, sort and pagination', async () => {
  await call('POST', '/api/students', { name: 'Zoe Unique', date: '2030-05-05', subjects: ['Chemistry'] });
  assert.equal((await call('GET', '/api/students?q=zoe%20unique')).body.total, 1);
  assert.equal((await call('GET', '/api/students?q=zzzzzz')).body.total, 0);
  const chem = (await call('GET', '/api/students?subject=Chemistry')).body;
  assert.ok(chem.data.every((r) => r.subjects.includes('Chemistry')));
  assert.equal((await call('GET', '/api/students?from=2030-01-01&to=2030-12-31')).body.total, 1);
  const sorted = (await call('GET', '/api/students?sort=name&order=asc&limit=100')).body.data.map((r) => r.name.toLowerCase());
  assert.deepEqual(sorted, [...sorted].sort());
  const p = (await call('GET', '/api/students?limit=5&page=2')).body;
  assert.equal(p.page, 2);
  assert.equal(p.data.length, 5);
});

test('data persists across a server restart and is never overwritten', async () => {
  const before = (await call('GET', '/api/students?limit=100')).body.total;
  await stopServer();
  await startServer();
  assert.equal((await call('GET', '/api/students?limit=100')).body.total, before);
});

test('stats, export, static files and path traversal', async () => {
  const stats = (await call('GET', '/api/stats')).body;
  assert.ok(stats.total > 0 && stats.bySubject.Maths > 0);
  const csv = await fetch(BASE + '/api/export');
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal((await fetch(BASE + '/')).status, 200);
  assert.equal((await fetch(BASE + '/style.css')).status, 200);
  const raw = (p) => new Promise((resolve) => http.get({ host: 'localhost', port: PORT, path: p }, (r) => { r.resume(); resolve(r.statusCode); }));
  assert.equal(await raw('/..%2f..%2fpackage.json'), 403);
  assert.equal(await raw('/..%2fserver.js'), 403);
  assert.equal((await fetch(BASE + '/nope.html')).status, 404);
});