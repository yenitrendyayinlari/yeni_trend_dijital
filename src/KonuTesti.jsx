import { useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';
import PdfViewer from './PdfViewer';

const LETTERS = ['A', 'B', 'C', 'D', 'E'];

// Öğrenci soru bankası: sorular tek tek, havuzdan sunucu seçer.
export default function KonuTesti({ title, lessonIds, topicIds, outcomeIds, user, onNeedLogin, onClose }) {
  // Tur yok: öğrenci istediği kadar çözer, ilerleme çubuğu kazanımdaki ilerlemeyi gösterir; 'Sonucu gör' ile özeti açar.
  const [gate, setGate] = useState(false);   // misafir sınırı doldu: giriş iste
  const [q, setQ] = useState(null);          // {id,url,...}
  const [res, setRes] = useState(null);      // cevap sonucu
  const [picked, setPicked] = useState(null);
  const [showSol, setShowSol] = useState(false);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');
  const [stats, setStats] = useState(null);
  const [log, setLog] = useState([]);        // bu oturumda verilen cevaplar
  const [done, setDone] = useState(false);
  const [viewPos, setViewPos] = useState(null); // null = şu anki soru; sayı = geri dönüp baktığımız soru (log indeksi)
  const [limit, setLimit] = useState(null); // ücretsiz kullanım sınırı doldu {reason, resetAt, ...}
  const [code, setCode] = useState('');
  const [codeMsg, setCodeMsg] = useState('');
  const [allSeen, setAllSeen] = useState(false); // havuzdaki tüm sorular bu oturumda görüldü
  const seenRef = useRef([]);

  const call = async (body) => {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`; // giriş yoksa misafir
    const r = await fetch('/api/pool-test', { method: 'POST', headers, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Hata');
    return j;
  };

  const loadNext = async () => {
    setBusy(true); setErr(''); setRes(null); setPicked(null); setShowSol(false); setViewPos(null); setQ(null); // eski soru gitsin, dönen simge görünsün
    try {
      const j = await call({ action: 'next', lessonIds, topicIds, outcomeIds, seen: seenRef.current });
      if (j.limited) { setQ(null); setLimit(j); setBusy(false); return; }
      if (j.needLogin) { setQ(null); setGate(true); setBusy(false); return; }
      if (j.total != null) setStats(j);
      if (j.empty) { setQ(null); if (!j.total) setErr('Bu seçim için henüz soru eklenmedi.'); else { setAllSeen(true); setDone(true); } }
      else { setQ(j); seenRef.current = [...seenRef.current, j.id]; }
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  useEffect(() => { loadNext(); /* eslint-disable-next-line */ }, []);
  // Kapıdayken giriş yapılırsa kaldığı yerden devam et
  useEffect(() => { if (gate && user) { setGate(false); loadNext(); } /* eslint-disable-next-line */ }, [user]);

  const redeem = async () => {
    try {
      const j = await call({ action: 'redeem', code });
      if (j.ok) { setCodeMsg(''); setLimit(null); setCode(''); loadNext(); } else setCodeMsg(j.error || 'Kod uygulanamadı.');
    } catch (e) { setCodeMsg(e.message); }
  };
  const fmtWait = (iso) => {
    const m = Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 60000));
    return m >= 60 ? `${Math.floor(m / 60)} sa ${m % 60} dk` : `${m} dk`;
  };

  const answer = async (choice) => {
    if (res || busy || !q || viewPos !== null) return null;
    setPicked(choice); setBusy(true);
    let out = null;
    try {
      const j = await call({ action: 'answer', poolId: q.id, choice });
      setRes(j);
      setLog((l) => [...l, { id: q.id, choice, ok: j.isCorrect, q, res: j }]);
      out = j;
    } catch (e) { setErr(e.message); setPicked(null); }
    setBusy(false);
    return out;
  };

  // Önceki / Sonraki soru. Cevaplamadan "Sonraki soru"ya basmak soruyu boş bırakır.
  const liveIdx = res ? log.length - 1 : log.length;
  const curIdx = viewPos !== null ? viewPos : liveIdx;
  const canPrev = !busy && curIdx - 1 >= 0 && !!log[curIdx - 1];
  const goPrev = () => { if (!canPrev) return; setShowSol(false); setViewPos(curIdx - 1); };
  const goNext = async () => {
    if (busy && viewPos === null) return;
    setShowSol(false);
    if (viewPos !== null) { setViewPos(viewPos + 1 >= liveIdx ? null : viewPos + 1); return; }
    if (res) { next(); return; }
    const j = await answer(null); // boş bırak
    if (j) loadNext();
  };

  const next = () => loadNext();
  const okCount = log.filter((x) => x.ok).length;
  const blank = log.filter((x) => !x.choice).length;
  const wrongCount = log.length - okCount - blank;
  // Kazanımdaki ilerleme: üyede önceki oturumlardaki çözülenler de sayılır (sunucu total/unseen verir); misafirde bu oturum
  const total = (stats && stats.total) || 0;
  const solvedBefore = stats ? Math.max(0, stats.total - stats.unseen) : 0;
  const solved = user ? Math.min(total, solvedBefore + (res && q && q.kind === 'new' && viewPos === null ? 1 : 0)) : Math.min(total, log.length);
  const pct = total ? Math.min(100, Math.round((solved / total) * 100)) : 0;
  const last10 = log.slice(-10);
  const showMilestone = !!res && viewPos === null && log.length > 0 && log.length % 10 === 0;

  const css = `
    .kt-wrap { position: fixed; inset: 0; z-index: 900; background: #f6f5f1; overflow-y: auto; font-family: inherit; color: #17213a; }
    .kt-bar { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #e5e2da; padding: 12px 18px; display: flex; align-items: center; gap: 14px; z-index: 2; }
    .kt-bar b { flex: 1; font-size: 1rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .kt-x { border: 1.5px solid #d9d5ca; background: #fff; border-radius: 20px; padding: 7px 16px; cursor: pointer; font-family: inherit; font-size: .9rem; }
    .kt-body { max-width: 860px; margin: 0 auto; padding: 18px 16px 60px; }
    .kt-prog { height: 6px; background: #e5e2da; border-radius: 4px; overflow: hidden; margin-bottom: 14px; }
    .kt-prog i { display: block; height: 100%; background: #0b86f6; transition: width .3s; }
    .kt-card { background: #fff; border-radius: 14px; box-shadow: 0 1px 8px rgba(27,33,56,.10); padding: 12px; }
    .kt-opts { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; }
    .kt-nav { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin: 16px 0 6px; flex-wrap: wrap; }
    .kt-navb { padding: 10px 18px; border-radius: 8px; border: 1.5px solid #17213a; background: #17213a; color: #fff; font-weight: 700; font-size: .92rem; cursor: pointer; font-family: inherit; }
    .kt-navb.prev { background: transparent; color: #17213a; }
    .kt-navb:disabled { opacity: .35; cursor: not-allowed; }
    .kt-opt { width: 40px; height: 40px; border-radius: 50%; border: 2px solid #17213a; background: #fff; font-size: .95rem; font-weight: 700; cursor: pointer; font-family: inherit; color: #17213a; }
    .kt-opt:hover:not(:disabled) { border-color: #17213a; }
    .kt-opt:disabled { cursor: default; }
    .kt-opt.ok { background: #16a34a; border-color: #16a34a; color: #fff; }
    .kt-opt.bad { background: #dc2626; border-color: #dc2626; color: #fff; }
    .kt-note { text-align: center; margin: 10px 0; font-weight: 600; }
    .kt-btn { padding: 12px 30px; border-radius: 26px; border: none; background: #0b86f6; color: #fff; font-weight: 700; font-size: 1rem; cursor: pointer; font-family: inherit; }
    .kt-btn.alt { background: #fff; color: #17213a; border: 1.5px solid #d9d5ca; }
    .kt-row { display: flex; gap: 10px; justify-content: center; margin-top: 14px; flex-wrap: wrap; }
    .kt-tag { display: inline-block; font-size: .78rem; padding: 3px 10px; border-radius: 12px; background: #eef2ff; color: #3b4a8a; margin-bottom: 8px; }
    .kt-spin { width: 44px; height: 44px; margin: 0 auto; border-radius: 50%; border: 4px solid #e5e2da; border-top-color: #0b86f6; animation: kt-rot .8s linear infinite; }
    @keyframes kt-rot { to { transform: rotate(360deg); } }
    .kt-sum { text-align: center; padding: 30px 10px; }
    .kt-sum .big { font-size: 3rem; font-weight: 800; }
    .kt-side { background: #fff; border-radius: 14px; box-shadow: 0 1px 8px rgba(27,33,56,.10); padding: 12px 14px; margin-bottom: 14px; }
    .kt-side-t { font-size: .78rem; color: #6b7180; font-weight: 600; margin-bottom: 6px; }
    .kt-vbar { height: 8px; background: #e5e2da; border-radius: 6px; overflow: hidden; }
    .kt-vbar i { display: block; height: 100%; width: var(--p); background: #0b86f6; transition: width .4s, height .4s; }
    .kt-side-n { margin: 6px 0 8px; font-size: .9rem; }
    .kt-strip { display: flex; flex-wrap: wrap; gap: 4px; }
    .kt-strip span { width: 12px; height: 12px; border-radius: 3px; background: #cfd3dc; }
    .kt-strip span.ok { background: #16a34a; } .kt-strip span.bad { background: #dc2626; } .kt-strip span.now { outline: 2px solid #0b86f6; outline-offset: 1px; background: #fff; }
    .kt-side-c { margin-top: 8px; font-size: .82rem; color: #6b7180; }
    .kt-mile { text-align: center; margin: 8px 0; padding: 8px 12px; border-radius: 10px; background: #eef6ff; color: #1d4e89; font-weight: 600; font-size: .92rem; }
    @media (min-width: 1180px) {
      .kt-side { position: fixed; top: 96px; right: max(16px, calc((100vw - 860px) / 2 - 232px)); width: 200px; margin: 0; }
      .kt-vbar { width: 14px; height: 170px; margin: 0 auto; display: flex; align-items: flex-end; }
      .kt-vbar i { width: 100%; height: var(--p); }
      .kt-side-n { text-align: center; }
    }
  `;

  return (
    <div className="kt-wrap">
      <style>{css}</style>
      <div className="kt-bar">
        <b>{title}</b>
        <span style={{ color: '#6b7180', fontSize: '.9rem' }}>{log.length ? `${okCount} doğru · ${wrongCount} yanlış` : ''}</span>
        {log.length > 0 && !done && !gate && <button className="kt-x" onClick={() => setDone(true)}>Sonucu gör</button>}
        <button className="kt-x" onClick={onClose}>Çık</button>
      </div>
      <div className="kt-body">
        {gate ? (
          <div className="kt-card kt-sum">
            <div className="big">🎯</div>
            <h2 style={{ margin: '8px 0' }}>Devam etmek için giriş yap</h2>
            <p style={{ color: '#6b7180' }}>İlk soruları denedin{log.length ? ` (${okCount}/${log.length} doğru)` : ''}. Ücretsiz üye ol; çözdüğün sorular kaydedilsin, yanlışların sana tekrar gelsin.</p>
            <div className="kt-row">
              <button className="kt-btn" onClick={() => onNeedLogin && onNeedLogin('register')}>Ücretsiz üye ol</button>
              <button className="kt-btn alt" onClick={() => onNeedLogin && onNeedLogin('login')}>Giriş yap</button>
              <button className="kt-btn alt" onClick={onClose}>Çık</button>
            </div>
          </div>
        ) : limit ? (
          <div className="kt-card" style={{ textAlign: 'center', padding: 30 }}>
            <h3 style={{ marginTop: 0 }}>{limit.reason === 'daily' ? 'Bugünlük hakkın doldu' : 'Bu saatlik hakkın doldu'}</h3>
            <p style={{ color: '#6b7180' }}>
              {limit.reason === 'daily'
                ? `Bugün ${limit.dailyUsed} soru çözdün. Hakkın yarın yenilenir.`
                : `Bu saatte ${limit.windowUsed} soru çözdün. Yaklaşık ${fmtWait(limit.resetAt)} sonra devam edebilirsin.`}
              {' '}Bu arada raporlarına bakabilir, yanlışlarını gözden geçirebilirsin.
            </p>
            <p style={{ color: '#6b7180', fontSize: '.9rem' }}>Promosyon kodun varsa hemen sınırsız devam edebilirsin:</p>
            <div className="kt-row">
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Promosyon kodu" style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #cbd5e1', textTransform: 'uppercase' }} />
              <button className="kt-btn" onClick={redeem}>Kodu kullan</button>
            </div>
            {codeMsg && <p style={{ color: '#dc2626', fontSize: '.88rem' }}>{codeMsg}</p>}
            <div className="kt-row" style={{ marginTop: 10 }}><button className="kt-btn alt" onClick={onClose}>Geri dön</button></div>
          </div>
        ) : done ? (
          <div className="kt-card kt-sum">
            <div className="big">{okCount}/{log.length}</div>
            <p>{okCount} doğru · {wrongCount} yanlış · {blank} boş</p>
            {allSeen && <p style={{ color: '#6b7180', fontSize: '.9rem' }}>Bu seçimdeki tüm soruları bu oturumda gördün.</p>}
            <div className="kt-row">
              <button className="kt-btn" onClick={() => { setDone(false); setAllSeen(false); loadNext(); }}>Devam et</button>
              <button className="kt-btn alt" onClick={onClose}>Bitir</button>
            </div>
          </div>
        ) : err ? (
          <div className="kt-card" style={{ textAlign: 'center', padding: 30 }}>
            <p style={{ color: '#dc2626' }}>{err}</p>
            <div className="kt-row">{q && <button className="kt-btn alt" onClick={loadNext}>Tekrar dene</button>}<button className="kt-btn alt" onClick={onClose}>Geri dön</button></div>
          </div>
        ) : (
          <>
            {stats && total > 0 && (
              <div className="kt-side">
                <div className="kt-side-t">Bu seçimdeki ilerlemen</div>
                <div className="kt-vbar"><i style={{ '--p': `${pct}%` }} /></div>
                <div className="kt-side-n"><b>{solved}</b> soru çözdün · %{pct}</div>
                {log.length > 0 && (
                  <div className="kt-strip" title="Bu oturumdaki cevapların">
                    {log.slice(-60).map((x, i) => <span key={x.id + '_' + i} className={x.choice ? (x.ok ? 'ok' : 'bad') : ''} />)}
                  </div>
                )}
                {log.length > 0 && <div className="kt-side-c">{okCount} doğru · {wrongCount} yanlış{blank ? ` · ${blank} boş` : ''}</div>}
              </div>
            )}
            {(q || viewPos !== null) && (() => {
              const v = viewPos !== null ? log[viewPos] : null;
              const dq = v ? v.q : q;
              const dres = v ? v.res : res;
              const dpicked = v ? v.choice : picked;
              if (!dq) return null;
              return (
              <>
                <span className="kt-tag">Soru {curIdx + 1}{v ? ' · önceki soru' : (dq.kind === 'wrong' ? ' · daha önce yanlış yaptığın' : dq.kind === 'right' ? ' · tekrar' : '')}</span>
                <div className="kt-card"><PdfViewer file={dq.url} pageNumber={1} /></div>
                <div className="kt-nav">
                  <button className="kt-navb prev" disabled={!canPrev} onClick={goPrev}>◀ Önceki Soru</button>
                  <div className="kt-opts">
                    {LETTERS.map((L) => (
                      <button key={L} className={`kt-opt ${dres && L === dres.correct ? 'ok' : dres && L === dpicked ? 'bad' : ''}`} disabled={!!dres || busy} onClick={() => answer(L)}>{L}</button>
                    ))}
                  </div>
                  <button className="kt-navb" disabled={busy && viewPos === null} onClick={goNext}>Sonraki Soru ▶</button>
                </div>
                {dres && (
                  <>
                    {showMilestone && !v && (
                      <div className="kt-mile">🎯 Son {last10.length} sorunun {last10.filter((x) => x.ok).length} tanesini doğru yaptın · toplam {log.length} soru çözdün</div>
                    )}
                    <div className="kt-note" style={{ color: dres.isCorrect ? '#16a34a' : '#dc2626' }}>
                      {dres.isCorrect ? 'Doğru!' : dpicked ? `Yanlış — doğru cevap ${dres.correct}` : `Boş — doğru cevap ${dres.correct}`}
                    </div>
                    {showSol && dres.solutionUrl && <div className="kt-card" style={{ marginBottom: 12 }}><PdfViewer file={dres.solutionUrl} pageNumber={1} /></div>}
                    {dres.solutionUrl && <div className="kt-row"><button className="kt-btn alt" onClick={() => setShowSol((x) => !x)}>{showSol ? 'Çözümü gizle' : 'Çözümü göster'}</button></div>}
                  </>
                )}
              </>
              );
            })()}
            {!q && busy && (
              <div style={{ textAlign: 'center', color: '#6b7180', marginTop: 70 }}>
                <div className="kt-spin" />
                <p style={{ marginTop: 14 }}>Yeni soru geliyor…</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
