// GET  /api/admin/users    - lijst gebruikers
// POST /api/admin/users    - nieuwe gebruiker
import { requireAdmin, hashPassword, newId, ROLE_ADMIN, ROLE_PM, ROLE_EXTERNAL } from '../../lib/auth.js';
import { listUsers, saveUser, getUserByEmail } from '../../lib/db.js';

export default async function handler(req, res) {
  const admin = await requireAdmin(req, res);
  if (!admin) return;

  if (req.method === 'GET') {
    const users = await listUsers();
    res.status(200).json({
      users: users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        active: u.active,
        language: u.language || 'nl',
      })),
    });
    return;
  }

  if (req.method === 'POST') {
    const { name, email, password, role, language } = req.body || {};
    const isExternal = role === ROLE_EXTERNAL;
    if (!name || !email || (!isExternal && !password)) {
      res.status(400).json({ error: isExternal ? 'name en email verplicht' : 'name, email en password verplicht' });
      return;
    }
    if (await getUserByEmail(email)) {
      res.status(409).json({ error: 'E-mail bestaat al' });
      return;
    }
    const user = {
      id: newId('u_'),
      email: String(email).toLowerCase(),
      name: String(name),
      role: isExternal ? ROLE_EXTERNAL : role === ROLE_ADMIN ? ROLE_ADMIN : ROLE_PM,
      active: true,
      // Externe projectmanagers hebben geen wachtwoord en kunnen dus niet inloggen.
      password_hash: isExternal ? null : await hashPassword(password),
      ...(isExternal ? { language: String(language || 'nl').toLowerCase() === 'en' ? 'en' : 'nl' } : {}),
      created_at: new Date().toISOString(),
    };
    await saveUser(user);
    res.status(201).json({
      user: { id: user.id, name: user.name, email: user.email, role: user.role, active: true, language: user.language || 'nl' },
    });
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}
