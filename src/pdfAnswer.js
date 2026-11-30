// Çözüm PDF sayfasının EN ALT satırındaki  |A|B|C|D|E|  çizgisinden doğru cevabı okur.
// Kalın harf, diğer harf ve '|' işaretlerinden FARKLI yazı tipiyle yazıldığı için
// metin parçalarının (text item) yazı tipi adı karşılaştırılır. Görüntü işleme yok.
// Dönüş: 'A'..'E' ya da null (okunamadı).
export async function readAnswerFromPage(page) {
  const tc = await page.getTextContent();
  const items = tc.items.filter((it) => typeof it.str === 'string' && it.str.trim() !== '');
  // satırlara ayır (y koordinatı yakın olanlar aynı satır)
  const lines = [];
  items.forEach((it) => {
    const y = it.transform[5];
    let ln = lines.find((l) => Math.abs(l.y - y) < 2.5);
    if (!ln) { ln = { y, items: [] }; lines.push(ln); }
    ln.items.push(it);
  });
  // aday satır: boşluksuz metni sadece | ve A-E içerir, 5 harfin hepsi var
  const cands = lines.filter((l) => {
    const t = l.items.map((i) => i.str).join('').replace(/\s+/g, '');
    return /^\|?[A-E|]+$/.test(t) && 'ABCDE'.split('').every((c) => t.includes(c)) && t.includes('|');
  });
  if (!cands.length) return null;
  cands.sort((a, b) => a.y - b.y); // PDF'te y küçük = sayfada aşağıda
  const ln = cands[0];
  ln.items.sort((a, b) => a.transform[4] - b.transform[4]);
  const pipeFonts = new Set(ln.items.filter((i) => i.str.includes('|')).map((i) => i.fontName));
  // 1) '|' içermeyen ve tek harf olan, farklı fontlu parça
  const odd = ln.items.filter((i) => /^\s*[A-E]\s*$/.test(i.str) && !pipeFonts.has(i.fontName));
  if (odd.length === 1) return odd[0].str.trim();
  // 2) fontu farklı olan parçanın içinde tek A-E harfi varsa (ör. "C" yerine "|C|" gibi)
  const odd2 = ln.items.filter((i) => !pipeFonts.has(i.fontName)).map((i) => i.str.replace(/[^A-E]/g, '')).join('');
  if (odd2.length === 1) return odd2;
  return null;
}
