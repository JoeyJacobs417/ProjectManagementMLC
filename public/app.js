// Gedeeld frontend-script: auth-check, helpers, topbar render, toasts, NL feestdagen.

export async function apiGet(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (r.status === 401) { location.href = '/login.html'; throw new Error('not authenticated'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
  return r.json();
}

export async function apiSend(url, method, body, isMultipart = false) {
  const init = { method, credentials: 'same-origin' };
  if (isMultipart) {
    init.body = body;
  } else if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const r = await fetch(url, init);
  if (r.status === 401) { location.href = '/login.html'; throw new Error('not authenticated'); }
  let data = {};
  try { data = await r.json(); } catch {}
  if (!r.ok) throw new Error(data.error || r.statusText);
  return data;
}

export function toast(message, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

export function percentageBadgeClass(pct) {
  if (pct >= 100) return 'badge-red';
  if (pct >= 80) return 'badge-orange';
  return 'badge-green';
}
export function progressBarClass(pct) {
  if (pct >= 100) return 'red';
  if (pct >= 80) return 'orange';
  return 'green';
}

export const STATUS_OPTIONS = [
  { value: 'in_progress', label: 'In progress' },
  { value: 'on_hold',     label: 'On hold' },
  { value: 'done',        label: 'Done' },
  { value: 'future',      label: 'Future' },
  { value: 'recurring',   label: 'Recurring' },
];
export function statusLabel(value) {
  const opt = STATUS_OPTIONS.find((o) => o.value === value);
  return opt ? opt.label : value;
}

export const MODULE_OPTIONS = ['PowerImprove', 'PowerClass', 'PowerText', 'PowerImage', 'PowerRelate', 'Project'];

// Sentiment ("stoplicht") — proactief waardeoordeel van de PM over het projectverloop.
export const SENTIMENT_OPTIONS = [
  { value: 'green',  label: 'Groen',  color: '#047857' },
  { value: 'orange', label: 'Oranje', color: '#b45309' },
  { value: 'red',    label: 'Rood',   color: '#b91c1c' },
];
export function sentimentMeta(value) {
  return SENTIMENT_OPTIONS.find((o) => o.value === value) || null;
}
export function sentimentLabel(value) {
  const m = sentimentMeta(value);
  return m ? m.label : '—';
}
// Gekleurde stip; optioneel met label erachter.
export function sentimentDot(value, withLabel = false) {
  const m = sentimentMeta(value);
  if (!m) return '<span class="subtle">—</span>';
  const dot = `<span title="${m.label}" style="display:inline-block; width:.7rem; height:.7rem; border-radius:50%; background:${m.color}; vertical-align:middle"></span>`;
  return withLabel ? `${dot} <span style="color:${m.color}; font-weight:600">${m.label}</span>` : dot;
}

export function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).split('-');
  return `${d}-${m}-${y}`;
}

export function fmtDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('nl-NL', { dateStyle: 'short', timeStyle: 'short' });
}

export function daysFromNow(iso) {
  if (!iso) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return null;
  target.setHours(0, 0, 0, 0);
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

export function deadlineBadge(iso) {
  const d = daysFromNow(iso);
  if (d === null) return '';
  if (d < 0) return `<span class="badge badge-red" title="Deadline verlopen">⚠ ${fmtDate(iso)} (${-d}d over)</span>`;
  if (d <= 7) return `<span class="badge badge-red">⏰ ${fmtDate(iso)} (${d}d)</span>`;
  if (d <= 21) return `<span class="badge badge-orange">⏰ ${fmtDate(iso)} (${d}d)</span>`;
  return `<span class="badge badge-blue">${fmtDate(iso)} (${d}d)</span>`;
}

export function fmtEuro(amount) {
  const rounded = Math.round(Number(amount) || 0);
  return '€' + rounded.toLocaleString('nl-NL', { maximumFractionDigits: 0 });
}

// ── Nederlandse feestdagen ──────────────────────────────────────────
function calculateEaster(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}
function isoOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
const _holidayCache = new Map();
export function dutchHolidaysForYear(year) {
  if (_holidayCache.has(year)) return _holidayCache.get(year);
  const out = [];
  out.push({ date: `${year}-01-01`, name: 'Nieuwjaarsdag' });
  const k = new Date(year, 3, 27);
  if (k.getDay() === 0) k.setDate(26);
  out.push({ date: isoOf(k), name: 'Koningsdag' });
  const easter = calculateEaster(year);
  const ep2 = new Date(easter); ep2.setDate(ep2.getDate() + 1);
  const hem = new Date(easter); hem.setDate(hem.getDate() + 39);
  const pin2 = new Date(easter); pin2.setDate(pin2.getDate() + 50);
  out.push({ date: isoOf(ep2), name: 'Tweede Paasdag' });
  out.push({ date: isoOf(hem), name: 'Hemelvaartsdag' });
  out.push({ date: isoOf(pin2), name: 'Tweede Pinksterdag' });
  out.push({ date: `${year}-12-25`, name: 'Eerste Kerstdag' });
  out.push({ date: `${year}-12-26`, name: 'Tweede Kerstdag' });
  _holidayCache.set(year, out);
  return out;
}
const _holidayDates = new Map();
function holidayDateSetFor(year) {
  if (_holidayDates.has(year)) return _holidayDates.get(year);
  const set = new Set(dutchHolidaysForYear(year).map((h) => h.date));
  _holidayDates.set(year, set);
  return set;
}
export function isDutchHoliday(iso) {
  if (!iso || iso.length < 4) return false;
  const year = Number(iso.slice(0, 4));
  return holidayDateSetFor(year).has(iso);
}
export function holidaysBetween(startIso, endIso) {
  if (startIso > endIso) return [];
  const out = [];
  const startYear = Number(startIso.slice(0, 4));
  const endYear = Number(endIso.slice(0, 4));
  for (let y = startYear; y <= endYear; y++) {
    for (const h of dutchHolidaysForYear(y)) {
      if (h.date >= startIso && h.date <= endIso) out.push(h);
    }
  }
  return out;
}

const ACTION_LABELS = {
  created: 'Project aangemaakt',
  name_changed: 'Naam gewijzigd',
  status_changed: 'Status gewijzigd',
  available_hours_changed: 'Beschikbare uren aangepast',
  hourly_rate_changed: 'Uurtarief aangepast',
  module_changed: 'Module gewijzigd',
  modules_changed: 'Modules gewijzigd',
  manager_changed: 'Projectmanager gewijzigd',
  deadline_changed: 'Deadline gewijzigd',
  start_date_changed: 'Startdatum gewijzigd',
  client_changed: 'Klant gewijzigd',
  poc_changed: 'POC-status gewijzigd',
  sentiment_changed: 'Sentiment gewijzigd',
  feature_requests_changed: 'Feature requests bijgewerkt',
  team_added: 'Teamlid toegevoegd',
  team_removed: 'Teamlid verwijderd',
  note_added: 'Notitie toegevoegd',
  note_deleted: 'Notitie verwijderd',
  pdf_deleted: 'Offerte-PDF verwijderd',
  pdf_uploaded: 'Offerte-PDF geüpload',
};

export function activityDescription(entry) {
  const label = ACTION_LABELS[entry.action] || entry.action;
  const d = entry.details || {};
  if (entry.action === 'status_changed') return `${label}: ${statusLabel(d.from)} → ${statusLabel(d.to)}`;
  if (entry.action === 'available_hours_changed' || entry.action === 'hourly_rate_changed') return `${label}: ${d.from} → ${d.to}`;
  if (entry.action === 'name_changed' || entry.action === 'module_changed') return `${label}: "${d.from || '—'}" → "${d.to || '—'}"`;
  if (entry.action === 'modules_changed') {
    const f = Array.isArray(d.from) ? d.from.join(', ') : '—';
    const t = Array.isArray(d.to) ? d.to.join(', ') : '—';
    return `${label}: ${f || '—'} → ${t || '—'}`;
  }
  if (entry.action === 'deadline_changed' || entry.action === 'start_date_changed') {
    return `${label}: ${d.from ? fmtDate(d.from) : '—'} → ${d.to ? fmtDate(d.to) : '—'}`;
  }
  if (entry.action === 'team_added' || entry.action === 'team_removed') return `${label}: ${d.name || ''}`;
  if (entry.action === 'poc_changed') return `${label}: ${d.to ? 'Ja' : 'Nee'}`;
  if (entry.action === 'sentiment_changed') return `${label}: ${sentimentLabel(d.from)} → ${sentimentLabel(d.to)}`;
  if (entry.action === 'pdf_uploaded') return `${label}: ${d.filename || ''}`;
  return label;
}

// Rode balk op elke pagina als de Moneybird-sync niet te vertrouwen is.
async function showSyncWarning(topbar) {
  let status;
  try { status = await apiGet('/api/sync-log'); } catch { return; }
  if (status.level === 'ok') return;
  const red = status.level === 'error';
  const shown = status.problems.slice(0, 3);
  const more = status.problems.length - shown.length;
  const bar = document.createElement('div');
  bar.setAttribute('role', 'alert');
  bar.style.cssText = `padding:.75rem 1.25rem; font-size:.92rem; color:#fff; background:${red ? '#b91c1c' : '#b45309'}`;
  bar.innerHTML = `<strong>${red ? '⚠ Let op: de uren in de tool kloppen mogelijk niet.' : 'Sync nog niet gecontroleerd.'}</strong>
    ${shown.map((p) => `<div>${escapeHtml(p)}</div>`).join('')}
    <a href="/logboek.html" style="color:#fff; text-decoration:underline">${more > 0 ? `Nog ${more} meer — ` : ''}Bekijk het logboek</a>`;
  topbar.after(bar);
}

export async function renderTopbar(activePath) {
  const me = await apiGet('/api/auth/me').catch(() => null);
  if (!me) return null;
  const isAdmin = me.user.role === 'admin';
  const links = [
    { href: '/dashboard.html', label: 'Dashboard' },
    { href: '/projects.html', label: 'Projecten' },
    { href: '/planning.html', label: 'Planning' },
    { href: '/medewerkers.html', label: 'Medewerkers' },
    { href: '/logboek.html', label: 'Logboek' },
  ];
  if (isAdmin) links.push({ href: '/omzet.html', label: 'Omzet' });
  if (isAdmin) links.push({ href: '/admin-settings.html', label: 'Instellingen' });
  const topbar = document.getElementById('topbar');
  if (topbar) {
    topbar.innerHTML = `
      <div class="brand">
        <a href="/dashboard.html">
          <span class="brand-mark"></span>
          <span>Projectmanager</span>
        </a>
      </div>
      <nav class="nav">
        ${links.map((l) => `<a href="${l.href}" class="${activePath === l.href ? 'active' : ''}">${l.label}</a>`).join('')}
      </nav>
      <div class="user-info">
        <span>${escapeHtml(me.user.name)} (${me.user.role})</span>
        <button class="btn btn-ghost" id="logoutBtn">Uitloggen</button>
      </div>`;
    document.getElementById('logoutBtn').onclick = async () => {
      await apiSend('/api/auth/logout', 'POST');
      location.href = '/login.html';
    };
    showSyncWarning(topbar);
  }
  return me.user;
}
