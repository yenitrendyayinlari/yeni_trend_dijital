import { useEffect, useState } from 'react';
import { supabase } from './supabase';

// Admin: Kullanım ve Kodlar (süre/soru sınırları + promosyon kodları)
export default function UsageAdmin({ onClose }) {
  const [st, setSt] = useState(null);
  const [codes, setCodes] = useState([]);
  const [msg, setMsg] = useState('');
  const [f, setF] = useState({ code: '', prefix: '', count: 1, days: 30, maxUses: '', expiresAt: '', platform: '' });
  const [created, setCreated] = useState([]);

  const call = async (body) => {
    const { data } = await supabase.auth.getSession();
    const r = await fetch('/api/admin-usage', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data?.session?.access_token}` }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Hata');
    return j;
  };
  const load = async () => { try { const j = await call({ action: 'get' }); setSt(j.settings); setCodes(j.codes); } catch (e) { setMsg(e.message); } };
  useEffect(() => { load(); }, []);

  const save = async () => { try { await call({ action: 'saveSettings', settings: st }); setMsg('Ayarlar kaydedildi.'); } catch (e) { setMsg(e.message); } };
  const create = async () => {
    try { const j = await call({ action: 'createCodes', ...f }); setCreated(j.created); setMsg(`${j.created.length} kod oluşturuldu.`); load(); } catch (e) { setMsg(e.message); }
  };
  const inp = { padding: '7px 10px', borderRadius: 6, border: '1px solid #cbd5e1', width: '100%', boxSizing: 'border-box' };
  const lab = { fontSize: '0.78rem', fontWeight: 'bold', display: 'block', marginBottom: 4 };
  const box = { marginBottom: 20, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 20 };
  const set = (k, v) => setSt((s) => ({ ...s, [k]: v }));
  const setFF = (k, v) => setF((s) => ({ ...s, [k]: v }));

  return (
    <div style={box}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <h2 style={{ margin: 0, fontSize: '1.15rem' }}>🎟️ Kullanım ve Kodlar</h2>
        <button onClick={onClose} style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer' }}>Kapat</button>
      </div>
      {msg && <div style={{ padding: '8px 12px', background: '#f1f5f9', borderRadius: 8, marginBottom: 12, fontSize: '0.88rem' }}>{msg}</div>}

      {st && (
        <>
          <h3 style={{ margin: '0 0 10px', fontSize: '1rem' }}>Ücretsiz kullanım sınırları</h3>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12, fontSize: '0.9rem' }}>
            <input type="checkbox" checked={st.limits_enabled !== false && st.limits_enabled !== 'false'} onChange={(e) => set('limits_enabled', e.target.checked)} />
            Sınırlar açık (kapatırsan herkes sınırsız çözer)
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 12 }}>
            <div><label style={lab}>Süre penceresi (dakika)</label><input type="number" style={inp} value={st.window_minutes} onChange={(e) => set('window_minutes', e.target.value)} /></div>
            <div><label style={lab}>Pencerede soru hakkı</label><input type="number" style={inp} value={st.window_questions} onChange={(e) => set('window_questions', e.target.value)} /></div>
            <div><label style={lab}>Günlük toplam soru</label><input type="number" style={inp} value={st.daily_questions} onChange={(e) => set('daily_questions', e.target.value)} /></div>
            <div><label style={lab}>Kod varsayılan gün</label><input type="number" style={inp} value={st.promo_default_days} onChange={(e) => { set('promo_default_days', e.target.value); setFF('days', e.target.value); }} /></div>
          </div>
          <p style={{ fontSize: '0.8rem', color: '#64748b', margin: '0 0 10px' }}>Pencere, öğrencinin penceredeki ilk cevabıyla başlar. Deneme oluşturmak soru sayısı kadar günlük haktan düşer ve pencereye takılmaz. Pro/kodlu üyeler sınırsızdır.</p>
          <button onClick={save} style={{ padding: '8px 16px', borderRadius: 6, border: 'none', background: '#0f172a', color: '#fff', fontWeight: 'bold', cursor: 'pointer', marginBottom: 24 }}>Ayarları kaydet</button>
        </>
      )}

      <h3 style={{ margin: '0 0 10px', fontSize: '1rem' }}>Yeni kod</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 10 }}>
        <div><label style={lab}>Özel kod (boşsa rastgele)</label><input style={inp} value={f.code} onChange={(e) => setFF('code', e.target.value)} placeholder="ör. YAZ30" /></div>
        <div><label style={lab}>Rastgele: önek</label><input style={inp} value={f.prefix} onChange={(e) => setFF('prefix', e.target.value)} placeholder="ör. INSTA" /></div>
        <div><label style={lab}>Rastgele: adet</label><input type="number" min="1" max="200" style={inp} value={f.count} onChange={(e) => setFF('count', e.target.value)} /></div>
        <div><label style={lab}>Pro gün sayısı</label><input type="number" style={inp} value={f.days} onChange={(e) => setFF('days', e.target.value)} /></div>
        <div><label style={lab}>Kullanım limiti (boş = sınırsız)</label><input type="number" style={inp} value={f.maxUses} onChange={(e) => setFF('maxUses', e.target.value)} /></div>
        <div><label style={lab}>Son kullanma</label><input type="date" style={inp} value={f.expiresAt} onChange={(e) => setFF('expiresAt', e.target.value)} /></div>
        <div><label style={lab}>Platform etiketi</label><input style={inp} value={f.platform} onChange={(e) => setFF('platform', e.target.value)} placeholder="instagram, youtube…" /></div>
      </div>
      <button onClick={create} style={{ padding: '8px 16px', borderRadius: 6, border: 'none', background: '#2563eb', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>Kod oluştur</button>
      {created.length > 0 && (
        <textarea readOnly rows={Math.min(8, created.length + 1)} style={{ ...inp, marginTop: 10, fontFamily: 'monospace' }} value={created.join('\n')} onFocus={(e) => e.target.select()} />
      )}

      <h3 style={{ margin: '24px 0 10px', fontSize: '1rem' }}>Kodlar ({codes.length})</h3>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
          <thead><tr style={{ textAlign: 'left', borderBottom: '2px solid #e2e8f0' }}>{['Kod', 'Gün', 'Kullanım', 'Son tarih', 'Platform', 'Durum', ''].map((h) => <th key={h} style={{ padding: '6px 8px' }}>{h}</th>)}</tr></thead>
          <tbody>
            {codes.map((c) => (
              <tr key={c.code} style={{ borderBottom: '1px solid #f1f5f9', opacity: c.active ? 1 : 0.5 }}>
                <td style={{ padding: '6px 8px', fontFamily: 'monospace', fontWeight: 'bold' }}>{c.code}</td>
                <td style={{ padding: '6px 8px' }}>{c.days}</td>
                <td style={{ padding: '6px 8px' }}>{c.used_count}{c.max_uses != null ? ` / ${c.max_uses}` : ''}</td>
                <td style={{ padding: '6px 8px' }}>{c.expires_at ? c.expires_at.slice(0, 10) : '—'}</td>
                <td style={{ padding: '6px 8px' }}>{c.platform || '—'}</td>
                <td style={{ padding: '6px 8px' }}>{c.active ? 'Aktif' : 'Kapalı'}</td>
                <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>
                  <button onClick={async () => { await call({ action: 'toggle', code: c.code, active: !c.active }); load(); }} style={{ marginRight: 6, cursor: 'pointer' }}>{c.active ? 'Kapat' : 'Aç'}</button>
                  <button onClick={async () => { if (confirm(c.code + ' silinsin mi?')) { await call({ action: 'delete', code: c.code }); load(); } }} style={{ cursor: 'pointer', color: '#dc2626' }}>Sil</button>
                </td>
              </tr>
            ))}
            {codes.length === 0 && <tr><td colSpan={7} style={{ padding: 14, color: '#64748b' }}>Henüz kod yok.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
