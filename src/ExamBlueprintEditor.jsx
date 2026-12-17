// Sınav içeriği / soru dağılımı: Sınav > Ders > Konu > Kazanım ağacı, her seviyede o sınavdaki soru sayısı.
// Kurallar: Ders sayısı = konu sayılarının toplamı (tam eşit olmalı). Konu sayısı >= kazanımlara yazılan KESİN sayıların toplamı;
// kazanım kutusu boşsa "serbest" (denemede kalan sorular o konunun kazanımlarından rastgele gelir). Kurala uymayan satır
// kırmızı gösterilir ve Kaydet engellenir. Ders / konu / kazanım sırası ▲▼ ile belirlenir (sınava özel). Kaydedilenler:
//   exam_category_lessons (ders, soru sayısı, sıra), exam_distribution (konu / kazanım sayıları),
//   exam_outcome_slots (derse tek tek eklenen kazanım kalemleri: konu blokları ve kazanımlar sırada iç içe olabilir),
//   exam_categories (süre, yanlış katsayısı).
import { useState, useEffect } from 'react';
import { supabase } from './supabase';

const toInt = (v) => { const n = parseInt(String(v == null ? '' : v).trim(), 10); return Number.isFinite(n) && n > 0 ? n : 0; };
const trSort = (a, b) => String(a).localeCompare(String(b), 'tr');

export default function ExamBlueprintEditor({ exam, lessonCategories, topics, learningOutcomes, onClose, onSaved }) {
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState('');
  const [duration, setDuration] = useState('');
  const [wrongRatio, setWrongRatio] = useState('4');
  const [lessons, setLessons] = useState([]); // [{id, count}] -- sıra = dizi sırası
  const [tCount, setTCount] = useState({});
  const [oCount, setOCount] = useState({});
  const [tSort, setTSort] = useState({}); // konu id -> sıra
  const [oSort, setOSort] = useState({}); // kazanım id -> sıra
  const [tOff, setTOff] = useState({}); // bu sınavda sorulmayan konular (id -> true)
  const [oOff, setOOff] = useState({}); // bu sınavda sorulmayan kazanımlar
  const [borrow, setBorrow] = useState({}); // konu id -> bu sınavda hangi dersin altında gösterileceği (başka dersten alınan konu)
  const [open, setOpen] = useState({});
  const [pool, setPool] = useState({ lesson: {}, topic: {}, outcome: {} });
  const [poolReady, setPoolReady] = useState(false);
  const [slots, setSlots] = useState([]); // [{uid, lid, oid, count, sort}] derse tek tek eklenen kazanımlar
  const [slotsOk, setSlotsOk] = useState(true); // exam_outcome_slots tablosu var mı
  const [oFilter, setOFilter] = useState({}); // ders id -> kazanım arama metni
  const [addSel, setAddSel] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');

  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        const ex = await supabase.from('exam_categories').select('duration_min, wrong_ratio').eq('id', exam.id).maybeSingle();
        if (ex.error) throw new Error('Sınav bilgileri okunamadı (sinav_dagilimi.sql çalıştırıldı mı?): ' + ex.error.message);
        const el = await supabase.from('exam_category_lessons').select('lesson_category_id, question_count, sort_order, section_name').eq('exam_category_id', exam.id);
        if (el.error) throw new Error('Dersler okunamadı (sinav_dagilimi.sql çalıştırıldı mı?): ' + el.error.message);
        const ds = await supabase.from('exam_distribution').select('level, ref_id, question_count, sort_order, excluded, parent_lesson_id').eq('exam_category_id', exam.id);
        if (ds.error) throw new Error('Dağılım okunamadı (sinav_dagilimi.sql çalıştırıldı mı?): ' + ds.error.message);
        const sl = await supabase.from('exam_outcome_slots').select('id, lesson_category_id, outcome_id, question_count, sort_order').eq('exam_category_id', exam.id);
        if (dead) return;
        if (sl.error) setSlotsOk(false); else setSlots((sl.data || []).map((r) => ({ uid: 'd' + r.id, lid: r.lesson_category_id, oid: r.outcome_id, count: r.question_count ? String(r.question_count) : '', sort: r.sort_order || 0 })));
        const row = ex.data || {};
        setDuration(row.duration_min ? String(row.duration_min) : '');
        setWrongRatio(row.wrong_ratio == null ? '4' : String(row.wrong_ratio));
        const nameOf = (id) => (lessonCategories.find((l) => l.id === id) || {}).name || '';
        const ls = (el.data || []).slice().sort((a, b) => (a.sort_order - b.sort_order) || trSort(nameOf(a.lesson_category_id), nameOf(b.lesson_category_id)));
        setLessons(ls.map((r) => ({ id: r.lesson_category_id, count: r.question_count ? String(r.question_count) : '', section: r.section_name || '' })));
        const t = {}, o = {}, ts = {}, os = {}, toff = {}, ooff = {}, bw = {};
        (ds.data || []).forEach((r) => {
          if (r.level === 'topic' && r.parent_lesson_id) bw[r.ref_id] = r.parent_lesson_id;
          if (r.excluded) { if (r.level === 'topic') toff[r.ref_id] = true; else ooff[r.ref_id] = true; }
          if (r.level === 'topic') { if (r.question_count > 0) t[r.ref_id] = String(r.question_count); ts[r.ref_id] = r.sort_order || 0; }
          else { if (r.question_count > 0) o[r.ref_id] = String(r.question_count); os[r.ref_id] = r.sort_order || 0; }
        });
        setTCount(t); setOCount(o); setTSort(ts); setOSort(os); setTOff(toff); setOOff(ooff); setBorrow(bw);
        setLoading(false);
      } catch (e) { if (!dead) { setLoadErr(e.message); setLoading(false); } }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam.id]);

  // Havuzdaki soru sayıları (kazanım / konu / ders başına) -- eksik soruyu görmek için
  useEffect(() => {
    let dead = false;
    (async () => {
      const lesson = {}, topic = {}, outcome = {};
      const topicOfOutcome = {};
      learningOutcomes.forEach((o) => { topicOfOutcome[o.id] = o.topic_id; });
      const lessonOfTopic = {};
      topics.forEach((t) => { lessonOfTopic[t.id] = t.lesson_category_id; });
      for (let from = 0; from < 40000; from += 1000) {
        const { data, error } = await supabase.from('question_pool').select('lesson_category_id, topic_id, outcome_id, extra_outcome_ids').order('id').range(from, from + 999);
        if (error || dead) return;
        (data || []).forEach((r) => {
          const oids = new Set();
          if (r.outcome_id != null) oids.add(r.outcome_id);
          (Array.isArray(r.extra_outcome_ids) ? r.extra_outcome_ids : []).forEach((x) => oids.add(Number(x)));
          const tids = new Set(); const lids = new Set();
          if (r.topic_id != null) tids.add(r.topic_id);
          if (r.lesson_category_id != null) lids.add(r.lesson_category_id);
          oids.forEach((oid) => { outcome[oid] = (outcome[oid] || 0) + 1; if (topicOfOutcome[oid] != null) tids.add(topicOfOutcome[oid]); });
          tids.forEach((tid) => { topic[tid] = (topic[tid] || 0) + 1; if (lessonOfTopic[tid] != null) lids.add(lessonOfTopic[tid]); });
          lids.forEach((lid) => { lesson[lid] = (lesson[lid] || 0) + 1; });
        });
        if (!data || data.length < 1000) break;
      }
      if (!dead) { setPool({ lesson, topic, outcome }); setPoolReady(true); }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Bir dersin bu sınavdaki konuları: kendi konuları (başka derse alınmamış olanlar) + başka dersten alınanlar
  const topicsOf = (lid) => topics.filter((t) => (borrow[t.id] ? borrow[t.id] === lid : t.lesson_category_id === lid));
  // ---- Doğrulama ----
  const lessonName = (id) => (lessonCategories.find((l) => l.id === id) || {}).name || `#${id}`;
  const checks = { lesson: {}, topic: {}, slot: {} }; // id -> {err, note}
  let errCount = 0;
  lessons.forEach((l) => {
    const ts = topicsOf(l.id).filter((t) => !tOff[t.id]);
    const cnt = toInt(l.count);
    const sl = slots.filter((x) => x.lid === l.id);
    const sumT = ts.reduce((s, t) => s + toInt(tCount[t.id]), 0) + sl.reduce((s, x) => s + toInt(x.count), 0);
    sl.forEach((x) => { if (!toInt(x.count)) { checks.slot[x.uid] = { err: 'Soru sayısı yaz' }; errCount++; } });
    if ((ts.length > 0 || sl.length > 0) && sumT !== cnt) { checks.lesson[l.id] = { err: `Konu ve kazanımların toplamı ${sumT}, ders sayısı ${cnt} olmalı` }; errCount++; }
    ts.forEach((t) => {
      const os = learningOutcomes.filter((o) => o.topic_id === t.id && !oOff[o.id]);
      const tc = toInt(tCount[t.id]);
      const sumO = os.reduce((s, o) => s + toInt(oCount[o.id]), 0);
      if (sumO > tc) { checks.topic[t.id] = { err: `Kesin kazanımların toplamı ${sumO}, konu sayısı ${tc}'i aşıyor` }; errCount++; }
      else if (tc > 0 && os.length > 0) checks.topic[t.id] = { note: sumO === tc ? `${tc} soru kesin (hepsi kazanımlara dağıtıldı)` : (sumO > 0 ? `${sumO} soru kesin, ${tc - sumO} soru serbest (kazanımlardan rastgele)` : `${tc} soru serbest (kazanımlardan rastgele)`) };
    });
  });
  const total = lessons.reduce((s, l) => s + toInt(l.count), 0);

  const sorted = (arr, sortMap) => arr.slice().sort((a, b) => ((sortMap[a.id] != null ? sortMap[a.id] : 1e6) - (sortMap[b.id] != null ? sortMap[b.id] : 1e6)) || trSort(a.name, b.name));
  // Bir grubun (dersin konuları / konunun kazanımları) sırasını yukarı-aşağı kaydır; tüm grubun sırasını yeniden numaralandır
  const moveIn = (list, sortMap, setSortMap, idx, d) => {
    const j = idx + d;
    if (j < 0 || j >= list.length) return;
    const c = list.slice(); [c[idx], c[j]] = [c[j], c[idx]];
    setSortMap((p) => { const n = { ...p }; c.forEach((x, k) => { n[x.id] = k; }); return n; });
  };
  // Bir dersin sıralı kalemleri: konular ve tek tek eklenen kazanımlar tek listede (sıra = sort değeri)
  const itemsOf = (lid) => {
    const its = [
      ...topicsOf(lid).map((t) => ({ k: 't', t, key: tSort[t.id] != null ? tSort[t.id] : 1e6, nm: t.name })),
      ...slots.filter((x) => x.lid === lid).map((x) => ({ k: 's', s: x, key: x.sort != null ? x.sort : 1e6, nm: '' })),
    ];
    return its.sort((a, b) => (a.key - b.key) || (a.k === b.k ? 0 : a.k === 't' ? -1 : 1) || trSort(a.nm, b.nm));
  };
  const moveItem = (items, idx, d) => {
    const j = idx + d;
    if (j < 0 || j >= items.length) return;
    const c = items.slice(); [c[idx], c[j]] = [c[j], c[idx]];
    setTSort((p) => { const n = { ...p }; c.forEach((x, k) => { if (x.k === 't') n[x.t.id] = k; }); return n; });
    setSlots((arr) => arr.map((x) => { const k = c.findIndex((y) => y.k === 's' && y.s.uid === x.uid); return k >= 0 ? { ...x, sort: k } : x; }));
  };
  const addSlot = (lid, oid) => {
    const its = itemsOf(lid);
    const mx = its.reduce((m, x) => Math.max(m, x.key === 1e6 ? -1 : x.key), -1);
    setSlots((arr) => [...arr, { uid: 'n' + Date.now() + Math.random().toString(36).slice(2, 6), lid, oid, count: '', sort: Math.max(mx + 1, its.length) }]);
    setOpen((p) => ({ ...p, ['l:' + lid]: true }));
  };
  const move = (i, d) => setLessons((arr) => { const j = i + d; if (j < 0 || j >= arr.length) return arr; const c = arr.slice(); [c[i], c[j]] = [c[j], c[i]]; return c; });
  const addLesson = () => {
    const id = Number(addSel);
    if (!id || lessons.some((l) => l.id === id)) return;
    setLessons((arr) => [...arr, { id, count: '' }]); setAddSel('');
  };
  const removeLesson = (id) => {
    if (!window.confirm(`"${lessonName(id)}" dersi bu sınavdan çıkarılsın mı? (Ders silinmez, bu sınavdaki dağılımı kaybolur. Kaydet'e basınca uygulanır.)`)) return;
    setLessons((arr) => arr.filter((l) => l.id !== id));
  };

  const save = async () => {
    if (errCount > 0 || saving) return;
    setSaving(true); setSaveMsg('');
    try {
      const wr = toInt(wrongRatio);
      const up = await supabase.from('exam_categories').update({ duration_min: toInt(duration) || null, wrong_ratio: wr }).eq('id', exam.id);
      if (up.error) throw new Error(up.error.message);
      // Dersler: önce çıkarılanlar, sonra mevcutlar (upsert)
      const keepIds = lessons.map((l) => l.id);
      const cur = await supabase.from('exam_category_lessons').select('lesson_category_id').eq('exam_category_id', exam.id);
      if (cur.error) throw new Error(cur.error.message);
      const removed = (cur.data || []).map((r) => r.lesson_category_id).filter((id) => !keepIds.includes(id));
      if (removed.length) {
        const del = await supabase.from('exam_category_lessons').delete().eq('exam_category_id', exam.id).in('lesson_category_id', removed);
        if (del.error) throw new Error(del.error.message);
      }
      if (lessons.length) {
        const rows = lessons.map((l, i) => ({ exam_category_id: exam.id, lesson_category_id: l.id, question_count: toInt(l.count), sort_order: i, section_name: (l.section || '').trim() || null }));
        const ins = await supabase.from('exam_category_lessons').upsert(rows, { onConflict: 'exam_category_id,lesson_category_id' });
        if (ins.error) throw new Error(ins.error.message);
      }
      // Dağılım: bu sınavın eski satırlarını silip yenilerini yaz (yalnız sınavda olan derslerin konu/kazanımları)
      const del2 = await supabase.from('exam_distribution').delete().eq('exam_category_id', exam.id);
      if (del2.error) throw new Error(del2.error.message);
      const dist = [];
      lessons.forEach((l) => {
        itemsOf(l.id).forEach((it, ti) => {
          if (it.k !== 't') return;
          const t = it.t;
          const tx = !!tOff[t.id];
          dist.push({ exam_category_id: exam.id, level: 'topic', ref_id: t.id, question_count: tx ? 0 : toInt(tCount[t.id]), sort_order: ti, excluded: tx, parent_lesson_id: borrow[t.id] || null });
          sorted(learningOutcomes.filter((o) => o.topic_id === t.id), oSort).forEach((o, oi) => {
            const ox = tx || !!oOff[o.id];
            dist.push({ exam_category_id: exam.id, level: 'outcome', ref_id: o.id, question_count: ox ? 0 : toInt(oCount[o.id]), sort_order: oi, excluded: ox });
          });
        });
      });
      if (dist.length) {
        const ins2 = await supabase.from('exam_distribution').insert(dist);
        if (ins2.error) throw new Error(ins2.error.message);
      }
      if (slotsOk || slots.length) {
        const dl = await supabase.from('exam_outcome_slots').delete().eq('exam_category_id', exam.id);
        if (dl.error) throw new Error('Kazanım kalemleri yazılamadı (kazanim_kalemleri.sql çalıştırıldı mı?): ' + dl.error.message);
        const srows = [];
        lessons.forEach((l) => { itemsOf(l.id).forEach((it, k) => { if (it.k === 's') srows.push({ exam_category_id: exam.id, lesson_category_id: l.id, outcome_id: it.s.oid, question_count: toInt(it.s.count), sort_order: k }); }); });
        if (srows.length) { const si = await supabase.from('exam_outcome_slots').insert(srows); if (si.error) throw new Error(si.error.message); }
      }
      setSaveMsg('Kaydedildi ✓');
      if (onSaved) onSaved();
    } catch (e) { setSaveMsg('Kaydedilemedi: ' + e.message); }
    setSaving(false);
  };

  // ---- Görünüm ----
  const numInp = (value, onChange, hasErr, ph = '0') => (
    <input type="text" inputMode="numeric" value={value} placeholder={ph} onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ''))}
      style={{ width: '54px', padding: '5px 6px', textAlign: 'center', borderRadius: '6px', border: `1.5px solid ${hasErr ? '#dc2626' : '#cbd5e1'}`, backgroundColor: hasErr ? '#fef2f2' : '#fff', fontSize: '0.88rem' }} />
  );
  const upDown = (onUp, onDown, firstRow, lastRow) => (
    <>
      <button type="button" onClick={onUp} disabled={firstRow} title="Yukarı" style={{ border: 'none', background: 'none', cursor: 'pointer', opacity: firstRow ? 0.25 : 1, padding: '0 2px' }}>▲</button>
      <button type="button" onClick={onDown} disabled={lastRow} title="Aşağı" style={{ border: 'none', background: 'none', cursor: 'pointer', opacity: lastRow ? 0.25 : 1, padding: '0 2px' }}>▼</button>
    </>
  );
  const offBtn = (off, toggle, what) => (
    <button type="button" onClick={toggle} title={off ? 'Bu sınava geri al' : `Bu ${what} bu sınavdan çıkar (havuzdan silinmez)`}
      style={{ border: 'none', background: off ? '#dcfce7' : '#fee2e2', color: off ? '#15803d' : '#dc2626', borderRadius: '6px', cursor: 'pointer', padding: '3px 7px', fontSize: '0.75rem' }}>{off ? '↩' : '✕'}</button>
  );
  const arrow = (k) => (
    <button type="button" onClick={() => setOpen((p) => ({ ...p, [k]: !p[k] }))} style={{ border: 'none', background: 'none', cursor: 'pointer', width: '20px', color: '#64748b' }}>{open[k] ? '▾' : '▸'}</button>
  );
  const poolBadge = (n, need) => {
    if (!poolReady) return null;
    const have = n || 0;
    const low = need > 0 && have < need;
    return <span title="Soru havuzundaki soru sayısı" style={{ fontSize: '0.72rem', color: low ? '#b45309' : '#94a3b8', fontWeight: low ? 'bold' : 'normal', whiteSpace: 'nowrap' }}>havuz {have}{low ? ' (eksik)' : ''}</span>;
  };
  const statusText = (c) => (c && c.err ? <div style={{ color: '#dc2626', fontSize: '0.74rem', fontWeight: 'bold', paddingLeft: '28px' }}>⚠ {c.err}</div> : (c && c.note ? <div style={{ color: '#94a3b8', fontSize: '0.72rem', paddingLeft: '28px' }}>{c.note}</div> : null));

  const freeLessons = (() => {
    const sinavDersIds = new Set(lessons.map((l) => l.id));
    return lessonCategories.filter((l) => !sinavDersIds.has(l.id)).sort((a, b) => trSort(a.name, b.name));
  })();

  return (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1020, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '14px' }}>
      <div style={{ backgroundColor: '#fff', borderRadius: '12px', padding: '18px 20px', width: '900px', maxWidth: '100%', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
          <h2 style={{ margin: 0, fontSize: '1.15rem' }}>📐 {exam.name} · içerik ve soru dağılımı</h2>
          <button onClick={onClose} style={{ marginLeft: 'auto', padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#f1f5f9', cursor: 'pointer' }}>Kapat ✕</button>
        </div>

        {loading ? <p style={{ color: '#64748b' }}>Yükleniyor…</p> : loadErr ? <p style={{ color: '#dc2626' }}>{loadErr}</p> : (
          <>
            <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap', alignItems: 'center', padding: '8px 0 10px', borderBottom: '1px solid #e2e8f0', fontSize: '0.88rem' }}>
              <span>Toplam soru: <b style={{ fontSize: '1.05rem' }}>{total}</b></span>
              <label>Süre: <input type="text" inputMode="numeric" value={duration} onChange={(e) => setDuration(e.target.value.replace(/[^\d]/g, ''))} placeholder="130" style={{ width: '56px', padding: '5px 6px', textAlign: 'center', borderRadius: '6px', border: '1.5px solid #cbd5e1' }} /> dk</label>
              <label>Her <input type="text" inputMode="numeric" value={wrongRatio} onChange={(e) => setWrongRatio(e.target.value.replace(/[^\d]/g, ''))} style={{ width: '46px', padding: '5px 6px', textAlign: 'center', borderRadius: '6px', border: '1.5px solid #cbd5e1' }} /> yanlış 1 doğruyu götürür <span style={{ color: '#94a3b8', fontSize: '0.75rem' }}>(0 = götürmez)</span></label>
            </div>

            <div style={{ overflowY: 'auto', flex: 1, minHeight: '200px', padding: '8px 0' }}>
              {lessons.length === 0 && <p style={{ color: '#94a3b8', fontSize: '0.86rem' }}>Bu sınava henüz ders eklenmedi. Aşağıdan ekleyin.</p>}
              {lessons.map((l, i) => {
                const ts = sorted(topicsOf(l.id), tSort);
                const items = itemsOf(l.id);
                const nSlots = items.filter((x) => x.k === 's').length;
                const activeTopics = ts.filter((t) => !tOff[t.id]).length;
                const c = checks.lesson[l.id];
                const lcnt = toInt(l.count);
                return (
                  <div key={l.id} style={{ borderBottom: '1px solid #e2e8f0', padding: '6px 0' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      {arrow('l:' + l.id)}
                      <span style={{ fontWeight: 'bold', flex: 1 }}>{lessonName(l.id)} <span style={{ fontWeight: 'normal', color: '#94a3b8', fontSize: '0.74rem' }}>({activeTopics} konu{activeTopics !== ts.length ? `, ${ts.length - activeTopics} çıkarıldı` : ''}{nSlots ? `, ${nSlots} kazanım` : ''})</span></span>
                      <input type="text" value={l.section || ''} onChange={(ev) => setLessons((arr) => arr.map((x) => (x.id === l.id ? { ...x, section: ev.target.value } : x)))} placeholder="Bölüm (ör. Genel Yetenek)" title="Denemede soru numaraları bölüm bazında 1'den başlar. Aynı bölüm adını yazdığın dersler birleşir." style={{ width: '170px', padding: '4px 8px', borderRadius: '6px', border: '1.5px solid #cbd5e1', fontSize: '0.78rem' }} />
                      {poolBadge(pool.lesson[l.id], lcnt)}
                      {numInp(l.count, (v) => setLessons((arr) => arr.map((x) => (x.id === l.id ? { ...x, count: v } : x))), !!(c && c.err))}
                      <button type="button" onClick={() => move(i, -1)} disabled={i === 0} title="Yukarı" style={{ border: 'none', background: 'none', cursor: 'pointer', opacity: i === 0 ? 0.25 : 1 }}>▲</button>
                      <button type="button" onClick={() => move(i, 1)} disabled={i === lessons.length - 1} title="Aşağı" style={{ border: 'none', background: 'none', cursor: 'pointer', opacity: i === lessons.length - 1 ? 0.25 : 1 }}>▼</button>
                      <button type="button" onClick={() => removeLesson(l.id)} title="Sınavdan çıkar" style={{ border: 'none', background: '#fee2e2', color: '#dc2626', borderRadius: '6px', cursor: 'pointer', padding: '3px 7px', fontSize: '0.75rem' }}>✕</button>
                    </div>
                    {statusText(c)}
                    {open['l:' + l.id] && (
                      <div style={{ paddingLeft: '26px', paddingTop: '4px' }}>
                        {items.length === 0 && <p style={{ color: '#cbd5e1', fontSize: '0.76rem', margin: '4px 0' }}>Bu derse bağlı konu yok.</p>}
                        {items.map((it, ti) => {
                          if (it.k === 's') {
                            const x = it.s; const o = learningOutcomes.find((q) => q.id === x.oid) || {}; const tp = topics.find((q) => q.id === o.topic_id) || {};
                            const sc = checks.slot[x.uid];
                            return (
                              <div key={x.uid} style={{ borderTop: '1px solid #f1f5f9', padding: '4px 0', display: 'flex', alignItems: 'center', gap: '6px', background: '#f8fafc' }}>
                                <span style={{ width: '20px', textAlign: 'center', color: '#7c3aed', fontSize: '0.8rem' }} title="Tek tek eklenen kazanım">◆</span>
                                <span style={{ flex: 1, fontSize: '0.84rem' }}><span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>{lessonName(tp.lesson_category_id)} › {tp.name} › </span>{o.name || ('#' + x.oid)}</span>
                                {sc && <span style={{ color: '#dc2626', fontSize: '0.72rem', fontWeight: 'bold' }}>{sc.err}</span>}
                                {poolBadge(pool.outcome[x.oid], toInt(x.count))}
                                {numInp(x.count, (v) => setSlots((arr) => arr.map((y) => (y.uid === x.uid ? { ...y, count: v } : y))), !!sc, '1')}
                                {upDown(() => moveItem(items, ti, -1), () => moveItem(items, ti, 1), ti === 0, ti === items.length - 1)}
                                <button type="button" title="Bu kalemi sil" onClick={() => setSlots((arr) => arr.filter((y) => y.uid !== x.uid))} style={{ border: 'none', background: '#fee2e2', color: '#dc2626', borderRadius: '6px', cursor: 'pointer', padding: '3px 7px', fontSize: '0.75rem' }}>✕</button>
                              </div>
                            );
                          }
                          const t = it.t;
                          const os = sorted(learningOutcomes.filter((o) => o.topic_id === t.id), oSort);
                          const tc = checks.topic[t.id];
                          const tx = !!tOff[t.id];
                          const tcnt = tx ? 0 : toInt(tCount[t.id]);
                          return (
                            <div key={t.id} style={{ borderTop: '1px solid #f1f5f9', padding: '4px 0', opacity: tx ? 0.55 : 1 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                {arrow('t:' + t.id)}
                                <span style={{ flex: 1, fontSize: '0.88rem', textDecoration: tx ? 'line-through' : 'none' }}>{t.name} <span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>({os.length} kazanım)</span>{borrow[t.id] && <span style={{ color: '#2563eb', fontSize: '0.72rem', marginLeft: '6px' }}>{lessonName(t.lesson_category_id)}'dan</span>}{tx && <span style={{ color: '#b45309', fontSize: '0.72rem', marginLeft: '6px' }}>bu sınavda sorulmuyor</span>}</span>
                                {!tx && poolBadge(pool.topic[t.id], tcnt)}
                                {!tx && numInp(tCount[t.id] || '', (v) => setTCount((p) => ({ ...p, [t.id]: v })), !!(tc && tc.err))}
                                {!tx && upDown(() => moveItem(items, ti, -1), () => moveItem(items, ti, 1), ti === 0, ti === items.length - 1)}
                                {borrow[t.id]
                                  ? <button type="button" title="Bu sınavdan kaldır" onClick={() => setBorrow((p) => { const n = { ...p }; delete n[t.id]; return n; })} style={{ border: 'none', background: '#fee2e2', color: '#dc2626', borderRadius: '6px', cursor: 'pointer', padding: '3px 7px', fontSize: '0.75rem' }}>✕</button>
                                  : offBtn(tx, () => setTOff((p) => ({ ...p, [t.id]: !p[t.id] })), 'konuyu')}
                              </div>
                              {!tx && statusText(tc)}
                              {open['t:' + t.id] && (
                                <div style={{ paddingLeft: '26px' }}>
                                  {os.length === 0 && <p style={{ color: '#cbd5e1', fontSize: '0.74rem', margin: '3px 0' }}>Bu konuya bağlı kazanım yok.</p>}
                                  {os.map((o, oi) => {
                                    const ox = tx || !!oOff[o.id];
                                    return (
                                    <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '3px 0', opacity: ox ? 0.55 : 1 }}>
                                      <span style={{ width: '20px' }} />
                                      <span style={{ flex: 1, fontSize: '0.82rem', color: '#475569', textDecoration: ox ? 'line-through' : 'none' }}>{o.name}</span>
                                      {!ox && poolBadge(pool.outcome[o.id], toInt(oCount[o.id]))}
                                      {!ox && numInp(oCount[o.id] || '', (v) => setOCount((p) => ({ ...p, [o.id]: v })), false, '–')}
                                      {!ox && upDown(() => moveIn(os, oSort, setOSort, oi, -1), () => moveIn(os, oSort, setOSort, oi, 1), oi === 0, oi === os.length - 1)}
                                      {!tx && offBtn(!!oOff[o.id], () => setOOff((p) => ({ ...p, [o.id]: !p[o.id] })), 'kazanımı')}
                                    </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          );
                        })}
                        <div style={{ paddingTop: '8px' }}>
                          <select value="" onChange={(e) => { const tid = Number(e.target.value); if (tid) { setBorrow((p) => ({ ...p, [tid]: l.id })); setOpen((p) => ({ ...p, ['l:' + l.id]: true })); } }} style={{ padding: '5px', borderRadius: '6px', border: '1px dashed #94a3b8', fontSize: '0.8rem', maxWidth: '100%' }}>
                            <option value="">+ Başka dersten konu ekle…</option>
                            {lessonCategories.filter((x) => !lessons.some((q) => q.id === x.id)).sort((a, b) => trSort(a.name, b.name)).map((x) => {
                              const ops = topics.filter((t) => t.lesson_category_id === x.id && !borrow[t.id]);
                              return ops.length ? <optgroup key={x.id} label={x.name}>{ops.sort((a, b) => trSort(a.name, b.name)).map((t) => <option key={t.id} value={t.id}>{x.name} › {t.name}</option>)}</optgroup> : null;
                            })}
                          </select>
                        </div>
                        <div style={{ paddingTop: '6px', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                          <input type="text" value={oFilter[l.id] || ''} onChange={(e) => setOFilter((p) => ({ ...p, [l.id]: e.target.value }))} placeholder="Kazanım ara (ör. paragraf)…" style={{ width: '190px', padding: '5px 8px', borderRadius: '6px', border: '1px dashed #7c3aed', fontSize: '0.8rem' }} />
                          <select value="" onChange={(e) => { const oid = Number(e.target.value); if (oid) addSlot(l.id, oid); }} style={{ padding: '5px', borderRadius: '6px', border: '1px dashed #7c3aed', fontSize: '0.8rem', maxWidth: '100%' }}>
                            <option value="">◆ Tek kazanım ekle (sıraya girer)…</option>
                            {(() => {
                              const f = (oFilter[l.id] || '').toLocaleLowerCase('tr').trim();
                              const groupsOut = [];
                              topics.slice().sort((a, b) => trSort(lessonName(a.lesson_category_id) + a.name, lessonName(b.lesson_category_id) + b.name)).forEach((tp) => {
                                const lab = `${lessonName(tp.lesson_category_id)} › ${tp.name}`;
                                const os2 = learningOutcomes.filter((o) => o.topic_id === tp.id && (!f || (lab + ' ' + o.name).toLocaleLowerCase('tr').includes(f)));
                                if (os2.length) groupsOut.push(<optgroup key={tp.id} label={lab}>{os2.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</optgroup>);
                              });
                              return groupsOut.slice(0, 60);
                            })()}
                          </select>
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>Aynı kazanım farklı sıralarda tekrar eklenebilir.</span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', borderTop: '1px solid #e2e8f0', paddingTop: '10px' }}>
              <select value={addSel} onChange={(e) => setAddSel(e.target.value)} style={{ padding: '7px', borderRadius: '6px', border: '1px solid #cbd5e1', minWidth: '180px' }}>
                <option value="">+ Ders ekle…</option>
                {freeLessons.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <button type="button" onClick={addLesson} disabled={!addSel} style={{ padding: '7px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', cursor: addSel ? 'pointer' : 'not-allowed' }}>Ekle</button>
              <span style={{ marginLeft: 'auto', fontSize: '0.82rem', color: saveMsg.startsWith('Kaydedilemedi') ? '#dc2626' : '#16a34a' }}>{saveMsg}</span>
              {errCount > 0 && <span style={{ fontSize: '0.8rem', color: '#dc2626', fontWeight: 'bold' }}>{errCount} satırda toplam tutmuyor — kaydedilemez</span>}
              <button type="button" onClick={save} disabled={errCount > 0 || saving} style={{ padding: '9px 22px', borderRadius: '8px', border: 'none', backgroundColor: errCount > 0 ? '#cbd5e1' : '#16a34a', color: '#fff', fontWeight: 'bold', cursor: errCount > 0 || saving ? 'not-allowed' : 'pointer' }}>{saving ? 'Kaydediliyor…' : 'Kaydet'}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
