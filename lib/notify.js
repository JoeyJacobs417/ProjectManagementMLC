// Drempel-, inactiviteits-, deadline- en rapportage-mails via Resend.
// Per ontvanger gepersonaliseerde aanhef via {greeting} placeholder.
import { Resend } from 'resend';
import {
  getSettings,
  isAlertSent,
  recordAlertSent,
  isInactivityAlertSent,
  recordInactivityAlert,
  isDeadlineAlertSent,
  recordDeadlineAlert,
  listTimeEntries,
  listTimeEntriesBatch,
  listProjects,
  listUsers,
  getUserById,
  wasReportSentToday,
  recordReportSent,
  getLastReportSentDate,
  getCachedMoneybirdUsers,
  setCachedMoneybirdUsers,
  getRecentMoneybirdEntries,
} from './db.js';
import { ROLE_ADMIN } from './auth.js';
import { fetchUsers } from './moneybird.js';

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}
function fmtDate(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).split('-');
  return `${d}-${m}-${y}`;
}
function firstNameOf(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return '';
  return trimmed.split(/\s+/)[0];
}
function renderTemplate(template, vars) {
  let s = String(template || '');
  // {greeting} → "Hi <voornaam>" of "Hi" als geen voornaam
  const greeting = vars.recipient_firstname
    ? `Hi ${vars.recipient_firstname}`
    : 'Hi';
  s = s.replace(/\{greeting\}/g, greeting);
  return s.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : ''));
}

// ── Default mailteksten (NL — gebruiken {greeting} voor personalisatie) ──
export const DEFAULT_TEMPLATES = {
  threshold_warning: {
    subject: '[Projectmanager] Update — {project_name} op {percentage}%',
    body: `<h2>Update: {project_name} zit op {percentage}% van de uren</h2>
<p>{greeting},</p>
<p>Het project <strong>{project_name}</strong> heeft op dit moment
<strong>{hours_used}</strong> van de <strong>{available_hours}</strong>
beschikbare uren verbruikt (<strong>{percentage}%</strong>).</p>`,
  },
  threshold_critical: {
    subject: '[Projectmanager] Update — {project_name} op {percentage}%',
    body: `<h2>Update: {project_name} zit op {percentage}% van de uren</h2>
<p>{greeting},</p>
<p>Het project <strong>{project_name}</strong> heeft op dit moment
<strong>{hours_used}</strong> van de <strong>{available_hours}</strong>
beschikbare uren verbruikt (<strong>{percentage}%</strong>).</p>`,
  },
  threshold_exceeded: {
    subject: '[Projectmanager] Update — {project_name}',
    body: `<h2>Update: {project_name}</h2>
<p>{greeting},</p>
<p>Het project <strong>{project_name}</strong> heeft op dit moment
<strong>{hours_used}</strong> van de <strong>{available_hours}</strong>
beschikbare uren verbruikt (<strong>{percentage}%</strong>).</p>`,
  },
  inactivity: {
    subject: '[Projectmanager] Uren na pauze — {project_name} ({user_name})',
    body: `<h2>Uren na lange pauze op project {project_name}</h2>
<p>{greeting},</p>
<p><strong>{user_name}</strong> heeft op <strong>{returning_date}</strong> weer uren
({hours}) geschreven op project <strong>{project_name}</strong>, na <strong>{days_since} dagen</strong> inactiviteit.</p>
<p>Drempel voor deze melding staat ingesteld op {threshold} dagen.</p>`,
  },
  deadline_approaching: {
    subject: '[Projectmanager] Deadline over {days_until} dagen — {project_name}',
    body: `<h2>Deadline nadert: {project_name}</h2>
<p>{greeting},</p>
<p>De deadline van project <strong>{project_name}</strong> is op
<strong>{deadline_date}</strong> — dat is over <strong>{days_until} dagen</strong>.</p>
<p>{deadline_description}</p>`,
  },
  deadline_passed: {
    subject: '[Projectmanager] Deadline verlopen — {project_name}',
    body: `<h2>Deadline verlopen: {project_name}</h2>
<p>{greeting},</p>
<p>De deadline van project <strong>{project_name}</strong>
({deadline_date}) is <strong>{days_overdue} dagen geleden</strong> verlopen.</p>
<p>{deadline_description}</p>`,
  },
};

// ── Default mailteksten (EN — voor contactpersonen die language='en' hebben) ──
export const DEFAULT_TEMPLATES_EN = {
  threshold_warning: {
    subject: '[Projectmanager] Update — {project_name} at {percentage}%',
    body: `<h2>Update: {project_name} is at {percentage}% of its hours</h2>
<p>{greeting},</p>
<p>The project <strong>{project_name}</strong> has currently used
<strong>{hours_used}</strong> of the <strong>{available_hours}</strong>
available hours (<strong>{percentage}%</strong>).</p>`,
  },
  threshold_critical: {
    subject: '[Projectmanager] Update — {project_name} at {percentage}%',
    body: `<h2>Update: {project_name} is at {percentage}% of its hours</h2>
<p>{greeting},</p>
<p>The project <strong>{project_name}</strong> has currently used
<strong>{hours_used}</strong> of the <strong>{available_hours}</strong>
available hours (<strong>{percentage}%</strong>).</p>`,
  },
  threshold_exceeded: {
    subject: '[Projectmanager] Update — {project_name}',
    body: `<h2>Update: {project_name}</h2>
<p>{greeting},</p>
<p>The project <strong>{project_name}</strong> has currently used
<strong>{hours_used}</strong> of the <strong>{available_hours}</strong>
available hours (<strong>{percentage}%</strong>).</p>`,
  },
  inactivity: {
    subject: '[Projectmanager] Hours after pause — {project_name} ({user_name})',
    body: `<h2>Hours after long pause on project {project_name}</h2>
<p>{greeting},</p>
<p><strong>{user_name}</strong> wrote hours ({hours}) on project <strong>{project_name}</strong>
again on <strong>{returning_date}</strong>, after <strong>{days_since} days</strong> of inactivity.</p>
<p>Threshold for this notification is set to {threshold} days.</p>`,
  },
  deadline_approaching: {
    subject: '[Projectmanager] Deadline in {days_until} days — {project_name}',
    body: `<h2>Deadline approaching: {project_name}</h2>
<p>{greeting},</p>
<p>The deadline of project <strong>{project_name}</strong> is on
<strong>{deadline_date}</strong> — that is in <strong>{days_until} days</strong>.</p>
<p>{deadline_description}</p>`,
  },
  deadline_passed: {
    subject: '[Projectmanager] Deadline expired — {project_name}',
    body: `<h2>Deadline expired: {project_name}</h2>
<p>{greeting},</p>
<p>The deadline of project <strong>{project_name}</strong>
({deadline_date}) expired <strong>{days_overdue} days ago</strong>.</p>
<p>{deadline_description}</p>`,
  },
};

function templateFor(settings, name, lang = 'nl') {
  const langKey = lang === 'en' ? `${name}_en` : name;
  const t = settings.mail_templates && settings.mail_templates[langKey];
  const defaults = lang === 'en' ? DEFAULT_TEMPLATES_EN : DEFAULT_TEMPLATES;
  const def = defaults[name] || DEFAULT_TEMPLATES[name];
  return {
    subject: (t && t.subject && t.subject.trim()) || def.subject,
    body: (t && t.body && t.body.trim()) || def.body,
  };
}

function levelFor(percentage, s) {
  if (percentage >= s.threshold_exceeded) return 'exceeded';
  if (percentage >= s.threshold_critical) return 'critical';
  if (percentage >= s.threshold_warning) return 'warning';
  return null;
}

export async function projectStats(project) {
  const entries = await listTimeEntries(project.id);
  const hoursUsed = entries.reduce((a, e) => a + (Number(e.hours) || 0), 0);
  const available = Number(project.available_hours) || 0;
  const pct = available > 0 ? Math.round((hoursUsed / available) * 1000) / 10 : 0;
  return { hoursUsed, available, percentage: pct };
}

// ── Moneybird user lookup (gecached) ─────────────────────────────────
async function getMoneybirdUserLookup() {
  try {
    const cached = await getCachedMoneybirdUsers();
    if (cached && typeof cached === 'object') {
      const m = new Map();
      for (const [id, info] of Object.entries(cached)) m.set(String(id), info);
      return m;
    }
  } catch {}
  try {
    const users = await fetchUsers();
    const map = new Map();
    const plain = {};
    if (Array.isArray(users)) {
      for (const u of users) {
        const id = String(u.id);
        const info = { name: u.name || '', email: u.email || '' };
        map.set(id, info);
        plain[id] = info;
      }
    }
    await setCachedMoneybirdUsers(plain);
    return map;
  } catch (err) {
    console.error('Kon Moneybird users niet ophalen:', err.message);
    return new Map();
  }
}

// ── Recipients met naam + taal (voor personalisatie) ────────────────
// Returns: [{ email, name, firstName, language }]
async function recipientsForPersonalized(project, settings, { includeOptedInContacts = false, includeTeam = false } = {}) {
  const out = [];
  const seen = new Set();
  function add(email, name, language = 'nl') {
    const e = String(email || '').trim().toLowerCase();
    if (!e || seen.has(e)) return;
    seen.add(e);
    const lang = String(language || 'nl').toLowerCase() === 'en' ? 'en' : 'nl';
    out.push({ email: String(email).trim(), name: name || '', firstName: firstNameOf(name), language: lang });
  }

  // Projectmanager (interne medewerker → NL)
  if (project.manager_id) {
    const pm = await getUserById(project.manager_id);
    if (pm?.email) add(pm.email, pm.name, pm.language || 'nl');
  }
  // Actieve admins → NL
  for (const u of await listUsers()) {
    if (u.role === ROLE_ADMIN && u.active && u.email) add(u.email, u.name);
  }
  // Team via Moneybird → NL
  if (includeTeam && Array.isArray(project.team) && project.team.length > 0) {
    const mbUsers = await getMoneybirdUserLookup();
    for (const t of project.team) {
      const info = mbUsers.get(String(t.moneybird_user_id));
      if (info && info.email) add(info.email, info.name || t.name);
    }
  }
  // Extra ontvangers (komma-string, zonder naam) → NL
  if (settings.notify_emails_extra) {
    for (const raw of settings.notify_emails_extra.split(',')) {
      const e = raw.trim();
      if (e) add(e, '');
    }
  }
  // Klantcontacten met opt-in — gebruiken hun ingestelde taal
  if (includeOptedInContacts && Array.isArray(project.contacts)) {
    for (const c of project.contacts) {
      if (c && c.receives_threshold_mails && c.email) add(c.email, c.name || '', c.language || 'nl');
    }
  }
  return out;
}

function getResend() {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) return null;
  return { client: new Resend(apiKey), from };
}

// Verstuurt per ontvanger een eigen mail met gepersonaliseerde body en taal.
// Returns aantal succesvol verstuurde mails.
async function sendPersonalized(recipients, settings, templateName, vars) {
  const setup = getResend();
  if (!setup || !recipients || recipients.length === 0) return 0;
  let ok = 0;
  for (const r of recipients) {
    const tpl = templateFor(settings, templateName, r.language || 'nl');
    const personalVars = { ...vars, recipient_firstname: r.firstName || '' };
    const subject = renderTemplate(tpl.subject, personalVars);
    const html = renderTemplate(tpl.body, personalVars);
    try {
      const res = await setup.client.emails.send({ from: setup.from, to: [r.email], subject, html });
      if (res) ok++;
    } catch (err) {
      console.error(`Mail naar ${r.email} mislukt:`, err.message);
    }
  }
  return ok;
}

// ── Drempel-mails (urenverbruik) ─────────────────────────────────────
export async function checkAndNotify(project) {
  const settings = await getSettings();
  const stats = await projectStats(project);
  if (!stats.available) return null;
  const level = levelFor(stats.percentage, settings);
  if (!level) return null;
  if (await isAlertSent(project.id, level)) return null;

  // Bij drempel-mails: PM + admins + extras + opt-in klantcontacten + team-leden uit Moneybird
  const recipients = await recipientsForPersonalized(project, settings, {
    includeOptedInContacts: true,
    includeTeam: true,
  });
  if (recipients.length === 0) return null;

  const vars = {
    project_name: escapeHtml(project.name),
    percentage: stats.percentage,
    hours_used: stats.hoursUsed.toFixed(1),
    available_hours: stats.available.toFixed(1),
    threshold_warning: settings.threshold_warning,
    threshold_critical: settings.threshold_critical,
    threshold_exceeded: settings.threshold_exceeded,
  };
  const sent = await sendPersonalized(recipients, settings, `threshold_${level}`, vars);
  if (sent === 0) return null;
  await recordAlertSent(project.id, level);
  return level;
}

// ── Inactiviteits-mails ──────────────────────────────────────────────
function dayOnly(iso) { return String(iso || '').slice(0, 10); }
function daysBetween(laterIso, earlierIso) {
  const later = new Date(laterIso).getTime();
  const earlier = new Date(earlierIso).getTime();
  if (Number.isNaN(later) || Number.isNaN(earlier)) return 0;
  return Math.floor((later - earlier) / (1000 * 60 * 60 * 24));
}

export async function checkInactivityAlerts(project, oldEntries, newEntries) {
  const settings = await getSettings();
  const threshold = Number(settings.inactivity_days) || 30;
  if (threshold <= 0) return [];

  const known = new Set(oldEntries.filter((e) => e.moneybird_id).map((e) => e.moneybird_id));
  const fresh = newEntries.filter((e) => e.moneybird_id && !known.has(e.moneybird_id));
  if (fresh.length === 0) return [];

  const lastByUser = new Map();
  for (const e of oldEntries) {
    if (!e.user_moneybird_id || !e.started_at) continue;
    const prev = lastByUser.get(e.user_moneybird_id);
    if (!prev || new Date(e.started_at) > new Date(prev)) {
      lastByUser.set(e.user_moneybird_id, e.started_at);
    }
  }

  const events = new Map();
  for (const e of fresh) {
    if (!e.user_moneybird_id || !e.started_at) continue;
    const lastIso = lastByUser.get(e.user_moneybird_id);
    if (!lastIso) continue;
    const gap = daysBetween(e.started_at, lastIso);
    if (gap < threshold) continue;
    const date = dayOnly(e.started_at);
    const key = `${e.user_moneybird_id}|${date}`;
    const ex = events.get(key);
    if (!ex || new Date(e.started_at) < new Date(ex.started_at)) {
      events.set(key, {
        user_moneybird_id: e.user_moneybird_id,
        user_name: e.user_name || 'Onbekend',
        returning_date: date,
        started_at: e.started_at,
        gap_days: gap,
        hours: (ex?.hours || 0) + (Number(e.hours) || 0),
      });
    } else { ex.hours += Number(e.hours) || 0; }
  }
  if (events.size === 0) return [];

  const recipients = await recipientsForPersonalized(project, settings);
  const sent = [];
  for (const evt of events.values()) {
    if (await isInactivityAlertSent(project.id, evt.user_moneybird_id, evt.returning_date)) continue;
    if (recipients.length === 0) continue;
    const vars = {
      project_name: escapeHtml(project.name),
      user_name: escapeHtml(evt.user_name),
      returning_date: fmtDate(evt.returning_date),
      days_since: evt.gap_days,
      hours: evt.hours.toFixed(1),
      threshold,
    };
    const okCount = await sendPersonalized(recipients, settings, 'inactivity', vars);
    if (okCount === 0) continue;
    await recordInactivityAlert(project.id, evt.user_moneybird_id, evt.returning_date);
    sent.push(evt);
  }
  return sent;
}

// ── Deadline-mails ───────────────────────────────────────────────────
function daysUntil(iso) {
  if (!iso) return null;
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const target = new Date(iso + 'T00:00:00Z');
  if (Number.isNaN(target.getTime())) return null;
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

// Verzamelt alle deadlines van een project: nieuwe deadlines-array of legacy enkel veld.
function projectDeadlines(project) {
  if (Array.isArray(project.deadlines) && project.deadlines.length > 0) {
    return project.deadlines
      .filter((d) => d && d.date)
      .map((d) => ({ date: String(d.date), description: String(d.description || '') }));
  }
  if (project.deadline) return [{ date: String(project.deadline), description: '' }];
  return [];
}

export async function checkDeadlineAlertForProject(project) {
  if (project.status === 'done') return null;
  const deadlines = projectDeadlines(project);
  if (deadlines.length === 0) return null;

  const settings = await getSettings();
  const threshold = Number(settings.deadline_alert_days) || 14;
  if (threshold <= 0) return null;

  const recipients = await recipientsForPersonalized(project, settings);
  if (recipients.length === 0) return null;

  const results = [];
  for (const d of deadlines) {
    const days = daysUntil(d.date);
    if (days === null) continue;
    // Dedup-key per deadline-datum, zodat elke deadline zijn eigen alert krijgt.
    const descSuffix = d.description ? ` — ${d.description}` : '';

    if (days < 0) {
      if (await isDeadlineAlertSent(project.id, d.date, 'passed')) continue;
      const vars = {
        project_name: escapeHtml(project.name),
        deadline_date: fmtDate(d.date),
        deadline_description: escapeHtml(d.description || ''),
        days_overdue: -days,
      };
      const okCount = await sendPersonalized(recipients, settings, 'deadline_passed', vars);
      if (okCount === 0) continue;
      await recordDeadlineAlert(project.id, d.date, 'passed');
      results.push('passed' + descSuffix);
    } else if (days <= threshold) {
      if (await isDeadlineAlertSent(project.id, d.date, 'approaching')) continue;
      const vars = {
        project_name: escapeHtml(project.name),
        deadline_date: fmtDate(d.date),
        deadline_description: escapeHtml(d.description || ''),
        days_until: days,
      };
      const okCount = await sendPersonalized(recipients, settings, 'deadline_approaching', vars);
      if (okCount === 0) continue;
      await recordDeadlineAlert(project.id, d.date, 'approaching');
      results.push('approaching' + descSuffix);
    }
  }
  return results.length > 0 ? results.join(', ') : null;
}

export async function checkAllDeadlines() {
  const projects = await listProjects();
  const sent = [];
  for (const p of projects) {
    try {
      const r = await checkDeadlineAlertForProject(p);
      if (r) sent.push({ project_id: p.id, kind: r });
    } catch (err) { console.error(`Deadline check faalde voor ${p.id}:`, err.message); }
  }
  return sent;
}

// ── Periodieke rapportage ────────────────────────────────────────────
function statusLabel(v) {
  return ({ in_progress: 'In progress', on_hold: 'On hold', done: 'Done', future: 'Future', recurring: 'Recurring' })[v] || v;
}
function pctColor(pct) { if (pct >= 100) return '#b91c1c'; if (pct >= 80) return '#b45309'; return '#047857'; }
function sentimentCellHtml(v) {
  const map = { green: ['#047857', 'Groen'], orange: ['#b45309', 'Oranje'], red: ['#b91c1c', 'Rood'] };
  const m = map[v];
  if (!m) return '<span style="color:#94a3b8">—</span>';
  return `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${m[0]};vertical-align:middle"></span> <span style="color:${m[0]};font-weight:600">${m[1]}</span>`;
}

// ── Forecast-berekening (server-side variant van dashboard.html) ─────
const AVG_HOURLY_RATE = 145;

function toIso(d) { return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
function fmtEuro(n) {
  const v = Number(n) || 0;
  return '€ ' + Math.round(v).toLocaleString('nl-NL');
}

function easterSundayInYear(year) {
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
const _holidayCache = new Map();
function dutchHolidaysForYear(year) {
  if (_holidayCache.has(year)) return _holidayCache.get(year);
  const set = new Set();
  set.add(`${year}-01-01`);
  const easter = easterSundayInYear(year);
  const add = (d) => set.add(toIso(d));
  const offset = (n) => { const d = new Date(easter); d.setDate(easter.getDate() + n); return d; };
  add(offset(-2)); // Goede Vrijdag
  add(easter);     // Paaszondag
  add(offset(1));  // 2e Paasdag
  let king = new Date(year, 3, 27);
  if (king.getDay() === 0) king = new Date(year, 3, 26);
  add(king);
  set.add(`${year}-05-05`); // Bevrijdingsdag
  add(offset(39));  // Hemelvaart
  add(offset(49));  // Pinksterzondag
  add(offset(50));  // 2e Pinksterdag
  set.add(`${year}-12-25`);
  set.add(`${year}-12-26`);
  _holidayCache.set(year, set);
  return set;
}
function isDutchHoliday(iso) {
  const [y] = iso.split('-').map(Number);
  return dutchHolidaysForYear(y).has(iso);
}
function isOnVacation(iso, periods) {
  return (periods || []).some((p) => p.start <= iso && iso <= p.end);
}
function workdaysInRange(startD, endD, vacationPeriods) {
  if (startD > endD) return 0;
  let count = 0;
  const d = new Date(startD);
  while (d <= endD) {
    const iso = toIso(d);
    const dow = d.getDay();
    if (dow !== 0 && dow !== 6 && !isDutchHoliday(iso) && !isOnVacation(iso, vacationPeriods)) count++;
    d.setDate(d.getDate() + 1);
  }
  return count;
}
function getFutureWorkdaysInMonth(monthIso, empVacations) {
  const [y, m] = monthIso.split('-').map(Number);
  const firstDay = new Date(y, m - 1, 1);
  const lastDay = new Date(y, m, 0);
  const tomorrow = new Date(); tomorrow.setHours(0, 0, 0, 0); tomorrow.setDate(tomorrow.getDate() + 1);
  const start = tomorrow > firstDay ? tomorrow : firstDay;
  return workdaysInRange(start, lastDay, empVacations);
}
function weekStartsInMonth(monthIso) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const dow = today.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  const thisMonday = new Date(today); thisMonday.setDate(thisMonday.getDate() + diff);
  const out = [];
  const [y, m] = monthIso.split('-').map(Number);
  const lastDayNum = new Date(y, m, 0).getDate();
  const first = `${monthIso}-01`;
  const last = `${monthIso}-${String(lastDayNum).padStart(2, '0')}`;
  for (let i = 0; i < 4; i++) {
    const d = new Date(thisMonday); d.setDate(d.getDate() + i * 7);
    const iso = toIso(d);
    if (iso >= first && iso <= last) out.push(iso);
  }
  return out;
}

function computeRealizedForMonth(projects, monthIso, todayIso) {
  const out = new Map();
  for (const p of projects) {
    const rate = Number(p.hourly_rate) || 0;
    if (rate <= 0) continue;
    const entries = (p.time_entries || []).filter((e) => {
      if (!e.started_at) return false;
      const day = String(e.started_at).slice(0, 10);
      return day.startsWith(monthIso) && day <= todayIso;
    });
    if (entries.length === 0) continue;
    const hoursInMonth = entries.reduce((a, e) => a + (Number(e.hours) || 0), 0);
    if (hoursInMonth <= 0) continue;
    const hoursTotal = Number(p.hours_used) || 0;
    const hoursBefore = Math.max(0, hoursTotal - hoursInMonth);
    let declarable;
    if (p.is_hourly_billing) declarable = hoursInMonth;
    else {
      const cap = Math.max(0, (Number(p.available_hours) || 0) - hoursBefore);
      declarable = Math.min(cap, hoursInMonth);
    }
    if (declarable <= 0) continue;
    const byMember = new Map();
    for (const e of entries) {
      if (!e.user_moneybird_id) continue;
      byMember.set(e.user_moneybird_id, (byMember.get(e.user_moneybird_id) || 0) + (Number(e.hours) || 0));
    }
    for (const [memberId, memberHours] of byMember) {
      const memberDeclarable = (memberHours / hoursInMonth) * declarable;
      const cur = out.get(memberId) || { hours: 0, revenue: 0 };
      cur.hours += memberDeclarable;
      cur.revenue += memberDeclarable * rate;
      out.set(memberId, cur);
    }
  }
  return out;
}

function computePlannedForWeeks(projects, weekStarts) {
  const weekSet = new Set(weekStarts);
  const out = new Map();
  for (const p of projects) {
    if (p.status === 'done') continue;
    const rate = Number(p.hourly_rate) || 0;
    if (rate <= 0) continue;
    const allocs = (p.weekly_allocations || []).filter((a) => weekSet.has(a.week_start));
    if (allocs.length === 0) continue;
    const byMember = new Map();
    for (const a of allocs) {
      const h = Number(a.hours) || 0;
      if (h <= 0) continue;
      byMember.set(a.moneybird_user_id, (byMember.get(a.moneybird_user_id) || 0) + h);
    }
    const totalAlloc = Array.from(byMember.values()).reduce((a, h) => a + h, 0);
    if (totalAlloc <= 0) continue;
    let cappedTotal = totalAlloc;
    if (!p.is_hourly_billing) {
      const remaining = Math.max(0, (Number(p.available_hours) || 0) - (Number(p.hours_used) || 0));
      cappedTotal = Math.min(totalAlloc, remaining);
    }
    if (cappedTotal <= 0) continue;
    const factor = cappedTotal / totalAlloc;
    for (const [memberId, memberHours] of byMember) {
      const capped = memberHours * factor;
      const cur = out.get(memberId) || { hours: 0, revenue: 0 };
      cur.hours += capped;
      cur.revenue += capped * rate;
      out.set(memberId, cur);
    }
  }
  return out;
}

export async function computeMonthForecast() {
  const settings = await getSettings();
  const capacities = settings.employee_capacities || {};
  const vacations = settings.employee_vacations || {};
  const monthlyTargets = settings.monthly_revenue_targets || {};
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const monthIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const todayIso = toIso(today);

  const projects = await listProjects();
  const entriesByProject = await listTimeEntriesBatch(projects.map((p) => p.id));
  const enriched = projects.map((p) => {
    const entries = entriesByProject.get(p.id) || [];
    const hoursUsed = entries.reduce((a, e) => a + (Number(e.hours) || 0), 0);
    return { ...p, hours_used: hoursUsed, time_entries: entries };
  });

  const empMap = new Map();
  function ensureEmp(id, name) {
    if (!empMap.has(id)) {
      empMap.set(id, {
        id, name: name || 'Onbekend',
        realizedHours: 0, realizedRevenue: 0,
        plannedHours: 0, plannedRevenue: 0,
        potentialRevenue: 0,
        manualPosts: [],
      });
    }
    return empMap.get(id);
  }
  for (const p of enriched) {
    if (p.status === 'done') continue;
    for (const t of (p.team || [])) ensureEmp(t.moneybird_user_id, t.name);
  }
  for (const p of enriched) {
    for (const e of (p.time_entries || [])) {
      if (e.user_moneybird_id) ensureEmp(e.user_moneybird_id, e.user_name);
    }
  }

  const realized = computeRealizedForMonth(enriched, monthIso, todayIso);
  for (const [id, r] of realized) {
    const rec = ensureEmp(id);
    rec.realizedHours = r.hours;
    rec.realizedRevenue = r.revenue;
  }

  // Handmatig toegevoegde omzet (pagina Omzet) voor deze maand — geen uren, alleen omzet.
  for (const m of (settings.manual_revenue || [])) {
    if (m.month !== monthIso) continue;
    const amount = Number(m.amount) || 0;
    if (amount <= 0) continue;
    const rec = ensureEmp(String(m.moneybird_user_id), m.employee_name);
    rec.realizedRevenue += amount;
    rec.manualPosts.push({ description: m.description || '', amount });
  }

  const weeks = weekStartsInMonth(monthIso);
  const planned = computePlannedForWeeks(enriched, weeks);
  for (const [id, pl] of planned) {
    const rec = ensureEmp(id);
    rec.plannedHours = pl.hours;
    rec.plannedRevenue = pl.revenue;
  }

  for (const rec of empMap.values()) {
    const cap = Number(capacities[rec.id]) || 0;
    if (cap <= 0) continue;
    const empVacations = vacations[rec.id] || [];
    const workdays = getFutureWorkdaysInMonth(monthIso, empVacations);
    rec.potentialRevenue = (cap / 5) * workdays * AVG_HOURLY_RATE;
  }

  // Bezetting: ruwe ingeplande uren / (capaciteit × weken) — niet budget-gecapped
  // Telt project-allocaties + overig + vakantiedagen op, net als "Totaal per week" op de planningspagina.
  const weekSet = new Set(weeks);
  const overigByEmp = settings.employee_overig || {};
  const rawHoursByEmp = new Map();
  // 1. Project-allocaties
  for (const p of enriched) {
    if (p.status === 'done') continue;
    for (const a of (p.weekly_allocations || [])) {
      if (!weekSet.has(a.week_start)) continue;
      const id = a.moneybird_user_id;
      rawHoursByEmp.set(id, (rawHoursByEmp.get(id) || 0) + (Number(a.hours) || 0));
    }
  }
  // 2. Overig-uren
  for (const [empId, empWeeks] of Object.entries(overigByEmp)) {
    for (const [weekStart, entry] of Object.entries(empWeeks)) {
      if (!weekSet.has(weekStart)) continue;
      rawHoursByEmp.set(empId, (rawHoursByEmp.get(empId) || 0) + (Number(entry?.hours) || 0));
    }
  }
  // 3. Vakantiedagen (capacity/5 per dag)
  for (const [empId, periods] of Object.entries(vacations)) {
    const cap = Number(capacities[empId]) || 0;
    if (!cap) continue;
    const hoursPerDay = cap / 5;
    for (const weekStart of weeks) {
      const [wy, wm, wd] = weekStart.split('-').map(Number);
      for (let i = 0; i < 5; i++) {
        const dd = new Date(wy, wm - 1, wd + i);
        const iso = toIso(dd);
        if (periods.some((p) => p.start <= iso && iso <= p.end)) {
          rawHoursByEmp.set(empId, (rawHoursByEmp.get(empId) || 0) + hoursPerDay);
        }
      }
    }
  }

  const rows = Array.from(empMap.values())
    .map((r) => {
      const raw = rawHoursByEmp.get(r.id) || 0;
      const cap = Number(capacities[r.id]) || 0;
      const totalCap = cap * weeks.length;
      const bezetting = (cap > 0 && weeks.length > 0)
        ? Math.round((raw / totalCap) * 100)
        : null;
      return { ...r, forecastRevenue: r.realizedRevenue + r.plannedRevenue, bezetting, rawHours: raw, totalCap };
    })
    .filter((r) => r.realizedRevenue > 0 || r.plannedRevenue > 0 || r.potentialRevenue > 0)
    .sort((a, b) => b.forecastRevenue - a.forecastRevenue);
  const grandTotal = rows.reduce((a, r) => a + r.forecastRevenue, 0);
  const target = Number(monthlyTargets[monthIso] || 0);
  return { rows, grandTotal, target, monthIso };
}

// Berekent de maandag van de volgende kalenderweek (UTC).
function nextWeekMonday() {
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const dow = today.getUTCDay(); // 0=zo … 6=za
  const daysUntilNextMonday = dow === 0 ? 1 : 8 - dow;
  const d = new Date(today);
  d.setUTCDate(d.getUTCDate() + daysUntilNextMonday);
  return d;
}

export async function computeNextWeekPlanning() {
  const monday = nextWeekMonday();
  const weekIso = toIso(monday);
  const friday = new Date(monday); friday.setUTCDate(friday.getUTCDate() + 4);
  const fridayIso = toIso(friday);

  const settings = await getSettings();
  const overigByEmp = settings.employee_overig || {};
  const vacationsByEmp = settings.employee_vacations || {};

  const projects = await listProjects();

  // Werkdagen van de komende week (ma t/m vr).
  const weekdays = [];
  for (let d = 0; d < 5; d++) {
    const dd = new Date(monday); dd.setUTCDate(dd.getUTCDate() + d);
    weekdays.push(toIso(dd));
  }

  // Bouw naam-lookup op vanuit alle beschikbare bronnen in de KV (geen live API-call nodig).
  const nameById = new Map();
  // 1. Project-team entries
  for (const p of projects) {
    for (const t of (p.team || [])) {
      const id = String(t.moneybird_user_id || t.id || '').trim();
      if (id && t.name) nameById.set(id, String(t.name).trim());
    }
  }
  // 2. Gecachede tijdregistraties — zelfde bron als computeMonthForecast
  try {
    const recent = await getRecentMoneybirdEntries();
    for (const e of (recent?.time_entries || [])) {
      const id = String(e.user_moneybird_id || '').trim();
      if (id && e.user_name && !nameById.has(id)) nameById.set(id, String(e.user_name).trim());
    }
  } catch {}
  // 3. Moneybird-gebruikerscache (best-effort)
  const mbUsers = await getMoneybirdUserLookup();
  for (const [id, info] of mbUsers) {
    if (!nameById.has(id) && info.name) nameById.set(id, info.name);
  }

  // Bouw medewerkerlijst op vanuit project-team entries.
  const byEmp = new Map();
  for (const p of projects) {
    if (p.status === 'done') continue;
    for (const t of (p.team || [])) {
      const key = String(t.moneybird_user_id || t.id || '').trim();
      if (!key) continue;
      if (!byEmp.has(key)) byEmp.set(key, { id: key, name: t.name || nameById.get(key) || '' });
    }
  }

  // Voeg medewerkers toe via weekly_allocations op ALLE weken — niet alleen weekIso.
  // Zo worden medewerkers gevonden die op een project staan maar geen geldige team-entry hebben.
  // (Spiegelt hoe computeMonthForecast medewerkers ontdekt via allocaties.)
  for (const p of projects) {
    if (p.status === 'done') continue;
    for (const a of (p.weekly_allocations || [])) {
      const empId = String(a.moneybird_user_id || '').trim();
      if (!empId || byEmp.has(empId)) continue;
      const name = nameById.get(empId);
      if (name) byEmp.set(empId, { id: empId, name });
    }
  }

  // Voeg medewerkers toe die alleen vakantie of overig hebben maar niet via project gevonden zijn.
  for (const [empId, periods] of Object.entries(vacationsByEmp)) {
    if (byEmp.has(empId)) continue;
    const hasVac = weekdays.some((day) => periods.some((p) => p.start <= day && day <= p.end));
    if (!hasVac) continue;
    const name = nameById.get(empId);
    if (name) byEmp.set(empId, { id: empId, name });
  }
  for (const [empId, weeks] of Object.entries(overigByEmp)) {
    if (byEmp.has(empId)) continue;
    const entry = weeks[weekIso];
    if (!entry || !Number(entry.hours)) continue;
    const name = nameById.get(empId);
    if (name) byEmp.set(empId, { id: empId, name });
  }

  // Opt-in: alleen medewerkers die via de medewerkers-pagina zijn aangevinkt voor planning.
  const planningSet = new Set(settings.planning_employees || []);
  const empList = Array.from(byEmp.values()).filter((e) => planningSet.has(e.id));

  // Sorteer op naam.
  empList.sort((a, b) => a.name.localeCompare(b.name));

  // Bouw per medewerker een lijst van werkzaamheden voor de komende week.
  const empPlanning = empList.map((emp) => {
    const tasks = [];

    // Project-allocaties
    for (const p of projects) {
      if (p.status === 'done') continue;
      const alloc = (p.weekly_allocations || []).find(
        (a) => a.moneybird_user_id === emp.id && a.week_start === weekIso
      );
      if (alloc && Number(alloc.hours) > 0) {
        tasks.push({ projectName: p.name, hours: Number(alloc.hours) });
      }
    }

    // Overig (losse taakjes) voor deze week
    const overigEntry = (overigByEmp[emp.id] || {})[weekIso];
    if (overigEntry && Number(overigEntry.hours) > 0) {
      const label = overigEntry.note ? `Overig — ${overigEntry.note}` : 'Overig';
      tasks.push({ projectName: label, hours: Number(overigEntry.hours), isOverig: true });
    }

    // Vakantie deze week
    const empVacations = vacationsByEmp[emp.id] || [];
    const vacDays = weekdays.filter((day) => empVacations.some((p) => p.start <= day && day <= p.end)).length;
    if (vacDays > 0) {
      const label = vacDays === 5 ? 'Vakantie (hele week)' : `Vakantie (${vacDays} ${vacDays === 1 ? 'dag' : 'dagen'})`;
      tasks.push({ projectName: label, hours: null, isVacation: true });
    }

    return { name: emp.name, tasks };
  });

  return { empPlanning, weekIso, fridayIso };
}

function buildNextWeekPlanningSectionHtml({ empPlanning, weekIso, fridayIso }) {
  const cellStyle = 'padding:8px;border-bottom:1px solid #e5e7eb';
  const thStyle = 'text-align:left;padding:8px;color:#64748b;text-transform:uppercase;font-size:12px;letter-spacing:.04em';

  const tableRows = empPlanning.map((emp) => {
    const tasksHtml = emp.tasks.length > 0
      ? emp.tasks.map((t) => {
          if (t.isVacation) return `<span style="color:#d97706">${escapeHtml(t.projectName)}</span>`;
          if (t.isOverig) return `<span style="color:#6366f1">${escapeHtml(t.projectName)}</span> <span style="color:#64748b">(${t.hours}u)</span>`;
          return `${escapeHtml(t.projectName)} <span style="color:#64748b">(${t.hours}u)</span>`;
        }).join('<br>')
      : '<span style="color:#94a3b8;font-style:italic">Geen werkzaamheden gepland</span>';
    const totalHours = emp.tasks.reduce((a, t) => a + (t.hours || 0), 0);
    const hoursHtml = totalHours > 0
      ? `<strong>${totalHours}u</strong>`
      : '<span style="color:#94a3b8">—</span>';
    return `<tr>
      <td style="${cellStyle}"><strong>${escapeHtml(emp.name)}</strong></td>
      <td style="${cellStyle}">${tasksHtml}</td>
      <td style="${cellStyle};text-align:right">${hoursHtml}</td>
    </tr>`;
  }).join('');

  return `<h2 style="color:#0f172a;margin:0 0 8px">Planning komende week</h2>
    <div style="color:#64748b;margin-bottom:8px">${weekIso} t/m ${fridayIso}</div>
    <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;margin-bottom:24px">
      <thead><tr style="background:#f7f8fc">
        <th style="${thStyle}">Medewerker</th>
        <th style="${thStyle}">Werkzaamheden</th>
        <th style="${thStyle};text-align:right">Totaal uren</th>
      </tr></thead>
      <tbody>${tableRows}</tbody>
    </table>`;
}

function buildForecastSectionHtml({ rows, grandTotal, target, monthIso }) {
  let targetHtml = '';
  if (target > 0) {
    const diff = grandTotal - target;
    const pct = target > 0 ? Math.round(((grandTotal - target) / target) * 100) : 0;
    const onTarget = grandTotal >= target;
    const color = onTarget ? '#047857' : '#b91c1c';
    const icon = onTarget ? '✓' : '⚠';
    const pctLabel = onTarget ? `+${pct}%` : `${pct}%`;
    const label = onTarget
      ? `target ${fmtEuro(target)} gehaald (+${fmtEuro(Math.max(0, diff))})`
      : `tekort ${fmtEuro(Math.abs(diff))} op target ${fmtEuro(target)}`;
    targetHtml = `<div style="margin:8px 0 12px;color:${color};font-weight:600">${icon} ${pctLabel} — ${label}</div>`;
  }
  if (rows.length === 0) {
    return `<h2 style="color:#0f172a;margin:0 0 8px">Voorspelde omzet — ${monthIso}</h2>
      ${targetHtml}
      <p style="color:#64748b">Geen actieve projecten of geen gewerkte/ingeplande uren voor deze maand.</p>`;
  }
  const cellStyle = 'padding:8px;border-bottom:1px solid #e5e7eb';
  const tableRows = rows.map((r) => {
    const bezettingColor = r.bezetting === null ? '' : r.bezetting > 100 ? '#b91c1c' : r.bezetting >= 80 ? '#047857' : '#b45309';
    const bezettingHtml = r.bezetting !== null
      ? `<strong style="color:${bezettingColor}">${r.bezetting}%</strong>`
      : '<span style="color:#94a3b8">—</span>';
    return `
    <tr>
      <td style="${cellStyle}"><strong>${escapeHtml(r.name)}</strong></td>
      <td style="${cellStyle}">${r.realizedRevenue > 0
        ? `<strong>${fmtEuro(r.realizedRevenue)}</strong>${r.realizedHours > 0 ? ` <span style="color:#64748b">(${r.realizedHours.toFixed(1)} u)</span>` : ''}${(r.manualPosts && r.manualPosts.length)
            ? `<div style="color:#64748b;font-size:12px;margin-top:2px">${r.manualPosts.map((p) => `• ${escapeHtml(p.description || 'Onbekende taak')} — ${fmtEuro(p.amount)}`).join('<br>')}</div>`
            : ''}`
        : '<span style="color:#64748b">—</span>'}</td>
      <td style="${cellStyle}">${r.potentialRevenue > 0
        ? fmtEuro(r.potentialRevenue)
        : '<span style="color:#64748b">geen capaciteit</span>'}</td>
      <td style="${cellStyle}">${r.plannedRevenue > 0
        ? `<strong>${fmtEuro(r.plannedRevenue)}</strong> <span style="color:#64748b">(${r.plannedHours.toFixed(1)} u)</span>`
        : '<span style="color:#64748b">—</span>'}</td>
      <td style="${cellStyle}">${bezettingHtml}</td>
      <td style="${cellStyle}"><strong>${fmtEuro(r.forecastRevenue)}</strong></td>
    </tr>`;
  }).join('');
  const totRealized = rows.reduce((a, r) => a + r.realizedRevenue, 0);
  const totRealizedH = rows.reduce((a, r) => a + r.realizedHours, 0);
  const totPotential = rows.reduce((a, r) => a + r.potentialRevenue, 0);
  const totPlanned = rows.reduce((a, r) => a + r.plannedRevenue, 0);
  const totPlannedH = rows.reduce((a, r) => a + r.plannedHours, 0);
  const totRaw = rows.reduce((a, r) => a + (r.rawHours || 0), 0);
  const totCap = rows.reduce((a, r) => a + (r.totalCap || 0), 0);
  const totBez = totCap > 0 ? Math.round((totRaw / totCap) * 100) : null;
  const totBezColor = totBez === null ? '' : totBez > 100 ? '#b91c1c' : totBez >= 80 ? '#047857' : '#b45309';
  const tfStyle = `padding:8px;border-top:2px solid #e5e7eb;background:#f7f8fc;font-size:13px`;
  const totalsRow = `<tr>
    <td style="${tfStyle}"><strong>Totaal</strong></td>
    <td style="${tfStyle}">${totRealized > 0 ? `<strong>${fmtEuro(totRealized)}</strong> <span style="color:#64748b">(${totRealizedH.toFixed(1)} u)</span>` : '<span style="color:#64748b">—</span>'}</td>
    <td style="${tfStyle}">${totPotential > 0 ? `<strong>${fmtEuro(totPotential)}</strong>` : '<span style="color:#64748b">—</span>'}</td>
    <td style="${tfStyle}">${totPlanned > 0 ? `<strong>${fmtEuro(totPlanned)}</strong> <span style="color:#64748b">(${totPlannedH.toFixed(1)} u)</span>` : '<span style="color:#64748b">—</span>'}</td>
    <td style="${tfStyle}">${totBez !== null ? `<strong style="color:${totBezColor}">${totBez}%</strong>` : '<span style="color:#64748b">—</span>'}</td>
    <td style="${tfStyle}"><strong>${fmtEuro(grandTotal)}</strong></td>
  </tr>`;

  const thStyle = 'text-align:left;padding:8px;color:#64748b;text-transform:uppercase;font-size:12px;letter-spacing:.04em';
  return `<h2 style="color:#0f172a;margin:0 0 8px">Voorspelde omzet — ${monthIso}</h2>
    <div style="color:#64748b;margin-bottom:8px">Totaal voorspelde omzet t/m einde van de maand: <strong style="color:#0f172a">${fmtEuro(grandTotal)}</strong></div>
    ${targetHtml}
    <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb;margin-bottom:24px">
      <thead><tr style="background:#f7f8fc">
        <th style="${thStyle}">Medewerker</th>
        <th style="${thStyle}">Reeds omgezet</th>
        <th style="${thStyle}">Potentiele omzet</th>
        <th style="${thStyle}">Geplande omzet</th>
        <th style="${thStyle}">Bezetting</th>
        <th style="${thStyle}">Voorspelde omzet</th>
      </tr></thead>
      <tbody>${tableRows}</tbody>
      <tfoot>${totalsRow}</tfoot>
    </table>`;
}
function buildProjectsSectionHtml(items) {
  const rows = items.map(({ project: p, stats, manager_name }) => `
    <tr>
      <td style="padding:8px;border-bottom:1px solid #e5e7eb"><strong>${escapeHtml(p.name)}</strong>${p.module ? ` <span style="color:#64748b">— ${escapeHtml(p.module)}</span>` : ''}${p.is_poc ? ' <span style="background:rgba(139,92,246,.12);color:#6d28d9;padding:1px 6px;border-radius:999px;font-size:11px">POC</span>' : ''}</td>
      <td style="padding:8px;border-bottom:1px solid #e5e7eb">${sentimentCellHtml(p.sentiment)}</td>
      <td style="padding:8px;border-bottom:1px solid #e5e7eb">${manager_name ? escapeHtml(manager_name) : '—'}</td>
      <td style="padding:8px;border-bottom:1px solid #e5e7eb">${p.deadline ? fmtDate(p.deadline) : '—'}</td>
      <td style="padding:8px;border-bottom:1px solid #e5e7eb">${stats.hoursUsed.toFixed(1)} / ${stats.available.toFixed(1)} u</td>
      <td style="padding:8px;border-bottom:1px solid #e5e7eb;color:${pctColor(stats.percentage)};font-weight:600">${stats.percentage}%</td>
    </tr>`).join('');
  const thStyle = 'text-align:left;padding:8px;color:#64748b;text-transform:uppercase;font-size:12px;letter-spacing:.04em';
  return `<h2 style="color:#0f172a;margin:0 0 8px">Status projecten</h2>
    <div style="color:#64748b;margin-bottom:8px">${items.length} ${items.length === 1 ? 'project "In progress"' : 'projecten "In progress"'}</div>
    <table style="width:100%;border-collapse:collapse;background:#fff;border:1px solid #e5e7eb">
      <thead><tr style="background:#f7f8fc">
        <th style="${thStyle}">Project</th>
        <th style="${thStyle}">Sentiment</th>
        <th style="${thStyle}">Projectmanager</th>
        <th style="${thStyle}">Deadline</th>
        <th style="${thStyle}">Uren</th>
        <th style="${thStyle}">%</th>
      </tr></thead><tbody>${rows}</tbody></table>`;
}

function buildReportHtml(items, period, forecast, nextWeekPlanning) {
  const periodLabel = period === 'weekly' ? 'wekelijkse' : 'maandelijkse';
  const today = new Date().toISOString().slice(0, 10);
  const forecastHtml = forecast ? buildForecastSectionHtml(forecast) : '';
  // Sectie weglaten als er geen medewerkers voor planning zijn aangevinkt.
  const planningHtml = (nextWeekPlanning && nextWeekPlanning.empPlanning.length > 0)
    ? buildNextWeekPlanningSectionHtml(nextWeekPlanning) : '';
  const projectsHtml = buildProjectsSectionHtml(items);
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:760px">
    <h1 style="color:#0f172a;font-size:20px;margin:0 0 4px">Projectmanager — ${periodLabel} rapportage</h1>
    <p style="color:#64748b;margin:0 0 24px">${today}</p>
    ${forecastHtml}
    ${planningHtml}
    ${projectsHtml}
  </div>`;
}

export async function sendProjectReport({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && settings.report_period === 'off') return { sent: false, reason: 'period_off' };

  const emails = (settings.report_recipients || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (emails.length === 0) return { sent: false, reason: 'no_recipients' };

  const projects = await listProjects();
  const items = [];
  for (const p of projects) {
    if (p.status !== 'in_progress') continue;
    const stats = await projectStats(p);
    const manager = p.manager_id ? await getUserById(p.manager_id) : null;
    items.push({ project: p, stats, manager_name: manager?.name || '' });
  }
  if (items.length === 0) return { sent: false, reason: 'no_projects' };

  const period = force ? (settings.report_period === 'off' ? 'weekly' : settings.report_period) : settings.report_period;
  const subject = `[Projectmanager] ${period === 'monthly' ? 'Maandelijkse' : 'Wekelijkse'} rapportage`;
  const setup = getResend();
  if (!setup) return { sent: false, reason: 'mail_failed' };
  let forecast = null;
  try { forecast = await computeMonthForecast(); }
  catch (err) { console.error('Forecast voor rapportage faalde:', err.message); }
  let nextWeekPlanning = null;
  try { nextWeekPlanning = await computeNextWeekPlanning(); }
  catch (err) { console.error('Planning voor rapportage faalde:', err.message); }
  try {
    await setup.client.emails.send({ from: setup.from, to: emails, subject, html: buildReportHtml(items, period, forecast, nextWeekPlanning) });
  } catch (err) {
    return { sent: false, reason: 'mail_failed', error: err.message };
  }
  if (!force) await recordReportSent();
  return { sent: true, count: items.length, recipients: emails };
}

// Bepaalt het meest recente geplande verzendmoment (<= nu, UTC) als YYYY-MM-DD,
// of null als rapportage uit staat. Hierop is de "inhaal"-logica gebaseerd: als een
// cron-run gemist of getimed-out is, stuurt de eerstvolgende run de mail alsnog.
function scheduledDueDateIso(settings, now) {
  if (settings.report_period === 'weekly') {
    const wantDow = Number.isInteger(settings.report_day_of_week) ? settings.report_day_of_week : 1;
    const daysBack = (now.getUTCDay() - wantDow + 7) % 7;
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysBack));
    return toIso(d);
  }
  if (settings.report_period === 'monthly') {
    const wantDom = (Number.isInteger(settings.report_day_of_month) && settings.report_day_of_month >= 1 && settings.report_day_of_month <= 28)
      ? settings.report_day_of_month : 1;
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth();
    const clampDom = (yy, mm) => Math.min(wantDom, new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate());
    const thisMonthDue = clampDom(y, m);
    if (now.getUTCDate() >= thisMonthDue) return toIso(new Date(Date.UTC(y, m, thisMonthDue)));
    const py = m === 0 ? y - 1 : y;
    const pm = m === 0 ? 11 : m - 1;
    return toIso(new Date(Date.UTC(py, pm, clampDom(py, pm))));
  }
  return null;
}

export async function maybeSendScheduledReport(now = new Date()) {
  const settings = await getSettings();
  if (settings.report_period === 'off') return { sent: false, reason: 'period_off' };

  const dueIso = scheduledDueDateIso(settings, now);
  if (!dueIso) return { sent: false, reason: 'period_off' };

  // Al verstuurd op of na dit geplande moment? Dan klaar — voorkomt dubbel versturen
  // en zorgt dat een ingehaalde mail niet nogmaals gaat.
  const lastSent = await getLastReportSentDate();
  if (lastSent && lastSent >= dueIso) return { sent: false, reason: 'already_sent' };

  // Uur-afdwinging (report_hour, 0–23 UTC) geldt alléén op de geplande dag zelf.
  // Loopt de verzending achter door een gemiste/getimed-oute run, dan sturen we bij de
  // eerstvolgende run alsnog — ongeacht het uur. Leeg = geen afdwinging.
  const isDueDay = toIso(now) === dueIso;
  if (isDueDay && Number.isInteger(settings.report_hour) && now.getUTCHours() < settings.report_hour) {
    return { sent: false, reason: 'waiting_for_hour' };
  }
  return sendProjectReport();
}
