// Soru yazma ekranı için formül araçları: kesir, tam sayılı kesir, karekök / n. dereceden kök, mutlak değer, sembol paleti.
//  - Karekök ve mutlak değer YERİNDE düzenlenir (içine yazılır; içinde kesir, üs, indis kullanılabilir)
//  - Kesir (pay/payda) kutu ile girilir; ^üst^  _alt_  ~kök~ işaretleri kullanılabilir
import { Node, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';

// ---------------------------------------------------------------- KESİR
// num/den/whole: [{t, s}]  s: 0 normal, 1 üst simge, -1 alt simge, 2 kök (√ ve üzerinde çizgi)
const rootDom = (t) => ['span', { class: 'pq-rt' }, ['span', { class: 'pq-rr' }, '√'], ['span', { class: 'pq-rb' }, t]];
const fracRunsToDom = (runs) => (runs && runs.length ? runs : [{ t: ' ', s: 0 }]).map((r) => (r.s === 1 ? ['sup', r.t] : r.s === -1 ? ['sub', r.t] : r.s === 2 ? rootDom(r.t) : r.t));
export const fracMarkup = (runs) => (runs || []).map((r) => (r.s === 1 ? '^' + r.t + '^' : r.s === -1 ? '_' + r.t + '_' : r.s === 2 ? '~' + r.t + '~' : r.t)).join('');
export const fracParse = (str) => {
  const out = []; let sm = 0; let buf = '';
  const flush = () => { if (buf) { out.push({ t: buf, s: sm }); buf = ''; } };
  for (const ch of String(str || '')) {
    if (ch === '^') { flush(); sm = sm === 1 ? 0 : 1; } else if (ch === '_') { flush(); sm = sm === -1 ? 0 : -1; } else if (ch === '~') { flush(); sm = sm === 2 ? 0 : 2; } else buf += ch;
  }
  flush();
  return out;
};
const HINT = '\n(Üs: ^2^   İndis: _2_   Kök: ~3~  Örn: x^2^ + ~5~)';
// withWhole: tam sayılı kesir. cur: düzenlenen kesirin özellikleri
export const askFraction = (cur, withWhole) => {
  let w = [];
  if (withWhole) {
    const ws = window.prompt('Tam kısım (örn. 2):' + HINT, cur && cur.whole ? fracMarkup(cur.whole) : '');
    if (ws === null) return null;
    w = fracParse(ws);
  }
  const n = window.prompt('Pay (üst satır):' + HINT, cur ? fracMarkup(cur.num) : '');
  if (n === null) return null;
  const d = window.prompt('Payda (alt satır):' + HINT, cur ? fracMarkup(cur.den) : '');
  if (d === null) return null;
  return { whole: w, num: fracParse(n), den: fracParse(d) };
};
const parseRuns = (el, key) => { try { return JSON.parse(el.getAttribute(key) || '[]'); } catch (e) { return []; } };
export const Fraction = Node.create({
  name: 'fraction', group: 'inline', inline: true, atom: true, selectable: true, draggable: false,
  addAttributes() {
    return {
      num: { default: [], parseHTML: (el) => parseRuns(el, 'data-num'), renderHTML: () => ({}) },
      den: { default: [], parseHTML: (el) => parseRuns(el, 'data-den'), renderHTML: () => ({}) },
      whole: { default: [], parseHTML: (el) => parseRuns(el, 'data-whole'), renderHTML: () => ({}) },
    };
  },
  parseHTML() { return [{ tag: 'span.pq-frac' }]; },
  renderHTML({ node }) {
    const { num, den, whole } = node.attrs;
    const hasW = whole && whole.length;
    const body = [['span', { class: 'pq-fn' }, ...fracRunsToDom(num)], ['span', { class: 'pq-fd' }, ...fracRunsToDom(den)]];
    const attrs = { class: hasW ? 'pq-frac pq-mixed' : 'pq-frac', contenteditable: 'false', 'data-num': JSON.stringify(num || []), 'data-den': JSON.stringify(den || []), 'data-whole': JSON.stringify(whole || []) };
    return hasW
      ? ['span', attrs, ['span', { class: 'pq-fw' }, ...fracRunsToDom(whole)], ['span', { class: 'pq-fc' }, ...body]]
      : ['span', attrs, ...body];
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('pqFractionEdit'),
      props: {
        handleDoubleClickOn(view, pos, node, nodePos) {
          if (!node || node.type.name !== 'fraction') return false;
          const r = askFraction(node.attrs, !!(node.attrs.whole && node.attrs.whole.length));
          if (r) view.dispatch(view.state.tr.setNodeMarkup(nodePos, undefined, r));
          return true;
        },
      },
    })];
  },
});

// ---------------------------------------------------------------- KAREKÖK ve MUTLAK DEĞER (içi düzenlenebilir)
// n: kök derecesi (boş = karekök)
export const Sqrt = Node.create({
  name: 'sqrt', group: 'inline', inline: true, content: 'inline*', isolating: true,
  addAttributes() {
    return { n: { default: '', parseHTML: (el) => el.getAttribute('data-n') || '', renderHTML: (a) => (a.n ? { 'data-n': a.n } : {}) } };
  },
  parseHTML() { return [{ tag: 'span.pq-sqrt' }]; },
  renderHTML({ node, HTMLAttributes }) { return ['span', mergeAttributes(HTMLAttributes, { class: node.attrs.n ? 'pq-sqrt pq-sqrt-n' : 'pq-sqrt' }), 0]; },
});
export const Abs = Node.create({
  name: 'abs', group: 'inline', inline: true, content: 'inline*', isolating: true,
  parseHTML() { return [{ tag: 'span.pq-abs' }]; },
  renderHTML({ HTMLAttributes }) { return ['span', mergeAttributes(HTMLAttributes, { class: 'pq-abs' }), 0]; },
});

export const mathExtensions = () => [Fraction, Sqrt, Abs];

// Seçili yazıyı sarar ya da boş bir kutu açıp imleci içine koyar
function wrapOrInsert(ed, type, attrs) {
  const { from, to, empty } = ed.state.selection;
  let content;
  if (!empty) {
    const $f = ed.state.doc.resolve(from), $t = ed.state.doc.resolve(to);
    if ($f.parent === $t.parent && $f.parent.inlineContent) content = ed.state.doc.slice(from, to).content.toJSON();
  }
  const node = { type, attrs, ...(content && content.length ? { content } : {}) };
  const chain = ed.chain().focus().insertContentAt({ from, to }, node);
  if (!content || !content.length) chain.setTextSelection(from + 1);
  chain.run();
}
export const insertSqrt = (ed, n) => wrapOrInsert(ed, 'sqrt', { n: n || '' });
export const insertAbs = (ed) => wrapOrInsert(ed, 'abs', {});

// ---------------------------------------------------------------- görünüm
export const MATH_CSS = `
  .pq-frac { display:inline-block; vertical-align:middle; text-align:center; margin:0 0.12em; line-height:1.25; font-size:0.95em; white-space:nowrap; }
  .pq-frac .pq-fn { display:block; border-bottom:1px solid currentColor; padding:0 0.25em 0.1em; }
  .pq-frac .pq-fd { display:block; padding:0.1em 0.25em 0; }
  .pq-frac sup, .pq-frac sub { font-size:0.7em; line-height:0; }
  .pq-frac.pq-mixed { display:inline-flex; align-items:center; }
  .pq-frac .pq-fw { padding-right:0.15em; font-size:1.05em; }
  .pq-frac .pq-fc { display:inline-block; text-align:center; }
  .pq-rt { display:inline-block; position:relative; margin-left:0.5em; }
  .pq-rt .pq-rr { position:absolute; left:-0.5em; top:0; bottom:0; width:0.5em; color:transparent; overflow:hidden; background:${radicalBg()} left top / 100% 100% no-repeat; }
  .pq-rt .pq-rb { display:inline-block; border-top:1px solid currentColor; padding:0 0.08em; }
  .pq-sqrt { display:inline-block; position:relative; vertical-align:baseline; border-top:1px solid currentColor; margin-left:0.6em; padding:0.06em 0.12em 0 0.04em; min-width:0.5em; line-height:1.25; }
  .pq-sqrt::before { content:''; position:absolute; left:-0.6em; top:-1px; bottom:0; width:0.6em; background:${radicalBg()} left top / 100% 100% no-repeat; }
  .pq-sqrt.pq-sqrt-n { margin-left:0.95em; }
  .pq-sqrt.pq-sqrt-n::after { content:attr(data-n); position:absolute; left:-0.95em; top:-0.5em; font-size:0.6em; line-height:1; }
  .pq-abs { display:inline-block; vertical-align:baseline; border-left:1px solid currentColor; border-right:1px solid currentColor; padding:0 0.2em; margin:0 0.1em; min-width:0.4em; line-height:1.25; }
`;
function radicalBg() {
  const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='20' viewBox='0 0 10 20' preserveAspectRatio='none'><path d='M0.5 11.5 L2.4 10.2 L5 18.8 L9.8 0.6' fill='none' stroke='black' stroke-width='1.1' stroke-linejoin='miter' vector-effect='non-scaling-stroke'/></svg>";
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

// ---------------------------------------------------------------- sembol paleti
export const SYMBOL_GROUPS = [
  { label: 'İşlem', items: ['±', '×', '÷', '·', '≠', '≈', '≡', '<', '>', '≤', '≥', '∞', '%', '‰', '√', '∑', '∏', '∫', '!'] },
  { label: 'Kümeler', items: ['∈', '∉', '∪', '∩', '⊂', '⊄', '⊆', '⊃', '∅', 'ℕ', 'ℤ', 'ℚ', 'ℝ', '∀', '∃', '∴', '∵'] },
  { label: 'Geometri', items: ['°', '′', '″', '∠', '⊥', '∥', '△', '□', '○', '≅', '∼', 'π', '⌊', '⌋', '⌈', '⌉'] },
  { label: 'Oklar', items: ['→', '←', '↔', '⇒', '⇐', '⇔', '↑', '↓'] },
  { label: 'Harf', items: ['α', 'β', 'γ', 'δ', 'θ', 'λ', 'μ', 'σ', 'φ', 'ω', 'Δ', 'Σ', 'Ω', 'Π'] },
  { label: 'Üs/Kesir', items: ['²', '³', '⁴', '⁻¹', '½', '⅓', '¼', '¾', '⅔', '⅕'] },
];
