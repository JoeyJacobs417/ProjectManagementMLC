// Dagelijkse controle op de Moneybird-sync: kunnen we de cijfers vertrouwen?
// Elke controle komt in het logboek; bij problemen gaat er (via de cron) een mail naar ALERT_EMAIL.
import { Resend } from 'resend';
import { fetchAllTimeEntriesWithFilter } from './moneybird.js';
import { listProjects, getSyncLog, saveSyncLog } from './db.js';
import { isDutchHoliday } from '../public/app.js';

const MAX_LOG = 90;
const CRON_MAX_AGE_HOURS = 26;     // de cron draait dagelijks
const PROJECT_MAX_AGE_HOURS = 72;  // een project mag een keer overgeslagen worden, niet dagenlang

function amsterdamDay(date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(date);
}

// Laatste werkdag vóór vandaag (ma-vr, geen Nederlandse feestdag).
export function previousWorkday(now = new Date()) {
  const d = new Date(`${amsterdamDay(now)}T12:00:00Z`);
  for (;;) {
    d.setUTCDate(d.getUTCDate() - 1);
    const iso = d.toISOString().slice(0, 10);
    const weekend = d.getUTCDay() === 0 || d.getUTCDay() === 6;
    if (!weekend && !isDutchHoliday(iso)) return iso;
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function sendAlert(entry) {
  const to = String(process.env.ALERT_EMAIL || process.env.ADMIN_EMAIL || '').trim();
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!to || !apiKey || !from) return 'niet verstuurd: ALERT_EMAIL of mailinstellingen ontbreken';
  try {
    const res = await new Resend(apiKey).emails.send({
      from,
      to: [to],
      subject: '[Projectmanager] Let op: probleem met de Moneybird-sync',
      html: `<p>De controle van de Moneybird-sync vond een probleem. De uren in de tool kloppen mogelijk niet.</p>
        <ul>${entry.problems.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>
        <p>Zie het Logboek in de tool.</p>`,
    });
    return res?.error ? `niet verstuurd: ${res.error.message}` : 'verstuurd';
  } catch (err) {
    return `niet verstuurd: ${err.message}`;
  }
}

// source: 'cron' (dagelijks, mailt bij problemen) of 'handmatig' ("Synchroniseer alles").
export async function runSyncCheck({ result = null, syncError = null, source = 'cron', now = new Date() } = {}) {
  const problems = [];
  const workday = previousWorkday(now);
  let entries = null;

  if (syncError) problems.push(`De sync is afgebroken: ${syncError}`);
  try {
    const day = workday.replace(/-/g, '');
    entries = (await fetchAllTimeEntriesWithFilter(`period:${day}..${day}`)).length;
    if (entries === 0) problems.push(`Moneybird gaf geen enkel uur terug voor werkdag ${workday}.`);
  } catch (err) {
    problems.push(`Moneybird is niet bereikbaar: ${String(err.message).slice(0, 200)}`);
  }

  for (const e of result?.errors || []) problems.push(`Sync mislukt voor ${e.project}: ${e.error}`);
  if (result?.recentMbError) problems.push(`Verversen van recente uren mislukt: ${result.recentMbError}`);

  for (const p of await listProjects()) {
    if (!p.moneybird_project_id) continue;
    if (p.sync_warning) {
      problems.push(`${p.name}: Moneybird gaf 0 uren terug, terwijl er ${p.sync_warning.previous_hours} uur stond. De oude uren zijn bewaard.`);
    }
    if (p.status !== 'done' && p.last_synced_at
      && now - new Date(p.last_synced_at) > PROJECT_MAX_AGE_HOURS * 3600000) {
      problems.push(`${p.name}: al meer dan 3 dagen niet gesynchroniseerd.`);
    }
  }

  const log = await getSyncLog();
  const entry = {
    at: now.toISOString(),
    source,
    workday,
    workday_entries: entries,
    synced: result?.succeeded ?? 0,
    failed: result?.failed ?? 0,
    skipped: result?.skipped ?? 0,
    ok: problems.length === 0,
    problems,
    mail: null,
  };
  // Hooguit één mail per dag.
  if (!entry.ok && source === 'cron') {
    const today = amsterdamDay(now);
    const alreadyMailed = log.some((l) => l.mail === 'verstuurd' && amsterdamDay(new Date(l.at)) === today);
    entry.mail = alreadyMailed ? 'vandaag al verstuurd' : await sendAlert(entry);
  }
  await saveSyncLog([entry, ...log].slice(0, MAX_LOG));
  return entry;
}

// Status voor de balk in de tool. Werkt ook als de cron zelf stilligt.
export async function getSyncStatus(now = new Date()) {
  const log = await getSyncLog();
  if (log.length === 0) {
    return { level: 'unknown', problems: ['De Moneybird-sync is nog niet gecontroleerd.'], log };
  }
  const problems = [...log[0].problems];
  const lastCron = log.find((l) => l.source === 'cron') || log[log.length - 1];
  if (now - new Date(lastCron.at) > CRON_MAX_AGE_HOURS * 3600000) {
    problems.unshift('De dagelijkse sync heeft meer dan een dag niet gedraaid.');
  }
  return { level: problems.length ? 'error' : 'ok', problems, log };
}
