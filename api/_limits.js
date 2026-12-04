// Kullanım sınırı yardımcıları (api/_limits.js: alt çizgiyle başlayan dosya Vercel'de uç nokta olmaz).
export const ADMIN_EMAIL = 'admin@yayinevi.com';
const DEFAULTS = { limits_enabled: true, window_minutes: 60, window_questions: 20, daily_questions: 120, promo_default_days: 30 };

export async function getSettings(sb) {
  const { data } = await sb.from('app_settings').select('key, value');
  const s = { ...DEFAULTS };
  (data || []).forEach((r) => { s[r.key] = r.value; });
  return s;
}

// Türkiye saatine (UTC+3) göre bugünün başlangıcı ve yarının başlangıcı
export function dayBounds(now = new Date()) {
  const off = 3 * 3600 * 1000;
  const start = new Date(Math.floor((now.getTime() + off) / 86400000) * 86400000 - off);
  return { start, end: new Date(start.getTime() + 86400000) };
}

export async function getProUntil(sb, userId) {
  const { data } = await sb.from('user_access').select('pro_until').eq('user_id', userId).maybeSingle();
  return data?.pro_until ? new Date(data.pro_until) : null;
}

// Kullanım: süre penceresi cevap kayıtlarından türetilir (ilk cevap pencereyi başlatır), günlük = bugünkü cevaplar + oluşturulan denemeler
export async function getUsage(sb, userId, s) {
  const now = new Date();
  const { start, end } = dayBounds(now);
  const since = new Date(Math.min(start.getTime(), now.getTime() - 24 * 3600 * 1000));
  const { data: ans } = await sb.from('student_answers').select('created_at').eq('user_id', userId).gte('created_at', since.toISOString()).order('created_at', { ascending: true }).limit(5000);
  const winMs = Number(s.window_minutes) * 60000;
  let ws = null, wc = 0, daily = 0;
  (ans || []).forEach((r) => {
    const t = new Date(r.created_at).getTime();
    if (t >= start.getTime()) daily++;
    if (ws === null || t >= ws + winMs) { ws = t; wc = 0; }
    wc++;
  });
  const windowActive = ws !== null && ws + winMs > now.getTime();
  const { data: logs } = await sb.from('usage_log').select('amount').eq('user_id', userId).gte('created_at', start.toISOString());
  daily += (logs || []).reduce((t, r) => t + (r.amount || 0), 0);
  return {
    windowUsed: windowActive ? wc : 0,
    windowResetAt: windowActive ? new Date(ws + winMs).toISOString() : null,
    dailyUsed: daily,
    dailyResetAt: end.toISOString(),
  };
}

// Engel var mı? null = serbest
export async function checkLimit(sb, userId, email, { asking = 1, isDeneme = false } = {}) {
  if (!userId || email === ADMIN_EMAIL) return null;
  const s = await getSettings(sb);
  if (s.limits_enabled === false || s.limits_enabled === 'false') return null;
  const pro = await getProUntil(sb, userId);
  if (pro && pro.getTime() > Date.now()) return null;
  const u = await getUsage(sb, userId, s);
  const base = { windowLimit: Number(s.window_questions), dailyLimit: Number(s.daily_questions), ...u };
  if (u.dailyUsed + (isDeneme ? asking : 1) > Number(s.daily_questions)) return { ...base, reason: 'daily', resetAt: u.dailyResetAt };
  if (!isDeneme && u.windowUsed >= Number(s.window_questions)) return { ...base, reason: 'window', resetAt: u.windowResetAt };
  return null;
}
