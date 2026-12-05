'use strict';

/* ============ state & helpers ============ */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const SUBJECT_COLORS = ['var(--chip-0)', 'var(--chip-1)', 'var(--chip-2)', 'var(--chip-3)', 'var(--chip-4)'];
const state = { subjects: [], page: 1, deleteId: null, editId: null, loadSeq: 0 };

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const colorOf = (subject) => SUBJECT_COLORS[Math.max(0, state.subjects.indexOf(subject)) % SUBJECT_COLORS.length];
const initials = (name) => name.split(' ').filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const avatarBg = (name) => {
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `linear-gradient(135deg, hsl(${h} 70% 55%), hsl(${(h + 40) % 360} 70% 45%))`;
};
const fmtDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const tagsHtml = (subs) => `<div class="tags">${subs.map((s) => `<span class="tag" style="--c:${colorOf(s)}">${esc(s)}</span>`).join('')}</div>`;

const ICONS = {
  ok: '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>',
  err: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5v.5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  users: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 4.5a3.5 3.5 0 010 7M18 14c2 .8 3.5 2.8 3.5 6"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><path d="M12 3l10 18H2zM12 10v5M12 18v.5"/></svg>',
};

function toast(message, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = ICONS[type] + `<span>${esc(message)}</span>`;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 260); }, 3400);
}

async function api(path, options = {}) {
  const opts = { ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}) } };
  if (options.body) opts.body = JSON.stringify(options.body);
  let res;
  try { res = await fetch(path, opts); }
  catch { throw Object.assign(new Error('Cannot reach the server. Is it running?'), { network: true }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed.'), { fields: data.fields, status: res.status });
  return data;
}

/* ============ theme & mobile menu ============ */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('#themeLabel').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
  try { localStorage.setItem('theme', theme); } catch { /* storage unavailable */ }
}
let savedTheme = null;
try { savedTheme = localStorage.getItem('theme'); } catch { /* ignore */ }
applyTheme(savedTheme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#themeToggle').addEventListener('click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

function setMenu(open) {
  $('#sidebar').classList.toggle('open', open);
  $('#scrim').hidden = !open;
  $('#menuBtn').setAttribute('aria-expanded', String(open));
}
$('#menuBtn').addEventListener('click', () => setMenu(!$('#sidebar').classList.contains('open')));
$('#scrim').addEventListener('click', () => setMenu(false));

/* ============ forms ============ */
function formHtml(prefix, submitLabel, withCancel) {
  return `
    <div class="field" data-field="name">
      <label for="${prefix}-name">Full name</label>
      <input type="text" id="${prefix}-name" name="name" maxlength="80" placeholder="e.g. Aarav Sharma" autocomplete="off">
      <div class="error" role="alert"></div>
    </div>
    <div class="field" data-field="date">
      <label for="${prefix}-date">Date</label>
      <input type="date" id="${prefix}-date" name="date">
      <div class="error" role="alert"></div>
    </div>
    <div class="field" data-field="subjects">
      <span class="lbl">Subjects <span class="hint">- choose one or more</span></span>
      <div class="chips" role="group" aria-label="Subjects">
        ${state.subjects.map((s) => `<label class="chip" style="--c:${colorOf(s)}"><input type="checkbox" name="subjects" value="${esc(s)}"><span>${esc(s)}</span></label>`).join('')}
      </div>
      <div class="error" role="alert"></div>
    </div>
    <div class="form-actions">
      ${withCancel ? '<button type="button" class="btn btn-ghost" data-close>Cancel</button>' : '<button type="reset" class="btn btn-ghost">Clear</button>'}
      <button type="submit" class="btn btn-primary">${submitLabel}</button>
    </div>
    <div class="result"></div>`;
}

function readForm(form) {
  return {
    name: form.elements.name.value,
    date: form.elements.date.value,
    subjects: $$('input[name="subjects"]:checked', form).map((c) => c.value),
  };
}

function showErrors(form, fields = {}) {
  $$('.field', form).forEach((f) => {
    const msg = fields[f.dataset.field];
    f.classList.toggle('invalid', Boolean(msg));
    $('.error', f).textContent = msg || '';
  });
  const first = $('.field.invalid input', form);
  if (first) first.focus();
}

function clientValidate(v) {
  const errors = {};
  const name = v.name.trim();
  if (!name) errors.name = 'Name is required.';
  else if (name.length < 2) errors.name = 'Name must be at least 2 characters.';
  else if (/^[=+\-@]/.test(name)) errors.name = 'Name cannot start with = + - or @.';
  if (!v.date) errors.date = 'Date is required.';
  if (!v.subjects.length) errors.subjects = 'Select at least one subject.';
  return errors;
}

function busy(btn, on, label) {
  btn.disabled = on;
  btn.innerHTML = on ? '<span class="spin"></span> Saving...' : label;
}

function fillForm(form, rec) {
  form.elements.name.value = rec ? rec.name : '';
  form.elements.date.value = rec ? rec.date : todayISO();
  $$('input[name="subjects"]', form).forEach((c) => { c.checked = rec ? rec.subjects.includes(c.value) : false; });
  showErrors(form);
}

/* ---- add form ---- */
function setupAddForm() {
  const form = $('#addForm');
  form.innerHTML = formHtml('add', 'Save student', false);
  fillForm(form, null);
  form.addEventListener('reset', () => setTimeout(() => { fillForm(form, null); $('.result', form).innerHTML = ''; }));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const values = readForm(form);
    const errors = clientValidate(values);
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const btn = $('button[type="submit"]', form);
    busy(btn, true);
    try {
      const rec = await api('/api/students', { method: 'POST', body: values });
      toast(`${rec.name} saved to the CSV database.`);
      fillForm(form, null);
      $('.result', form).innerHTML = `<div class="banner">${ICONS.ok}<span>Saved ${esc(rec.name)}. <a class="link" href="#/records">View in records</a></span></div>`;
    } catch (err) {
      if (err.fields) showErrors(form, err.fields);
      toast(err.message, 'err');
    } finally { busy(btn, false, 'Save student'); }
  });
}

/* ---- edit modal ---- */
function openModal(id) { const m = $(id); m.hidden = false; document.body.style.overflow = 'hidden'; }
function closeModals() { $$('.modal').forEach((m) => { m.hidden = true; }); document.body.style.overflow = ''; }
document.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModals(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModals(); setMenu(false); } });

function setupEditForm() {
  const form = $('#editForm');
  form.innerHTML = formHtml('edit', 'Save changes', true);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const values = readForm(form);
    const errors = clientValidate(values);
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const btn = $('button[type="submit"]', form);
    busy(btn, true);
    try {
      const rec = await api(`/api/students/${state.editId}`, { method: 'PUT', body: values });
      closeModals();
      toast(`${rec.name} updated.`);
      loadRecords();
    } catch (err) {
      if (err.fields) showErrors(form, err.fields);
      toast(err.message, 'err');
      if (err.status === 404) { closeModals(); loadRecords(); }
    } finally { busy(btn, false, 'Save changes'); }
  });
}

/* ============ dashboard ============ */
async function loadDashboard() {
  const statsEl = $('#stats');
  statsEl.innerHTML = '<div class="stat"><div class="skeleton"><i></i></div></div>'.repeat(4);
  try {
    const [stats, recent] = await Promise.all([api('/api/stats'), api('/api/students?limit=5&sort=createdAt&order=desc')]);
    const cards = [
      ['Total students', stats.total], ['Dated this month', stats.thisMonth],
      ['Upcoming dates', stats.upcoming], ['Avg. subjects each', stats.avgSubjects],
    ];
    statsEl.innerHTML = cards.map(([l, v]) => `<div class="stat"><div class="label">${l}</div><div class="value" data-count="${v}">0</div></div>`).join('');
    $$('[data-count]', statsEl).forEach((el) => countUp(el, Number(el.dataset.count)));

    const max = Math.max(1, ...Object.values(stats.bySubject));
    $('#chartNote').textContent = `${Object.values(stats.bySubject).reduce((a, b) => a + b, 0)} enrolments`;
    $('#chart').innerHTML = state.subjects.map((s) => `
      <div class="bar-row"><span>${esc(s)}</span>
        <div class="bar-track"><div class="bar-fill" style="background:${colorOf(s)}" data-w="${(stats.bySubject[s] / max) * 100}"></div></div>
        <span class="num">${stats.bySubject[s]}</span></div>`).join('');
    requestAnimationFrame(() => requestAnimationFrame(() => $$('.bar-fill').forEach((b) => { b.style.width = b.dataset.w + '%'; })));

    $('#recent').innerHTML = recent.data.length
      ? recent.data.map((r) => `<li><span class="avatar" style="background:${avatarBg(r.name)}">${esc(initials(r.name))}</span>
          <div class="meta"><b>${esc(r.name)}</b><span>${esc(fmtDate(r.date))} · ${esc(r.subjects.join(', '))}</span></div></li>`).join('')
      : `<li class="state" style="width:100%"><div class="ico">${ICONS.users}</div><h3>No students yet</h3><a class="btn btn-primary" href="#/new">Add the first one</a></li>`;
  } catch (err) {
    statsEl.innerHTML = '';
    $('#chart').innerHTML = errorState(err.message, 'loadDashboard');
    $('#recent').innerHTML = '';
  }
}

function countUp(el, target) {
  const start = performance.now(); const dur = 700;
  const isInt = Number.isInteger(target);
  (function tick(now) {
    const p = Math.min(1, (now - start) / dur);
    const v = target * (1 - Math.pow(1 - p, 3));
    el.textContent = isInt ? Math.round(v) : v.toFixed(1);
    if (p < 1) requestAnimationFrame(tick);
  })(start);
}

function errorState(message, retryFn) {
  return `<div class="state"><div class="ico">${ICONS.alert}</div><h3>Something went wrong</h3><p>${esc(message)}</p>
    <button class="btn btn-primary" type="button" data-retry="${retryFn}">Try again</button></div>`;
}
document.addEventListener('click', (e) => {
  const r = e.target.closest('[data-retry]');
  if (r) ({ loadDashboard, loadRecords })[r.dataset.retry]();
});

/* ============ records ============ */
function currentQuery() {
  const [sort, order] = $('#fSort').value.split(':');
  const p = new URLSearchParams({ page: state.page, limit: 8, sort, order });
  if ($('#fSearch').value.trim()) p.set('q', $('#fSearch').value.trim());
  if ($('#fSubject').value) p.set('subject', $('#fSubject').value);
  if ($('#fFrom').value) p.set('from', $('#fFrom').value);
  if ($('#fTo').value) p.set('to', $('#fTo').value);
  return p;
}

async function loadRecords() {
  const seq = ++state.loadSeq;
  const rows = $('#rows'); const stateEl = $('#tableState');
  stateEl.innerHTML = '<div class="skeleton"><i></i><i></i><i></i><i></i></div>';
  $('#tableWrap').hidden = true; $('#pager').innerHTML = '';
  try {
    const res = await api('/api/students?' + currentQuery());
    if (seq !== state.loadSeq) return; // a newer request superseded this one
    state.page = res.page;
    if (!res.data.length) {
      const filtered = [...currentQuery().keys()].some((k) => ['q', 'subject', 'from', 'to'].includes(k));
      stateEl.innerHTML = `<div class="state"><div class="ico">${ICONS.users}</div>
        <h3>${filtered ? 'No matching records' : 'No student records yet'}</h3>
        <p>${filtered ? 'Try a different search or clear the filters.' : 'Add your first student and it will be saved to the CSV file.'}</p>
        ${filtered ? '<button class="btn btn-ghost" type="button" id="emptyReset">Clear filters</button>' : '<a class="btn btn-primary" href="#/new">Add student</a>'}</div>`;
      const er = $('#emptyReset'); if (er) er.addEventListener('click', resetFilters);
      return;
    }
    stateEl.innerHTML = '';
    $('#tableWrap').hidden = false;
    rows.innerHTML = res.data.map((r, i) => `
      <tr style="animation-delay:${i * 35}ms" data-id="${esc(r.id)}">
        <td data-label="Student"><div class="who"><span class="avatar" style="background:${avatarBg(r.name)}">${esc(initials(r.name))}</span>
          <div>${esc(r.name)}<small>ID ${esc(r.id.slice(0, 8))}</small></div></div></td>
        <td data-label="Date">${esc(fmtDate(r.date))}</td>
        <td data-label="Subjects">${tagsHtml(r.subjects)}</td>
        <td data-label="Actions"><div class="actions">
          <button class="icon-btn edit" type="button" data-edit="${esc(r.id)}" aria-label="Edit ${esc(r.name)}" title="Edit">${ICONS.edit}</button>
          <button class="icon-btn danger" type="button" data-del="${esc(r.id)}" aria-label="Delete ${esc(r.name)}" title="Delete">${ICONS.trash}</button></div></td>
      </tr>`).join('');
    renderPager(res);
    state.rowsCache = Object.fromEntries(res.data.map((r) => [r.id, r]));
  } catch (err) {
    if (seq !== state.loadSeq) return;
    stateEl.innerHTML = errorState(err.message, 'loadRecords');
  }
}

function renderPager(res) {
  const from = (res.page - 1) * res.limit + 1;
  const to = Math.min(res.total, res.page * res.limit);
  $('#pager').innerHTML = `<span class="muted">Showing ${from}-${to} of ${res.total}</span>
    <div class="btns"><button class="btn btn-ghost" type="button" data-page="${res.page - 1}" ${res.page <= 1 ? 'disabled' : ''}>Previous</button>
    <span class="muted" style="align-self:center">Page ${res.page} / ${res.pages}</span>
    <button class="btn btn-ghost" type="button" data-page="${res.page + 1}" ${res.page >= res.pages ? 'disabled' : ''}>Next</button></div>`;
}

function resetFilters() {
  $('#filters').reset();
  $('#fSort').value = 'createdAt:desc';
  state.page = 1; loadRecords();
}

function setupRecords() {
  $('#fSubject').innerHTML += state.subjects.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
  let timer;
  $('#filters').addEventListener('submit', (e) => e.preventDefault());
  $('#fSearch').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.page = 1; loadRecords(); }, 250); });
  ['#fSubject', '#fFrom', '#fTo', '#fSort'].forEach((s) => $(s).addEventListener('change', () => { state.page = 1; loadRecords(); }));
  $('#fReset').addEventListener('click', resetFilters);

  $('#pager').addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (b && !b.disabled) { state.page = Number(b.dataset.page); loadRecords(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
  });

  $('#rows').addEventListener('click', async (e) => {
    const edit = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    if (edit) {
      const rec = state.rowsCache[edit.dataset.edit];
      state.editId = rec.id;
      fillForm($('#editForm'), rec);
      openModal('#editModal');
      $('#edit-name').focus();
    }
    if (del) {
      const rec = state.rowsCache[del.dataset.del];
      state.deleteId = rec.id;
      $('#delText').textContent = `${rec.name} will be permanently removed from the CSV file. This cannot be undone.`;
      openModal('#deleteModal');
    }
  });

  $('#delConfirm').addEventListener('click', async () => {
    const btn = $('#delConfirm');
    btn.disabled = true; btn.textContent = 'Deleting...';
    try {
      await api(`/api/students/${state.deleteId}`, { method: 'DELETE' });
      toast('Record deleted.');
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      btn.disabled = false; btn.textContent = 'Delete';
      closeModals(); loadRecords();
    }
  });
}

/* ============ router ============ */
const VIEWS = {
  dashboard: { title: 'Dashboard', sub: 'A quick overview of your student records.', load: loadDashboard },
  records: { title: 'Records', sub: 'Search, filter, edit and delete records.', load: loadRecords },
  new: { title: 'Add student', sub: 'New entries are written straight to the CSV database.', load: () => { $('#add-name').focus({ preventScroll: true }); } },
};

function route() {
  const key = location.hash.replace('#/', '') || 'dashboard';
  const name = VIEWS[key] ? key : 'dashboard';
  Object.keys(VIEWS).forEach((k) => { $('#view-' + k).hidden = k !== name; });
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
  $('#pageTitle').textContent = VIEWS[name].title;
  $('#pageSub').textContent = VIEWS[name].sub;
  document.title = `${VIEWS[name].title} - DoubleClick`;
  setMenu(false);
  VIEWS[name].load();
}

/* ============ boot ============ */
(async function init() {
  try {
    state.subjects = (await api('/api/meta')).subjects;
  } catch (err) {
    document.querySelector('#content').innerHTML = errorState(err.message, 'init');
    document.addEventListener('click', (e) => { if (e.target.closest('[data-retry="init"]')) location.reload(); });
    return;
  }
  setupAddForm(); setupEditForm(); setupRecords();
  window.addEventListener('hashchange', route);
  route();
})();