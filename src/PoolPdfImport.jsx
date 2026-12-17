import React, { useState, useRef, useEffect } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import CategoryPicker from './CategoryPicker';
import { readAnswerFromPage } from './pdfAnswer';

// "PDF'lerden aktar": InDesign'dan alınan SORU PDF'i ve ÇÖZÜM PDF'i (tek çok sayfalı dosya ya da çok sayıda tek sayfalık dosya)
// -> her sayfa 1 soru. Soru N, çözüm N ile eşleşir. Doğru cevap, çözüm sayfasının en alt satırındaki |A|B|C|D|E| çizgisinde
// KALIN yazılmış harften (yazı tipi farkından) karakter olarak okunur. Ders/Konu/Kazanım, aralık, Grup Adı ve bağlı
// soru grupları "Toplu aktar" ile aynı mantıktadır. Kayıt: her sayfa tek sayfalık PDF'e bölünür, depoya yüklenir, question_pool'a eklenir.
const natCmp = (a, b) => a.name.localeCompare(b.name, 'tr', { numeric: true, sensitivity: 'base' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function PoolPdfImport({
  supabase, lessonCategories, topics, learningOutcomes, existingGroups = [],
  onCreateLesson, onCreateTopic, onCreateOutcome, onClose, onSaved,
}) {
  const [batchName, setBatchName] = useState('');
  const [ids, setIds] = useState({ dersId: '', konuId: '', kazanimId: '' });
  const [range, setRange] = useState('');
  const [groups, setGroups] = useState('');
  const [qNames, setQNames] = useState([]);
  const [sNames, setSNames] = useState([]);
  const [items, setItems] = useState([]); // {n, q:{f,p}, s:{f,p}|null, answer:'', auto:'', done:false, err:''}
  const [loading, setLoading] = useState('');
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState({ cur: 0, total: 0 });
  const [log, setLog] = useState([]);
  const [notes, setNotes] = useState([]);
  const [sel, setSel] = useState(null);
  const [hidden, setHidden] = useState(false);
  const qFiles = useRef([]); const sFiles = useRef([]); // {name, bytes:ArrayBuffer, pdf:pdfjsDoc, n:pageCount}
  const libDocs = useRef(new Map());
  const qCanvas = useRef(null); const sCanvas = useRef(null);

  const loadSide = async (fileList, which) => {
    const files = Array.from(fileList || []).sort(natCmp);
    const out = [];
    for (let i = 0; i < files.length; i++) {
      setLoading(`${which === 'q' ? 'Soru' : 'Çözüm'} PDF okunuyor: ${i + 1}/${files.length}`);
      const bytes = await files[i].arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: bytes.slice(0) }).promise;
      out.push({ name: files[i].name, bytes, pdf, n: pdf.numPages });
      if (i % 20 === 19) await sleep(0);
    }
    return out;
  };

  const rebuild = async (qf, sf) => {
    const qUnits = []; qf.forEach((f, fi) => { for (let p = 1; p <= f.n; p++) qUnits.push({ f: fi, p }); });
    const sUnits = []; sf.forEach((f, fi) => { for (let p = 1; p <= f.n; p++) sUnits.push({ f: fi, p }); });
    const nt = [];
    if (sUnits.length && qUnits.length !== sUnits.length) nt.push(`Soru sayfası (${qUnits.length}) ile çözüm sayfası (${sUnits.length}) eşit değil -- eşleştirme sıraya göredir; fazla olan tarafta eşleşme olmaz. Dosyaları kontrol edin.`);
    const total = qUnits.length;
    const arr = [];
    for (let i = 0; i < total; i++) {
      let auto = '';
      const s = sUnits[i] || null;
      if (s) {
        setLoading(`Cevaplar okunuyor: ${i + 1}/${total}`);
        try { const pg = await sf[s.f].pdf.getPage(s.p); auto = (await readAnswerFromPage(pg)) || ''; pg.cleanup(); } catch (_) { auto = ''; }
        if (i % 25 === 24) await sleep(0);
      }
      arr.push({ n: i + 1, q: qUnits[i], s, answer: auto, auto, done: false, err: '' });
    }
    const unread = arr.filter((x) => !x.answer).length;
    if (!sUnits.length && total) nt.push('Çözüm PDF seçilmedi -- cevapları listeden elle seçmeniz gerekir.');
    else if (unread) nt.push(`${unread} sorunun cevabı okunamadı (kırmızı) -- listeden seçin.`);
    setNotes(nt); setItems(arr); setSel(arr.length ? 1 : null); setLoading('');
  };

  const pickQ = async (e) => {
    try {
      const qf = await loadSide(e.target.files, 'q'); qFiles.current = qf; libDocs.current = new Map();
      setQNames(qf.map((f) => `${f.name} (${f.n} sf)`));
      await rebuild(qf, sFiles.current);
    } catch (err) { setLoading(''); alert('Soru PDF okunamadı: ' + err.message); }
  };
  const pickS = async (e) => {
    try {
      const sf = await loadSide(e.target.files, 's'); sFiles.current = sf;
      setSNames(sf.map((f) => `${f.name} (${f.n} sf)`));
      if (qFiles.current.length) await rebuild(qFiles.current, sf);
      else setLoading('');
    } catch (err) { setLoading(''); alert('Çözüm PDF okunamadı: ' + err.message); }
  };

  // bağlı gruplar: "650-651, 652-653" -> {650:'G650',651:'G650',...}
  const parseGroups = (t) => {
    const map = {}; const bad = [];
    String(t || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).forEach((part) => {
      if (!/^\d+(\s*[-–]\s*\d+)+$/.test(part)) { bad.push(part); return; }
      const nums = part.split(/\s*[-–]\s*/).map((x) => parseInt(x, 10));
      let members;
      if (nums.length === 2) {
        if (nums[1] <= nums[0]) { bad.push(part); return; }
        members = []; for (let k = nums[0]; k <= nums[1]; k++) members.push(k);
      } else {
        if (new Set(nums).size !== nums.length) { bad.push(part); return; }
        members = nums;
      }
      const code = 'G' + Math.min(...members);
      members.forEach((k) => { if (map[k]) bad.push(k + ' iki grupta'); else map[k] = code; });
    });
    return { map, bad };
  };
  // "1-50, 60" -> Set; boş = hepsi
  const parseRange = (t, max) => {
    const s = new Set(); const bad = [];
    const parts = String(t || '').split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) { for (let i = 1; i <= max; i++) s.add(i); return { set: s, bad }; }
    parts.forEach((p) => {
      const m = p.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
      if (!m) { bad.push(p); return; }
      const a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      if (b < a || a < 1 || b > max) { bad.push(p); return; }
      for (let k = a; k <= b; k++) s.add(k);
    });
    return { set: s, bad };
  };

  // önizleme
  useEffect(() => {
    const it = items.find((x) => x.n === sel);
    if (!it || hidden) return;
    let dead = false;
    const draw = async (ref, src, files) => {
      const cv = ref.current; if (!cv) return;
      const ctx = cv.getContext('2d');
      if (!src) { cv.width = 10; cv.height = 10; ctx.clearRect(0, 0, 10, 10); return; }
      const pg = await files[src.f].pdf.getPage(src.p);
      const vp = pg.getViewport({ scale: 1.5 });
      if (dead) return;
      cv.width = vp.width; cv.height = vp.height;
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    };
    draw(qCanvas, it.q, qFiles.current).catch(() => {});
    draw(sCanvas, it.s, sFiles.current).catch(() => {});
    return () => { dead = true; };
  }, [sel, items.length, hidden]);

  const setAns = (n, v) => setItems((arr) => arr.map((x) => (x.n === n ? { ...x, answer: v } : x)));

  const getLib = async (files, fi) => {
    const key = (files === qFiles.current ? 'q' : 's') + fi;
    if (!libDocs.current.has(key)) libDocs.current.set(key, await PDFDocument.load(files[fi].bytes, { ignoreEncryption: true }));
    return libDocs.current.get(key);
  };
  const pageBytes = async (files, src) => {
    const srcDoc = await getLib(files, src.f);
    const out = await PDFDocument.create();
    const [pg] = await out.copyPages(srcDoc, [src.p - 1]);
    out.addPage(pg);
    return out.save();
  };
  const upload = async (bytes, prefix) => {
    const name = `${prefix}_${Math.random().toString(36).substring(2)}_${Date.now()}.pdf`;
    const { error } = await supabase.storage.from('exam-files').upload(name, new Blob([bytes], { type: 'application/pdf' }));
    if (error) throw new Error('yüklenemedi: ' + error.message);
    return name;
  };

  const run = async () => {
    const batch = batchName.trim();
    if (!batch) { alert('Önce "Grup Adı" alanını doldurun.'); return; }
    if (!ids.dersId) { alert('Önce Ders seçin (Konu/Kazanım isteğe bağlı).'); return; }
    const rg = parseRange(range, items.length);
    if (rg.bad.length) { alert('Aralık hatalı: ' + rg.bad.join(', ')); return; }
    const grp = parseGroups(groups);
    if (grp.bad.length) { alert('Bağlı grup yazımı hatalı: ' + grp.bad.join(', ') + '\nÖrnek: 650-651, 652-654'); return; }
    const todo = items.filter((x) => rg.set.has(x.n) && !x.done);
    if (!todo.length) { alert('Bu aralıkta kaydedilecek soru yok.'); return; }
    const noAns = todo.filter((x) => !['A', 'B', 'C', 'D', 'E'].includes(x.answer));
    if (noAns.length) { alert(`Şu sorularda cevap seçilmemiş: ${noAns.slice(0, 20).map((x) => x.n).join(', ')}${noAns.length > 20 ? ' …' : ''}\nListeden seçin ya da bu soruları aralığın dışında bırakın.`); return; }
    if (!window.confirm(`${todo.length} soru "${batch}" grubuna kaydedilecek. Devam?`)) return;
    setRunning(true); setLog([]); setProg({ cur: 0, total: todo.length });
    const errs = []; let okCount = 0;
    const CH = 4;
    for (let i = 0; i < todo.length; i += CH) {
      const chunk = todo.slice(i, i + CH);
      // PDF sayfalarını sırayla hazırla (pdf-lib), yüklemeleri paralel yap
      const prepared = [];
      for (const it of chunk) {
        try {
          const qb = await pageBytes(qFiles.current, it.q);
          const sb = it.s ? await pageBytes(sFiles.current, it.s) : null;
          prepared.push({ it, qb, sb });
        } catch (err) { prepared.push({ it, err: err.message }); }
      }
      const ups = await Promise.all(prepared.map(async (p) => {
        if (p.err) return { it: p.it, err: p.err };
        try {
          const [qn, sn] = await Promise.all([upload(p.qb, 'pool'), p.sb ? upload(p.sb, 'pool_sol') : Promise.resolve(null)]);
          return { it: p.it, qn, sn };
        } catch (err) { return { it: p.it, err: err.message }; }
      }));
      for (const u of ups) { // kayıtları SIRAYLA ekle (id sırası soru sırası olsun)
        const n = u.it.n;
        try {
          if (u.err) throw new Error(u.err);
          const { error } = await supabase.from('question_pool').insert([{
            pdf_file: u.qn, solution_pdf_file: u.sn, correct_answer: u.it.answer, upload_batch_id: batch,
            lesson_category_id: ids.dersId || null, topic_id: ids.konuId || null, outcome_id: ids.kazanimId || null,
            set_key: grp.map[n] ? `${batch}::${grp.map[n]}` : null,
          }]);
          if (error) throw new Error(error.message);
          okCount++;
          setItems((arr) => arr.map((x) => (x.n === n ? { ...x, done: true, err: '' } : x)));
        } catch (err) {
          errs.push(`Soru ${n}: ${err.message}`);
          setItems((arr) => arr.map((x) => (x.n === n ? { ...x, err: err.message } : x)));
        }
      }
      setProg({ cur: Math.min(i + CH, todo.length), total: todo.length });
    }
    setLog(errs); setRunning(false);
    if (okCount && onSaved) onSaved();
    alert(errs.length ? `${okCount} soru kaydedildi, ${errs.length} soruda sorun oldu (listenin altına bakın).` : `✓ ${okCount} soru kaydedildi. Sıradaki aralığı yazıp farklı kazanımla devam edebilirsiniz.`);
  };

  const inp = { width: '100%', boxSizing: 'border-box', padding: '6px 8px', border: '1px solid #cbd5e1', borderRadius: '6px', fontSize: '0.82rem' };
  const lbl = { display: 'block', fontWeight: 'bold', fontSize: '0.78rem', margin: '10px 0 4px' };
  const doneCount = items.filter((x) => x.done).length;
  const g = parseGroups(groups);
  const rgInfo = parseRange(range, items.length);
  const inRange = items.filter((x) => rgInfo.set.has(x.n) && !x.done).length;

  return (
    <>
      {hidden && (
        <div style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 1100, background: '#0f172a', color: '#fff', padding: '8px 14px', borderRadius: 8, fontSize: '0.82rem', cursor: 'pointer' }} onClick={() => setHidden(false)}>
          📄 PDF'lerden aktar penceresini aç
        </div>
      )}
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.55)', display: hidden ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1050, padding: 12 }}>
        <div style={{ background: '#fff', borderRadius: 12, padding: 16, width: 1180, maxWidth: '100%', maxHeight: '92vh', overflowY: 'auto' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: '1.1rem' }}>📄 PDF'lerden aktar</h2>
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => setHidden(true)} style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f1f5f9', cursor: 'pointer' }}>Kazanım seçmek için gizle</button>
              <button disabled={running} onClick={onClose} style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#f1f5f9', cursor: running ? 'default' : 'pointer' }}>Kapat</button>
            </div>
          </div>
          <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
            Soru PDF'i ve çözüm PDF'ini seçin (tek çok sayfalı dosya ya da çok sayıda tek sayfalık dosya olabilir; dosyalar adındaki numaraya göre sıralanır).
            Her sayfa 1 soru; N. soru ile N. çözüm eşleşir. Doğru cevap çözüm sayfasının en alt satırındaki <b>|A|B|C|D|E|</b> çizgisinde kalın yazılmış harften okunur.
          </div>

          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 10 }}>
            {/* SOL */}
            <div style={{ flex: '1 1 560px', minWidth: 0 }}>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 240px' }}>
                  <label style={{ ...lbl, marginTop: 0 }}>1. Soru PDF'i</label>
                  <input type="file" accept="application/pdf" multiple disabled={running || !!loading} onChange={pickQ} style={{ fontSize: '0.8rem', width: '100%' }} />
                  {qNames.length > 0 && <div style={{ fontSize: '0.74rem', color: '#16a34a' }}>✓ {qNames.length > 3 ? `${qNames.length} dosya` : qNames.join(', ')}</div>}
                </div>
                <div style={{ flex: '1 1 240px' }}>
                  <label style={{ ...lbl, marginTop: 0 }}>2. Çözüm PDF'i</label>
                  <input type="file" accept="application/pdf" multiple disabled={running || !!loading} onChange={pickS} style={{ fontSize: '0.8rem', width: '100%' }} />
                  {sNames.length > 0 && <div style={{ fontSize: '0.74rem', color: '#16a34a' }}>✓ {sNames.length > 3 ? `${sNames.length} dosya` : sNames.join(', ')}</div>}
                </div>
              </div>
              {loading && <div style={{ marginTop: 8, fontSize: '0.8rem', color: '#2563eb' }}>⏳ {loading}</div>}
              {notes.map((t, i) => <div key={i} style={{ marginTop: 6, fontSize: '0.76rem', color: '#b45309', background: '#fffbeb', padding: '5px 8px', borderRadius: 6 }}>⚠ {t}</div>)}

              {items.length > 0 && (
                <>
                  <div style={{ marginTop: 10, fontSize: '0.78rem', color: '#334155' }}>
                    {items.length} soru · okunan cevap: {items.filter((x) => x.auto).length} · kaydedilen: {doneCount}
                  </div>
                  <div style={{ maxHeight: 360, overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: 8, marginTop: 6 }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                      <thead><tr style={{ background: '#f8fafc', position: 'sticky', top: 0 }}>
                        <th style={{ textAlign: 'left', padding: '5px 8px', width: 50 }}>No</th>
                        <th style={{ textAlign: 'left', padding: '5px 8px' }}>Soru sf.</th>
                        <th style={{ textAlign: 'left', padding: '5px 8px' }}>Çözüm sf.</th>
                        <th style={{ textAlign: 'left', padding: '5px 8px', width: 110 }}>Cevap</th>
                        <th style={{ textAlign: 'left', padding: '5px 8px' }}>Durum</th>
                      </tr></thead>
                      <tbody>
                        {items.map((it) => {
                          const inR = rgInfo.set.has(it.n);
                          const bad = !['A', 'B', 'C', 'D', 'E'].includes(it.answer);
                          return (
                            <tr key={it.n} onClick={() => setSel(it.n)} style={{ borderTop: '1px solid #f1f5f9', cursor: 'pointer', background: sel === it.n ? '#eff6ff' : 'transparent', opacity: it.done || !inR ? 0.55 : 1 }}>
                              <td style={{ padding: '3px 8px', fontFamily: 'monospace' }}>{it.n}{g.map[it.n] ? <span title="bağlı grup" style={{ color: '#7c3aed' }}> 🔗</span> : null}</td>
                              <td style={{ padding: '3px 8px', color: '#64748b' }}>{qFiles.current[it.q.f]?.name.slice(0, 22)} #{it.q.p}</td>
                              <td style={{ padding: '3px 8px', color: '#64748b' }}>{it.s ? `${sFiles.current[it.s.f]?.name.slice(0, 22)} #${it.s.p}` : '—'}</td>
                              <td style={{ padding: '3px 8px' }}>
                                <select value={it.answer} disabled={it.done || running} onClick={(e) => e.stopPropagation()} onChange={(e) => setAns(it.n, e.target.value)} style={{ padding: '2px 4px', borderRadius: 4, border: `1px solid ${bad ? '#dc2626' : '#cbd5e1'}`, color: bad ? '#dc2626' : '#0f172a', background: bad ? '#fef2f2' : '#fff' }}>
                                  <option value="">okunamadı</option>
                                  {['A', 'B', 'C', 'D', 'E'].map((c) => <option key={c} value={c}>{c}{it.auto === c ? ' ✓' : ''}</option>)}
                                </select>
                              </td>
                              <td style={{ padding: '3px 8px', color: it.err ? '#dc2626' : it.done ? '#16a34a' : '#94a3b8' }}>{it.err ? '✗ ' + it.err : it.done ? '✓ kaydedildi' : inR ? '' : 'aralık dışı'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {log.length > 0 && <div style={{ marginTop: 8, padding: 8, background: '#fef2f2', borderRadius: 6, maxHeight: 110, overflowY: 'auto' }}>{log.map((l, i) => <div key={i} style={{ fontSize: '0.74rem', color: '#dc2626' }}>{l}</div>)}</div>}

              {items.length > 0 && sel && (
                <div style={{ display: 'flex', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
                  <div><div style={{ fontSize: '0.72rem', color: '#64748b' }}>Soru {sel}</div><canvas ref={qCanvas} style={{ width: 230, border: '1px solid #cbd5e1', background: '#fff' }} /></div>
                  <div><div style={{ fontSize: '0.72rem', color: '#64748b' }}>Çözüm {sel}</div><canvas ref={sCanvas} style={{ width: 230, border: '1px solid #cbd5e1', background: '#fff' }} /></div>
                </div>
              )}
            </div>

            {/* SAĞ */}
            <div style={{ flex: '0 0 320px', maxWidth: '100%' }}>
              <label style={{ ...lbl, marginTop: 0 }}>Grup Adı</label>
              <input list="pool-pdf-groups" style={inp} value={batchName} onChange={(e) => setBatchName(e.target.value)} placeholder='Ör. "KPSS Matematik Mega Soru Bankası"' />
              <datalist id="pool-pdf-groups">{existingGroups.map((x) => <option key={x} value={x} />)}</datalist>

              <CategoryPicker
                lessons={lessonCategories} topics={topics} outcomes={learningOutcomes}
                dersId={ids.dersId} konuId={ids.konuId} kazanimId={ids.kazanimId}
                onChange={(v) => setIds({ dersId: v.dersId, konuId: v.konuId, kazanimId: v.kazanimId })}
                onCreateLesson={onCreateLesson} onCreateTopic={onCreateTopic} onCreateOutcome={onCreateOutcome}
                labelStyle={lbl} selectStyle={inp}
              />

              <label style={lbl}>Kaydedilecek soru aralığı <span style={{ fontWeight: 'normal', color: '#64748b' }}>(boş = hepsi)</span></label>
              <input style={inp} value={range} onChange={(e) => setRange(e.target.value)} placeholder="Örn. 1-50   ya da   1-50, 60-70" disabled={running} />
              <div style={{ fontSize: '0.72rem', marginTop: 3, color: rgInfo.bad.length ? '#dc2626' : '#64748b' }}>
                {rgInfo.bad.length ? `Hatalı: ${rgInfo.bad.join(', ')}` : items.length ? `${inRange} soru kaydedilecek` : ''}
              </div>

              <label style={lbl}>Bağlı soru grupları <span style={{ fontWeight: 'normal', color: '#64748b' }}>(ortak metne bağlı sorular)</span></label>
              <input style={inp} value={groups} onChange={(e) => setGroups(e.target.value)} placeholder="Örn. 650-651, 652-654, 655-658" disabled={running} />
              <div style={{ fontSize: '0.72rem', marginTop: 3, color: g.bad.length ? '#dc2626' : '#64748b' }}>
                {g.bad.length ? `Hatalı: ${g.bad.join(', ')}` : (new Set(Object.values(g.map)).size ? `${new Set(Object.values(g.map)).size} grup` : 'Numaralar listedeki "No" sütunudur.')}
              </div>

              <button
                onClick={run}
                disabled={running || !items.length || !!loading}
                className="yt-btn yt-btn-primary"
                style={{ marginTop: 16, width: '100%', opacity: running || !items.length || loading ? 0.5 : 1 }}
              >
                {running ? `Kaydediliyor ${prog.cur}/${prog.total}…` : `Seçili aralığı kaydet (${inRange})`}
              </button>
              <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: 8 }}>
                Kaydettikten sonra aynı pencerede yeni aralık + farklı Ders/Konu/Kazanım seçip devam edebilirsiniz; kaydedilen sorular tekrar eklenmez.
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
