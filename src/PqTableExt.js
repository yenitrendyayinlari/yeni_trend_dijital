// Soru yazma ekranı için gelişmiş tablo desteği (Word / InDesign mantığı).
//  - Hücre özellikleri: çizgiler (kenar kenar), iç boşluk, zemin rengi, dikey hizalama, DİKEY YAZI (yukarı/aşağı)
//  - Satır çizgisinden tutup çekerek satır yüksekliği (sütun çizgisini tiptap/prosemirror-tables zaten çekiyor)
//  - Hazır tablo şablonları
//  - PDF'e çevirirken (html2canvas dikey yazıyı çizemiyor) dikey hücreleri döndürülmüş kutuya çeviren yardımcı
import { Extension } from '@tiptap/core';
import { Table, TableRow, TableHeader, TableCell, TableView } from '@tiptap/extension-table';
import { selectedRect, TableMap } from '@tiptap/pm/tables';
import { Plugin, PluginKey } from '@tiptap/pm/state';

export const PX_PER_PT = 1.411; // editördeki ekran px / punto (PoolQuestionEditor ile aynı)
export const MM_PX = 4; // editörde 1 mm = 4 px

// ---------------------------------------------------------------- tablo / satır / hücre
export class PqTableView extends TableView {
  constructor(node, cellMinWidth, view, attrs) { super(node, cellMinWidth, view, attrs); this.pqApply(node); }
  update(node) { const ok = super.update(node); if (ok) this.pqApply(node); return ok; }
  pqApply(node) {
    const bw = node.attrs.borderW == null ? 0.75 : node.attrs.borderW;
    this.table.style.setProperty('--bw', `${(bw * PX_PER_PT).toFixed(2)}px`);
    this.table.classList.toggle('pq-noborder', bw <= 0);
    this.table.classList.toggle('pq-fit', !!node.attrs.fit);
  }
}

export const PqTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      borderW: { default: 0.75, parseHTML: (el) => { const v = el.getAttribute('data-bw'); return v == null ? 0.75 : Number(v); }, renderHTML: (a) => ({ 'data-bw': a.borderW }) },
      fit: { default: false, parseHTML: (el) => el.getAttribute('data-fit') === '1', renderHTML: (a) => (a.fit ? { 'data-fit': '1' } : {}) },
    };
  },
});

// Kenar çizgisi (pt). null = tablonun çerçevesi; 0 = bu kenarda çizgi yok; >0 = o kalınlıkta düz çizgi.
const edgeAttr = (key, name, css) => ({
  default: null,
  parseHTML: (el) => { const v = el.getAttribute(name); return v == null ? null : Number(v); },
  renderHTML: (a) => {
    const v = a[key];
    if (v == null) return {};
    return v > 0 ? { [name]: v, style: `${css}:${(v * PX_PER_PT).toFixed(2)}px solid #000` } : { [name]: 0, style: `${css}:0 none transparent` };
  },
});
const pqCellAttrs = () => ({
  bT: edgeAttr('bT', 'data-bt', 'border-top'),
  bB: edgeAttr('bB', 'data-bb', 'border-bottom'),
  bL: edgeAttr('bL', 'data-bl', 'border-left'),
  bR: edgeAttr('bR', 'data-br', 'border-right'),
  // iç boşluk [üst, sağ, alt, sol] (pt)
  pad: {
    default: null,
    parseHTML: (el) => { const v = el.getAttribute('data-pad'); return v ? v.split(',').map(Number) : null; },
    renderHTML: (a) => (Array.isArray(a.pad) ? { 'data-pad': a.pad.join(','), style: `padding:${a.pad.map((v) => `${(v * PX_PER_PT).toFixed(2)}px`).join(' ')}` } : {}),
  },
  // yazı yönü: 'down' = yukarıdan aşağı, 'up' = aşağıdan yukarı; null = yatay
  vt: {
    default: null,
    parseHTML: (el) => el.getAttribute('data-vt') || null,
    renderHTML: (a) => (a.vt === 'down' ? { 'data-vt': 'down', style: 'writing-mode:vertical-rl' } : a.vt === 'up' ? { 'data-vt': 'up', style: 'writing-mode:vertical-lr' } : {}),
  },
  // dikey hizalama: 'top' (varsayılan), 'middle', 'bottom'
  va: {
    default: null,
    parseHTML: (el) => el.getAttribute('data-va') || null,
    renderHTML: (a) => (a.va === 'middle' || a.va === 'bottom' ? { 'data-va': a.va, style: `vertical-align:${a.va}` } : {}),
  },
  // zemin rengi
  shade: {
    default: null,
    parseHTML: (el) => el.getAttribute('data-sh') || null,
    renderHTML: (a) => (a.shade ? { 'data-sh': a.shade, style: `background-color:${a.shade}` } : {}),
  },
});
export const PqCell = TableCell.extend({ addAttributes() { return { ...this.parent?.(), ...pqCellAttrs() }; } });
export const PqHeader = TableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...pqCellAttrs() }; } });
export const PqTableRow = TableRow.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      rowH: { default: null, parseHTML: (el) => { const v = el.getAttribute('data-rh'); return v == null ? null : Number(v); }, renderHTML: (a) => (a.rowH == null ? {} : { 'data-rh': a.rowH, style: `height:${(a.rowH * MM_PX).toFixed(1)}px` }) },
    };
  },
});

// Editör CSS'ine eklenecek kurallar (dikey yazı + satır çekme imleci + hücre seçimi)
export const TABLE_CSS = `
  .pq-page .ProseMirror td[data-vt="up"] > p { transform: rotate(180deg); }
  .pq-page .ProseMirror td[data-vt], .pq-page .ProseMirror th[data-vt] { text-orientation: mixed; }
  .pq-page .ProseMirror.pq-row-resize, .pq-page .ProseMirror.pq-row-resize * { cursor: row-resize !important; }
  .pq-page .ProseMirror.resize-cursor, .pq-page .ProseMirror.resize-cursor * { cursor: col-resize !important; }
  .pq-page .ProseMirror .column-resize-handle { pointer-events: none; }
`;

// ---------------------------------------------------------------- yardımcılar
const cellNames = ['tableCell', 'tableHeader'];
function findCellCtx(state, pos) {
  const $ = state.doc.resolve(pos);
  for (let d = $.depth; d > 0; d--) {
    if (cellNames.includes($.node(d).type.name)) {
      const table = $.node(d - 2);
      const tableStart = $.start(d - 2);
      const map = TableMap.get(table);
      const cellPos = $.before(d);
      return { table, tableStart, map, cellPos, rect: map.findCell(cellPos - tableStart) };
    }
  }
  return null;
}

// Satır çizgisinden tutup çekerek yükseklik ayarla (en az yükseklik, mm)
const RowResize = Extension.create({
  name: 'pqRowResize',
  addProseMirrorPlugins() {
    let drag = null;
    const hit = (view, e) => {
      const el = e.target && e.target.closest ? e.target.closest('td,th') : null;
      if (!el || !view.dom.contains(el)) return null;
      const r = el.getBoundingClientRect();
      if (Math.abs(e.clientY - r.bottom) > 4 || e.clientX < r.left || e.clientX > r.right) return null;
      if (Math.abs(e.clientX - r.right) <= 7) return null; // köşede sütun tutamacı öncelikli
      return el;
    };
    return [new Plugin({
      key: new PluginKey('pqRowResize'),
      props: {
        handleDOMEvents: {
          mousemove(view, e) { if (!drag) view.dom.classList.toggle('pq-row-resize', !!hit(view, e)); return false; },
          mouseleave(view) { if (!drag) view.dom.classList.remove('pq-row-resize'); return false; },
          mousedown(view, e) {
            if (e.button !== 0) return false;
            const el = hit(view, e);
            if (!el) return false;
            const ctx = findCellCtx(view.state, view.posAtDOM(el, 0));
            if (!ctx) return false;
            const lastRow = ctx.rect.bottom - 1;
            let rowPos = ctx.tableStart;
            for (let i = 0; i < lastRow; i++) rowPos += ctx.table.child(i).nodeSize;
            const rowEl = view.nodeDOM(rowPos);
            const sc = el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1;
            drag = { y0: e.clientY, sc: sc || 1, rowPos, h0: (rowEl && rowEl.offsetHeight ? rowEl.offsetHeight : el.offsetHeight) / MM_PX };
            const move = (ev) => {
              if (!drag) return;
              const mm = Math.max(3, Math.round((drag.h0 + (ev.clientY - drag.y0) / drag.sc / MM_PX) * 10) / 10);
              const node = view.state.doc.nodeAt(drag.rowPos);
              if (node && node.attrs.rowH !== mm) view.dispatch(view.state.tr.setNodeMarkup(drag.rowPos, undefined, { ...node.attrs, rowH: mm }));
            };
            const up = () => { drag = null; view.dom.classList.remove('pq-row-resize'); document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
            document.addEventListener('mousemove', move);
            document.addEventListener('mouseup', up);
            e.preventDefault();
            return true;
          },
        },
      },
    })];
  },
});

export const tableExtensions = (extra = {}) => [
  PqTable.configure({ resizable: true, handleWidth: 6, cellMinWidth: 24, View: PqTableView, ...extra }),
  PqTableRow, PqHeader, PqCell, RowResize,
];

// ---------------------------------------------------------------- hücre komutları
// İmlecin olduğu hücre ya da seçili hücre aralığı
function selection(ed) {
  const rect = selectedRect(ed.state);
  return rect;
}
function cellsOf(rect, whole) {
  const { map, table, tableStart } = rect;
  const area = whole ? { left: 0, top: 0, right: map.width, bottom: map.height } : rect;
  const seen = new Set(); const out = [];
  for (let r = area.top; r < area.bottom; r++) {
    for (let c = area.left; c < area.right; c++) {
      const off = map.map[r * map.width + c];
      if (seen.has(off)) continue;
      seen.add(off);
      out.push({ off, pos: tableStart + off, node: table.nodeAt(off), rect: map.findCell(off) });
    }
  }
  return { cells: out, area };
}

// Seçili hücre(ler)e özellik uygular: patch = nesne | (attrs) => nesne. whole=true: tüm tablo
export function setCellAttrs(ed, patch, whole = false) {
  const rect = selection(ed);
  const { cells } = cellsOf(rect, whole);
  const tr = ed.state.tr;
  cells.forEach((c) => tr.setNodeMarkup(c.pos, undefined, { ...c.node.attrs, ...(typeof patch === 'function' ? patch(c.node.attrs) : patch) }));
  ed.view.dispatch(tr);
  ed.view.focus();
}

const SIDE_KEY = { top: 'bT', bottom: 'bB', left: 'bL', right: 'bR' };
// Çizgi uygula. mode: all | none | outer | inner | h | v | top | bottom | left | right. w = kalınlık (pt, 0 = çizgiyi kaldır)
// Komşu hücrenin bakan kenarı da aynı değere çekilir (html2canvas iki hücrenin çizgisini ayrı ayrı çizdiği için).
export function applyBorders(ed, mode, w, whole = false) {
  const rect = selection(ed);
  const { map, table, tableStart } = rect;
  const { cells, area } = cellsOf(rect, whole);
  const patches = new Map(); // off -> {bT..}
  const put = (off, key, val) => { const p = patches.get(off) || {}; p[key] = val; patches.set(off, p); };
  const at = (r, c) => (r < 0 || c < 0 || r >= map.height || c >= map.width ? null : map.map[r * map.width + c]);
  const v = mode === 'none' ? 0 : w;
  cells.forEach(({ off, rect: cr }) => {
    const isTop = cr.top === area.top, isBottom = cr.bottom === area.bottom, isLeft = cr.left === area.left, isRight = cr.right === area.right;
    const sides = [];
    if (mode === 'all' || mode === 'none') sides.push('top', 'bottom', 'left', 'right');
    else if (mode === 'outer') { if (isTop) sides.push('top'); if (isBottom) sides.push('bottom'); if (isLeft) sides.push('left'); if (isRight) sides.push('right'); }
    else if (mode === 'inner') { if (!isTop) sides.push('top'); if (!isBottom) sides.push('bottom'); if (!isLeft) sides.push('left'); if (!isRight) sides.push('right'); }
    else if (mode === 'h') { if (!isTop) sides.push('top'); if (!isBottom) sides.push('bottom'); }
    else if (mode === 'v') { if (!isLeft) sides.push('left'); if (!isRight) sides.push('right'); }
    else if (mode === 'top') { if (isTop) sides.push('top'); }
    else if (mode === 'bottom') { if (isBottom) sides.push('bottom'); }
    else if (mode === 'left') { if (isLeft) sides.push('left'); }
    else if (mode === 'right') { if (isRight) sides.push('right'); }
    sides.forEach((s) => {
      put(off, SIDE_KEY[s], v);
      // komşular
      if (s === 'top') for (let c = cr.left; c < cr.right; c++) { const n = at(cr.top - 1, c); if (n != null) put(n, 'bB', v); }
      if (s === 'bottom') for (let c = cr.left; c < cr.right; c++) { const n = at(cr.bottom, c); if (n != null) put(n, 'bT', v); }
      if (s === 'left') for (let r = cr.top; r < cr.bottom; r++) { const n = at(r, cr.left - 1); if (n != null) put(n, 'bR', v); }
      if (s === 'right') for (let r = cr.top; r < cr.bottom; r++) { const n = at(r, cr.right); if (n != null) put(n, 'bL', v); }
    });
  });
  const tr = ed.state.tr;
  patches.forEach((p, off) => { const node = table.nodeAt(off); tr.setNodeMarkup(tableStart + off, undefined, { ...node.attrs, ...p }); });
  ed.view.dispatch(tr);
  ed.view.focus();
}

// İmlecin olduğu (ya da seçimin ilk) hücresinin özellikleri (araç çubuğunda göstermek için)
export function cellInfo(ed) {
  try {
    const rect = selection(ed);
    const off = rect.map.map[rect.top * rect.map.width + rect.left];
    return rect.table.nodeAt(off).attrs;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- hazır tablo şablonları
const P = (text, o = {}) => ({
  type: 'paragraph',
  attrs: o.align ? { textAlign: o.align } : {},
  content: text ? [{ type: 'text', text, ...(o.bold ? { marks: [{ type: 'bold' }] } : {}) }] : undefined,
});
const C = (text, o = {}) => ({ type: o.head ? 'tableHeader' : 'tableCell', attrs: { colspan: o.cs || 1, rowspan: o.rs || 1, ...(o.attrs || {}) }, content: [P(text, o)] });
const R = (cells, h) => ({ type: 'tableRow', attrs: h ? { rowH: h } : {}, content: cells });
const T = (rows, o = {}) => ({ type: 'table', attrs: { borderW: o.borderW == null ? 0.75 : o.borderW, fit: false }, content: rows });
const GRAY = '#e5e7eb';

export const TABLE_TEMPLATES = [
  { key: 'baslikli', label: 'Başlıklı tablo', hint: 'İlk satır gri ve kalın', build: () => T([
    R([C('Başlık 1', { bold: true, align: 'center', attrs: { shade: GRAY } }), C('Başlık 2', { bold: true, align: 'center', attrs: { shade: GRAY } }), C('Başlık 3', { bold: true, align: 'center', attrs: { shade: GRAY } })]),
    R([C(''), C(''), C('')]), R([C(''), C(''), C('')]), R([C(''), C(''), C('')]),
  ]) },
  { key: 'matris', label: 'Karşılaştırma (başlık satır + sütun)', hint: 'Hem üst satır hem ilk sütun gri', build: () => T([
    R([C('', { attrs: { shade: GRAY } }), C('I', { bold: true, align: 'center', attrs: { shade: GRAY } }), C('II', { bold: true, align: 'center', attrs: { shade: GRAY } })]),
    R([C('a', { bold: true, attrs: { shade: GRAY } }), C(''), C('')]),
    R([C('b', { bold: true, attrs: { shade: GRAY } }), C(''), C('')]),
  ]) },
  { key: 'dikey', label: 'Dikey başlıklı tablo', hint: 'Sol sütunda dikey yazılı başlık', build: () => T([
    R([C('Başlık', { bold: true, rs: 3, align: 'center', attrs: { vt: 'up', va: 'middle', shade: GRAY, colwidth: [40] } }), C('a'), C('')], 8),
    R([C('b'), C('')], 8), R([C('c'), C('')], 8),
  ]) },
  { key: 'dy', label: 'Doğru / Yanlış tablosu', hint: 'Önerme – D – Y', build: () => T([
    R([C('Önerme', { bold: true, align: 'center', attrs: { shade: GRAY } }), C('D', { bold: true, align: 'center', attrs: { shade: GRAY } }), C('Y', { bold: true, align: 'center', attrs: { shade: GRAY } })]),
    R([C('I.'), C('', { align: 'center' }), C('', { align: 'center' })]), R([C('II.'), C('', { align: 'center' }), C('', { align: 'center' })]), R([C('III.'), C('', { align: 'center' }), C('', { align: 'center' })]),
  ]) },
  { key: 'sik5', label: 'Şıklar yan yana (5 sütun)', hint: 'Çerçevesiz A–E', build: () => T([R(['A) ', 'B) ', 'C) ', 'D) ', 'E) '].map((t) => C(t)))], { borderW: 0 }) },
  { key: 'sik2', label: 'Şıklar iki sütun', hint: 'Çerçevesiz, A B / C D / E', build: () => T([R([C('A) '), C('B) ')]), R([C('C) '), C('D) ')]), R([C('E) '), C('')])], { borderW: 0 }) },
  { key: 'yatay', label: 'Sadece yatay çizgili', hint: 'Dış ve iç dikey çizgi yok', build: () => T([
    R([C('', { attrs: { bL: 0, bR: 0 } }), C('', { attrs: { bL: 0, bR: 0 } }), C('', { attrs: { bL: 0, bR: 0 } })]),
    R([C('', { attrs: { bL: 0, bR: 0 } }), C('', { attrs: { bL: 0, bR: 0 } }), C('', { attrs: { bL: 0, bR: 0 } })]),
    R([C('', { attrs: { bL: 0, bR: 0 } }), C('', { attrs: { bL: 0, bR: 0 } }), C('', { attrs: { bL: 0, bR: 0 } })]),
  ]) },
];

export function insertTemplate(ed, key) {
  const t = TABLE_TEMPLATES.find((x) => x.key === key);
  if (!t) return;
  ed.chain().focus().insertContent(t.build()).run();
}

// ---------------------------------------------------------------- PDF'e çevirirken
// html2canvas writing-mode'u çizemiyor: dikey hücrelerin içeriğini döndürülmüş (±90°) bir kutuya taşır.
// root: kopyalanmış, belgeye eklenmiş (yerleşimi hesaplanabilir) sayfa düğümü.
export function flattenVerticalCells(root) {
  const doc = root.ownerDocument;
  const cells = Array.from(root.querySelectorAll('td[data-vt], th[data-vt]'));
  // önce tüm ölçüleri al (yerleşim değişmeden)
  const info = cells.map((td) => {
    const r = td.getBoundingClientRect();
    const cs = doc.defaultView.getComputedStyle(td);
    const f = (k) => parseFloat(cs[k]) || 0;
    return { td, w: td.offsetWidth || r.width, h: td.offsetHeight || r.height, pl: f('paddingLeft') + f('borderLeftWidth'), pr: f('paddingRight') + f('borderRightWidth'), pt: f('paddingTop') + f('borderTopWidth'), pb: f('paddingBottom') + f('borderBottomWidth'), va: td.getAttribute('data-va') || 'top', dir: td.getAttribute('data-vt') };
  });
  info.forEach(({ td, w, h, pl, pr, pt, pb, va, dir }) => {
    const innerW = Math.max(1, w - pl - pr), innerH = Math.max(1, h - pt - pb);
    const wrap = doc.createElement('div');
    while (td.firstChild) wrap.appendChild(td.firstChild);
    wrap.querySelectorAll('p').forEach((p) => { p.style.transform = 'none'; });
    td.style.writingMode = 'horizontal-tb';
    td.style.height = `${h}px`;
    td.style.width = `${w}px`;
    td.style.position = 'relative';
    wrap.style.cssText = `position:absolute;box-sizing:border-box;display:flex;flex-direction:column;justify-content:${va === 'middle' ? 'center' : va === 'bottom' ? 'flex-end' : 'flex-start'};`
      + `width:${innerH}px;height:${innerW}px;left:${pl + (innerW - innerH) / 2}px;top:${pt + (innerH - innerW) / 2}px;transform:rotate(${dir === 'up' ? -90 : 90}deg);`;
    td.appendChild(wrap);
  });
}
