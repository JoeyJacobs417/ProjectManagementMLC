// Cron-endpoint: aangeroepen door de Coolify Scheduled Task (zie README).
// Synchroniseert alle gekoppelde projecten en checkt drempels.
import { syncAllProjects } from '../../lib/sync.js';
import { runSyncCheck } from '../../lib/sync-health.js';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${secret}`) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }
  try {
    const result = await syncAllProjects();
    const check = await runSyncCheck({ result, source: 'cron' });
    res.status(200).json({ ok: true, check, ...result });
  } catch (err) {
    await runSyncCheck({ syncError: err.message, source: 'cron' }).catch((e) => console.error('Sync-controle mislukt:', e.message));
    res.status(500).json({ error: err.message });
  }
}
