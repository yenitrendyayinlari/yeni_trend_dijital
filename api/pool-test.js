import { createClient } from '@supabase/supabase-js';
import { checkLimit, getSettings, getProUntil, getUsage } from './_limits.js';

// Öğrenci tarafı konu testi: soruları SUNUCUDA seçer, böylece question_pool
// tablosu admin-only kalır ve doğru cevap tarayıcıya cevap verilmeden gitmez.
const supabaseAdmin = createClient(
  'https://gzkqylheloxcgpcrftci.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY
);
const BUCKET = 'exam-files';
const TTL = 4 * 60 * 60;

function extractStoragePath(value) {
  if (!value) return null;
  const marker = `/${BUCKET}/`;
  const idx = value.indexOf(marker);
  return idx !== -1 ? value.slice(idx + marker.length) : value;
}
async function signed(value) {
  const path = extractStoragePath(value);
  if (!path) return null;
  const { data, error } = await supabaseAdmin.storage.from(BUCKET).createSignedUrl(path, TTL);
  return error || !data ? null : data.signedUrl;
}
const ids = (a) => (Array.isArray(a) ? a.map(Number).filter((n) => Number.isFinite(n)).slice(0, 200) : []);
const GUEST_LIMIT = 5; // misafir kaç soru çözebilir (App.jsx'teki KonuTesti ile aynı olmalı)
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  // Giriş yapmamış (misafir) öğrenci de başlayabilir; GUEST_LIMIT sorudan sonra giriş istenir.
  // Geçersiz bir jeton gelirse misafir sayılmaz, 401 döner (oturum süresi dolmuş olabilir).
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  let userId = null, userEmail = null;
  if (token) {
    const { data: u, error: ue } = await supabaseAdmin.auth.getUser(token);
    if (ue || !u?.user) return res.status(401).json({ error: 'Oturum geçersiz, tekrar giriş yapın.' });
    userId = u.user.id; userEmail = u.user.email;
  }
  const { action } = req.body || {};

  try {
    if (action === 'next') {
      const lessonIds = ids(req.body.lessonIds);
      const topicIds = ids(req.body.topicIds);
      const outcomeIds = ids(req.body.outcomeIds);
      const seen = new Set(ids(req.body.seen));
      if (!lessonIds.length) return res.status(400).json({ error: 'Ders seçilmedi.' });
      if (!userId && seen.size >= GUEST_LIMIT) return res.status(200).json({ needLogin: true, limit: GUEST_LIMIT });
      const lim = await checkLimit(supabaseAdmin, userId, userEmail);
      if (lim) return res.status(200).json({ limited: true, ...lim });

      // Havuzdaki uygun soruların id'leri (sayfa sayfa)
      const all = [];
      for (let from = 0; ; from += 1000) {
        let q = supabaseAdmin.from('question_pool').select('id').not('pdf_file', 'is', null).in('correct_answer', ['A', 'B', 'C', 'D', 'E']).order('id').range(from, from + 999);
        // Konu/kazanım seçiliyse ders süzgeci uygulanmaz (başka dersten alınmış konular da gelebilsin)
        if (!topicIds.length && !outcomeIds.length) q = q.in('lesson_category_id', lessonIds);
        if (topicIds.length) q = q.in('topic_id', topicIds);
        if (outcomeIds.length) q = q.or([`outcome_id.in.(${outcomeIds.join(',')})`, ...outcomeIds.map((o) => `extra_outcome_ids.cs.[${o}]`)].join(','));
        const { data, error } = await q;
        if (error) throw error;
        all.push(...data.map((r) => r.id));
        if (data.length < 1000) break;
      }
      if (!all.length) return res.status(200).json({ empty: true, total: 0 });

      // Öğrencinin bu sorulardaki son cevabı (misafirde kayıt yok)
      const last = new Map();
      for (let i = 0; userId && i < all.length; i += 500) {
        const { data, error } = await supabaseAdmin.from('student_answers')
          .select('pool_question_id, is_correct, created_at').eq('user_id', userId)
          .in('pool_question_id', all.slice(i, i + 500)).order('created_at', { ascending: true });
        if (error) throw error;
        data.forEach((r) => last.set(r.pool_question_id, r.is_correct));
      }
      const cand = all.filter((id) => !seen.has(id));
      const unseen = cand.filter((id) => !last.has(id));
      const wrong = cand.filter((id) => last.get(id) === false);
      const right = cand.filter((id) => last.get(id) === true);
      const pool = unseen.length ? unseen : wrong.length ? wrong : right;
      const stats = { total: all.length, unseen: all.filter((id) => !last.has(id)).length, wrong: all.filter((id) => last.get(id) === false).length, right: all.filter((id) => last.get(id) === true).length };
      if (!pool.length) return res.status(200).json({ empty: true, ...stats });

      const id = pick(pool);
      const { data: row, error } = await supabaseAdmin.from('question_pool').select('id, pdf_file').eq('id', id).single();
      if (error || !row) throw error || new Error('Soru bulunamadı');
      const url = await signed(row.pdf_file);
      if (!url) return res.status(500).json({ error: 'Soru dosyası bulunamadı.' });
      return res.status(200).json({ id, url, kind: unseen.length ? 'new' : wrong.length ? 'wrong' : 'right', ...stats });
    }

    if (action === 'answer') {
      const poolId = Number(req.body.poolId);
      const choice = ['A', 'B', 'C', 'D', 'E'].includes(req.body.choice) ? req.body.choice : null;
      if (!poolId) return res.status(400).json({ error: 'Geçersiz istek' });
      const { data: row, error } = await supabaseAdmin.from('question_pool').select('id, correct_answer, solution_pdf_file').eq('id', poolId).single();
      if (error || !row) return res.status(404).json({ error: 'Soru bulunamadı' });
      const correct = String(row.correct_answer || '').trim().toUpperCase();
      const isCorrect = !!choice && choice === correct;
      if (userId) {
      const { error: ie } = await supabaseAdmin.from('student_answers').insert({ user_id: userId, pool_question_id: poolId, choice, is_correct: isCorrect });
      if (ie) throw ie;
      }
      return res.status(200).json({ correct, isCorrect, solutionUrl: await signed(row.solution_pdf_file) });
    }

    if (action === 'redeem') {
      if (!userId) return res.status(401).json({ error: 'Giriş gerekli.' });
      const code = String(req.body.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ error: 'Kodu yazın.' });
      const { data: pc } = await supabaseAdmin.from('promo_codes').select('*').eq('code', code).maybeSingle();
      if (!pc || !pc.active) return res.status(200).json({ ok: false, error: 'Kod geçersiz.' });
      if (pc.expires_at && new Date(pc.expires_at).getTime() < Date.now()) return res.status(200).json({ ok: false, error: 'Bu kodun süresi dolmuş.' });
      if (pc.max_uses != null && pc.used_count >= pc.max_uses) return res.status(200).json({ ok: false, error: 'Bu kodun kullanım hakkı dolmuş.' });
      const { error: re } = await supabaseAdmin.from('promo_redemptions').insert({ code, user_id: userId });
      if (re) return res.status(200).json({ ok: false, error: 'Bu kodu daha önce kullandınız.' });
      await supabaseAdmin.from('promo_codes').update({ used_count: pc.used_count + 1 }).eq('code', code);
      const cur = await getProUntil(supabaseAdmin, userId);
      const base = cur && cur.getTime() > Date.now() ? cur.getTime() : Date.now();
      const until = new Date(base + pc.days * 86400000).toISOString();
      await supabaseAdmin.from('user_access').upsert({ user_id: userId, pro_until: until });
      return res.status(200).json({ ok: true, days: pc.days, proUntil: until });
    }

    if (action === 'report') {
      if (!userId) return res.status(401).json({ error: 'Giriş gerekli.' });
      // Öğrencinin tüm cevapları (en eski -> en yeni); soru başına SON cevap sayılır
      const rows = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabaseAdmin.from('student_answers').select('pool_question_id, is_correct, created_at')
          .eq('user_id', userId).order('created_at', { ascending: true }).range(from, from + 999);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 1000) break;
      }
      const last = new Map();
      rows.forEach((r) => last.set(r.pool_question_id, r.is_correct));
      const qids = [...last.keys()];
      const meta = new Map();
      for (let i = 0; i < qids.length; i += 500) {
        const { data, error } = await supabaseAdmin.from('question_pool').select('id, lesson_category_id, topic_id, outcome_id').in('id', qids.slice(i, i + 500));
        if (error) throw error;
        data.forEach((m) => meta.set(m.id, m));
      }
      const [lc, tp, oc] = await Promise.all([
        supabaseAdmin.from('lesson_categories').select('id, name'),
        supabaseAdmin.from('topics').select('id, name, lesson_category_id'),
        supabaseAdmin.from('learning_outcomes').select('id, name, lesson_category_id, topic_id'),
      ]);
      const nm = (r) => new Map((r.data || []).map((x) => [x.id, x]));
      const L = nm(lc), T = nm(tp), O = nm(oc);
      const agg = (keyOf) => {
        const m = new Map();
        qids.forEach((id) => { const k = keyOf(meta.get(id) || {}); if (!k) return; const a = m.get(k) || { id: k, solved: 0, right: 0 }; a.solved++; if (last.get(id)) a.right++; m.set(k, a); });
        return [...m.values()];
      };
      const lessons = agg((m) => m.lesson_category_id).map((a) => ({ ...a, name: L.get(a.id)?.name || 'Ders' })).sort((a, b) => b.solved - a.solved);
      const outcomes = agg((m) => m.outcome_id).map((a) => { const o = O.get(a.id) || {}; return { ...a, name: o.name || 'Kazanım', lessonId: o.lesson_category_id || null, lessonName: L.get(o.lesson_category_id)?.name || '', topicId: o.topic_id || null, topicName: T.get(o.topic_id)?.name || '' }; });
      // Gün gün çözülen soru (son 14 gün)
      const days = {};
      rows.forEach((r) => { const d = String(r.created_at).slice(0, 10); days[d] = (days[d] || 0) + 1; });
      return res.status(200).json({
        totalAnswers: rows.length, uniqueSolved: qids.length,
        right: qids.filter((id) => last.get(id) === true).length, wrong: qids.filter((id) => last.get(id) === false).length,
        lessons, outcomes, days,
        access: await (async () => {
          const st = await getSettings(supabaseAdmin);
          const pro = await getProUntil(supabaseAdmin, userId);
          const u = await getUsage(supabaseAdmin, userId, st);
          return { proUntil: pro && pro.getTime() > Date.now() ? pro.toISOString() : null, limitsEnabled: st.limits_enabled !== false && st.limits_enabled !== 'false', windowLimit: Number(st.window_questions), dailyLimit: Number(st.daily_questions), ...u };
        })(),
      });
    }

    return res.status(400).json({ error: 'Geçersiz istek' });
  } catch (e) {
    console.error('pool-test', e);
    return res.status(500).json({ error: 'Bir hata oluştu, tekrar deneyin.' });
  }
}
