// Read-only agent-API voor de MLC Team-plugin (Claude). Alleen GET, met
// Authorization: Bearer <AGENT_API_KEY>. Zie lib/agent-auth.js en README.
//
// Geen eigen bestand onder api/: Vercel Hobby staat max. 12 serverless functies toe.
// Express (server.js) routeert /api/agent/:resource hier direct heen; op Vercel
// herschrijft vercel.json het naar /api/projects?agent_resource=..., dat doorverwijst.
//
// GET /api/agent/projects   ?status=in_progress,on_hold&poc=1&client=<naam>
//                            -> projectenoverzicht met uren tegenover budget
// GET /api/agent/project    ?id=<id> (of ?name=<deel van naam>)
//                            -> één project, met uren per medewerker en per maand,
//                               deadlines, notities en recente uren
// GET /api/agent/signals    ?deadline_days=14&inactive_days=30
//                            -> aandachtspunten: budget, deadlines, stilstand, sentiment
// GET /api/agent/planning   ?weeks=8
//                            -> per medewerker: capaciteit, vakanties, geplande uren per week
// GET /api/agent/hours      ?from=YYYY-MM-DD&to=YYYY-MM-DD
//                            -> geschreven uren per project en per medewerker in een periode
// GET /api/agent/clients    -> klanten met hun projecten
// GET /api/agent/targets    -> omzettargets per maand
import { requireAgent } from './agent-auth.js';
import { listProjects, listUsers, listTimeEntriesBatch, getSettings } from './db.js';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86_400_000);

function modulesOf(p) {
  if (Array.isArray(p.modules) && p.modules.length) return p.modules;
  return p.module ? [p.module] : [];
}

function deadlinesOf(p) {
  if (Array.isArray(p.deadlines)) return p.deadlines.filter((d) => d && isIsoDate(d.date)).sort((a, b) => a.date.localeCompare(b.date));
  return isIsoDate(p.deadline) ? [{ date: p.deadline, description: '' }] : [];
}

function lastEntryDate(entries) {
  let last = '';
  for (const e of entries) {
    const d = String(e.started_at || '').slice(0, 10);
    if (d > last) last = d;
  }
  return last || null;
}

async function loadAll() {
  const [projects, users, settings] = await Promise.all([listProjects(), listUsers(), getSettings()]);
  const entriesById = await listTimeEntriesBatch(projects.map((p) => p.id));
  const usersById = Object.fromEntries(users.map((u) => [u.id, u]));
  const clientsById = Object.fromEntries((settings.clients || []).map((c) => [c.id, c]));
  return { projects, entriesById, usersById, clientsById, settings };
}

function summarize(p, entries, ctx) {
  const used = entries.reduce((a, e) => a + (Number(e.hours) || 0), 0);
  const avail = Number(p.available_hours) || 0;
  const rate = Number(p.hourly_rate) || 0;
  const deadlines = deadlinesOf(p);
  const nextDeadline = deadlines.find((d) => d.date >= today()) || null;
  return {
    id: p.id,
    name: p.name,
    status: p.status || 'in_progress',
    is_poc: !!p.is_poc,
    is_hourly_billing: !!p.is_hourly_billing,
    modules: modulesOf(p),
    client: ctx.clientsById[p.client_id]?.name || null,
    manager: ctx.usersById[p.manager_id]?.name || null,
    start_date: p.start_date || null,
    next_deadline: nextDeadline,
    available_hours: avail,
    hours_used: round2(used),
    hours_remaining: round2(avail - used),
    percentage_used: avail > 0 ? Math.round((used / avail) * 1000) / 10 : null,
    hourly_rate: rate,
    budget_eur: round2(avail * rate),
    sentiment: p.sentiment || null,
    team: (p.team || []).map((t) => t.name),
    last_hours_written: lastEntryDate(entries),
    last_synced_at: p.last_synced_at || null,
  };
}

function filterProjects(list, q) {
  let out = list;
  if (q.status) {
    const wanted = String(q.status).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    out = out.filter((p) => wanted.includes(p.status));
  }
  if (q.poc !== undefined && q.poc !== '') {
    const want = q.poc === '1' || q.poc === 'true';
    out = out.filter((p) => p.is_poc === want);
  }
  if (q.client) {
    const c = String(q.client).toLowerCase();
    out = out.filter((p) => (p.client || '').toLowerCase().includes(c));
  }
  return out;
}

function projectsHandler(ctx, q) {
  const list = ctx.projects.map((p) => summarize(p, ctx.entriesById.get(p.id) || [], ctx));
  const projects = filterProjects(list, q).sort((a, b) => a.name.localeCompare(b.name));
  return { generated_at: new Date().toISOString(), count: projects.length, projects };
}

function projectHandler(ctx, q) {
  let p = null;
  if (q.id) p = ctx.projects.find((x) => x.id === q.id);
  if (!p && q.name) {
    const n = String(q.name).toLowerCase();
    const matches = ctx.projects.filter((x) => String(x.name || '').toLowerCase().includes(n));
    if (matches.length > 1) {
      return { status: 300, body: { error: 'Meerdere projecten gevonden; kies op id.', matches: matches.map((m) => ({ id: m.id, name: m.name, status: m.status })) } };
    }
    p = matches[0] || null;
  }
  if (!p) return { status: 404, body: { error: 'Project niet gevonden (geef id of name).' } };

  const entries = ctx.entriesById.get(p.id) || [];
  const perUser = new Map();
  const perMonth = new Map();
  for (const e of entries) {
    const h = Number(e.hours) || 0;
    const name = e.user_name || 'Onbekend';
    perUser.set(name, (perUser.get(name) || 0) + h);
    const m = String(e.started_at || '').slice(0, 7);
    if (m) perMonth.set(m, (perMonth.get(m) || 0) + h);
  }
  const recent = [...entries]
    .sort((a, b) => String(b.started_at || '').localeCompare(String(a.started_at || '')))
    .slice(0, 25)
    .map((e) => ({ date: String(e.started_at || '').slice(0, 10), user: e.user_name, hours: e.hours, description: e.description || '', billable: e.billable !== false }));

  return {
    status: 200,
    body: {
      ...summarize(p, entries, ctx),
      description: p.description || '',
      exceptions: p.exceptions || '',
      feature_requests: p.feature_requests || '',
      deadlines: deadlinesOf(p),
      contacts: (p.contacts || []).map((c) => ({ name: c.name, email: c.email })),
      moneybird_project_id: p.moneybird_project_id || null,
      hours_per_user: [...perUser.entries()].sort((a, b) => b[1] - a[1]).map(([user, hours]) => ({ user, hours: round2(hours) })),
      hours_per_month: [...perMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, hours]) => ({ month, hours: round2(hours) })),
      weekly_allocations: (p.weekly_allocations || []).filter((a) => a.week_start >= addDays(today(), -7)),
      notes: (p.notes || []).slice(-10),
      recent_entries: recent,
    },
  };
}

function signalsHandler(ctx, q) {
  const deadlineDays = Math.min(Math.max(Number(q.deadline_days) || 14, 1), 120);
  const inactiveDays = Math.min(Math.max(Number(q.inactive_days) || ctx.settings.inactivity_days || 30, 1), 365);
  const warn = Number(ctx.settings.threshold_warning) || 80;
  const t = today();
  const signals = [];
  for (const p of ctx.projects) {
    const s = summarize(p, ctx.entriesById.get(p.id) || [], ctx);
    if (!['in_progress', 'on_hold', 'recurring'].includes(s.status)) continue;
    if (s.percentage_used != null && s.percentage_used >= warn && !s.is_hourly_billing) {
      signals.push({ type: s.percentage_used > 100 ? 'budget_overschreden' : 'budget_bijna_op', project: s.name, id: s.id, percentage_used: s.percentage_used, hours_used: s.hours_used, available_hours: s.available_hours });
    }
    for (const d of deadlinesOf(p)) {
      const diff = daysBetween(t, d.date);
      if (diff >= 0 && diff <= deadlineDays) signals.push({ type: 'deadline_nadert', project: s.name, id: s.id, date: d.date, days_left: diff, description: d.description || '' });
      else if (diff < 0 && diff >= -30 && s.status === 'in_progress') signals.push({ type: 'deadline_verstreken', project: s.name, id: s.id, date: d.date, days_ago: -diff, description: d.description || '' });
    }
    if (s.status === 'in_progress') {
      const last = s.last_hours_written;
      const since = last ? daysBetween(last, t) : null;
      if (since === null || since >= inactiveDays) signals.push({ type: 'stilstand', project: s.name, id: s.id, last_hours_written: last, days_without_hours: since });
    }
    if (s.sentiment === 'red' || s.sentiment === 'orange') signals.push({ type: 'sentiment', project: s.name, id: s.id, sentiment: s.sentiment });
    if (s.is_poc && s.status === 'in_progress' && s.percentage_used != null && s.percentage_used >= 75) {
      signals.push({ type: 'poc_besluit_nodig', project: s.name, id: s.id, percentage_used: s.percentage_used });
    }
  }
  return { generated_at: new Date().toISOString(), deadline_days: deadlineDays, inactive_days: inactiveDays, count: signals.length, signals };
}

function mondayOf(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

function planningHandler(ctx, q) {
  const weeks = Math.min(Math.max(Number(q.weeks) || 8, 1), 26);
  const start = mondayOf(today());
  const weekStarts = Array.from({ length: weeks }, (_, i) => addDays(start, i * 7));
  const hidden = new Set((ctx.settings.hidden_employees || []).map(String));
  const people = new Map();
  const ensure = (id, name) => {
    if (!people.has(id)) people.set(id, { moneybird_user_id: id, name: name || null, weekly_capacity_hours: Number((ctx.settings.employee_capacities || {})[id]) || null, vacations: (ctx.settings.employee_vacations || {})[id] || [], weeks: Object.fromEntries(weekStarts.map((w) => [w, []])) });
    const rec = people.get(id);
    if (!rec.name && name) rec.name = name;
    return rec;
  };
  for (const p of ctx.projects) {
    if (!['in_progress', 'future', 'recurring', 'on_hold'].includes(p.status || 'in_progress')) continue;
    const names = Object.fromEntries((p.team || []).map((t) => [String(t.moneybird_user_id), t.name]));
    for (const t of p.team || []) ensure(String(t.moneybird_user_id), t.name);
    for (const a of p.weekly_allocations || []) {
      const id = String(a.moneybird_user_id);
      if (!weekStarts.includes(a.week_start)) continue;
      ensure(id, names[id]).weeks[a.week_start].push({ project: p.name, status: p.status || 'in_progress', hours: a.hours });
    }
  }
  const employees = [...people.values()]
    .filter((e) => !hidden.has(e.moneybird_user_id))
    .map((e) => ({
      ...e,
      weeks: weekStarts.map((w) => ({ week_start: w, planned_hours: round2(e.weeks[w].reduce((a, x) => a + x.hours, 0)), projects: e.weeks[w] })),
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return { generated_at: new Date().toISOString(), week_starts: weekStarts, employees };
}

function hoursHandler(ctx, q) {
  const to = isIsoDate(q.to) ? q.to : today();
  const from = isIsoDate(q.from) ? q.from : addDays(to, -6);
  const perProject = [];
  const perUser = new Map();
  let total = 0, billable = 0;
  for (const p of ctx.projects) {
    const entries = (ctx.entriesById.get(p.id) || []).filter((e) => {
      const d = String(e.started_at || '').slice(0, 10);
      return d >= from && d <= to;
    });
    if (!entries.length) continue;
    let h = 0;
    for (const e of entries) {
      const x = Number(e.hours) || 0;
      h += x; total += x;
      if (e.billable !== false) billable += x;
      const u = e.user_name || 'Onbekend';
      perUser.set(u, (perUser.get(u) || 0) + x);
    }
    perProject.push({ project: p.name, id: p.id, hours: round2(h), entries: entries.length });
  }
  perProject.sort((a, b) => b.hours - a.hours);
  return {
    from, to,
    note: 'Alleen uren op projecten die in de projecttool staan.',
    total_hours: round2(total),
    billable_hours: round2(billable),
    per_project: perProject,
    per_user: [...perUser.entries()].sort((a, b) => b[1] - a[1]).map(([user, hours]) => ({ user, hours: round2(hours) })),
  };
}

function clientsHandler(ctx) {
  const clients = (ctx.settings.clients || []).map((c) => {
    const projects = ctx.projects.filter((p) => p.client_id === c.id).map((p) => ({ id: p.id, name: p.name, status: p.status || 'in_progress', is_poc: !!p.is_poc }));
    return { id: c.id, name: c.name, contacts: (c.contacts || []).map((x) => ({ name: x.name, email: x.email })), projects };
  });
  return { count: clients.length, clients };
}

function targetsHandler(ctx) {
  return { monthly_revenue_targets: ctx.settings.monthly_revenue_targets || {} };
}

export default async function handler(req, res) {
  if (!requireAgent(req, res)) return;
  const q = req.query || {};
  const resource = String(q.resource || q.agent_resource || '');
  const known = ['projects', 'project', 'signals', 'planning', 'hours', 'clients', 'targets'];
  if (!known.includes(resource)) {
    return res.status(404).json({ error: `Onbekende resource. Kies uit: ${known.join(', ')}` });
  }
  const ctx = await loadAll();
  if (resource === 'project') {
    const r = projectHandler(ctx, q);
    return res.status(r.status === 300 ? 200 : r.status).json(r.body);
  }
  const fn = { projects: projectsHandler, signals: signalsHandler, planning: planningHandler, hours: hoursHandler, clients: clientsHandler, targets: targetsHandler }[resource];
  return res.status(200).json(fn(ctx, q));
}
