import { createClient } from '@supabase/supabase-js';
import { ADMIN_EMAIL, getSettings } from './_limits.js';

// Admin: kullanım ayarları ve promosyon kodları yönetimi (yalnızca admin@yayinevi.com).
const sb = createClient('https://gzkqylheloxcgpcrftci.supabase.co', process.env.SUPABASE_SERVICE_ROLE_KEY);
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rnd = (n) => Array.from({ length: n }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join('');

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const { data: u, error: ue } = await sb.auth.getUser(token);
  if (ue || u?.user?.email !== ADMIN_EMAIL) return res.status(403).json({ error: 'Yetkisiz' });
  const b = req.body || {};
  try {
    if (b.action === 'get') {
      const { data: codes } = await sb.from('promo_codes').select('*').order('created_at', { ascending: false });
      return res.status(200).json({ settings: await getSettings(sb), codes: codes || [] });
    }
    if (b.action === 'saveSettings') {
      const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
      const rows = [
        { key: 'limits_enabled', value: !!b.settings.limits_enabled },
        { key: 'window_minutes', value: n(b.settings.window_minutes, 60) },
        { key: 'window_questions', value: n(b.settings.window_questions, 20) },
        { key: 'daily_questions', value: n(b.settings.daily_questions, 120) },
        { key: 'promo_default_days', value: n(b.settings.promo_default_days, 30) },
      ];
      const { error } = await sb.from('app_settings').upsert(rows);
      if (error) throw error;
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'createCodes') {
      // count adet kod üretir (kod boşsa rastgele; prefix verilirse başına eklenir). Tek özel kod için code alanı dolu olmalı.
      const days = Math.max(1, Number(b.days) || 30);
      const maxUses = b.maxUses === '' || b.maxUses == null ? null : Math.max(1, Number(b.maxUses));
      const expiresAt = b.expiresAt ? new Date(b.expiresAt + 'T23:59:59+03:00').toISOString() : null;
      const platform = (b.platform || '').trim() || null;
      const rows = [];
      if (b.code && String(b.code).trim()) {
        rows.push({ code: String(b.code).trim().toUpperCase() });
      } else {
        const count = Math.min(200, Math.max(1, Number(b.count) || 1));
        const prefix = String(b.prefix || '').trim().toUpperCase();
        for (let i = 0; i < count; i++) rows.push({ code: (prefix ? prefix + '-' : '') + rnd(6) });
      }
      const { error } = await sb.from('promo_codes').insert(rows.map((r) => ({ ...r, days, max_uses: maxUses, expires_at: expiresAt, platform })));
      if (error) return res.status(400).json({ error: error.code === '23505' ? 'Bu kod zaten var.' : error.message });
      return res.status(200).json({ ok: true, created: rows.map((r) => r.code) });
    }
    if (b.action === 'toggle') {
      await sb.from('promo_codes').update({ active: !!b.active }).eq('code', b.code);
      return res.status(200).json({ ok: true });
    }
    if (b.action === 'delete') {
      await sb.from('promo_codes').delete().eq('code', b.code);
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: 'Geçersiz istek' });
  } catch (e) {
    console.error('admin-usage', e);
    return res.status(500).json({ error: 'Hata: ' + (e.message || e) });
  }
}
