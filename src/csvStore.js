'use strict';

/**
 * CSV-backed record store.
 *
 *  - Every operation re-reads the file, so manual edits to the CSV are picked up.
 *  - All writes run through a single in-process queue (a mutex), so concurrent
 *    requests are applied one after another and never interleave.
 *  - Writes go to a temp file first and are then renamed over the real file,
 *    so a crash mid-write can never leave a half-written CSV.
 *  - Every record gets a unique ID (UUID).
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const COLUMNS = ['id', 'name', 'date', 'subjects', 'createdAt', 'updatedAt'];
const SUBJECT_SEPARATOR = ';';

/* ---------- CSV encoding / decoding (RFC 4180) ---------- */

function escapeCell(value) {
  const s = value === undefined || value === null ? '' : String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function serialize(records) {
  const lines = [COLUMNS.join(',')];
  for (const r of records) {
    lines.push(COLUMNS.map((c) => escapeCell(c === 'subjects' ? r.subjects.join(SUBJECT_SEPARATOR) : r[c])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function parseRows(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM (Excel adds one)
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

function parse(text) {
  const rows = parseRows(text);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim());
  const records = [];
  for (const cells of rows.slice(1)) {
    const obj = {};
    header.forEach((h, i) => { obj[h] = cells[i] === undefined ? '' : cells[i]; });
    if (!obj.name && !obj.date) continue;
    records.push({
      id: obj.id || crypto.randomUUID(),
      name: obj.name || '',
      date: obj.date || '',
      subjects: (obj.subjects || '').split(SUBJECT_SEPARATOR).map((s) => s.trim()).filter(Boolean),
      createdAt: obj.createdAt || new Date().toISOString(),
      updatedAt: obj.updatedAt || obj.createdAt || new Date().toISOString(),
    });
  }
  return records;
}

/* ---------- Store ---------- */

class CsvStore {
  constructor(filePath) {
    this.file = path.resolve(filePath);
    this.queue = Promise.resolve();
  }

  /** Create the folder and a header-only CSV if nothing exists yet. */
  async init() {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    try {
      await fs.access(this.file);
    } catch {
      await fs.writeFile(this.file, serialize([]), 'utf8');
    }
  }

  async _read() {
    try {
      return parse(await fs.readFile(this.file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  async _write(records) {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, serialize(records), 'utf8');
    // Windows can briefly refuse a rename if antivirus/Excel touches the file: retry.
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tmp, this.file);
        return;
      } catch (err) {
        if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
          await fs.rm(tmp, { force: true });
          throw err;
        }
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
      }
    }
  }

  /** Run fn(records) exclusively; if it returns {records}, persist them. */
  _exclusive(fn) {
    const run = this.queue.then(async () => {
      const records = await this._read();
      const outcome = await fn(records);
      if (outcome && outcome.records) await this._write(outcome.records);
      return outcome ? outcome.result : undefined;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  all() {
    return this.queue.then(() => this._read());
  }

  async get(id) {
    return (await this.all()).find((r) => r.id === id) || null;
  }

  create(data) {
    return this._exclusive((records) => {
      const now = new Date().toISOString();
      const record = { id: crypto.randomUUID(), ...data, createdAt: now, updatedAt: now };
      return { records: [...records, record], result: record };
    });
  }

  update(id, data) {
    return this._exclusive((records) => {
      const idx = records.findIndex((r) => r.id === id);
      if (idx === -1) return { result: null };
      const updated = { ...records[idx], ...data, id, createdAt: records[idx].createdAt, updatedAt: new Date().toISOString() };
      const next = records.slice();
      next[idx] = updated;
      return { records: next, result: updated };
    });
  }

  remove(id) {
    return this._exclusive((records) => {
      const next = records.filter((r) => r.id !== id);
      if (next.length === records.length) return { result: false };
      return { records: next, result: true };
    });
  }

  async rawCsv() {
    await this.queue;
    try {
      return await fs.readFile(this.file, 'utf8');
    } catch {
      return serialize([]);
    }
  }
}

module.exports = { CsvStore, parse, serialize, COLUMNS };