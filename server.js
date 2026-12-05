'use strict';

/**
 * Student Records Manager - zero-dependency Node.js server.
 * Serves the frontend from /public and a JSON API backed by a CSV file.
 */

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { CsvStore } = require('./src/csvStore');
const { validateStudent, ValidationError, SUBJECTS } = require('./src/validate');

// Optional .env support (no dependency needed)
try {
  const envFile = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
  for (const line of envFile.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
} catch { /* no .env file - fine */ }

const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'students.csv');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 100 * 1024;

const store = new CsvStore(DATA_FILE);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

/* ---------- helpers ---------- */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = (req.headers['content-type'] || '').toLowerCase();
    if (!type.includes('application/json')) {
      return reject(Object.assign(new Error('Content-Type must be application/json.'), { status: 415 }));
    }
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function toPublic(r) {
  return { id: r.id, name: r.name, date: r.date, subjects: r.subjects, createdAt: r.createdAt, updatedAt: r.updatedAt };
}

function listStudents(records, q) {
  const search = (q.get('q') || '').trim().toLowerCase();
  const subject = q.get('subject') || '';
  const from = q.get('from') || '';
  const to = q.get('to') || '';
  const sort = ['name', 'date', 'createdAt'].includes(q.get('sort')) ? q.get('sort') : 'createdAt';
  const order = q.get('order') === 'asc' ? 1 : -1;
  const limit = Math.min(Math.max(parseInt(q.get('limit'), 10) || 10, 1), 100);

  let rows = records.filter((r) => {
    if (search && !(r.name.toLowerCase().includes(search) || r.subjects.some((s) => s.toLowerCase().includes(search)) || r.date.includes(search))) return false;
    if (subject && !r.subjects.includes(subject)) return false;
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    return true;
  });

  rows.sort((a, b) => {
    const x = String(a[sort]).toLowerCase();
    const y = String(b[sort]).toLowerCase();
    return (x < y ? -1 : x > y ? 1 : 0) * order;
  });

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(parseInt(q.get('page'), 10) || 1, 1), pages);
  rows = rows.slice((page - 1) * limit, page * limit);
  return { data: rows.map(toPublic), total, page, pages, limit };
}

function buildStats(records) {
  const bySubject = Object.fromEntries(SUBJECTS.map((s) => [s, 0]));
  for (const r of records) for (const s of r.subjects) if (s in bySubject) bySubject[s]++;
  const today = new Date().toISOString().slice(0, 10);
  const monthPrefix = today.slice(0, 7);
  const enrolments = Object.values(bySubject).reduce((a, b) => a + b, 0);
  return {
    total: records.length,
    thisMonth: records.filter((r) => r.date.startsWith(monthPrefix)).length,
    upcoming: records.filter((r) => r.date >= today).length,
    avgSubjects: records.length ? Math.round((enrolments / records.length) * 10) / 10 : 0,
    bySubject,
  };
}

/* ---------- API router ---------- */

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', 'students', ':id']
  const resource = parts[1];
  const id = parts[2];
  const method = req.method;

  if (resource === 'health' && method === 'GET') {
    return sendJson(res, 200, { status: 'ok', file: path.basename(DATA_FILE) });
  }
  if (resource === 'meta' && method === 'GET') {
    return sendJson(res, 200, { subjects: SUBJECTS });
  }
  if (resource === 'stats' && method === 'GET') {
    return sendJson(res, 200, buildStats(await store.all()));
  }
  if (resource === 'export' && method === 'GET') {
    const csv = await store.rawCsv();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="students.csv"',
      'Cache-Control': 'no-store',
    });
    return res.end('\ufeff' + csv);
  }

  if (resource === 'students') {
    if (!id && method === 'GET') return sendJson(res, 200, listStudents(await store.all(), url.searchParams));
    if (!id && method === 'POST') {
      const record = await store.create(validateStudent(await readJson(req)));
      return sendJson(res, 201, toPublic(record));
    }
    if (id && method === 'GET') {
      const record = await store.get(id);
      return record ? sendJson(res, 200, toPublic(record)) : sendJson(res, 404, { error: 'Record not found.' });
    }
    if (id && method === 'PUT') {
      const record = await store.update(id, validateStudent(await readJson(req)));
      return record ? sendJson(res, 200, toPublic(record)) : sendJson(res, 404, { error: 'Record not found.' });
    }
    if (id && method === 'DELETE') {
      const ok = await store.remove(id);
      return ok ? sendJson(res, 200, { deleted: true, id }) : sendJson(res, 404, { error: 'Record not found.' });
    }
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  return sendJson(res, 404, { error: 'Unknown API endpoint.' });
}

/* ---------- static files ---------- */

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405); return res.end();
  }
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); return res.end('Forbidden');
  }
  try {
    const stat = await fsp.stat(file);
    if (!stat.isFile()) throw new Error('not a file');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

/* ---------- server ---------- */

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (err) {
    if (err instanceof ValidationError) return sendJson(res, 422, { error: 'Please fix the highlighted fields.', fields: err.errors });
    if (err.status) return sendJson(res, err.status, { error: err.message });
    console.error(err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong on the server.' });
    else res.end();
  }
});

store.init().then(() => {
  server.listen(PORT, () => {
    console.log(`\n  Student Records Manager running at http://localhost:${PORT}`);
    console.log(`  Database file: ${store.file}\n`);
  });
}).catch((err) => {
  console.error('Could not initialise the CSV database:', err);
  process.exit(1);
});

module.exports = { server, store };