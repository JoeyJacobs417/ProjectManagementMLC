// GET /api/sync-log — status en logboek van de Moneybird-sync (alle ingelogde gebruikers).
import { requireUser } from '../lib/auth.js';
import { getSyncStatus } from '../lib/sync-health.js';

export default async function handler(req, res) {
  const user = await requireUser(req, res);
  if (!user) return;
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  res.status(200).json(await getSyncStatus());
}
