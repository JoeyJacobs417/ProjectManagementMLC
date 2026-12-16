// Read-only toegang voor AI-agents (MLC Team-plugin) via een vaste API-sleutel.
//
// - De sleutel staat in de env-var AGENT_API_KEY (minimaal 32 tekens).
//   Zonder die var is de agent-API uitgeschakeld (503).
// - De agent stuurt: Authorization: Bearer <AGENT_API_KEY>
// - Alleen GET is toegestaan; de agent-API kan niets wijzigen.
import crypto from 'node:crypto';

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Geeft true terug als het verzoek door mag; anders is de response al verstuurd.
export function requireAgent(req, res) {
  const key = process.env.AGENT_API_KEY || '';
  if (key.length < 32) {
    res.status(503).json({ error: 'Agent-API is uitgeschakeld (AGENT_API_KEY ontbreekt of is korter dan 32 tekens).' });
    return false;
  }
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'De agent-API is alleen-lezen (alleen GET).' });
    return false;
  }
  const header = String(req.headers.authorization || '');
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m || !safeEqual(m[1].trim(), key)) {
    res.status(401).json({ error: 'Ongeldige of ontbrekende API-sleutel.' });
    return false;
  }
  res.setHeader('Cache-Control', 'no-store');
  return true;
}
