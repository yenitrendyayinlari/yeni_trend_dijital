import { useRef, useState, useEffect } from 'react';
import CategoryPicker from './CategoryPicker';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Extension, Node } from '@tiptap/core';
import { TextStyle, FontSize, FontFamily } from '@tiptap/extension-text-style';
import { mathExtensions, askFraction, insertSqrt, insertAbs, MATH_CSS, SYMBOL_GROUPS } from './PqMathExt';
import { tableExtensions, TABLE_CSS, TABLE_TEMPLATES, insertTemplate, setCellAttrs, applyBorders, cellInfo, flattenVerticalCells } from './PqTableExt';
import { selectedRect } from '@tiptap/pm/tables';
import { Plugin, PluginKey, Selection, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import TextAlign from '@tiptap/extension-text-align';
import Image from '@tiptap/extension-image';
import html2canvas from 'html2canvas';
import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import { supabase } from './supabase';

// Havuz için soru + çözüm yazma / düzenleme ekranı (kelime işlemci tarzı).
// Sayfa boyutu seçilir; soru ve çözüm iki ayrı beyaz sayfa olarak doğrudan
// yazılır. Kaydedince her sayfa tek sayfalık PDF'e çevrilip eski sistemin
// kullandığı question_pool tablosuna eklenir. Yazılan içerik source_json'da
// saklanır, "Düzenle" ile aynen açılır.
const PX_PER_CM = 40; // ekranda 1 cm = 40 px (16 cm = 640 px)
const PT_PER_CM = 28.3465;
const PAD_X = 20;
const PAD_Y = 20;
const BASE_PX = 13; // varsayılan yazı boyutu
const PX_PER_PT = 1.411; // ekran px / punto
const SIZE_PRESETS = [
  { key: '16x9', label: 'Yatay 16 × 9 cm', w: 16, h: 9 },
  { key: '9x16', label: 'Dikey 9 × 16 cm', w: 9, h: 16 },
  { key: '12x9', label: 'Yatay 12 × 9 cm', w: 12, h: 9 },
  { key: '16x12', label: 'Yatay 16 × 12 cm', w: 16, h: 12 },
];
const FONT_SIZES_PT = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24];
const MM_PX = PX_PER_CM / 10; // ekranda 1 mm = 4 px
const FONTS = ['Arial', 'Times New Roman', 'Verdana', 'Georgia', 'Calibri', 'Courier New', 'Symbol', 'ZapfDingbats BT'];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: 50,
        parseHTML: (el) => Number(el.getAttribute('data-w')) || 50,
        renderHTML: (attrs) => (attrs.widthMm != null ? { 'data-w': attrs.width } : { 'data-w': attrs.width, style: `width:${attrs.width}%;height:auto;` }),
      },
      // Kaynak dosya adı (InDesign "Bağlantılar" gibi): resim hangi dosyadan eklendi.
      srcName: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-src-name'),
        renderHTML: (attrs) => (attrs.srcName ? { 'data-src-name': attrs.srcName } : {}),
      },
      // Kaynak dosyanın son değişiklik zamanı (klasörde değişiklik var mı diye karşılaştırmak için).
      srcMod: {
        default: null,
        parseHTML: (el) => { const v = el.getAttribute('data-src-mod'); return v == null ? null : Number(v); },
        renderHTML: (attrs) => (attrs.srcMod ? { 'data-src-mod': attrs.srcMod } : {}),
      },
      // Mutlak genişlik (mm): sayfa boyutu değişse de resim küçülmez/büyümez.
      widthMm: {
        default: null,
        parseHTML: (el) => { const v = el.getAttribute('data-wmm'); return v == null ? null : Number(v); },
        renderHTML: (attrs) => (attrs.widthMm == null ? {} : { 'data-wmm': attrs.widthMm, style: `width:${(attrs.widthMm * MM_PX).toFixed(1)}px;height:auto;` }),
      },
    };
  },
}).configure({ inline: true, allowBase64: true });

// Paragraf biçimi (InDesign'daki gibi, milimetre cinsinden): sol/sağ girinti, ilk satır
// girintisi (negatif = asılı girinti), önce/sonra boşluk ve satır aralığı (punto).
const mmAttr = (name, cssProp, data) => ({
  default: null,
  parseHTML: (el) => { const v = el.getAttribute(data); return v == null ? null : Number(v); },
  renderHTML: (attrs) => (attrs[name] == null ? {} : { [data]: attrs[name], style: `${cssProp}:${(attrs[name] * MM_PX).toFixed(2)}px` }),
});
const ParaFormat = Extension.create({
  name: 'paraFormat',
  addGlobalAttributes() {
    return [{
      types: ['paragraph'],
      attributes: {
        indentLeft: mmAttr('indentLeft', 'margin-left', 'data-il'),
        indentRight: mmAttr('indentRight', 'margin-right', 'data-ir'),
        firstLine: mmAttr('firstLine', 'text-indent', 'data-fl'),
        spaceBefore: mmAttr('spaceBefore', 'margin-top', 'data-sb'),
        spaceAfter: mmAttr('spaceAfter', 'margin-bottom', 'data-sa'),
        tabs: {
          default: null,
          parseHTML: (el) => { try { const v = el.getAttribute('data-tabs'); return v ? JSON.parse(v) : null; } catch (e) { return null; } },
          renderHTML: (attrs) => (attrs.tabs && attrs.tabs.length ? { 'data-tabs': JSON.stringify(attrs.tabs) } : {}),
        },
        alignLast: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-al') || null,
          renderHTML: (attrs) => (attrs.alignLast ? { 'data-al': attrs.alignLast, style: `text-align-last:${attrs.alignLast}` } : {}),
        },
        leading: {
          default: null,
          parseHTML: (el) => { const v = el.getAttribute('data-ld'); return v == null ? null : Number(v); },
          renderHTML: (attrs) => (attrs.leading == null ? {} : { 'data-ld': attrs.leading, style: `line-height:${(attrs.leading * PX_PER_PT).toFixed(2)}px` }),
        },
      },
    }];
  },
});
// Harf aralığı (tracking): InDesign gibi 1/1000 em birimiyle. Yazı rengi gibi karakter biçimidir (textStyle).
const LetterSpacing = Extension.create({
  name: 'letterSpacing',
  addGlobalAttributes() {
    return [{
      types: ['textStyle'],
      attributes: {
        letterSpacing: {
          default: null,
          parseHTML: (el) => { const v = el.getAttribute('data-ls'); return v == null ? null : Number(v); },
          renderHTML: (a) => (a.letterSpacing == null ? {} : { 'data-ls': a.letterSpacing, style: `letter-spacing:${(a.letterSpacing / 1000).toFixed(3)}em` }),
        },
      },
    }];
  },
  addCommands() {
    return {
      setLetterSpacing: (v) => ({ chain }) => chain().setMark('textStyle', { letterSpacing: v }).run(),
      unsetLetterSpacing: () => ({ chain }) => chain().setMark('textStyle', { letterSpacing: null }).removeEmptyTextStyle().run(),
    };
  },
});
// Sekme (Tab) karakterlerinin genişliği: tarayıcı Tab'ı iki yana yaslı satırlarda esnetiyor (ilk satır
// kayıyordu). Bu yüzden her Tab'ı, bir sonraki durağa kadar ölçülmüş sabit genişlikte bir kutuya çeviriyoruz.
// Durak sırası: paragrafa özel durak listesi (tabs, mm) -> asılı girintinin sol girinti noktası -> 7 mm ızgara.
const tabPluginKey = new PluginKey('pqTabs');
const TAB_GRID_MM = 7;
function buildTabDeco(doc, widths) {
  const decos = [];
  widths.forEach((w, pos) => {
    if (pos >= 0 && pos < doc.content.size && doc.textBetween(pos, pos + 1) === '\t') {
      decos.push(Decoration.inline(pos, pos + 1, { class: 'pq-tab', style: `display:inline-block;width:${w.toFixed(1)}px;tab-size:${w.toFixed(1)}px;white-space:pre;text-indent:0;overflow:hidden;vertical-align:bottom;` }));
    }
  });
  return DecorationSet.create(doc, decos);
}
function measureTabs(view) {
  const st = tabPluginKey.getState(view.state);
  if (!st) return;
  const doc = view.state.doc;
  const next = new Map();
  const rootRect = view.dom.getBoundingClientRect();
  const sc = (view.dom.offsetWidth ? rootRect.width / view.dom.offsetWidth : 1) || 1; // yakınlaştırma (transform: scale) oranı
  doc.descendants((node, pos, parent) => {
    if (!node.isText || !node.text || node.text.indexOf('\t') < 0) return;
    for (let i = 0; i < node.text.length; i++) {
      if (node.text[i] !== '\t') continue;
      const tp = pos + i;
      let left;
      try { left = view.coordsAtPos(tp).left; } catch (e) { continue; }
      const $p = doc.resolve(tp);
      let frameLeft = rootRect.left;
      for (let d = $p.depth; d > 0; d--) {
        const nm = $p.node(d).type.name;
        if (nm === 'tableCell' || nm === 'tableHeader') {
          const el = view.nodeDOM($p.before(d));
          if (el && el.getBoundingClientRect) { const cs = getComputedStyle(el); frameLeft = el.getBoundingClientRect().left + ((parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.borderLeftWidth) || 0)) * sc; }
          break;
        }
      }
      const x = (left - frameLeft) / sc;
      const pa = $p.parent.attrs || {};
      // tabs: pozitif = sola hizalı durak (mm), negatif = sağa hizalı durak (mm, işareti eksi)
      const stops = (Array.isArray(pa.tabs) ? pa.tabs : []).map((m) => { const o = tabNorm(m); return { x: o.x * MM_PX, r: o.t === 'r', c: o.t === 'c' }; }).filter((o) => Number.isFinite(o.x));
      // asılı girintide sol girinti noktası da (ilk satırdan sonraki) örtük bir sekme durağıdır
      if ((pa.firstLine || 0) < 0 && (pa.indentLeft || 0) > 0) stops.push({ x: pa.indentLeft * MM_PX, r: false });
      stops.sort((a, b) => a.x - b.x);
      const hit = stops.find((sx) => sx.x > x + 1);
      let stop;
      if (hit && (hit.r || hit.c)) {
        // sağa hizalı: sekmeden sonraki metin (bir sonraki sekme/paragraf sonuna kadar) durakta bitsin
        let endPos = $p.end();
        const txt = $p.parent.textContent; const startInPar = tp + 1 - $p.start();
        const nt = txt.indexOf('\t', startInPar);
        if (nt >= 0) endPos = $p.start() + nt;
        let tw = 0;
        try { tw = Math.max(0, (view.coordsAtPos(endPos).left - view.coordsAtPos(tp + 1).left) / sc); } catch (e) { tw = 0; }
        stop = Math.max(x + 4, hit.x - (hit.c ? tw / 2 : tw));
      } else if (hit) stop = hit.x;
      else { const g = TAB_GRID_MM * MM_PX; stop = (Math.floor((x + 1) / g) + 1) * g; }
      next.set(tp, Math.max(4, stop - x));
    }
  });
  let same = next.size === st.widths.size;
  if (same) next.forEach((w, k) => { const o = st.widths.get(k); if (o == null || Math.abs(o - w) > 0.5) same = false; });
  if (same) return;
  if (st.pass >= 5) return; // sonsuz döngüye karşı
  view.dispatch(view.state.tr.setMeta(tabPluginKey, { widths: next, pass: st.pass + 1 }).setMeta('addToHistory', false));
}
const tabPlugin = () => new Plugin({
  key: tabPluginKey,
  state: {
    init: () => ({ widths: new Map(), deco: DecorationSet.empty, pass: 0 }),
    apply(tr, st) {
      const meta = tr.getMeta(tabPluginKey);
      if (meta) return { widths: meta.widths, deco: buildTabDeco(tr.doc, meta.widths), pass: meta.pass };
      if (tr.docChanged) {
        const w = new Map(); st.widths.forEach((v, k) => w.set(tr.mapping.map(k), v));
        return { widths: w, deco: st.deco.map(tr.mapping, tr.doc), pass: 0 };
      }
      return st;
    },
  },
  props: { decorations(state) { const s2 = tabPluginKey.getState(state); return s2 ? s2.deco : null; } },
  view(view) {
    let scheduled = false;
    return { update() { if (scheduled) return; scheduled = true; Promise.resolve().then(() => { scheduled = false; if (view.dom.isConnected) measureTabs(view); }); } };
  },
});

// Tab tuşu: şıklardaki "A)<tab>metin" gibi sekme boşluğu bırakır (tabloda hücreler arası geçer).
const TabKey = Extension.create({
  name: 'tabKey',
  addProseMirrorPlugins() { return [tabPlugin()]; },
  addKeyboardShortcuts() {
    return {
      Tab: () => { if (this.editor.isActive('table')) return false; return this.editor.commands.insertContent({ type: 'text', text: '\t' }); },
    };
  },
});

// Tablo eklentileri (hücre çizgileri, iç boşluk, dikey yazı, zemin rengi, satır/sütun çekme, şablonlar) PqTableExt.js içinde.

// Alt çizgi ayarı (InDesign "Underline Options"): kalınlık ve ofset (pt). Ofset = taban çizgisinden çizginin üstüne uzaklık.
// Tarayıcının kendi altı çizgisi (kalınlık/ofset ayarlanamıyor, PDF'e de yansımıyor) yerine metnin altına ince kenarlık çizilir.
const UL_DEFAULT_W = 0.5, UL_DEFAULT_O = 2.5;
const UnderlineStyle = Extension.create({
  name: 'underlineStyle',
  addGlobalAttributes() {
    return [{
      types: ['underline'],
      attributes: {
        ulWeight: {
          default: null,
          parseHTML: (el) => { const v = el.getAttribute('data-uw'); return v == null ? null : Number(v); },
          renderHTML: (a) => {
            const w = (a.ulWeight != null ? a.ulWeight : UL_DEFAULT_W) * PX_PER_PT;
            const o = (a.ulOffset != null ? a.ulOffset : UL_DEFAULT_O) * PX_PER_PT;
            return { ...(a.ulWeight != null ? { 'data-uw': a.ulWeight } : {}), style: `text-decoration:none;border-bottom:${w.toFixed(2)}px solid currentColor;padding-bottom:max(0px, calc(${o.toFixed(2)}px - 0.21em))` };
          },
        },
        ulOffset: {
          default: null,
          parseHTML: (el) => { const v = el.getAttribute('data-uo'); return v == null ? null : Number(v); },
          renderHTML: (a) => (a.ulOffset != null ? { 'data-uo': a.ulOffset } : {}),
        },
      },
    }];
  },
});
// Yapıştırma: metin, imlecin bulunduğu yerin biçimini (punto, kalın, yazı tipi, paragraf girintisi/aralığı...) alır.
// Kopyalanan metnin kendi biçimi taşınmaz; satır sonları yeni paragraf olur ve imlecin paragraf özelliklerini devralır.
const PlainPaste = Extension.create({
  name: 'plainPaste',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('pqPlainPaste'),
      props: {
        handlePaste(view, event) {
          const cd = event.clipboardData;
          if (!cd) return false;
          if (cd.files && cd.files.length) return false; // resim yapıştırma: varsayılan davranış
          const text = cd.getData('text/plain');
          if (!text) return false;
          const { state } = view;
          let sel = state.selection;
          if (sel.$from.depth === 0) sel = TextSelection.between(Selection.atStart(state.doc).$from, Selection.atEnd(state.doc).$to); // Ctrl+A (tümünü seç)
          const { from, to, $from } = sel;
          if (!$from.parent.inlineContent) return false;
          const marks = state.storedMarks || $from.marks();
          const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
          const tr = state.tr;
          if (from !== to) tr.delete(from, to);
          let pos = from;
          lines.forEach((ln, i) => {
            if (i > 0) { tr.split(pos); pos += 2; }
            if (ln) { tr.insert(pos, state.schema.text(ln, marks)); pos += ln.length; }
          });
          tr.setSelection(TextSelection.create(tr.doc, pos)).scrollIntoView();
          view.dispatch(tr);
          return true;
        },
      },
    })];
  },
});
// Araç çubuğundaki bir kutuya (punto vb.) geçince yazı alanı odağı kaybolsa da seçili metin açık renkle işaretli kalır.
const selKeepKey = new PluginKey('pqSelKeep');
const SelKeep = Extension.create({
  name: 'selKeep',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: selKeepKey,
      state: {
        init: () => ({ focused: true }),
        apply(tr, val) { const m = tr.getMeta(selKeepKey); return m !== undefined ? m : val; },
      },
      props: {
        handleDOMEvents: {
          blur(view) { view.dispatch(view.state.tr.setMeta(selKeepKey, { focused: false }).setMeta('addToHistory', false)); return false; },
          focus(view) { view.dispatch(view.state.tr.setMeta(selKeepKey, { focused: true }).setMeta('addToHistory', false)); return false; },
        },
        decorations(state) {
          const st = selKeepKey.getState(state);
          if (!st || st.focused) return null;
          const { from, to } = state.selection;
          if (from === to) return null;
          return DecorationSet.create(state.doc, [Decoration.inline(from, to, { class: 'pq-sel-keep' })]);
        },
      },
    })];
  },
});

const baseExtensions = () => [
  StarterKit.configure({ heading: false, blockquote: false, codeBlock: false, code: false, horizontalRule: false, link: false, trailingNode: false, bulletList: false, orderedList: false, listItem: false, listKeymap: false, strike: false }),
  TextStyle, FontSize, FontFamily, LetterSpacing, ParaFormat, TabKey, PlainPaste, SelKeep, UnderlineStyle,
  ...tableExtensions(),
  Subscript, Superscript,
  TextAlign.configure({ types: ['paragraph'] }),
  ResizableImage,
  ...mathExtensions(),
];

// ---- Resim klasörü bağlama (File System Access API: yalnız Chrome/Edge) ----
const FOLDER_SUPPORTED = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
const keyOfName = (name) => String(name || '').replace(/\.[^.\\/]+$/, '').normalize('NFC').toLowerCase().trim();
const idbOpen = () => new Promise((res, rej) => { const r = indexedDB.open('pq-folder', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const idbGet = async (k) => { try { const db = await idbOpen(); return await new Promise((res) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); }); } catch (e) { return null; } };
const idbSet = async (k, v) => { try { const db = await idbOpen(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = res; }); } catch (e) { /* önemsiz */ } };
// Klasörü (alt klasörler dahil) tarar: anahtar -> dosya tutamacı (aynı adda PDF varsa o öncelikli)
const scanDir = async (dir, out, depth = 0) => {
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'directory') { if (depth < 6 && !name.startsWith('.')) await scanDir(h, out, depth + 1); continue; }
    if (!/\.(pdf|png|jpe?g|svg|ai)$/i.test(name)) continue;
    const k = keyOfName(name);
    if (!out.has(k) || /\.pdf$/i.test(name)) out.set(k, h);
  }
  return out;
};

// Yüklenen şekli (PNG/JPG/SVG ya da PDF/Illustrator-PDF'in ilk sayfası) PNG data URL'ine çevirir.
const fileToPngDataUrl = async (file, opts) => {
  const MAX_W = (opts && opts.maxW) || 1100;
  const isPdf = file.type === 'application/pdf' || /\.(pdf|ai)$/i.test(file.name);
  const canvas = document.createElement('canvas');
  if (isPdf) {
    const data = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    const page = await pdf.getPage(1);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3, MAX_W / base.width);
    const vp = page.getViewport({ scale });
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
  } else {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => { const im = new window.Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Resim okunamadı')); im.src = url; });
    const w = Math.min(MAX_W, img.naturalWidth || MAX_W);
    const h = Math.round(w * ((img.naturalHeight || w) / (img.naturalWidth || w)));
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
  }
  return (opts && opts.trim === false ? canvas : trimWhiteMargins(canvas)).toDataURL('image/png');
};

// Çizimin etrafındaki boş beyaz alanı otomatik kırpar (6 px pay bırakır).
const trimWhiteMargins = (canvas) => {
  const w = canvas.width, h = canvas.height;
  const { data } = canvas.getContext('2d').getImageData(0, 0, w, h);
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] > 10 && (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return canvas;
  const pad = 6;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
  const cw = maxX - minX + 1, ch = maxY - minY + 1;
  const out = document.createElement('canvas');
  out.width = cw; out.height = ch;
  out.getContext('2d').drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch);
  return out;
};

// Eski editörle (v1) yazılmış soruları yeni editöre aktarmak için HTML üretir.
const legacyFmt = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/_\{([^}]*)\}/g, '<sub>$1</sub>').replace(/\^\{([^}]*)\}/g, '<sup>$1</sup>').replace(/\n/g, '<br>');
const legacyQuestionHtml = (src) => {
  let html = '';
  if (src.intro && src.intro.trim()) html += `<p><strong>${legacyFmt(src.intro)}</strong></p>`;
  String(src.items || '').split('\n').map((l) => l.trim()).filter(Boolean).forEach((l, i) => { html += `<p>${ROMAN[i] || i + 1}. ${legacyFmt(l)}</p>`; });
  if (src.stem && src.stem.trim()) html += `<p><strong>${legacyFmt(src.stem)}</strong></p>`;
  (src.opts || []).forEach((o, i) => { if (o) html += `<p>${'ABCDE'[i]}) ${legacyFmt(o)}</p>`; });
  if (src.img && src.img.dataUrl) html += `<p><img src="${src.img.dataUrl}" data-w="${Math.min(90, src.img.widthPct || 40)}"></p>`;
  return html;
};
const legacySolutionHtml = (src) => (src.solution && src.solution.trim() ? `<p>${legacyFmt(src.solution)}</p>` : '');

const tbBtn = (active) => ({
  minWidth: '30px', height: '30px', padding: '0 7px', borderRadius: '5px', border: '1px solid #cbd5e1',
  backgroundColor: active ? '#2563eb' : '#fff', color: active ? '#fff' : '#1e293b', cursor: 'pointer', fontSize: '0.85rem',
});
const tbSelect = { height: '30px', borderRadius: '5px', border: '1px solid #cbd5e1', backgroundColor: '#fff', fontSize: '0.8rem' };
const sep = <span style={{ width: '1px', height: '22px', backgroundColor: '#cbd5e1', margin: '0 4px' }} />;

// Küçük sayı kutusu: yazarken serbest, kutudan çıkınca (ya da Enter) uygulanır; boş = varsayılan.

// ---- InDesign (.icml / InCopy Document) içe aktarma ----
// ICML bir XML dosyasıdır: paragraf ve karakter biçimleri (nokta/pt cinsinden) dosyanın içinde durur.
const PT_MM = 25.4 / 72;
const round1 = (v) => Math.round(v * 10) / 10;
const kids = (el, tag) => Array.from(el.children).filter((c) => c.tagName === tag);
// Bir paragrafın (ya da tablonun) düz metni
function paraText(p) {
  if (p.table) return p.table.cells.map((c) => c.paras.map(paraText).join(' ')).join(' ');
  return (p.segs || []).map((g) => ((g.img || g.frac) ? '\uFFFC' : (g.text || ''))).join(''); // resim 1 karakter sayılır (yoksa resim-only paragraf boş sanılır)
}
function countTables(paras) { return (paras || []).reduce((n, p) => n + (p.table ? 1 + p.table.cells.reduce((m, c) => m + countTables(c.paras), 0) : 0), 0); }
function parseIcml(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  if (doc.querySelector('parsererror') || !doc.documentElement) throw new Error('Dosya okunamadı (geçerli bir .icml değil).');
  // Stil tablosu: Self -> {attrs, base, leading}
  const styles = {};
  doc.querySelectorAll('ParagraphStyle, CharacterStyle').forEach((st) => {
    const props = kids(st, 'Properties')[0];
    const base = props ? kids(props, 'BasedOn')[0] : null;
    const lead = props ? kids(props, 'Leading')[0] : null;
    styles[st.getAttribute('Self')] = { el: st, base: base ? (base.textContent || '').trim() : null, leading: lead ? lead.textContent.trim() : null };
  });
  const resolveStyle = (self) => {
    const chain = []; let cur = self, guard = 0;
    while (cur && styles[cur] && guard++ < 8) { chain.unshift(styles[cur]); cur = styles[cur].base; }
    const attrs = {}; let leading = null;
    chain.forEach((st) => { Array.from(st.el.attributes).forEach((a) => { attrs[a.name] = a.value; }); if (st.leading != null) leading = st.leading; });
    return { attrs, leading };
  };
  const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
  let skippedTables = 0;
  let unlinkedImages = 0;
  // Satır içi resim çerçevesi: InDesign "Bağlantılar" paneli = <Link LinkResourceURI="file:C:/.../resim.eps">.
  // Gerçek resim ICML içinde yok; yalnızca dosya adı ve çerçeve boyutu var.
  const imgKey = (name) => String(name || '').replace(/\.[^.\\/]+$/, '').normalize('NFC').toLowerCase().trim();
  const imgFromRect = (rect) => {
    const link = rect.getElementsByTagName('Link')[0];
    const uri = link ? link.getAttribute('LinkResourceURI') : null;
    if (!uri) { if (rect.getAttribute('ContentType') === 'GraphicType') unlinkedImages++; return null; }
    let name = uri; try { name = decodeURIComponent(uri); } catch (e) { /* olduğu gibi */ }
    name = name.split(/[\\/]/).pop();
    // çerçeve boyutu (pt): Rectangle > Properties > PathGeometry noktalarının sınırları x ölçek
    const props = kids(rect, 'Properties')[0];
    const pg = props ? kids(props, 'PathGeometry')[0] : null;
    let wMm = null, hMm = null;
    if (pg) {
      const pts = Array.from(pg.getElementsByTagName('PathPointType')).map((q) => (q.getAttribute('Anchor') || '').trim().split(/\s+/).map(Number)).filter((a) => a.length === 2 && a.every(Number.isFinite));
      if (pts.length) {
        const xs = pts.map((a) => a[0]), ys = pts.map((a) => a[1]);
        const t = (rect.getAttribute('ItemTransform') || '1 0 0 1 0 0').trim().split(/\s+/).map(Number);
        const sx = Number.isFinite(t[0]) && Number.isFinite(t[1]) ? Math.hypot(t[0], t[1]) : 1;
        const sy = Number.isFinite(t[2]) && Number.isFinite(t[3]) ? Math.hypot(t[2], t[3]) : 1;
        wMm = round1((Math.max(...xs) - Math.min(...xs)) * sx * PT_MM);
        hMm = round1((Math.max(...ys) - Math.min(...ys)) * sy * PT_MM);
      }
    }
    return { name, key: imgKey(name), wMm: wMm > 0 ? wMm : null, hMm: hMm > 0 ? hMm : null };
  };
  const storyPages = [];
  const collectPsr = (node, out) => {
    Array.from(node.children).forEach((c) => {
      if (c.tagName === 'ParagraphStyleRange') out.push(c);
      else if (c.tagName === 'Table') skippedTables++;
      else if (c.tagName === 'XMLElement') collectPsr(c, out);
    });
  };
  const stories = [];
  // Satır içi (çapalı) metin kutularının hikâyeleri: ayrı metin olarak değil, bulundukları yerde (kesir vb.) işlenir
  const anchoredStories = new Set(Array.from(doc.getElementsByTagName('TextFrame')).filter((tf) => tf.parentNode && tf.parentNode.tagName === 'CharacterStyleRange').map((tf) => tf.getAttribute('ParentStory')));
  const storyById = (id) => Array.from(doc.getElementsByTagName('Story')).find((x) => x.getAttribute('Self') === id) || null;
  doc.querySelectorAll('Story').forEach((story) => {
    if (anchoredStories.has(story.getAttribute('Self'))) return;
    const psrs = []; collectPsr(story, psrs);
    const paras = [];
    const parsePsr = (psr, paras) => {
      const ps = resolveStyle(psr.getAttribute('AppliedParagraphStyle'));
      const pa = (n) => (psr.hasAttribute(n) ? psr.getAttribute(n) : ps.attrs[n]);
      const just = pa('Justification');
      const pfmt = {
        textAlign: just === 'CenterAlign' ? 'center' : just === 'RightAlign' ? 'right' : (just && /Justified/.test(just) ? 'justify' : null),
        indentLeft: num(pa('LeftIndent')) != null ? round1(num(pa('LeftIndent')) * PT_MM) : null,
        indentRight: num(pa('RightIndent')) != null ? round1(num(pa('RightIndent')) * PT_MM) : null,
        firstLine: num(pa('FirstLineIndent')) != null ? round1(num(pa('FirstLineIndent')) * PT_MM) : null,
        spaceBefore: round1((num(pa('SpaceBefore')) || 0) * PT_MM),
        spaceAfter: round1((num(pa('SpaceAfter')) || 0) * PT_MM),
        leading: null,
        tabs: null,
        ruleBelow: pa('RuleBelow') === 'true',
      };
      { // sekme durakları (yalnızca sola hizalı olanlar), pt -> mm
        const tl = kids(psr, 'Properties')[0] ? kids(kids(psr, 'Properties')[0], 'TabList')[0] : null;
        if (tl) {
          const arr = [];
          kids(tl, 'ListItem').forEach((li) => {
            const al = kids(li, 'Alignment')[0], po = kids(li, 'Position')[0];
            if (po && num(po.textContent) != null) { const v = round1(num(po.textContent) * PT_MM); if (!al || /LeftAlign/.test(al.textContent)) arr.push(v); else if (/RightAlign/.test(al.textContent)) arr.push(-v); else arr.push(v); }
          });
          if (arr.length) pfmt.tabs = arr;
        }
      }
      if (ps.leading != null && num(ps.leading) != null) pfmt.leading = num(ps.leading);
      let cur = { segs: [], ...pfmt }; let open = false;
      const push = () => { paras.push(cur); cur = { segs: [], ...pfmt, leading: cur.leading }; open = false; };
      kids(psr, 'CharacterStyleRange').forEach((csr) => {
        const cs = resolveStyle(csr.getAttribute('AppliedCharacterStyle'));
        const ca = (n) => (csr.hasAttribute(n) ? csr.getAttribute(n) : cs.attrs[n]);
        const props = kids(csr, 'Properties')[0];
        const ld = props ? kids(props, 'Leading')[0] : null;
        if (ld && num(ld.textContent) != null && cur.leading == null) cur.leading = num(ld.textContent);
        const fs = ca('FontStyle') || '';
        const pos = ca('Position') || '';
        const fam = props && kids(props, 'AppliedFont')[0] ? kids(props, 'AppliedFont')[0].textContent.trim() : null;
        const marks = {
          bold: /Bold|Black|Heavy/i.test(fs), italic: /Italic|Oblique/i.test(fs), underline: ca('Underline') === 'true', ulW: num(ca('UnderlineWeight')), ulO: num(ca('UnderlineOffset')),
          sup: /Superscript/i.test(pos), sub: /Subscript/i.test(pos), size: num(ca('PointSize')), fam,
        };
        Array.from(csr.children).forEach((ch) => {
          if (ch.tagName === 'Content') {
            const parts = (ch.textContent || '').split(' ');
            parts.forEach((t, i) => { if (i > 0) { cur.segs.push({ br: true }); } if (t) cur.segs.push({ text: t, marks }); });
            open = true;
          } else if (ch.tagName === 'Br') { push(); }
          else if (ch.tagName === 'TextFrame') {
            // Satır içi metin kutusu: iki paragraf ve üstte alt çizgi (RuleBelow) varsa KESİR; değilse metni yerinde ekle
            const st = storyById(ch.getAttribute('ParentStory'));
            if (st) {
              const ipsr = []; collectPsr(st, ipsr);
              const inner = []; ipsr.forEach((pr) => parsePsr(pr, inner));
              const real = inner.filter((q) => q.segs && q.segs.some((g) => !g.br && g.text));
              const onlyText = (q) => q.segs.filter((g) => !g.br && g.text);
              if (real.length === 2 && real[0].ruleBelow) { cur.segs.push({ frac: { num: onlyText(real[0]), den: onlyText(real[1]) } }); open = true; }
              else { real.forEach((q, qi) => { if (qi > 0) cur.segs.push({ text: ' ', marks: onlyText(q)[0].marks }); onlyText(q).forEach((g) => cur.segs.push(g)); }); if (real.length) open = true; }
            }
          }
          else if (ch.tagName === 'Rectangle') { const im = imgFromRect(ch); if (im) { cur.segs.push({ img: im }); open = true; } }
          else if (ch.tagName === 'Table') { if (cur.segs.length) push(); paras.push({ table: parseTable(ch) }); open = false; }
        });
        // Sayfa/sütun sonu işareti (InDesign'da "Page Break" ya da bağlı kutudan sonraki kutuya geçiş)
        if (/^Next/.test(ca('ParagraphBreakType') || '')) { if (open || cur.segs.length) push(); paras.push({ pageBreak: true }); }
      });
      if (open || cur.segs.length) paras.push(cur);
      if (/^Next/.test(pa('ParagraphBreakType') || '') && !(paras.length && paras[paras.length - 1].pageBreak)) paras.push({ pageBreak: true });
    };
    // InDesign tablosu -> { rowH[pt], colW[pt], cells:[{x,y,rs,cs,paras,edges,pad}] }; hücre içeriği de aynı paragraf çözümleyicisinden geçer
    const parseTable = (tb) => {
      const rowH = kids(tb, 'Row').map((r) => num(r.getAttribute('SingleRowHeight')));
      const colW = kids(tb, 'Column').map((c) => num(c.getAttribute('SingleColumnWidth')));
      const cells = kids(tb, 'Cell').map((cell) => {
        const [x, y] = (cell.getAttribute('Name') || '0:0').split(':').map((n) => parseInt(n, 10));
        const cp = [];
        kids(cell, 'ParagraphStyleRange').forEach((pr) => parsePsr(pr, cp));
        const edge = (nm) => { const w = num(cell.getAttribute(nm + 'EdgeStrokeWeight')); const col = cell.getAttribute(nm + 'EdgeStrokeColor'); return w > 0 && !/None/.test(col || '') ? w : 0; };
        const ins = (nm) => num(cell.getAttribute(nm + 'Inset')) || 0;
        return {
          x: x || 0, y: y || 0, rs: parseInt(cell.getAttribute('RowSpan') || '1', 10) || 1, cs: parseInt(cell.getAttribute('ColumnSpan') || '1', 10) || 1,
          paras: cp.filter((q) => !q.pageBreak), edges: { t: edge('Top'), b: edge('Bottom'), l: edge('Left'), r: edge('Right') },
          pad: [round1(ins('Top')), round1(ins('Right')), round1(ins('Bottom')), round1(ins('Left'))],
        };
      });
      return { rowH, colW, cells };
    };
    psrs.forEach((psr) => parsePsr(psr, paras));
    // bloklara böl: tamamen boş paragraflar (içinde hiçbir karakter olmayan) ayırıcıdır
    const textOf = paraText;
    // sayfalara böl (toplu aktarma için)
    const pages = []; let pg = [];
    const flushPage = () => {
      while (pg.length && textOf(pg[0]).length === 0) pg.shift();
      while (pg.length && textOf(pg[pg.length - 1]).length === 0) pg.pop();
      if (pg.length && pg.some((x) => textOf(x).trim().length)) pages.push(pg);
      pg = [];
    };
    paras.forEach((p) => { if (p.pageBreak) flushPage(); else pg.push(p); });
    flushPage();
    storyPages.push({ len: paras.reduce((n, p) => n + textOf(p).length, 0), pages });
    const blocks = []; let b = [];
    paras.forEach((p) => { if (p.pageBreak || textOf(p).length === 0) { if (b.length) { blocks.push(b); b = []; } } else b.push(p); });
    if (b.length) blocks.push(b);
    blocks.forEach((bl) => stories.push({ paras: bl, label: textOf(bl[0]).replace(/\s+/g, ' ').trim().slice(0, 110) || textOf(bl[bl.length - 1]).trim().slice(0, 110), count: bl.length }));
  });
  return { blocks: stories, skippedTables, storyPages, unlinkedImages };
}
// Çözüm sayfasının altındaki "|A|B|C|D|E|" satırını bulur; kalın (Black/Bold) harf doğru cevaptır.
function extractAnswer(paras) {
  const txt = paraText;
  let li = paras.length - 1;
  while (li >= 0 && !txt(paras[li]).trim()) li--;
  if (li < 0) return { answer: null, paras, found: false };
  const last = paras[li];
  if (!last.segs) {
    // Son öğe tablo: cevap satırı tablonun son dolu hücresinin son paragrafında olabilir (örn. çözümün tamamı tabloysa).
    const cells = last.table && last.table.cells;
    if (!cells) return { answer: null, paras, found: false };
    let ci = -1;
    cells.forEach((c, i) => { if (c.paras.some((q) => txt(q).trim()) && (ci < 0 || c.y > cells[ci].y || (c.y === cells[ci].y && c.x > cells[ci].x))) ci = i; });
    if (ci < 0) return { answer: null, paras, found: false };
    const cp = cells[ci].paras; let pi = cp.length - 1;
    while (pi >= 0 && !txt(cp[pi]).trim()) pi--;
    const lp = cp[pi];
    if (!lp || !lp.segs) return { answer: null, paras, found: false };
    let k2 = lp.segs.length;
    while (k2 > 0) { const g = lp.segs[k2 - 1]; if (g.br || g.img || g.frac || !/^[|A-E\s]*$/.test(g.text || '')) break; k2--; }
    const tail2 = lp.segs.slice(k2);
    const tailText2 = tail2.map((g) => g.text || '').join('');
    if (!(tailText2.length <= 30 && tailText2.replace(/[^A-E]/g, '') === 'ABCDE')) return { answer: null, paras, found: false };
    const heavy2 = new Set();
    tail2.forEach((g) => { if (g.marks && g.marks.bold && g.text) (g.text.match(/[A-E]/g) || []).forEach((L) => heavy2.add(L)); });
    const newCells = cells.map((c, i) => (i === ci ? { ...c, paras: c.paras.map((q, j) => (j === pi ? { ...lp, segs: lp.segs.slice(0, k2) } : q)) } : c));
    const rest2 = paras.slice(0, li); rest2.push({ ...last, table: { ...last.table, cells: newCells } });
    return { answer: heavy2.size === 1 ? [...heavy2][0] : null, paras: rest2, found: true };
  }
  // Cevap satırı bazen ayrı bir paragraf, bazen çözüm metninin hemen sonunda: sondan geriye
  // yalnızca "|", A-E harfleri ve boşluk içeren parçaları topla.
  let k = last.segs.length;
  while (k > 0) { const g = last.segs[k - 1]; if (g.br || g.img || g.frac || !/^[|A-E\s]*$/.test(g.text || '')) break; k--; }
  const tail = last.segs.slice(k);
  const tailText = tail.map((g) => g.text || '').join('');
  if (!(tailText.length <= 30 && tailText.replace(/[^A-E]/g, '') === 'ABCDE')) return { answer: null, paras, found: false };
  const heavy = new Set();
  tail.forEach((g) => { if (g.marks && g.marks.bold && g.text) (g.text.match(/[A-E]/g) || []).forEach((L) => heavy.add(L)); });
  const rest = paras.slice(0, li);
  if (k > 0) rest.push({ ...last, segs: last.segs.slice(0, k) });
  while (rest.length && txt(rest[rest.length - 1]).length === 0) rest.pop();
  return { answer: heavy.size === 1 ? [...heavy][0] : null, paras: rest, found: true };
}
// ---- AKIŞ MODU: tek metin akışındaki (sayfa/sütun fark etmeksizin) numaralı soruları ("1.", "2." ...) ayırır ----
// Her yeni testte numara 1'e döner; testNo buna göre artar. Soru numarası metinden silinir (havuzda sıra numarası görünmesin).
const flowNumOf = (p) => {
  const m = /^\s*(\d{1,2})\s*\.(?=\s|$|[^\d])/.exec(paraText(p));
  return m ? parseInt(m[1], 10) : null;
};
const flowStripNum = (p) => {
  const m = /^\s*\d{1,2}\s*\.[ \t\u00A0]*/.exec(paraText(p));
  if (!m || !p.segs) return p;
  let need = m[0].length;
  const segs = p.segs.map((g) => ({ ...g }));
  for (const g of segs) {
    if (need <= 0) break;
    if (g.text) { const k = Math.min(need, g.text.length); g.text = g.text.slice(k); need -= k; }
  }
  return { ...p, segs: segs.filter((g) => g.br || g.img || g.frac || (g.text && g.text.length)) };
};
const flowStrip = (paras) => {
  const ps = paras.slice();
  // 1) numarayı sil (numara tablonun ilk hücresindeyse oradan)
  const p0 = ps[0];
  if (p0 && p0.table) {
    const cells = p0.table.cells.map((c) => ({ ...c, paras: c.paras.slice() }));
    const ci = cells.findIndex((c) => c.paras.some((q) => paraText(q).trim().length));
    if (ci >= 0) {
      const pi = cells[ci].paras.findIndex((q) => paraText(q).trim().length);
      cells[ci].paras[pi] = flowStripNum(cells[ci].paras[pi]);
      ps[0] = { ...p0, table: { ...p0.table, cells } };
    }
  } else if (p0 && p0.segs) {
    ps[0] = flowStripNum(p0);
  }
  // 2) baştaki boş paragrafları at; ilk dolu paragrafın başındaki boşluk/sekmeyi sil
  while (ps.length && !ps[0].table && paraText(ps[0]).trim().length === 0 && !(ps[0].segs || []).some((g) => g.img || g.frac)) ps.shift();
  if (ps[0] && ps[0].segs) {
    const segs = ps[0].segs.map((g) => ({ ...g }));
    const f = segs.find((g) => !g.br && !g.img && !g.frac && g.text && g.text.length);
    if (f) f.text = f.text.replace(/^[ \t ]+/, '');
    ps[0] = { ...ps[0], segs };
  }
  while (ps.length && !ps[ps.length - 1].table && paraText(ps[ps.length - 1]).trim().length === 0 && !(ps[ps.length - 1].segs || []).some((g) => g.img || g.frac)) ps.pop();
  return ps;
};
function splitFlow(paras) {
  const out = []; let cur = null; let exp = 1; let t = 0;
  paras.forEach((p) => {
    const n = flowNumOf(p);
    const isNew = n !== null && (n === exp || (n === 1 && exp > 5 && cur && cur.no >= 5));
    if (isNew) {
      if (n === 1) t += 1;
      exp = n + 1;
      cur = { t, no: n, paras: [] };
      out.push(cur);
    }
    if (cur) cur.paras.push(p);
  });
  return out.map((x) => ({ t: x.t, no: x.no, paras: flowStrip(x.paras) }));
}
const icmlParasToJson = (paras, imgMap) => paras.map((p) => (p.table ? icmlTableToJson(p.table, imgMap) : icmlParaToJson(p, imgMap)));
function icmlTableToJson(tb, imgMap) {
  const rows = [];
  for (let y = 0; y < tb.rowH.length; y++) {
    const cs = tb.cells.filter((c) => c.y === y).sort((a, b) => a.x - b.x);
    if (!cs.length) continue;
    rows.push({
      type: 'tableRow', attrs: { rowH: tb.rowH[y] != null ? round1(tb.rowH[y] * PT_MM) : null },
      content: cs.map((c) => {
        const widths = [];
        for (let i = c.x; i < c.x + c.cs; i++) widths.push(Math.max(8, Math.round((tb.colW[i] || 30) * PT_MM * MM_PX)));
        const body = c.paras.filter((q) => !q.table).map((q) => icmlParaToJson(q, imgMap));
        return {
          type: 'tableCell',
          attrs: { colspan: c.cs, rowspan: c.rs, colwidth: widths, bT: c.edges.t || null, bB: c.edges.b || null, bL: c.edges.l || null, bR: c.edges.r || null, pad: c.pad },
          content: body.length ? body : [{ type: 'paragraph' }],
        };
      }),
    });
  }
  return { type: 'table', attrs: { borderW: 0, fit: false }, content: rows };
}
function icmlParaToJson(p, imgMap) {
  const attrs = { indentLeft: p.indentLeft, indentRight: p.indentRight, firstLine: p.firstLine, spaceBefore: p.spaceBefore, spaceAfter: p.spaceAfter, leading: p.leading, tabs: p.tabs || null };
  if (p.textAlign) attrs.textAlign = p.textAlign;
  const content = [];
  p.segs.forEach((g) => {
    if (g.br) { content.push({ type: 'hardBreak' }); return; }
    if (g.frac) {
      const toRuns = (segs) => { const out = []; segs.forEach((x) => { const sm = x.marks && x.marks.sup ? 1 : (x.marks && x.marks.sub ? -1 : 0); const last = out[out.length - 1]; if (last && last.s === sm) last.t += x.text; else out.push({ t: x.text, s: sm }); }); if (out.length) { out[0].t = out[0].t.replace(/^\s+/, ''); out[out.length - 1].t = out[out.length - 1].t.replace(/\s+$/, ''); } return out.filter((r) => r.t); };
      content.push({ type: 'fraction', attrs: { num: toRuns(g.frac.num), den: toRuns(g.frac.den) } });
      return;
    }
    if (g.img) { const src = imgMap && imgMap.get(g.img.key); if (src) content.push({ type: 'image', attrs: { src, srcName: g.img.name, srcMod: (imgMap.mods && imgMap.mods.get(g.img.key)) || null, widthMm: g.img.wMm } }); return; }
    const m = g.marks; const marks = [];
    if (m.bold) marks.push({ type: 'bold' });
    if (m.italic) marks.push({ type: 'italic' });
    if (m.underline) marks.push({ type: 'underline', attrs: { ulWeight: m.ulW != null ? m.ulW : null, ulOffset: m.ulO != null ? m.ulO : null } });
    if (m.sup) marks.push({ type: 'superscript' });
    if (m.sub) marks.push({ type: 'subscript' });
    const ts = {};
    if (m.size) ts.fontSize = `${(m.size * PX_PER_PT).toFixed(2)}px`;
    if (m.fam && FONTS.includes(m.fam)) ts.fontFamily = m.fam;
    if (Object.keys(ts).length) marks.push({ type: 'textStyle', attrs: ts });
    content.push(marks.length ? { type: 'text', text: g.text, marks } : { type: 'text', text: g.text });
  });
  return content.length ? { type: 'paragraph', attrs, content } : { type: 'paragraph', attrs };
}

// Toplu aktarma öğesi: düzeltilmişse (qJson/sJson) onu, değilse ICML'den üretileni kullan
const itemQDoc = (it, imgMap) => it.qJson || { type: 'doc', content: icmlParasToJson(it.q, imgMap) };
const itemHasSol = (it) => (it.sJson !== undefined ? !!it.sHas : !!(it.s && it.s.some((p) => p.table || (p.segs || []).length)));
const itemSDoc = (it, imgMap) => (it.sJson !== undefined ? it.sJson : (itemHasSol(it) ? { type: 'doc', content: icmlParasToJson(it.s, imgMap) } : ''));

// ---- InDesign tarzı simgeler ve Sekmeler paneli ----
const SvgI = ({ children, w = 16 }) => (
  <svg width={w} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>{children}</svg>
);
// Hizalama: left/center/right = düz; j = iki yana (son satır solda); jc / jr = son satır ortada / sağda; ja = tüm satırlar yaslı
function AlignIcon({ kind }) {
  const ys = [3, 6.5, 10, 13];
  const full = [2, 14];
  return (
    <SvgI>
      {ys.map((y, i) => {
        const last = i === 3;
        let a, b;
        if (kind === 'left') { const w = [12, 8, 12, 8][i]; a = 2; b = 2 + w; }
        else if (kind === 'center') { const w = [12, 8, 12, 8][i]; a = 8 - w / 2; b = 8 + w / 2; }
        else if (kind === 'right') { const w = [12, 8, 12, 8][i]; a = 14 - w; b = 14; }
        else if (!last || kind === 'ja') { a = full[0]; b = full[1]; }
        else if (kind === 'j') { a = 2; b = 8; }
        else if (kind === 'jc') { a = 5; b = 11; }
        else { a = 8; b = 14; }
        return <line key={i} x1={a} y1={y} x2={b} y2={y} />;
      })}
    </SvgI>
  );
}
const ICONS = {
  size: <SvgI><path d="M1.5 4h7M5 4v9M8 9h6.5M11.2 9v4.5" /></SvgI>,
  leading: <SvgI><path d="M3 7l2-5 2 5M3.8 5.3h2.4M3 14l2-5 2 5M3.8 12.3h2.4M12 2v12M10.3 3.8L12 2l1.7 1.8M10.3 12.2L12 14l1.7-1.8" /></SvgI>,
  tracking: <SvgI><path d="M1.5 9l2.3-6 2.3 6M2.4 7.2h2.8M7.5 3l2.2 6 2.2-6M1.5 13h13M3.3 11.4L1.5 13l1.8 1.6M12.7 11.4L14.5 13l-1.8 1.6" /></SvgI>,
  indL: <SvgI><path d="M7 3h7M7 6.5h7M7 10h7M7 13h7M1.5 8l3.5 0M3.5 6l2 2-2 2" /></SvgI>,
  indR: <SvgI><path d="M2 3h7M2 6.5h7M2 10h7M2 13h7M14.5 8l-3.5 0M12.5 6l-2 2 2 2" /></SvgI>,
  first: <SvgI><path d="M8 3h6M2 6.5h12M2 10h12M2 13h8M2.5 3h3M4 1.5l1.7 1.5L4 4.5" /></SvgI>,
  before: <SvgI><path d="M2 2h12M2 10h12M2 13.5h12M8 4v5M6 7l2 2 2-2" /></SvgI>,
  after: <SvgI><path d="M2 2.5h12M2 6h12M2 14h12M8 7.5v5M6 10.5l2 2 2-2" /></SvgI>,
  ulW: <SvgI><path d="M4 2v5a4 4 0 008 0V2" /><path d="M2.5 13.5h11" strokeWidth="2.2" /></SvgI>,
  ulO: <SvgI><path d="M4 2v4a4 4 0 008 0V2" /><path d="M2.5 14h11M8 11v2M6.5 12l1.5 1.5L9.5 12" /></SvgI>,
  tab: <SvgI><path d="M2 12h12M3 3v9M3 7h8M9 5l2 2-2 2" /></SvgI>,
};
const Mk = ({ t }) => (
  <svg width="12" height="14" viewBox="0 0 12 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" style={{ display: 'block' }}>
    {t === 'l' && <path d="M3 1v10h7" />}
    {t === 'r' && <path d="M9 1v10H2" />}
    {t === 'c' && <path d="M6 1v10M1.5 11h9" />}
  </svg>
);
function IconField({ icon, title, value, onCommit, onEnterDone, width = 46, step = 1 }) {
  const [t, setT] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setT(value == null ? '' : String(value)); }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const raw = t.trim().replace(',', '.');
    if (raw === '') { onCommit(null); return; }
    const n = parseFloat(raw);
    if (Number.isFinite(n)) onCommit(n); else setT(value == null ? '' : String(value));
  };
  const stepBy = (dir) => {
    const cur = parseFloat(String(t).replace(',', '.'));
    const base = Number.isFinite(cur) ? cur : (value == null ? 0 : Number(value) || 0);
    const nv = Math.round((base + dir * step) * 100) / 100;
    setT(String(nv)); onCommit(nv);
  };
  return (
    <label title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', color: '#475569', height: '26px' }}>
      <span style={{ display: 'inline-flex' }}>{icon}</span>
      <span style={{ display: 'inline-flex' }}>
        <input type="text" inputMode="decimal" value={t} onFocus={() => setEditing(true)} onChange={(e) => setT(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); if (onEnterDone) setTimeout(onEnterDone, 0); } else if (e.key === 'ArrowUp') { e.preventDefault(); stepBy(1); } else if (e.key === 'ArrowDown') { e.preventDefault(); stepBy(-1); } }}
          style={{ width: `${width}px`, height: '26px', borderRadius: '4px 0 0 4px', border: '1px solid #cbd5e1', padding: '0 4px', boxSizing: 'border-box', fontSize: '0.78rem' }} />
        <Stepper onStep={stepBy} />
      </span>
    </label>
  );
}
const iconBtn = (active) => ({
  width: '28px', height: '26px', padding: 0, borderRadius: '4px', border: active ? '1px solid #2563eb' : '1px solid transparent',
  backgroundColor: active ? '#dbeafe' : 'transparent', color: active ? '#1d4ed8' : '#334155', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
});
const tabNorm = (m) => {
  if (typeof m === 'string') { const n = parseFloat(m.slice(1)); return { x: n, t: m[0] === 'c' ? 'c' : m[0] === 'r' ? 'r' : 'l' }; }
  return m < 0 ? { x: -m, t: 'r' } : { x: m, t: 'l' };
};
const tabEnc = (o) => (o.t === 'r' ? -o.x : o.t === 'c' ? `c${o.x}` : o.x);

// InDesign "Sekmeler" paneli: cetvel üzerinde tıkla = durak ekle, sürükle = taşı, cetvelden uzağa çek = sil.
function TabsPanel({ value, onCommit, widthMm, onClose }) {
  const list = (Array.isArray(value) ? value : []).map(tabNorm).filter((o) => Number.isFinite(o.x)).sort((a, b) => a.x - b.x);
  const [sel, setSel] = useState(null);
  const [defT, setDefT] = useState('l');
  const [drag, setDrag] = useState(null); // {i, x, del}
  const [xt, setXt] = useState('');
  const [xEdit, setXEdit] = useState(false);
  const rulerRef = useRef(null);
  const live = useRef({});
  const W = 600, PADL = 12;
  const scale = W / Math.max(10, widthMm);
  const r1 = (n) => Math.round(n * 10) / 10;
  useEffect(() => { if (!xEdit) setXt(sel != null && list[sel] ? String(list[sel].x) : ''); }, [sel, value, xEdit]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (arr, selX) => {
    const m = new Map();
    arr.forEach((o) => { const k = r1(o.x); if (k > 0 && k < widthMm + 20) m.set(k, { x: k, t: o.t }); });
    const out = [...m.values()].sort((a, b) => a.x - b.x);
    onCommit(out.length ? out.map(tabEnc) : null);
    setSel(selX == null ? null : (out.findIndex((o) => o.x === r1(selX)) >= 0 ? out.findIndex((o) => o.x === r1(selX)) : null));
  };
  const xFromEvent = (e) => {
    const rc = rulerRef.current.getBoundingClientRect();
    return Math.min(widthMm, Math.max(0.5, Math.round(((e.clientX - rc.left - PADL) / scale) * 2) / 2));
  };
  const startDrag = (i) => (e) => {
    e.stopPropagation(); e.preventDefault();
    setSel(i);
    const rc = rulerRef.current.getBoundingClientRect();
    const mid = rc.top + rc.height / 2;
    live.current = { i, x: list[i].x, del: false };
    const mv = (ev) => {
      const x = xFromEvent(ev);
      live.current = { i, x, del: Math.abs(ev.clientY - mid) > 45 };
      setDrag({ ...live.current });
    };
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      const { x, del } = live.current;
      setDrag(null);
      const arr = list.map((o, k) => (k === i ? { ...o, x } : o)).filter((o, k) => !(del && k === i));
      save(arr, del ? null : x);
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };
  const addAt = (e) => {
    const x = xFromEvent(e);
    save([...list, { x, t: defT }], x);
  };
  const setType = (t) => {
    setDefT(t);
    if (sel != null && list[sel]) save(list.map((o, k) => (k === sel ? { ...o, t } : o)), list[sel].x);
  };
  const applyX = () => {
    setXEdit(false);
    const n = parseFloat(String(xt).replace(',', '.'));
    if (!Number.isFinite(n) || n <= 0) { setXt(sel != null && list[sel] ? String(list[sel].x) : ''); return; }
    if (sel != null && list[sel]) save(list.map((o, k) => (k === sel ? { ...o, x: n } : o)), n);
    else save([...list, { x: n, t: defT }], n);
  };
  const shown = list.map((o, k) => (drag && drag.i === k ? { ...o, x: drag.x, del: drag.del } : o));
  const ticks = [];
  for (let mm = 0; mm <= widthMm; mm++) {
    const len = mm % 10 === 0 ? 9 : mm % 5 === 0 ? 6 : 3;
    ticks.push(<line key={mm} x1={PADL + mm * scale} y1={22} x2={PADL + mm * scale} y2={22 - len} stroke="#64748b" strokeWidth="1" />);
    if (mm % 10 === 0) ticks.push(<text key={`t${mm}`} x={PADL + mm * scale + 2} y={10} fontSize="9" fill="#475569">{mm}</text>);
  }
  const curT = sel != null && list[sel] ? list[sel].t : defT;
  const tb = (t, title) => (
    <button key={t} title={title} onMouseDown={(e) => e.preventDefault()} onClick={() => setType(t)} style={{ ...iconBtn(curT === t), width: '30px', height: '28px', border: curT === t ? '1px solid #2563eb' : '1px solid #cbd5e1', backgroundColor: curT === t ? '#dbeafe' : '#fff' }}><Mk t={t} /></button>
  );
  return (
    <div onMouseDown={(e) => { if (e.target.tagName !== 'INPUT') e.preventDefault(); }}
      style={{ position: 'relative', marginTop: '6px', backgroundColor: '#f8fafc', border: '1px solid #94a3b8', borderRadius: '8px', padding: '8px 10px 10px', width: `${W + PADL * 2 + 20}px`, maxWidth: '96vw' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
        <b style={{ fontSize: '0.8rem', color: '#334155', marginRight: '6px' }}>Sekmeler</b>
        {tb('l', 'Sola hizalı sekme')}{tb('c', 'Ortaya hizalı sekme')}{tb('r', 'Sağa hizalı sekme')}
        <label style={{ fontSize: '0.75rem', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px', marginLeft: '8px' }} title="Seçili durağın konumu (mm). Durak seçili değilse yazıp Enter'a basınca yeni durak eklenir">
          X:
          <input type="text" inputMode="decimal" value={xt} onFocus={() => setXEdit(true)} onChange={(e) => setXt(e.target.value)} onBlur={applyX}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
            style={{ width: '64px', height: '26px', borderRadius: '4px', border: '1px solid #cbd5e1', padding: '0 5px', boxSizing: 'border-box', fontSize: '0.8rem' }} />
          mm
        </label>
        <button title="Seçili durağı sil" onClick={() => { if (sel != null && list[sel]) save(list.filter((_, k) => k !== sel), null); }} disabled={sel == null} style={{ ...tbBtn(false), height: '26px', fontSize: '0.75rem', opacity: sel == null ? 0.5 : 1 }}>Sil</button>
        <button title="Bu paragrafın tüm özel sekme duraklarını sil (varsayılan 7 mm ızgaraya döner)" onClick={() => { onCommit(null); setSel(null); }} style={{ ...tbBtn(false), height: '26px', fontSize: '0.75rem' }}>Tümünü sil</button>
        <span style={{ flex: 1 }} />
        <button title="Kapat" onClick={onClose} style={{ ...tbBtn(false), height: '26px', minWidth: '26px' }}>✕</button>
      </div>
      <div ref={rulerRef} onPointerDown={addAt} title="Tıklayın: durak ekler"
        style={{ position: 'relative', height: '34px', width: `${W + PADL * 2}px`, maxWidth: '100%', backgroundColor: '#fff', border: '1px solid #94a3b8', borderRadius: '3px', cursor: 'crosshair', touchAction: 'none', userSelect: 'none' }}>
        <svg width={W + PADL * 2} height="34" style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none' }}>
          <rect x={PADL} y="0" width={W} height="24" fill="#fff" />
          <line x1={PADL} y1={22.5} x2={PADL + W} y2={22.5} stroke="#64748b" />
          {ticks}
        </svg>
        {shown.map((o, k) => (
          <div key={k} onPointerDown={startDrag(k)} title={`${o.x} mm — sürükleyin; ruler dışına çekince silinir`}
            style={{ position: 'absolute', left: `${PADL + o.x * scale - 6}px`, top: '18px', color: o.del ? '#dc2626' : (sel === k ? '#2563eb' : '#0f172a'), cursor: 'ew-resize', opacity: o.del ? 0.4 : 1 }}>
            <Mk t={o.t} />
          </div>
        ))}
      </div>
      <div style={{ fontSize: '0.7rem', color: '#64748b', marginTop: '5px' }}>
        Cetvele tıklayın: seçili türde durak ekler · Sürükleyin: taşır · Cetvelden yukarı/aşağı çekip bırakın: siler. Cetvelin sonu yazı alanının sağ kenarıdır ({Math.round(widthMm * 10) / 10} mm).
      </div>
    </div>
  );
}

// Yukarı/aşağı oklu küçük ayar: her tıklama 1 (ya da step) artırır/azaltır; yazı alanı odağı ve seçimi bozulmaz.
function Stepper({ onStep }) {
  const b = { display: 'block', width: '14px', height: '13px', padding: 0, border: '1px solid #cbd5e1', backgroundColor: '#f8fafc', color: '#475569', cursor: 'pointer', fontSize: '7px', lineHeight: '11px', textAlign: 'center' };
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', marginLeft: '-1px' }}>
      <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => onStep(1)} style={{ ...b, borderRadius: '0 4px 0 0' }}>▲</button>
      <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => onStep(-1)} style={{ ...b, borderRadius: '0 0 4px 0', borderTop: 'none' }}>▼</button>
    </span>
  );
}
function NumField({ label, title, value, onCommit, onEnterDone, width = 50, unit, step = 1 }) {
  const [t, setT] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (!editing) setT(value == null ? '' : String(value)); }, [value, editing]);
  const commit = () => {
    setEditing(false);
    const raw = t.trim().replace(',', '.');
    if (raw === '') { onCommit(null); return; }
    const n = parseFloat(raw);
    if (Number.isFinite(n)) onCommit(n); else setT(value == null ? '' : String(value));
  };
  const stepBy = (dir) => {
    const cur = parseFloat(String(t).replace(',', '.'));
    const base = Number.isFinite(cur) ? cur : (value == null ? 0 : Number(value) || 0);
    const nv = Math.round((base + dir * step) * 100) / 100;
    setT(String(nv)); onCommit(nv);
  };
  return (
    <label title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '0.72rem', color: '#475569' }}>
      {label}
      <span style={{ display: 'inline-flex' }}>
        <input type="text" inputMode="decimal" value={t} onFocus={() => setEditing(true)} onChange={(e) => setT(e.target.value)} onBlur={commit}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); if (onEnterDone) setTimeout(onEnterDone, 0); } else if (e.key === 'ArrowUp') { e.preventDefault(); stepBy(1); } else if (e.key === 'ArrowDown') { e.preventDefault(); stepBy(-1); } }}
          style={{ width: `${width}px`, height: '28px', borderRadius: '5px 0 0 5px', border: '1px solid #cbd5e1', padding: '0 5px', boxSizing: 'border-box', fontSize: '0.8rem' }} />
        <Stepper onStep={stepBy} />
      </span>
      {unit && <span style={{ color: '#94a3b8' }}>{unit}</span>}
    </label>
  );
}
const gcol = { display: 'grid', gridTemplateRows: '26px 26px', gap: '2px' };
const sepV = <span style={{ width: '1px', alignSelf: 'stretch', backgroundColor: '#cbd5e1' }} />;
const rowStyle = { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', padding: '3px 0' };
const rowTag = { width: '22px', height: '22px', borderRadius: '4px', backgroundColor: '#334155', color: '#fff', fontSize: '0.75rem', fontWeight: 'bold', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' };

export default function PoolQuestionEditor({ lessonCategories, topics, learningOutcomes, existingGroups, editRow, onClose, onSaved, onCreateLesson, onCreateTopic, onCreateOutcome, rerenderJob, onJobDone }) {
  const src = (editRow && editRow.source_json) || {};
  const isEdit = !!editRow;
  const isV2 = src.v === 2;
  const isLegacy = isEdit && !isV2 && (src.stem !== undefined || src.intro !== undefined);

  const [stage, setStage] = useState(isEdit ? 'edit' : 'size');
  const [pageW, setPageW] = useState(src.w || 16); // cm
  const [pageH, setPageH] = useState(src.h || 9);
  const [wInput, setWInput] = useState(String(src.w || 16));
  const [hInput, setHInput] = useState(String(src.h || 9));
  const [hyph, setHyph] = useState(src.hyph !== false); // tireleme (kelime bölme)
  const [showTable, setShowTable] = useState(false);
  const [showSym, setShowSym] = useState(false);
  const [bWeight, setBWeight] = useState(0.75); // hücre çizgisi kalınlığı (pt)
  const [bWhole, setBWhole] = useState(false); // çizgiler: seçili hücreler / tüm tablo
  const [showTabs, setShowTabs] = useState(false);
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
  const [zoom, setZoomState] = useState(() => Math.min(250, Math.max(50, Number(lsGet('pqZoom', 125)) || 125))); // sayfa görünümü yakınlaştırma (%)
  const [sideBySide, setSideBySideState] = useState(() => lsGet('pqSide', '0') === '1');
  const setZoom = (z) => { const v = Math.min(250, Math.max(50, Math.round(z))); setZoomState(v); try { localStorage.setItem('pqZoom', String(v)); } catch (e) { /* önemsiz */ } };
  const setSideBySide = (b) => { setSideBySideState(b); try { localStorage.setItem('pqSide', b ? '1' : '0'); } catch (e) { /* önemsiz */ } };
  const [bulk, setBulk] = useState(null); // toplu aktarma penceresi: {items, notes, from, to, running, done, log}
  const bulkStop = useRef(false);
  const bulkImgFiles = useRef(new Map()); // resim anahtarı (uzantısız ad) -> File
  const bulkTrim = useRef(true); // resimlerin boş beyaz kenarları kırpılsın mı
  const bulkImgCache = useRef(new Map()); // resim anahtarı -> PNG data URL (PDF'ler tekrar tekrar çözülmesin)
  const bulkLogMap = useRef(new Map());
  const bulkImgMods = useRef(new Map()); // resim anahtarı -> dosyanın lastModified
  const folderIdx = useRef(new Map()); // klasördeki resimler: anahtar -> FileSystemFileHandle
  const folderHandle = useRef(null);
  const [folder, setFolder] = useState({ state: FOLDER_SUPPORTED ? 'none' : 'unsupported', name: '', count: 0, busy: false });
  const [linkStat, setLinkStat] = useState({}); // anahtar -> 'ok' | 'changed' | 'missing' | 'unknown'
  const checkRef = useRef(null);
  const editKey = isEdit ? editRow.id : 'new';
  const bulkEditing = bulk ? bulk.editing : null;
  useEffect(() => {
    if (folder.state !== 'ready') return undefined;
    const t = setTimeout(() => { if (checkRef.current) checkRef.current(true); }, 900);
    return () => clearTimeout(t);
  }, [folder.state, editKey, bulkEditing]);
  const scanFolder = async (h) => {
    setFolder((f) => ({ ...f, busy: true }));
    try {
      const m = await scanDir(h, new Map());
      folderIdx.current = m; folderHandle.current = h;
      setFolder({ state: 'ready', name: h.name, count: m.size, busy: false });
      return true;
    } catch (e) { setFolder({ state: 'need-perm', name: h.name, count: 0, busy: false }); return false; }
  };
  const connectFolder = async () => {
    try {
      const h = await window.showDirectoryPicker({ mode: 'read' });
      await idbSet('dir', h);
      await scanFolder(h);
    } catch (e) { /* iptal */ }
  };
  const grantFolder = async () => {
    const h = folderHandle.current; if (!h) return connectFolder();
    try { if ((await h.requestPermission({ mode: 'read' })) === 'granted') await scanFolder(h); } catch (e) { /* iptal */ }
  };
  useEffect(() => {
    if (!FOLDER_SUPPORTED) return undefined;
    let dead = false;
    (async () => {
      const h = await idbGet('dir');
      if (!h || dead) return;
      folderHandle.current = h;
      let perm = 'prompt';
      try { perm = await h.queryPermission({ mode: 'read' }); } catch (e) { /* yoksay */ }
      if (dead) return;
      if (perm === 'granted') scanFolder(h); else setFolder({ state: 'need-perm', name: h.name, count: 0, busy: false });
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const cssRef = useRef(null);
  const [tRows, setTRows] = useState('3');
  const [tCols, setTCols] = useState('3');
  const [batchName, setBatchName] = useState(isEdit ? (editRow.upload_batch_id || '') : '');
  // Aynı adlı dersler (KPSS/MEB-AGS 'Tarih' gibi) tek ders olarak listelenir; kayıtlı soru ilk kopyaya çevrilir.
  const lessonsUniq = lessonCategories.filter((lc, i, a) => a.findIndex((x) => x.name === lc.name) === i);
  const canon = (() => {
    if (!isEdit || editRow.lesson_category_id == null) return { d: '', k: '', z: '' };
    const l = lessonCategories.find((x) => String(x.id) === String(editRow.lesson_category_id));
    const cl = l ? lessonCategories.find((x) => x.name === l.name) : null;
    const dId = cl ? cl.id : editRow.lesson_category_id;
    const t = topics.find((x) => String(x.id) === String(editRow.topic_id));
    const ct = t ? (topics.find((x) => x.lesson_category_id === dId && x.name === t.name) || t) : null;
    const o = learningOutcomes.find((x) => String(x.id) === String(editRow.outcome_id));
    const co = o ? (learningOutcomes.find((x) => ct && x.topic_id === ct.id && x.name === o.name) || o) : null;
    return { d: String(dId), k: ct ? String(ct.id) : (editRow.topic_id != null ? String(editRow.topic_id) : ''), z: co ? String(co.id) : (editRow.outcome_id != null ? String(editRow.outcome_id) : '') };
  })();
  const [dersId, setDersId] = useState(canon.d);
  const [konuId, setKonuId] = useState(canon.k);
  const [kazanimId, setKazanimId] = useState(canon.z);
  const [setCode, setSetCode] = useState(isEdit && editRow.set_key ? editRow.set_key.split('::').slice(1).join('::') : '');
  const [answer, setAnswer] = useState(isEdit ? (editRow.correct_answer || '') : '');
  // Ek etiketler: aynı soru başka ders/konu/kazanımda da (ör. KPSS Tarih + MEB-AGS Tarih + TYT) kullanılabilsin.
  const [extras, setExtras] = useState(() => {
    if (!isEdit || !Array.isArray(editRow.extra_outcome_ids)) return [];
    return editRow.extra_outcome_ids.map((oid) => {
      const lo = learningOutcomes.find((x) => String(x.id) === String(oid));
      if (!lo) return null;
      const tp = topics.find((t) => String(t.id) === String(lo.topic_id));
      return { dersId: String(tp ? tp.lesson_category_id : (lo.lesson_category_id || '')), konuId: String(lo.topic_id), kazanimId: String(lo.id) };
    }).filter(Boolean);
  });
  const updExtra = (i, patch) => setExtras((arr) => arr.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState(0);
  const [active, setActive] = useState('q'); // araç çubuğu hangi sayfaya uygulanıyor
  const [qOverflow, setQOverflow] = useState(false);
  const [sOverflow, setSOverflow] = useState(false);
  const [solHasText, setSolHasText] = useState(false);
  const qPageRef = useRef(null);
  const sPageRef = useRef(null);
  const fileRef = useRef(null);

  const contentPxW = pageW * PX_PER_CM;
  const availMm = (contentPxW - 2 * PAD_X) / MM_PX; // yazı alanı genişliği (mm)
  const contentPxH = pageH * PX_PER_CM;

  const initialQ = isV2 ? src.q : (isLegacy ? legacyQuestionHtml(src) : '');
  const initialS = isV2 ? src.s : (isLegacy ? legacySolutionHtml(src) : '');

  const qEditor = useEditor({
    extensions: baseExtensions(),
    content: initialQ || '',
    shouldRerenderOnTransaction: true,
    immediatelyRender: false,
    onFocus: () => setActive('q'),
  });
  const sEditor = useEditor({
    extensions: baseExtensions(),
    content: initialS || '',
    shouldRerenderOnTransaction: true,
    immediatelyRender: false,
    onFocus: () => setActive('s'),
  });
  const ed = active === 'q' ? qEditor : sEditor;

  // Metin sayfaya sığıyor mu?
  useEffect(() => {
    const measure = () => {
      const avail = contentPxH - PAD_Y * 2;
      const q = qPageRef.current && qPageRef.current.querySelector('.ProseMirror');
      const s = sPageRef.current && sPageRef.current.querySelector('.ProseMirror');
      if (q) setQOverflow(q.offsetHeight > avail + 1);
      if (s) setSOverflow(s.offsetHeight > avail + 1);
      if (sEditor) setSolHasText(sEditor.getText().trim().length > 0 || sEditor.getHTML().includes('<img'));
    };
    measure();
    const t = setTimeout(measure, 150);
    return () => clearTimeout(t);
  });

  // ---- Toplu aktarma (soru dosyası + çözüm dosyası, her sayfa bir soru) ----
  const mainPages = (res) => (res.storyPages.slice().sort((a, b) => b.len - a.len)[0] || { pages: [] }).pages;
  const imgKeyOf = (name) => String(name || '').replace(/\.[^.\\/]+$/, '').normalize('NFC').toLowerCase().trim();
  const collectImgs = (paras) => {
    const out = new Map();
    const walk = (ps) => (ps || []).forEach((p) => { if (p.table) p.table.cells.forEach((c) => walk(c.paras)); else (p.segs || []).forEach((g) => { if (g.img && !out.has(g.img.key)) out.set(g.img.key, g.img); }); });
    walk(paras);
    return Array.from(out.values());
  };
  // Bir öğenin resimlerini dosyalardan yükler (eksik/okunamayan olursa hata fırlatır)
  const buildImgMap = async (it) => {
    const imgMap = new Map();
    imgMap.mods = new Map();
    for (const im of (it.imgs || [])) {
      if (imgMap.has(im.key)) continue;
      if (bulkImgCache.current.has(im.key)) { imgMap.set(im.key, bulkImgCache.current.get(im.key)); imgMap.mods.set(im.key, bulkImgMods.current.get(im.key) || null); continue; }
      let f = bulkImgFiles.current.get(im.key) || folderIdx.current.get(im.key);
      if (!f) throw new Error(`resim dosyası bulunamadı (ne seçildi ne de bağlı klasörde var): ${im.name}`);
      let url;
      try {
        if (typeof f.getFile === 'function') f = await f.getFile();
        url = await fileToPngDataUrl(f, { trim: bulkTrim.current, maxW: 2600 });
      } catch (e) { throw new Error(`resim okunamadı (${im.name}): ${e.message}`); }
      bulkImgCache.current.set(im.key, url); bulkImgMods.current.set(im.key, f.lastModified || null);
      imgMap.set(im.key, url); imgMap.mods.set(im.key, f.lastModified || null);
    }
    return imgMap;
  };
  const waitImgs = () => Promise.all(Array.from(document.querySelectorAll('.ProseMirror img')).filter((im) => !im.complete).map((im) => new Promise((r) => { im.onload = r; im.onerror = r; })));
  const handleBulkFiles = async (qFile, sFile, imgFiles) => {
    try {
      const notes = [];
      // Resim dosyaları (InDesign Links klasöründekilerin PDF/PNG/JPG hâli): ada göre eşleşir, uzantı fark etmez.
      const fmap = new Map();
      (imgFiles || []).forEach((f) => { const k = imgKeyOf(f.name); if (!fmap.has(k) || /\.pdf$/i.test(f.name)) fmap.set(k, f); });
      bulkImgFiles.current = fmap; bulkImgCache.current = new Map(); bulkImgMods.current = new Map();
      const tcb = document.getElementById('bulkTrim'); bulkTrim.current = tcb ? tcb.checked : true; try { localStorage.setItem('pqTrimImg', bulkTrim.current ? '1' : '0'); } catch (e) { /* önemsiz */ }
      // Birden çok ICML seçilebilir (her dosya = bir test). Dosyalar ada göre (sayısal sırayla) birleştirilir.
      const asList = (x) => (Array.isArray(x) ? x : (x ? [x] : [])).slice().sort((u, v) => String(u.name).localeCompare(String(v.name), 'tr', { numeric: true }));
      const loadSide = async (files, forcePage) => {
        const list = asList(files);
        const out = { pages: [], meta: [], flow: false, unlinked: 0, extra: 0, perFile: [] };
        for (let fi = 0; fi < list.length; fi++) {
          const res = parseIcml(await list[fi].text());
          const pages = mainPages(res);
          const fl = splitFlow(pages.flat());
          // Akış modu: numaralı soru sayısı sayfa sayısından fazlaysa (sayfa başına bir soru değilse). Soru tarafı sayfa modundaysa çözüm tarafı da sayfa modunda okunur.
          const isFlow = !forcePage && fl.length >= 3 && fl.length > pages.length;
          out.unlinked += res.unlinkedImages || 0;
          if (isFlow) {
            out.flow = true;
            fl.forEach((x) => { out.pages.push(x.paras); out.meta.push({ t: list.length > 1 ? fi + 1 : x.t, no: x.no }); });
            out.perFile.push(fl.length);
          } else {
            out.extra += res.storyPages.filter((x) => x.len > 0).length - 1;
            pages.forEach((pg) => { out.pages.push(pg); out.meta.push(null); });
            out.perFile.push(pages.length);
          }
        }
        out.nFiles = list.length;
        return out;
      };
      const qSide = await loadSide(qFile);
      const sSide = await loadSide(sFile, !qSide.flow);
      const sFileGiven = asList(sFile).length > 0;
      let qPages = qSide.pages;
      let sPages = sSide.pages;
      let flowMeta = qSide.flow ? qSide.meta : null;
      if (qSide.extra > 0) notes.push(`${qSide.extra} küçük metin kutusu (şekil etiketleri: I, II, III gibi) atlandı; şekilli sorulara resmi siz eklersiniz.`);
      if (qSide.flow) {
        const nT = Math.max(...qSide.meta.map((x) => x.t));
        notes.push(`Akış modu: metinde numaralı ${qPages.length} soru (${nT} test) bulundu; soru numaraları metinden silindi.`);
        if (sFileGiven) {
          const bad = qSide.meta.filter((x, i) => !sSide.meta[i] || sSide.meta[i].t !== x.t || sSide.meta[i].no !== x.no).length;
          if (sPages.length !== qPages.length) notes.push(`Soru ${qPages.length}, çözüm ${sPages.length}: sayılar eşit değil. Eşleştirme sıraya göredir, çözüm dosyalarını/numaralarını kontrol edin.`);
          else if (bad) notes.push(`${bad} soruda çözüm numarası, soru numarasıyla uyuşmuyor (test sırası ya da numara). Listede kontrol edin.`);
        }
      }
      const unlinked = qSide.unlinked + sSide.unlinked;
      if (unlinked) notes.push(`${unlinked} resim çerçevesinin dosya bağlantısı yok (gömülü resim); bunlar aktarılamaz, elle eklemeniz gerekir.`);
      const nTables = qPages.reduce((n, pg) => n + countTables(pg), 0) + sPages.reduce((n, pg) => n + countTables(pg), 0);
      if (nTables > 0) notes.push(`${nTables} tablo gerçek tablo olarak aktarıldı (sütun genişliği, satır yüksekliği ve hücre çizgileriyle). Sorulara göz atıp kontrol edin.`);
      if (sFileGiven && !qSide.flow && sPages.length !== qPages.length) notes.push(`Soru sayfası ${qPages.length}, çözüm sayfası ${sPages.length}: sayılar eşit değil. Eşleştirme sıraya göredir, kontrol edin.`);
      const items = qPages.map((qp, i) => {
        const sp = sPages[i];
        const ex = sp ? extractAnswer(sp) : { answer: null, paras: [], found: false };
        const first = (qp.map(paraText).join(' ')).replace(/\s+/g, ' ').trim();
        const imgs = collectImgs(qp).concat(collectImgs(ex.paras).filter((x) => !collectImgs(qp).some((y) => y.key === x.key)));
        const missing = imgs.filter((im) => !fmap.has(im.key) && !folderIdx.current.has(im.key)).map((im) => im.name);
        return { n: i + 1, q: qp, s: ex.paras, answer: ex.answer, answerLine: ex.found, label: (flowMeta ? `T${flowMeta[i].t}-${flowMeta[i].no}  ` : '') + first.slice(0, 100), testNo: flowMeta ? flowMeta[i].t : null, testSira: flowMeta ? flowMeta[i].no : null, imgs, missing, fig: !imgs.length && /harita|grafik|şekil|resim|görsel|piramit|tabloda|diyagram/i.test(first) };
      });
      const nMissing = items.filter((x) => x.missing.length).length;
      if (nMissing) notes.push(`${nMissing} soruda resim dosyası bulunamadı (resim klasörünü bağlayın ya da 3. alandan ilgili PDF'leri seçin); bu sorular kaydedilmez, listede işaretli.`);
      setBulk({ items, notes, from: 1, to: Math.min(items.length, 50), running: false, done: 0, log: [], finished: false, checking: false, checked: 0, editing: null, onlyBad: false, groups: '' });
      setTimeout(() => runPrecheck(items), 300); // sığmayan soru/çözümleri kaydetmeden önce bul
    } catch (err) { alert('Dosya okunamadı: ' + err.message); }
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Ön kontrol: her soru/çözümü editöre yükleyip ölçer (kaydetmez). Sığmayanları listede işaretler.
  const runPrecheck = async (items0) => {
    if (!qEditor || !sEditor) return;
    bulkStop.current = false;
    const avail = contentPxH - PAD_Y * 2;
    const items = items0.slice();
    setBulk((b) => (b ? { ...b, checking: true, checked: 0 } : b));
    for (let i = 0; i < items.length; i++) {
      if (bulkStop.current) break;
      const it = items[i];
      try {
        const imgMap = it.qJson ? null : await buildImgMap(it); // eksik resim varsa bu öğe ölçülmez (listede zaten "eksik" işaretli)
        qEditor.chain().setMeta('addToHistory', false).setContent(itemQDoc(it, imgMap)).run();
        sEditor.chain().setMeta('addToHistory', false).setContent(itemHasSol(it) ? itemSDoc(it, imgMap) : '').run();
        await sleep(200);
        await waitImgs();
        const qh = qPageRef.current.querySelector('.ProseMirror').offsetHeight;
        const sh = sPageRef.current.querySelector('.ProseMirror').offsetHeight;
        items[i] = { ...it, qOver: qh > avail + 1 ? Math.ceil(qh - avail) : 0, sOver: itemHasSol(it) && sh > avail + 1 ? Math.ceil(sh - avail) : 0 };
      } catch (e) { /* bu öğe ölçülemedi, kayıt sırasında yine denenir */ }
      if (i % 10 === 9 || i === items.length - 1) setBulk((b) => (b ? { ...b, items: items.slice(), checked: i + 1 } : b));
    }
    qEditor.commands.clearContent(true); sEditor.commands.clearContent(true); setAnswer('');
    setBulk((b) => (b ? { ...b, items: items.slice(), checking: false } : b));
  };
  // Sorunlu soruyu ana editöre açıp düzeltme
  const startEdit = async (it) => {
    if (!qEditor || !sEditor || bulk.checking || bulk.running) return;
    let imgMap = null;
    try { imgMap = it.qJson ? null : await buildImgMap(it); } catch (e) { alert(e.message); return; }
    qEditor.commands.setContent(itemQDoc(it, imgMap));
    sEditor.commands.setContent(itemHasSol(it) ? itemSDoc(it, imgMap) : '');
    setAnswer(it.answer || '');
    setBulk((b) => ({ ...b, editing: it.n }));
  };
  const finishEdit = async (save) => {
    const n = bulk.editing;
    if (save) {
      await sleep(150);
      await waitImgs();
      const avail = contentPxH - PAD_Y * 2;
      const qh = qPageRef.current.querySelector('.ProseMirror').offsetHeight;
      const sh = sPageRef.current.querySelector('.ProseMirror').offsetHeight;
      const sHas = sEditor.getText().trim().length > 0 || /<img|<table/.test(sEditor.getHTML());
      const qJson = qEditor.getJSON(), sJson = sHas ? sEditor.getJSON() : null;
      const ans = answer;
      setBulk((b) => ({ ...b, items: b.items.map((x) => (x.n === n ? { ...x, qJson, sJson: sJson === null ? '' : sJson, sHas, answer: ans || x.answer, fixed: true, qOver: qh > avail + 1 ? Math.ceil(qh - avail) : 0, sOver: sHas && sh > avail + 1 ? Math.ceil(sh - avail) : 0 } : x)) }));
    }
    qEditor.commands.clearContent(true); sEditor.commands.clearContent(true); setAnswer('');
    setBulk((b) => ({ ...b, editing: null }));
  };
  // "650-651, 652-653, 654-656" -> {650:'G650',651:'G650',652:'G652',...}; ilk numara grubun kodu olur
  const parseBulkGroups = (t) => {
    const map = {}; const bad = [];
    String(t || '').split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).forEach((part) => {
      // "650-651" = aralık (650..651); "24-25-26" ya da "24-27-30" = bu numaraların hepsi aynı grup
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
  // "1, 3, 59, 62-65" -> [1,3,59,62,63,64,65] (sıralı, tekrarsız). Boşsa null (aralık kullanılır)
  const parsePick = (t, max) => {
    const set = new Set(); const bad = [];
    const txt = String(t || '').trim();
    if (!txt) return { list: null, bad };
    txt.split(/[,;\s]+/).filter(Boolean).forEach((part) => {
      const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
      if (!m) { bad.push(part); return; }
      const a1 = parseInt(m[1], 10), b1 = m[2] ? parseInt(m[2], 10) : a1;
      if (b1 < a1 || a1 < 1 || b1 > max) { bad.push(part); return; }
      for (let k = a1; k <= b1; k++) set.add(k);
    });
    return { list: [...set].sort((x, y) => x - y), bad };
  };
  const runBulk = async () => {
    const batch = batchName.trim();
    if (!batch) { alert('Önce sağdaki "Grup Adı" alanını doldurun.'); return; }
    if (!dersId) { alert('Önce sağdan Ders seçin (Konu/Kazanım isteğe bağlı).'); return; }
    if (extrasIncomplete()) { alert('Ek etiketlerden birinde Kazanım seçilmemiş. Seçin ya da ✕ ile kaldırın.'); return; }
    if (!qEditor || !sEditor) return;
    const pk = parsePick(bulk.pick, bulk.items.length);
    if (pk.bad.length) { alert('Numara seçiminde hata: ' + pk.bad.join(', ') + '\nBiçim: 1, 3, 59, 62-65 (1 ile ' + bulk.items.length + ' arasında)'); return; }
    const from = Math.max(1, bulk.from), to = Math.min(bulk.items.length, bulk.to);
    let list = pk.list;
    if (!list) { if (!(to >= from)) { alert('Aralığı kontrol edin.'); return; } list = []; for (let k = from; k <= to; k++) list.push(k); }
    if (!list.length) { alert('Kaydedilecek soru seçilmedi.'); return; }
    const again = list.filter((n) => bulk.savedMap && bulk.savedMap[n]);
    if (again.length && !window.confirm(`Seçtiklerinizden ${again.length} soru bu pencerede zaten havuza kaydedilmiş (${again.slice(0, 12).join(', ')}${again.length > 12 ? '…' : ''}).\n\nYine de tekrar eklensin mi? (Tamam = tekrar ekle, İptal = vazgeç)`)) return;
    const grp = parseBulkGroups(bulk.groups);
    if (grp.bad.length) { alert('Bağlı soru gruplarında hata: ' + grp.bad.join(', ') + '\nBiçim: 650-651, 652-653, 654-655-656'); return; }
    bulkStop.current = false;
    setBulk((b) => ({ ...b, running: true, finished: false, done: 0, log: [] }));
    const avail = contentPxH - PAD_Y * 2;
    const log = []; let done = 0;
    for (let idx = 0; idx < list.length; idx++) {
      const n = list[idx];
      if (bulkStop.current) break;
      const it = bulk.items[n - 1];
      if (it.saved) { log.push({ n, ok: true }); done++; setBulk((b) => ({ ...b, done: idx + 1, log: log.slice() })); continue; } // düzenleyip tek tek kaydedilmişti
      try {
        if (!it.answer) throw new Error(it.answerLine ? 'doğru cevap okunamadı (kalın harf yok ya da birden fazla)' : 'çözüm dosyasında cevap satırı bulunamadı');
        const imgMap = it.qJson ? null : await buildImgMap(it); // eksik/okunamayan resim -> bu soru kaydedilmez
        qEditor.chain().setMeta('addToHistory', false).setContent(itemQDoc(it, imgMap)).run(); // geri al geçmişi şişmesin
        const hasSol = itemHasSol(it);
        sEditor.chain().setMeta('addToHistory', false).setContent(hasSol ? itemSDoc(it, imgMap) : '').run();
        setAnswer(it.answer);
        await sleep(420);
        await waitImgs(); // resimler yüklenmeden yükseklik ölçülmesin
        const qh = qPageRef.current.querySelector('.ProseMirror').offsetHeight;
        const sh = sPageRef.current.querySelector('.ProseMirror').offsetHeight;
        if (qh > avail + 1) throw new Error('soru sayfaya sığmıyor (sayfa boyunu büyütün)');
        if (hasSol && sh > avail + 1) throw new Error('çözüm sayfaya sığmıyor');
        qEditor.commands.blur(); sEditor.commands.blur();
        const qName = await uploadPdf(await pageToPdfBytes(qPageRef.current), 'pool');
        let sName = null;
        if (hasSol) sName = await uploadPdf(await pageToPdfBytes(sPageRef.current), 'pool_sol');
        const { error } = await supabase.from('question_pool').insert([{
          pdf_file: qName, solution_pdf_file: sName, correct_answer: it.answer, upload_batch_id: batch,
          lesson_category_id: dersId || null, topic_id: konuId || null, outcome_id: kazanimId || null, extra_outcome_ids: extraOutcomeIds(), set_key: grp.map[n] ? `${batch}::${grp.map[n]}` : null,
          source_json: { v: 2, w: pageW, h: pageH, hyph, q: qEditor.getJSON(), s: hasSol ? sEditor.getJSON() : null },
        }]);
        if (error) throw new Error(error.message);
        done++;
        log.push({ n, ok: true });
        setBulk((b) => ({ ...b, savedMap: { ...(b.savedMap || {}), [n]: true }, lastSaved: n }));
      } catch (err) { log.push({ n, ok: false, msg: err.message }); }
      setBulk((b) => ({ ...b, done: idx + 1, log: log.slice() }));
    }
    qEditor.commands.clearContent(true); sEditor.commands.clearContent(true); setAnswer('');
    setBulk((b) => {
      const nb = { ...b, running: false, finished: true, log: log.slice() };
      if (!pk.list && !bulkStop.current) { const span = Math.max(1, b.to - b.from + 1); nb.from = Math.min(b.items.length, b.to + 1); nb.to = Math.min(b.items.length, nb.from + span - 1); } // sıradaki aralığa otomatik geç
      return nb;
    });
    if (done && onSaved) onSaved();
  };

  // Bul-Değiştir: App'ten gelen soruların (source_json'u değişmiş) PDF'lerini arka planda yeniden çizer ve kaydeder.
  const [job, setJob] = useState(null); // {running, done, total, log:[{id, ok, msg}], finished}
  const jobStop = useRef(false);
  const jobStarted = useRef(false);
  const runJob = async () => {
    const rows = rerenderJob || [];
    const log = [];
    jobStop.current = false;
    setJob({ running: true, done: 0, total: rows.length, log: [], finished: false });
    for (let i = 0; i < rows.length; i++) {
      if (jobStop.current) break;
      const r = rows[i];
      const sj = r.source_json || {};
      try {
        const w = sj.w || 16, h = sj.h || 9;
        setStage('edit'); setPageW(w); setPageH(h); setHyph(sj.hyph !== false);
        qEditor.chain().setMeta('addToHistory', false).setContent(sj.q || '').run();
        sEditor.chain().setMeta('addToHistory', false).setContent(sj.s || '').run();
        await sleep(560);
        const avail = h * PX_PER_CM - PAD_Y * 2;
        const hasSol = sEditor.getText().trim().length > 0;
        if (qPageRef.current.querySelector('.ProseMirror').offsetHeight > avail + 1) throw new Error('değişiklikten sonra soru sayfaya sığmıyor (atlandı, soru olduğu gibi kaldı)');
        if (hasSol && sPageRef.current.querySelector('.ProseMirror').offsetHeight > avail + 1) throw new Error('değişiklikten sonra çözüm sayfaya sığmıyor (atlandı)');
        qEditor.commands.blur(); sEditor.commands.blur();
        const qName = await uploadPdf(await pageToPdfBytes(qPageRef.current, w, h), 'pool');
        let sName = null;
        if (hasSol) sName = await uploadPdf(await pageToPdfBytes(sPageRef.current, w, h), 'pool_sol');
        const { data: curNames } = await supabase.from('question_pool').select('pdf_file, solution_pdf_file').eq('id', r.id).maybeSingle();
        const { error } = await supabase.from('question_pool').update({ pdf_file: qName, solution_pdf_file: sName, source_json: sj }).eq('id', r.id);
        if (error) throw new Error(error.message);
        const old = [curNames && curNames.pdf_file, curNames && curNames.solution_pdf_file].filter(Boolean);
        if (old.length) { try { await supabase.storage.from('exam-files').remove(old); } catch (e) { /* önemsiz */ } }
        if (onSaved) onSaved(r.id);
        log.push({ id: r.id, ok: true });
      } catch (err) { log.push({ id: r.id, ok: false, msg: err.message }); }
      setJob({ running: true, done: i + 1, total: rows.length, log: log.slice(), finished: false });
    }
    setJob({ running: false, done: log.length, total: rows.length, log: log.slice(), finished: true });
    if (onJobDone) onJobDone(log);
  };
  useEffect(() => {
    if (!rerenderJob || jobStarted.current || !qEditor || !sEditor) return;
    jobStarted.current = true;
    runJob();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qEditor, sEditor]);

  const handleImageFile = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !ed) return;
    try {
      const dataUrl = await fileToPngDataUrl(f);
      ed.chain().focus().setImage({ src: dataUrl, srcName: f.name, srcMod: f.lastModified || null, width: 45, widthMm: Math.round(Math.min(60, availMm * 0.45)) }).run();
    } catch (err) {
      alert('Şekil eklenemedi: ' + err.message + '\n(Illustrator dosyasını PDF, SVG veya PNG olarak dışa aktarıp deneyin.)');
    }
  };

  const insertOptions = () => {
    if (!qEditor) return;
    const nodes = ['A', 'B', 'C', 'D', 'E'].map((L) => ({ type: 'paragraph', content: [{ type: 'text', text: `${L}) ` }] }));
    qEditor.chain().focus('end').insertContent(nodes).run();
    // İmleci A) satırının sonuna koy -- şıkları hemen yazmaya başlanabilsin.
    let posA = null;
    const paras = [];
    qEditor.state.doc.descendants((node, pos) => { if (node.type.name === 'paragraph') paras.push({ node, pos }); });
    const a = paras.length >= 5 ? paras[paras.length - 5] : null;
    if (a && a.node.textContent.startsWith('A)')) posA = a.pos + 1 + a.node.content.size;
    if (posA != null) qEditor.chain().focus().setTextSelection(posA).run();
    setActive('q');
  };

  // html2canvas normalde TÜM sayfanın (admin panelinin bütün listeleri dahil) kopyasını çıkarıyor; uygulama büyüdükçe
  // her soru onlarca saniye sürüyordu. Bu yüzden sayfayı küçük, boş bir iframe'e kopyalayıp orada çekiyoruz.
  const captureCanvas = async (node) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.cssText = `position:fixed;left:-99999px;top:0;border:0;width:${node.offsetWidth + 4}px;height:${node.offsetHeight + 4}px;`;
    document.body.appendChild(iframe);
    try {
      const idoc = iframe.contentDocument;
      idoc.open();
      idoc.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><style>${cssRef.current ? cssRef.current.textContent : ''}\nbody{margin:0;background:#fff}.ProseMirror{white-space:pre-wrap;word-wrap:break-word;font-variant-ligatures:none}</style></head><body></body></html>`);
      idoc.close();
      const clone = node.cloneNode(true);
      clone.style.boxShadow = 'none';
      idoc.body.appendChild(clone);
      clone.querySelectorAll('.column-resize-handle').forEach((h) => h.remove());
      flattenVerticalCells(clone); // dikey yazılı hücreler: html2canvas writing-mode çizemez, döndürülmüş kutuya çevrilir
      // Tireleme kapalıyken metindeki gizli (yumuşak) tire karakterleri (U+00AD, InDesign'dan gelen isteğe bağlı tireler) PDF'e taşınmasın.
      if (!hyph) {
        const tw = idoc.createTreeWalker(clone, 4 /* NodeFilter.SHOW_TEXT */);
        let tn; while ((tn = tw.nextNode())) { if (tn.nodeValue.indexOf('\u00AD') >= 0) tn.nodeValue = tn.nodeValue.replace(/\u00AD/g, ''); }
      }
      // html2canvas, birden fazla satıra yayılan satır-içi öğenin (altı çizili metin) kenarlığını tüm satırlara yayılan tek
      // bir kutu gibi çiziyor: satır sonuna gelen altı çizili kelime, alt satırda sayfa genişliğinde çizgi çıkarıyordu.
      // Çözüm: altı çizili metni kelime kelime (her biri tek satırlık) parçalara bölüp çizgiyi parçalara vermek.
      clone.querySelectorAll('u').forEach((u) => {
        const st = u.getAttribute('style') || '';
        if (!/border-bottom/.test(st)) return;
        // Yalnızca birden fazla satıra yayılan altı çizili metinler bölünür; tek satırlık olanlara (sekmeli/boşluklu tablo
        // başlıkları dahil) dokunulmaz, yoksa sekmeler/boşluklar kayar.
        if (new Set(Array.from(u.getClientRects()).map((r) => Math.round(r.top))).size < 2) return;
        const walker = idoc.createTreeWalker(u, 4 /* SHOW_TEXT */);
        const texts = [];
        while (walker.nextNode()) texts.push(walker.currentNode);
        texts.forEach((tn) => {
          const raw = tn.data.match(/\S+\s*|\s+/g);
          if (!raw) return;
          // yalnız boşluktan oluşan parçaları komşu kelimeye kat (boşluk-only parça çizimde kayboluyor)
          const parts = [];
          raw.forEach((pt) => { if (/^\s+$/.test(pt) && parts.length) parts[parts.length - 1] += pt; else parts.push(pt); });
          if (parts.length > 1 && /^\s+$/.test(parts[0])) { parts[1] = parts[0] + parts[1]; parts.shift(); }
          const frag = idoc.createDocumentFragment();
          parts.forEach((pt) => { const sp = idoc.createElement('span'); sp.setAttribute('style', st); sp.textContent = pt; frag.appendChild(sp); });
          tn.parentNode.replaceChild(frag, tn);
        });
        u.style.borderBottom = 'none';
        u.style.paddingBottom = '0';
        // Satır sonuna denk gelen boşluğun altı çizilmesin (çizgi satırın kenarına taşmasın)
        const sps = Array.from(u.querySelectorAll('span')).filter((x) => x.getAttribute('style') === st);
        sps.forEach((sp, i) => {
          const nx = sps[i + 1];
          const m = /^(\S+)(\s+)$/.exec(sp.textContent);
          if (!m || !nx) return;
          if (Math.abs(nx.getBoundingClientRect().top - sp.getBoundingClientRect().top) > 3) {
            sp.textContent = m[1];
            sp.after(idoc.createTextNode(m[2]));
          }
        });
      });
      return await html2canvas(clone, { scale: 3, backgroundColor: '#ffffff', logging: false });
    } finally {
      iframe.remove();
    }
  };
  const pageToPdfBytes = async (node, pw = pageW, ph = pageH) => {
    const canvas = await captureCanvas(node);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
    const pngBytes = new Uint8Array(await blob.arrayBuffer());
    canvas.width = 0; canvas.height = 0; // büyük tuvali hemen bırak (toplu yüklemede bellek şişmesin)
    const pdf = await PDFDocument.create();
    const image = await pdf.embedPng(pngBytes);
    const page = pdf.addPage([pw * PT_PER_CM, ph * PT_PER_CM]);
    page.drawImage(image, { x: 0, y: 0, width: pw * PT_PER_CM, height: ph * PT_PER_CM });
    return await pdf.save();
  };

  const uploadPdf = async (bytes, prefix) => {
    const name = `${prefix}_${Math.random().toString(36).substring(2)}_${Date.now()}.pdf`;
    const { error } = await supabase.storage.from('exam-files').upload(name, new Blob([bytes], { type: 'application/pdf' }));
    if (error) throw new Error('PDF yüklenemedi: ' + error.message);
    return name;
  };

  const extraOutcomeIds = () => {
    const out = [];
    extras.forEach((x) => {
      const lo = learningOutcomes.find((l) => String(l.id) === String(x.kazanimId));
      if (lo && String(lo.id) !== String(kazanimId) && !out.some((o) => String(o) === String(lo.id))) out.push(lo.id);
    });
    return out;
  };
  const extrasIncomplete = () => extras.some((x) => (x.dersId || x.konuId) && !x.kazanimId);

  const handleSave = async () => {
    const batch = batchName.trim();
    if (!batch) { alert('Grup adı girin (sağdaki alandan, ör. "Biyoloji Kitabı 1").'); return; }
    if (!qEditor || qEditor.getText().trim().length === 0) { alert('Soru sayfasına soruyu yazın.'); return; }
    if (!['A', 'B', 'C', 'D', 'E'].includes(answer)) { alert('Doğru cevabı seçin (sağ taraf).'); return; }
    if (extrasIncomplete()) { alert('Ek etiketlerden birinde Kazanım seçilmemiş. Seçin ya da ✕ ile kaldırın.'); return; }
    if (qOverflow || (solHasText && sOverflow)) {
      if (!window.confirm('Metin sayfaya sığmıyor, alt kısım kesilecek. Yine de kaydedilsin mi?')) return;
    }
    setSaving(true);
    try {
      qEditor.commands.setTextSelection(1);
      qEditor.commands.blur();
      if (sEditor) { sEditor.commands.setTextSelection(1); sEditor.commands.blur(); }
      await new Promise((r) => setTimeout(r, 60));
      const qBytes = await pageToPdfBytes(qPageRef.current);
      const qName = await uploadPdf(qBytes, 'pool');
      let sName = null;
      if (solHasText) {
        const sBytes = await pageToPdfBytes(sPageRef.current);
        sName = await uploadPdf(sBytes, 'pool_sol');
      }
      const fields = {
        pdf_file: qName,
        solution_pdf_file: sName,
        correct_answer: answer,
        upload_batch_id: batch,
        lesson_category_id: dersId || null,
        topic_id: konuId || null,
        outcome_id: kazanimId || null,
        extra_outcome_ids: extraOutcomeIds(),
        set_key: setCode.trim() ? `${batch}::${setCode.trim()}` : null,
        source_json: { v: 2, w: pageW, h: pageH, hyph, q: qEditor.getJSON(), s: sEditor ? sEditor.getJSON() : null },
      };
      if (isEdit) {
        const { error } = await supabase.from('question_pool').update(fields).eq('id', editRow.id);
        if (error) throw new Error('Soru güncellenemedi: ' + error.message);
        const old = [editRow.pdf_file, editRow.solution_pdf_file].filter(Boolean);
        if (old.length) { try { await supabase.storage.from('exam-files').remove(old); } catch (e) { /* önemsiz */ } }
        if (onSaved) onSaved(editRow.id);
        onClose();
        setSaving(false);
        return;
      }
      const { error } = await supabase.from('question_pool').insert([fields]);
      if (error) throw new Error('Havuz kaydı oluşturulamadı: ' + error.message);
      setSavedCount((c) => c + 1);
      qEditor.commands.clearContent(true);
      if (sEditor) sEditor.commands.clearContent(true);
      setAnswer('');
      // Toplu aktarmadan açılan soru kaydedildiyse: listede "kaydedildi" işaretle ve listeye dön
      if (bulk && bulk.editing) {
        const bn = bulk.editing;
        setBulk((b) => ({ ...b, editing: null, items: b.items.map((x) => (x.n === bn ? { ...x, saved: true, fixed: false, qOver: 0, sOver: 0 } : x)) }));
      }
      if (onSaved) onSaved();
    } catch (err) {
      alert('Kaydedilemedi: ' + err.message);
    }
    setSaving(false);
  };

  const inp = { width: '100%', padding: '8px', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box', fontFamily: 'inherit' };
  const lbl = { display: 'block', fontSize: '0.8rem', fontWeight: 'bold', margin: '12px 0 4px', color: '#334155' };

  // Boyut kutuları: yazarken serbest; kutudan çıkınca (ya da Enter) 5-30 cm arasına çekilip uygulanır.
  // Sayfa boyutu değişmeden önce yüzdeyle (eski) ölçülmüş resimleri mm'ye sabitler.
  const freezeImages = () => {
    [qEditor, sEditor].forEach((e) => {
      if (!e) return;
      const found = [];
      e.state.doc.descendants((node, pos) => { if (node.type.name === 'image' && node.attrs.widthMm == null) found.push({ node, pos }); });
      if (!found.length) return;
      const tr = e.state.tr;
      found.forEach(({ node, pos }) => tr.setNodeMarkup(pos, undefined, { ...node.attrs, widthMm: Math.round((node.attrs.width || 50) * availMm) / 100 }));
      e.view.dispatch(tr);
    });
  };
  const commitSize = (which) => {
    const raw = which === 'w' ? wInput : hInput;
    const n = parseFloat(String(raw).replace(',', '.'));
    const cur = which === 'w' ? pageW : pageH;
    const v = Number.isFinite(n) ? Math.min(30, Math.max(5, n)) : cur;
    if (v !== cur) freezeImages();
    if (which === 'w') { setPageW(v); setWInput(String(v)); } else { setPageH(v); setHInput(String(v)); }
  };
  const pa = ed ? ed.getAttributes('paragraph') : {};
  const setPara = (key, v) => { if (ed) ed.chain().updateAttributes('paragraph', { [key]: v }).run(); };
  const refocus = () => { if (ed) ed.commands.focus(); };
  const curTracking = ed ? ed.getAttributes('textStyle').letterSpacing : null;
  const ulOn = !!ed && ed.isActive('underline');
  const ulAttrs = ulOn ? ed.getAttributes('underline') : {};
  const setUl = (key, v) => {
    if (!ed) return;
    const cur = ed.isActive('underline') ? ed.getAttributes('underline') : {};
    ed.chain().setMark('underline', { ulWeight: cur.ulWeight != null ? cur.ulWeight : null, ulOffset: cur.ulOffset != null ? cur.ulOffset : null, [key]: v }).run();
  };
  const alignKind = (() => {
    if (!ed) return '';
    const ta = pa.textAlign || 'left';
    if (ta !== 'justify') return ta;
    return { center: 'jc', right: 'jr', justify: 'ja' }[pa.alignLast] || 'j';
  })();
  const setAlign = (k) => {
    if (!ed) return;
    const map = { left: ['left', null], center: ['center', null], right: ['right', null], j: ['justify', null], jc: ['justify', 'center'], jr: ['justify', 'right'], ja: ['justify', 'justify'] };
    const [ta, al] = map[k];
    ed.chain().focus().setTextAlign(ta).updateAttributes('paragraph', { alignLast: al }).run();
  };
  const inTable = !!ed && ed.isActive('table');
  const doTable = (fn) => () => { if (ed) fn(ed.chain().focus()).run(); };
  // Tablo ayarları (mm / pt). Hepsi imlecin bulunduğu tabloya uygulanır.
  const tableInfo = () => {
    if (!ed || !inTable) return null;
    try {
      const rect = selectedRect(ed.state);
      const { map, table, tableStart } = rect;
      const cellAt = (r, c) => table.nodeAt(map.map[r * map.width + c]);
      const cw = cellAt(rect.top, rect.left).attrs.colwidth;
      let total = 0, all = true;
      for (let c = 0; c < map.width; c++) { const w = cellAt(0, c).attrs.colwidth; if (w && w[0]) total += w[0]; else all = false; }
      const rowNode = table.child(rect.top);
      return { rect, map, table, tableStart, colMm: cw && cw[0] ? cw[0] / MM_PX : null, tableMm: all ? total / MM_PX : null, rowH: rowNode.attrs.rowH, bw: table.attrs.borderW == null ? 0.75 : table.attrs.borderW, fit: !!table.attrs.fit };
    } catch (e) { return null; }
  };
  const tblSetColW = (mm, wholeTable) => {
    const ti = tableInfo(); if (!ti || !(mm > 0)) return;
    const { map, table, tableStart, rect } = ti;
    const px = Math.max(20, Math.round(mm * MM_PX));
    const tr = ed.state.tr;
    const cols = wholeTable ? Array.from({ length: map.width }, (_, i) => i) : [rect.left];
    const per = wholeTable ? Math.max(20, Math.round(mm * MM_PX / map.width)) : px;
    cols.forEach((c) => {
      for (let r = 0; r < map.height; r++) {
        const pos = map.map[r * map.width + c];
        const node = table.nodeAt(pos);
        if (node.attrs.colspan > 1) continue;
        tr.setNodeMarkup(tableStart + pos, undefined, { ...node.attrs, colwidth: [per] });
      }
    });
    tr.setNodeMarkup(tableStart - 1, undefined, { ...table.attrs, fit: false });
    ed.view.dispatch(tr);
  };
  const tblResetW = () => {
    const ti = tableInfo(); if (!ti) return;
    const { map, table, tableStart } = ti;
    const tr = ed.state.tr;
    for (let r = 0; r < map.height; r++) for (let c = 0; c < map.width; c++) {
      const pos = map.map[r * map.width + c];
      const node = table.nodeAt(pos);
      if (node.attrs.colwidth) tr.setNodeMarkup(tableStart + pos, undefined, { ...node.attrs, colwidth: null });
    }
    ed.view.dispatch(tr);
  };
  const tblSetAttr = (k, v) => {
    const ti = tableInfo(); if (!ti) return;
    ed.view.dispatch(ed.state.tr.setNodeMarkup(ti.tableStart - 1, undefined, { ...ti.table.attrs, [k]: v }));
  };
  const tblFit = (on) => { if (on) tblResetW(); tblSetAttr('fit', on); };
  const tblSetRowH = (mm) => {
    const ti = tableInfo(); if (!ti) return;
    const { table, tableStart, rect } = ti;
    const tr = ed.state.tr;
    let pos = tableStart;
    table.forEach((row, _o, i) => {
      if (i >= rect.top && i < rect.bottom) tr.setNodeMarkup(pos, undefined, { ...row.attrs, rowH: mm > 0 ? mm : null });
      pos += row.nodeSize;
    });
    ed.view.dispatch(tr);
  };
  const ti = tableInfo();
  const ci = inTable ? cellInfo(ed) : null;

  // Seçili şık paragraflarını asılı girintiye çevirir: sol girinti 7 mm, ilk satır -7 mm,
  // "A) metin" -> "A)<tab>metin" (InDesign'daki şık düzeni).
  const hangOptions = () => {
    if (!ed) return;
    const { from, to } = ed.state.selection;
    const targets = [];
    ed.state.doc.nodesBetween(from, to, (node, pos) => { if (node.type.name === 'paragraph') targets.push({ node, pos }); });
    ed.chain().focus().command(({ tr }) => {
      targets.slice().reverse().forEach(({ node, pos }) => {
        const m = node.textContent.match(/^([A-E]\))[ \t\u00a0]+/);
        if (m && node.firstChild && node.firstChild.isText && node.firstChild.text.startsWith(m[0])) {
          tr.insertText(m[1] + '\t', pos + 1, pos + 1 + m[0].length);
        }
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, indentLeft: 7, firstLine: -7 });
      });
      return true;
    }).run();
  };

  const addTable = () => {
    if (!ed) return;
    const r = Math.min(20, Math.max(1, parseInt(tRows, 10) || 0));
    const c = Math.min(8, Math.max(1, parseInt(tCols, 10) || 0));
    if (!r || !c) { alert('Satır ve sütun sayısı girin.'); return; }
    ed.chain().focus().insertTable({ rows: r, cols: c, withHeaderRow: false }).run();
    setShowTable(false);
  };
  // Yazının altındaki boş sayfaya tıklayınca imleç metnin sonuna gider (eski seçim temizlenir).
  const clickBlank = (editorInst, which) => (e) => {
    const pm = e.currentTarget.querySelector('.ProseMirror');
    if (!pm || !editorInst) return;
    const last = pm.lastElementChild;
    const bottom = last ? last.getBoundingClientRect().bottom : 0;
    if (e.clientY > bottom && (e.target === pm || e.target === e.currentTarget)) {
      e.preventDefault();
      editorInst.chain().focus('end').run();
      setActive(which);
    }
  };
  const keep = (e) => e.preventDefault(); // araç çubuğuna basınca yazı alanı odağı kaybolmasın
  const curSizePx = ed ? ed.getAttributes('textStyle').fontSize : null;
  const curSizePt = curSizePx ? String(Math.round(parseFloat(curSizePx) / PX_PER_PT)) : '';
  const curFont = ed ? (ed.getAttributes('textStyle').fontFamily || '').replace(/["']/g, '').split(',')[0] : '';
  const imgSelected = ed && ed.isActive('image');
  // Bağlantılar: iki sayfadaki tüm resimler ve geldikleri dosya adları
  const imgLinks = [];
  [['q', qEditor, 'Soru'], ['s', sEditor, 'Çözüm']].forEach(([k, e, label]) => {
    if (!e) return;
    e.state.doc.descendants((node, pos) => { if (node.type.name === 'image') imgLinks.push({ k, e, pos, label, name: node.attrs.srcName }); });
  });
  // Klasör denetimi: bağlı klasörde her resmin durumu; değişenler için güncelleme
  const checkLinks = async (ask) => {
    if (folder.state !== 'ready') return;
    const stat = {}; const changed = [];
    for (const l of imgLinks) {
      if (!l.name) continue;
      const k = keyOfName(l.name);
      let h = folderIdx.current.get(k);
      if (!h) { try { await scanFolder(folderHandle.current); } catch (e) { /* yoksay */ } h = folderIdx.current.get(k); }
      if (!h) { stat[k] = 'missing'; continue; }
      try {
        const f = await h.getFile();
        if (!l.srcMod) stat[k] = 'unknown';
        else if (Math.abs(f.lastModified - l.srcMod) > 1000) { stat[k] = 'changed'; changed.push(l.name); }
        else stat[k] = 'ok';
      } catch (e) { stat[k] = 'missing'; }
    }
    setLinkStat(stat);
    if (ask && changed.length) {
      const uniq = Array.from(new Set(changed));
      if (window.confirm(`Klasörde değişen resimler var:\n\n${uniq.join('\n')}\n\nGüncelleyeyim mi?`)) await updateLinks(true);
    }
  };
  const updateLinks = async (onlyChanged, only) => {
    if (folder.state !== 'ready') return;
    let n = 0; const fails = [];
    for (const l of imgLinks) {
      if (!l.name || (only && l !== only)) continue;
      const k = keyOfName(l.name);
      const h = folderIdx.current.get(k);
      if (!h) { fails.push(l.name); continue; }
      try {
        const f = await h.getFile();
        if (onlyChanged && l.srcMod && Math.abs(f.lastModified - l.srcMod) <= 1000) continue;
        const trimOn = (() => { try { return localStorage.getItem('pqTrimImg') !== '0'; } catch (e) { return true; } })();
        const url = await fileToPngDataUrl(f, { trim: trimOn, maxW: 2600 });
        const node = l.e.state.doc.nodeAt(l.pos);
        if (!node || node.type.name !== 'image') continue;
        l.e.view.dispatch(l.e.state.tr.setNodeMarkup(l.pos, undefined, { ...node.attrs, src: url, srcMod: f.lastModified }));
        n += 1;
      } catch (e) { fails.push(l.name); }
    }
    bulkImgCache.current = new Map();
    await new Promise((r) => setTimeout(r, 60));
    setLinkStat((st) => { const o = { ...st }; imgLinks.forEach((l) => { if (l.name && o[keyOfName(l.name)] === 'changed') o[keyOfName(l.name)] = 'ok'; }); return o; });
    if (fails.length) alert('Klasörde bulunamadı/okunamadı: ' + Array.from(new Set(fails)).join(', '));
    else if (!n) alert('Güncellenecek resim yok.');
  };
  checkRef.current = checkLinks;
  const folderBar = (
    <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', padding: '8px', fontSize: '0.78rem', background: '#f8fafc', marginBottom: '8px' }}>
      {folder.state === 'unsupported' && <div style={{ color: '#b45309' }}>Klasör bağlama bu tarayıcıda yok (Chrome veya Edge gerekir).</div>}
      {folder.state === 'none' && (<div><div style={{ color: '#475569', marginBottom: '6px' }}>Resimlerin durduğu klasörü bir kez gösterin; resimler adıyla oradan bulunur, yüklemeniz gerekmez.</div><button type="button" onClick={connectFolder} style={{ ...tbBtn(true), height: '30px', background: '#2563eb', color: '#fff' }}>📁 Resim klasörünü bağla</button></div>)}
      {folder.state === 'need-perm' && (<div><div style={{ color: '#475569', marginBottom: '6px' }}>📁 <b>{folder.name}</b> klasörü kayıtlı. Bu oturumda erişim için izin gerekiyor.</div><button type="button" onClick={grantFolder} style={{ ...tbBtn(true), height: '30px', background: '#16a34a', color: '#fff' }}>İzin ver</button> <button type="button" onClick={connectFolder} style={{ ...tbBtn(false), height: '30px' }}>Başka klasör</button></div>)}
      {folder.state === 'ready' && (<div><div style={{ color: '#166534', marginBottom: '6px' }}>📁 <b>{folder.name}</b> bağlı · {folder.count} resim dosyası {folder.busy ? '(taranıyor…)' : ''}</div>
        <button type="button" onClick={async () => { await scanFolder(folderHandle.current); await checkLinks(true); }} style={{ ...tbBtn(false), height: '28px' }}>↻ Klasörden yenile</button> <button type="button" onClick={connectFolder} style={{ ...tbBtn(false), height: '28px' }}>Başka klasör</button></div>)}
    </div>
  );
  const selectLink = (l) => { setActive(l.k); l.e.chain().focus().setNodeSelection(l.pos).run(); };

  // ---- 1) Sayfa boyutu seçimi ----
  if (stage === 'size') {
    return (
      <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', zIndex: 1100, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
        <div style={{ backgroundColor: '#fff', borderRadius: '12px', padding: '26px', width: '560px', maxWidth: '100%' }}>
          <h2 style={{ margin: '0 0 6px', fontSize: '1.15rem' }}>✏️ Soru Yaz — Sayfa boyutu</h2>
          <p style={{ margin: '0 0 16px', color: '#64748b', fontSize: '0.88rem' }}>Soru ve çözüm sayfası aynı ölçüde olur. Boyutu sonra da değiştirebilirsiniz.</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            {SIZE_PRESETS.map((p) => (
              <button key={p.key} onClick={() => { setPageW(p.w); setPageH(p.h); setWInput(String(p.w)); setHInput(String(p.h)); setStage('edit'); }}
                style={{ padding: '14px', borderRadius: '8px', border: '2px solid #cbd5e1', backgroundColor: '#f8fafc', cursor: 'pointer', fontWeight: 'bold', textAlign: 'left' }}>
                <div style={{ width: `${p.w * 4}px`, height: `${p.h * 4}px`, border: '1px solid #64748b', backgroundColor: '#fff', marginBottom: '8px' }} />
                {p.label}
              </button>
            ))}
          </div>
          <div style={{ marginTop: '14px', display: 'flex', gap: '8px', alignItems: 'center' }}>
            <span style={{ fontSize: '0.85rem', fontWeight: 'bold' }}>Özel (cm):</span>
            <input type="text" inputMode="decimal" value={wInput} onChange={(e) => setWInput(e.target.value)} style={{ ...inp, width: '80px' }} />
            <span>×</span>
            <input type="text" inputMode="decimal" value={hInput} onChange={(e) => setHInput(e.target.value)} style={{ ...inp, width: '80px' }} />
            <button onClick={() => {
              const w = parseFloat(String(wInput).replace(',', '.')), h = parseFloat(String(hInput).replace(',', '.'));
              if (!(w >= 5 && w <= 30 && h >= 5 && h <= 30)) { alert('Genişlik ve yükseklik 5 ile 30 cm arasında olmalı.'); return; }
              setPageW(w); setPageH(h); setStage('edit');
            }}
              style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', backgroundColor: '#2563eb', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>Devam</button>
          </div>
          <div style={{ marginTop: '14px', textAlign: 'right' }}>
            <button onClick={onClose} style={{ padding: '6px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#f1f5f9', cursor: 'pointer' }}>Vazgeç</button>
          </div>
        </div>
      </div>
    );
  }

  // Sayfayı ekranda yakınlaştırır (CSS transform): düzen/ölçüler ve kaydedilen PDF değişmez, sadece görünüm büyür.
  const zoomBox = (children) => (
    <div style={{ width: `${contentPxW * zoom / 100}px`, height: `${contentPxH * zoom / 100}px` }}>
      <div style={{ width: `${contentPxW}px`, height: `${contentPxH}px`, transform: `scale(${zoom / 100})`, transformOrigin: '0 0' }}>{children}</div>
    </div>
  );
  const pageStyle = (overflow) => ({
    position: 'relative', width: `${contentPxW}px`, height: `${contentPxH}px`, backgroundColor: '#fff',
    boxSizing: 'border-box', padding: `${PAD_Y}px ${PAD_X}px`, fontFamily: 'Arial, Helvetica, sans-serif',
    fontSize: `${BASE_PX}px`, lineHeight: 1.35, color: '#000', overflow: 'hidden',
    boxShadow: overflow ? '0 0 0 2px #dc2626' : '0 1px 6px rgba(0,0,0,0.18)',
  });

  // ---- 2) Yazma ekranı ----
  return (
    <div style={{ position: 'fixed', inset: 0, backgroundColor: '#fff', zIndex: 1100, overflowY: 'auto' }}>
      <style ref={cssRef}>{`
        ${MATH_CSS}
          .pq-page .ProseMirror { white-space: pre-wrap; word-wrap: break-word; outline: none; min-height: ${contentPxH - PAD_Y * 2}px; hyphens: ${hyph ? 'auto' : 'none'}; -webkit-hyphens: ${hyph ? 'auto' : 'none'}; tab-size: ${7 * MM_PX}px; }
        .pq-page .ProseMirror p { margin: 0 0 ${MM_PX}px; }
        .pq-page .ProseMirror .pq-sel-keep { background: #b4d5fe; }
        .pq-page .ProseMirror table { border-collapse: collapse; table-layout: fixed; width: 100%; margin: 4px 0; }
        .pq-page .ProseMirror table.pq-fit { table-layout: auto; width: auto; }
        .pq-page .ProseMirror table.pq-noborder td, .pq-page .ProseMirror table.pq-noborder th { border-color: transparent; }
        .pq-page .ProseMirror td, .pq-page .ProseMirror th { border: var(--bw, 1px) solid #000; padding: 2px 5px; vertical-align: top; position: relative; box-sizing: border-box; min-width: 1em; }
        .pq-page .ProseMirror td p, .pq-page .ProseMirror th p { margin: 0; }
        .pq-page .ProseMirror .selectedCell:after { content: ''; position: absolute; inset: 0; background: rgba(37,99,235,0.18); pointer-events: none; }
        .pq-page .ProseMirror .column-resize-handle { position: absolute; right: -2px; top: 0; bottom: 0; width: 4px; background: #2563eb; pointer-events: none; }
        .pq-page .ProseMirror .tableWrapper { overflow-x: auto; }
        ${TABLE_CSS}
        .pq-page .ProseMirror img { max-width: 100%; vertical-align: middle; }
        .pq-page .ProseMirror img.ProseMirror-selectednode { outline: 2px solid #2563eb; }
        .pq-page .ProseMirror sub, .pq-page .ProseMirror sup { line-height: 0; }
      `}</style>
      {rerenderJob && job && (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.7)', zIndex: 1400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ backgroundColor: '#fff', borderRadius: '12px', padding: '22px', width: '520px', maxWidth: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
            <h3 style={{ margin: '0 0 8px' }}>🔁 Değişiklikler uygulanıyor</h3>
            <div style={{ fontSize: '0.88rem', color: '#334155', marginBottom: '8px' }}>
              {job.finished ? 'Bitti.' : 'Soru PDF’leri yeniden çiziliyor. Lütfen bu pencereyi kapatmayın.'} <b>{job.done}</b> / {job.total}
              {job.log.some((l) => !l.ok) && <span style={{ color: '#b91c1c' }}> · atlanan: {job.log.filter((l) => !l.ok).length}</span>}
            </div>
            <div style={{ height: '8px', backgroundColor: '#e2e8f0', borderRadius: '4px', overflow: 'hidden', marginBottom: '10px' }}>
              <div style={{ height: '100%', width: `${job.total ? (job.done / job.total) * 100 : 0}%`, backgroundColor: '#2563eb', transition: 'width .2s' }} />
            </div>
            <div style={{ overflowY: 'auto', fontSize: '0.8rem', flex: 1, minHeight: 0 }}>
              {job.log.filter((l) => !l.ok).map((l) => <div key={l.id} style={{ color: '#b91c1c', marginBottom: '3px' }}>#{l.id}: {l.msg}</div>)}
            </div>
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '12px' }}>
              {!job.finished && <button onClick={() => { jobStop.current = true; }} style={{ padding: '8px 14px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#fff', cursor: 'pointer' }}>Durdur</button>}
              {job.finished && <button onClick={onClose} style={{ padding: '8px 16px', borderRadius: '6px', border: 'none', backgroundColor: '#2563eb', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>Kapat</button>}
            </div>
          </div>
        </div>
      )}
      {bulk && bulk.editing && (
        <div style={{ position: 'fixed', left: '50%', bottom: '18px', transform: 'translateX(-50%)', zIndex: 1260, backgroundColor: '#0f172a', color: '#fff', borderRadius: '12px', padding: '10px 14px', display: 'flex', gap: '10px', alignItems: 'center', boxShadow: '0 6px 24px rgba(0,0,0,0.35)', fontSize: '0.85rem' }}>
          <span>Toplu aktarma · <b>{bulk.editing}. soru</b> düzenleniyor. Sığacak şekilde düzeltin. Yeşil düğme: listeye dön (toplu kayıtta birlikte kaydedilir). “Havuza Kaydet”: yalnız bu soruyu hemen kaydeder ve yine listeye döner.</span>
          <button style={{ ...tbBtn(true), height: '32px', backgroundColor: '#16a34a', color: '#fff' }} onClick={() => finishEdit(true)}>✓ Düzeltmeyi kaydet, listeye dön</button>
          <button style={{ ...tbBtn(false), height: '32px' }} onClick={() => finishEdit(false)}>Vazgeç</button>
        </div>
      )}
      {bulk && !bulk.editing && (
        <>
        {bulk.hidden && (
          <div style={{ position: 'fixed', left: '50%', bottom: '18px', transform: 'translateX(-50%)', zIndex: 1250, background: '#0f172a', color: '#fff', padding: '10px 16px', borderRadius: '10px', display: 'flex', gap: '12px', alignItems: 'center', fontSize: '0.85rem', boxShadow: '0 4px 16px rgba(0,0,0,0.3)' }}>
            <span>📚 Toplu aktarma açık. Sağdan kazanımı seçin, sonra pencereyi açın.</span>
            <button style={{ ...tbBtn(true), height: '30px', backgroundColor: '#2563eb', color: '#fff' }} onClick={() => setBulk((b) => ({ ...b, hidden: false }))}>Pencereyi aç</button>
          </div>
        )}
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.6)', zIndex: 1250, display: bulk.hidden ? 'none' : 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div style={{ backgroundColor: '#fff', borderRadius: '12px', padding: '20px', width: '760px', maxWidth: '100%', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
            <h3 style={{ margin: '0 0 8px' }}>📚 InDesign'dan toplu aktar</h3>
            {!bulk.items && (
              <div style={{ fontSize: '0.85rem', lineHeight: 1.6 }}>
                <p style={{ margin: '0 0 10px', color: '#475569' }}>Her sayfası bir soru olan InDesign dosyasını <b>InCopy Document (.icml)</b> olarak dışa aktarın. Çözüm dosyasını da aynı şekilde (soru sırasıyla aynı sırada, her sayfa bir çözüm). Doğru cevap, çözüm sayfası altındaki |A|B|C|D|E| satırındaki kalın harften okunur.</p>
                <label style={{ display: 'block', margin: '8px 0 2px', fontWeight: 'bold' }}>1) Soru dosyası (.icml)</label>
                <input type="file" accept=".icml,.xml" id="bulkQ" multiple />
                <label style={{ display: 'block', margin: '10px 0 2px', fontWeight: 'bold' }}>2) Çözüm dosyası (.icml)</label>
                <input type="file" accept=".icml,.xml" id="bulkS" multiple />
                <label style={{ display: 'block', margin: '10px 0 2px', fontWeight: 'bold' }}>3) Resimler (soruda resim varsa)</label>
                {folderBar}
                <div style={{ fontSize: '0.76rem', color: '#64748b', marginBottom: '4px' }}>Klasör bağlıysa resimler adıyla oradan otomatik bulunur. İsterseniz ayrıca dosya da seçebilirsiniz (seçtikleriniz önceliklidir):</div>
                <input type="file" accept=".pdf,.png,.jpg,.jpeg,.svg,.ai" id="bulkImg" multiple />
                <label style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '0.8rem', marginTop: '6px' }}><input type="checkbox" id="bulkTrim" defaultChecked /> Resimlerin etrafındaki boş beyaz alanı kırp (önerilir; PDF sayfası resimden büyükse resim küçük görünmez)</label>
                <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '3px' }}>InDesign'daki Links klasöründeki resimlerin PDF (ya da PNG/JPG) hâlini seçin. Eşleştirme dosya adıyla yapılır, uzantı fark etmez: <i>15 cog_2011_7 den gkgy.eps</i> → <i>15 cog_2011_7 den gkgy.pdf</i>. Resim boyutu InDesign'daki çerçeve genişliğinden alınır.</div>
                <div style={{ marginTop: '14px', display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button style={{ ...tbBtn(false), height: '34px' }} onClick={() => setBulk(null)}>Vazgeç</button>
                  <button style={{ ...tbBtn(true), height: '34px', backgroundColor: '#2563eb', color: '#fff' }} onClick={() => {
                    const q = Array.from(document.getElementById('bulkQ').files); const sf = Array.from(document.getElementById('bulkS').files);
                    if (!q.length) { alert('Soru dosyasını seçin.'); return; }
                    handleBulkFiles(q, sf, Array.from(document.getElementById('bulkImg').files));
                  }}>Dosyaları oku</button>
                </div>
              </div>
            )}
            {bulk.items && (
              <>
                <div style={{ fontSize: '0.82rem', color: '#334155', marginBottom: '6px' }}>
                  <b>{bulk.items.length}</b> soru bulundu · doğru cevabı okunan: <b>{bulk.items.filter((x) => x.answer).length}</b>
                  {bulk.items.some((x) => !x.answer) && <span style={{ color: '#b45309' }}> · cevabı bulunamayan: {bulk.items.filter((x) => !x.answer).length} (kaydedilmez, listede işaretli)</span>}
                  {bulk.items.some((x) => x.qOver > 0 || x.sOver > 0) && <span style={{ color: '#dc2626' }}> · sayfaya sığmayan: {bulk.items.filter((x) => x.qOver > 0 || x.sOver > 0).length}</span>}
                  {!bulk.checking && bulk.items.some((x) => x.qOver !== undefined) && !bulk.items.some((x) => x.qOver > 0 || x.sOver > 0) && <span style={{ color: '#16a34a' }}> · hepsi sayfaya sığıyor ✓</span>}
                </div>
                {bulk.checking && <div style={{ fontSize: '0.8rem', color: '#2563eb', marginBottom: '4px' }}>⏳ Sığma kontrolü: {bulk.checked} / {bulk.items.length} (kaydetmez, yalnızca ölçer)…</div>}
                <label style={{ fontSize: '0.78rem', color: '#475569', display: 'flex', gap: '5px', alignItems: 'center' }}><input type="checkbox" checked={!!bulk.onlyBad} onChange={(e) => setBulk((b) => ({ ...b, onlyBad: e.target.checked }))} /> Yalnız sorunlu olanları göster (sığmayan / cevabı bulunamayan)</label>
                {bulk.notes.map((t, i) => <div key={i} style={{ fontSize: '0.78rem', color: '#b45309', marginBottom: '3px' }}>⚠ {t}</div>)}
                <div style={{ overflowY: 'auto', flex: 1, border: '1px solid #e2e8f0', borderRadius: '8px', margin: '8px 0', minHeight: '140px' }}>
                  {(() => { bulkLogMap.current = new Map(bulk.log.map((l) => [l.n, l])); return null; })()}
                  {bulk.items.filter((it) => !bulk.onlyBad || it.qOver > 0 || it.sOver > 0 || !it.answer).map((it) => {
                    const lg = bulkLogMap.current.get(it.n);
                    return (
                      <div key={it.n} style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '5px 8px', fontSize: '0.78rem', borderBottom: '1px solid #f1f5f9', backgroundColor: lg ? (lg.ok ? '#f0fdf4' : '#fef2f2') : (bulk.savedMap && bulk.savedMap[it.n] ? '#f0fdf4' : 'transparent') }}>
                        <b style={{ width: '34px', color: '#2563eb' }}>{it.n}</b>
                        <span style={{ width: '24px', fontWeight: 'bold', color: it.answer ? '#16a34a' : '#dc2626' }}>{it.answer || '?'}</span>
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
                        {it.fig && <span title="Metinde şekil/harita/grafik geçiyor; resmi eklemeniz gerekebilir">🖼?</span>}
                        {it.imgs && it.imgs.length > 0 && (it.missing.length
                          ? <span title={'Eksik resim dosyası: ' + it.missing.join(', ')} style={{ color: '#dc2626' }}>🖼 ⚠ {it.missing.length} eksik</span>
                          : <span title={it.imgs.map((x) => x.name).join(', ')} style={{ color: '#16a34a' }}>🖼 {it.imgs.length}</span>)}
                        {it.qOver > 0 && <span style={{ color: '#dc2626', fontWeight: 'bold' }} title="Soru sayfadan taşıyor">⚠ soru sığmıyor (+{Math.ceil(it.qOver / MM_PX)} mm)</span>}
                        {it.sOver > 0 && <span style={{ color: '#dc2626', fontWeight: 'bold' }} title="Çözüm sayfadan taşıyor">⚠ çözüm sığmıyor (+{Math.ceil(it.sOver / MM_PX)} mm)</span>}
                        {it.saved && <span style={{ color: '#16a34a', fontWeight: 'bold' }}>✓ havuza kaydedildi</span>}
                        {it.fixed && !it.saved && !(it.qOver > 0 || it.sOver > 0) && <span style={{ color: '#16a34a' }}>✓ düzeltildi</span>}
                        {!it.saved && (it.qOver > 0 || it.sOver > 0 || !it.answer) && !bulk.running && !bulk.checking && <button style={{ ...tbBtn(false), height: '24px', padding: '0 8px' }} onClick={() => startEdit(it)}>✎ Düzenle</button>}
                        {lg && !lg.ok && <span style={{ color: '#dc2626' }}>{'✗ ' + lg.msg}</span>}
                        {bulk.savedMap && bulk.savedMap[it.n] && <span style={{ color: '#16a34a', fontWeight: 'bold' }}>✓ havuzda{bulk.lastSaved === it.n ? ' ← son kaydedilen' : ''}</span>}
                      </div>
                    );
                  })}
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.8rem' }}>
                  <span>Aralık:</span>
                  <input type="number" min={1} max={bulk.items.length} value={bulk.from} disabled={bulk.running} onChange={(e) => setBulk((b) => ({ ...b, from: Number(e.target.value) }))} style={{ width: '70px', height: '30px' }} />
                  <span>–</span>
                  <input type="number" min={1} max={bulk.items.length} value={bulk.to} disabled={bulk.running} onChange={(e) => setBulk((b) => ({ ...b, to: Number(e.target.value) }))} style={{ width: '70px', height: '30px' }} />
                  <span style={{ color: '#64748b' }}>Grup: <b>{batchName.trim() || '(sağdan girin)'}</b></span>
                  <span style={{ color: '#64748b' }}>Sayfa (cm):</span>
                  <input type="text" inputMode="decimal" value={wInput} disabled={bulk.running || bulk.checking} onChange={(e) => setWInput(e.target.value)} onBlur={() => commitSize('w')} style={{ width: '52px', height: '30px' }} title="Sayfa genişliği" />
                  <span>×</span>
                  <input type="text" inputMode="decimal" value={hInput} disabled={bulk.running || bulk.checking} onChange={(e) => setHInput(e.target.value)} onBlur={() => commitSize('h')} style={{ width: '52px', height: '30px' }} title="Sayfa yüksekliği (sığmayanlar için büyütüp yeniden kontrol edin)" />
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.8rem', marginTop: '8px' }}>
                  <span>Bağlı soru grupları:</span>
                  <input type="text" value={bulk.groups || ''} disabled={bulk.running} onChange={(e) => setBulk((b) => ({ ...b, groups: e.target.value }))} placeholder="650-651, 652-653, 654-656, 657-659" style={{ flex: '1 1 280px', height: '30px' }} title="Ortak metne bağlı soruların liste numaraları. Virgülle ayırın. Boş = hepsi tek soru." />
                  {(() => { const g = parseBulkGroups(bulk.groups); const n = new Set(Object.values(g.map)).size; return g.bad.length ? <span style={{ color: '#dc2626' }}>Hatalı: {g.bad.join(', ')}</span> : (n ? <span style={{ color: '#16a34a' }}>{n} grup</span> : null); })()}
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.8rem', marginTop: '8px' }}>
                  <span>Numara seçimi:</span>
                  <input type="text" value={bulk.pick || ''} disabled={bulk.running} onChange={(e) => setBulk((b) => ({ ...b, pick: e.target.value }))} placeholder="1, 3, 59, 62-65  (doluysa Aralık yerine bunlar kaydedilir)" style={{ flex: '1 1 280px', height: '30px' }} title="Aynı kazanımdaki soruların numaralarını virgülle yazın; sağdan o kazanımı seçip kaydedin, sonra sıradaki kazanım grubuna geçin." />
                  {(() => { const k = parsePick(bulk.pick, bulk.items.length); return k.bad.length ? <span style={{ color: '#dc2626' }}>Hatalı: {k.bad.join(', ')}</span> : (k.list ? <span style={{ color: '#16a34a' }}>{k.list.length} soru seçili</span> : null); })()}
                </div>
                {bulk.savedMap && Object.keys(bulk.savedMap).length > 0 && (
                  <div style={{ marginTop: '6px', fontSize: '0.8rem', color: '#16a34a' }}>
                    Havuza kaydedilen: <b>{Object.keys(bulk.savedMap).length}</b> / {bulk.items.length} · son kaydedilen: <b>{bulk.lastSaved}</b>
                    {(() => { const miss = []; for (let k = 1; k <= bulk.items.length; k++) if (!bulk.savedMap[k]) miss.push(k); return miss.length && miss.length <= 30 ? <span style={{ color: '#64748b' }}> · kalan: {miss.join(', ')}</span> : null; })()}
                  </div>
                )}
                {bulk.running && <div style={{ marginTop: '8px', fontSize: '0.85rem' }}>⏳ {bulk.done} / {(parsePick(bulk.pick, bulk.items.length).list || { length: Math.min(bulk.items.length, bulk.to) - Math.max(1, bulk.from) + 1 }).length} işleniyor… (sekmeyi kapatmayın)</div>}
                {bulk.finished && <div style={{ marginTop: '8px', fontSize: '0.85rem', fontWeight: 'bold' }}>Bitti: {bulk.log.filter((l) => l.ok).length} kaydedildi, {bulk.log.filter((l) => !l.ok).length} atlandı.</div>}
                <div style={{ marginTop: '12px', display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  {bulk.running
                    ? <button style={{ ...tbBtn(false), height: '34px' }} onClick={() => { bulkStop.current = true; }}>Durdur</button>
                    : bulk.checking
                    ? <button style={{ ...tbBtn(false), height: '34px' }} onClick={() => { bulkStop.current = true; }}>Kontrolü durdur</button>
                    : <>
                      <button style={{ ...tbBtn(false), height: '34px' }} onClick={() => setBulk(null)}>Kapat</button>
                      <button style={{ ...tbBtn(false), height: '34px' }} onClick={() => setBulk((x) => ({ ...x, hidden: true }))} title="Pencereyi geçici gizler; liste ve kontrol sonuçları kaybolmaz. Sağdan Ders/Konu/Kazanım seçebilirsiniz.">Kazanım seçmek için gizle</button>
                      <button style={{ ...tbBtn(false), height: '34px' }} onClick={() => runPrecheck(bulk.items)}>Sığmayı yeniden kontrol et</button>
                      <button style={{ ...tbBtn(true), height: '34px', backgroundColor: '#2563eb', color: '#fff' }} onClick={runBulk}>{parsePick(bulk.pick, bulk.items.length).list ? 'Seçili soruları havuza kaydet' : 'Seçili aralığı havuza kaydet'}</button>
                    </>}
                </div>
              </>
            )}
          </div>
        </div>
        </>
      )}
      <div style={{ position: 'sticky', top: 0, zIndex: 20, backgroundColor: '#fff', borderBottom: '1px solid #e2e8f0', padding: '12px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
        <h2 style={{ margin: 0, fontSize: '1.15rem' }}>
          {isEdit ? `✏️ Soruyu Düzenle (#${editRow.id})` : '✏️ Soru Yaz'} {savedCount > 0 && <span style={{ fontSize: '0.8rem', color: '#16a34a' }}>({savedCount} soru eklendi)</span>}
        </h2>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {(qOverflow || (solHasText && sOverflow)) && <span style={{ color: '#dc2626', fontSize: '0.8rem', fontWeight: 'bold' }}>⚠ Metin sayfaya sığmıyor</span>}
          <button onClick={handleSave} disabled={saving}
            style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', backgroundColor: saving ? '#94a3b8' : '#2563eb', color: '#fff', fontWeight: 'bold', cursor: saving ? 'not-allowed' : 'pointer' }}>
            {saving ? 'Kaydediliyor...' : (isEdit ? 'Değişiklikleri Kaydet' : 'Havuza Kaydet')}
          </button>
          {!saving && <button onClick={onClose} style={{ padding: '8px 12px', borderRadius: '6px', border: '1px solid #cbd5e1', backgroundColor: '#f1f5f9', cursor: 'pointer' }}>Kapat</button>}
        </div>
      </div>

      <div style={{ display: 'flex', gap: '20px', padding: '16px 20px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {/* SOL: araç çubuğu + soru sayfası + çözüm sayfası */}
        <div style={{ flex: '1 1 640px', minWidth: 0 }}>
          <div style={{ position: 'sticky', top: '62px', zIndex: 15, backgroundColor: '#f1f3f5', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '4px 10px', marginBottom: '14px' }}>
            {/* InDesign kontrol paneli gibi: iki sıra, simgeli alanlar (açıklama için üzerine gelin) */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'flex-start', padding: '2px 0' }}>
              {/* Yazı tipi + biçim */}
              <div style={gcol}>
                <select title="Yazı tipi" style={{ ...tbSelect, width: '150px', height: '26px' }} value={curFont}
                  onChange={(e) => { if (!ed) return; if (e.target.value) ed.chain().focus().setFontFamily(e.target.value).run(); else ed.chain().focus().unsetFontFamily().run(); }}>
                  <option value="">Yazı tipi</option>
                  {FONTS.map((f) => <option key={f} value={f}>{f}</option>)}
                </select>
                <div style={{ display: 'flex', gap: '1px' }}>
                  <button title="Kalın" onMouseDown={keep} onClick={() => ed && ed.chain().focus().toggleBold().run()} style={{ ...iconBtn(ed && ed.isActive('bold')), fontWeight: 'bold', fontSize: '0.95rem' }}>B</button>
                  <button title="İtalik" onMouseDown={keep} onClick={() => ed && ed.chain().focus().toggleItalic().run()} style={{ ...iconBtn(ed && ed.isActive('italic')), fontStyle: 'italic', fontFamily: 'Georgia, serif', fontSize: '0.95rem' }}>I</button>
                  <button title="Altı çizili" onMouseDown={keep} onClick={() => ed && ed.chain().focus().toggleUnderline().run()} style={{ ...iconBtn(ed && ed.isActive('underline')), textDecoration: 'underline', fontSize: '0.95rem' }}>U</button>
                  <button title="Üst simge" onMouseDown={keep} onClick={() => ed && ed.chain().focus().toggleSuperscript().run()} style={{ ...iconBtn(ed && ed.isActive('superscript')), fontSize: '0.8rem' }}>T<sup style={{ fontSize: '0.6em' }}>1</sup></button>
                  <button title="Alt simge (indis)" onMouseDown={keep} onClick={() => ed && ed.chain().focus().toggleSubscript().run()} style={{ ...iconBtn(ed && ed.isActive('subscript')), fontSize: '0.8rem' }}>T<sub style={{ fontSize: '0.6em' }}>1</sub></button>
                </div>
              </div>
              {/* Punto, satır arası, harf arası */}
              <div style={gcol}>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <IconField icon={ICONS.size} title="Yazı boyutu (pt)" value={curSizePt === '' ? null : Number(curSizePt)} onEnterDone={refocus}
                    onCommit={(v) => { if (!ed) return; if (v == null) ed.chain().unsetFontSize().run(); else ed.chain().setFontSize(`${(v * PX_PER_PT).toFixed(2)}px`).run(); }} />
                  <IconField icon={ICONS.leading} title="Satır aralığı / leading (pt). Boş = otomatik" value={pa.leading == null ? null : pa.leading} onEnterDone={refocus} onCommit={(v) => setPara('leading', v)} />
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <IconField icon={ICONS.tracking} step={10} title="Harf aralığı / tracking (1/1000 em). 0 veya boş = normal; negatif sıkıştırır" value={curTracking == null ? null : curTracking} onEnterDone={refocus}
                    onCommit={(v) => { if (!ed) return; if (v == null || v === 0) ed.chain().unsetLetterSpacing().run(); else ed.chain().setLetterSpacing(v).run(); }} />
                  <span style={{ display: 'inline-flex', gap: '1px' }}>
                    <button title="Geri al" onMouseDown={keep} onClick={() => ed && ed.chain().focus().undo().run()} style={{ ...iconBtn(false), fontSize: '1rem' }}>↶</button>
                    <button title="Yinele" onMouseDown={keep} onClick={() => ed && ed.chain().focus().redo().run()} style={{ ...iconBtn(false), fontSize: '1rem' }}>↷</button>
                  </span>
                </div>
              </div>
              {sepV}
              {/* Alt çizgi ayarı */}
              <div style={gcol}>
                <IconField icon={ICONS.ulW} step={0.25} title="Alt çizgi kalınlığı (pt). Altı çizili metnin üstündeyken değiştirin; boş = 0,5 pt" value={ulOn ? (ulAttrs.ulWeight != null ? ulAttrs.ulWeight : UL_DEFAULT_W) : null} onEnterDone={refocus} onCommit={(v) => setUl('ulWeight', v)} />
                <IconField icon={ICONS.ulO} step={0.5} title="Alt çizgi ofseti (pt): metinden ne kadar aşağıda dursun. Boş = 2,5 pt" value={ulOn ? (ulAttrs.ulOffset != null ? ulAttrs.ulOffset : UL_DEFAULT_O) : null} onEnterDone={refocus} onCommit={(v) => setUl('ulOffset', v)} />
              </div>
              {sepV}
              {/* Hizalama (InDesign gibi 2 x 4) */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 28px)', gridTemplateRows: '26px 26px', gap: '2px' }}>
                {[['left', 'Sola yasla'], ['center', 'Ortala'], ['right', 'Sağa yasla'], ['j', 'İki yana yasla (son satır solda)'], ['jc', 'İki yana yasla (son satır ortada)'], ['jr', 'İki yana yasla (son satır sağda)'], ['ja', 'Tüm satırları iki yana yasla']].map(([k, tt]) => (
                  <button key={k} title={tt} onMouseDown={keep} onClick={() => setAlign(k)} style={iconBtn(alignKind === k)}><AlignIcon kind={k} /></button>
                ))}
              </div>
              {sepV}
              {/* Girintiler */}
              <div style={{ display: 'grid', gridTemplateColumns: 'auto auto', gridTemplateRows: '26px 26px', gap: '2px 8px' }}>
                <IconField icon={ICONS.indL} title="Soldan girinti (mm)" value={pa.indentLeft == null ? 0 : pa.indentLeft} onEnterDone={refocus} onCommit={(v) => setPara('indentLeft', v)} />
                <IconField icon={ICONS.first} title="İlk satır girintisi (mm). Negatif değer = asılı girinti" value={pa.firstLine == null ? 0 : pa.firstLine} onEnterDone={refocus} onCommit={(v) => setPara('firstLine', v)} />
                <IconField icon={ICONS.indR} title="Sağdan girinti (mm)" value={pa.indentRight == null ? 0 : pa.indentRight} onEnterDone={refocus} onCommit={(v) => setPara('indentRight', v)} />
                <span />
              </div>
              {sepV}
              {/* Paragraf aralıkları */}
              <div style={gcol}>
                <IconField icon={ICONS.before} title="Paragraftan önce boşluk (mm)" value={pa.spaceBefore == null ? 0 : pa.spaceBefore} onEnterDone={refocus} onCommit={(v) => setPara('spaceBefore', v)} />
                <IconField icon={ICONS.after} title="Paragraftan sonra boşluk (mm)" value={pa.spaceAfter == null ? 1 : pa.spaceAfter} onEnterDone={refocus} onCommit={(v) => setPara('spaceAfter', v)} />
              </div>
              {sepV}
              {/* Sekme, tireleme, şıklar */}
              <div style={{ ...gcol, position: 'relative' }}>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <button title="Sekmeler paneli: durak ekle / sağa hizalı sekme (cetvel)" onMouseDown={keep} onClick={() => setShowTabs((v) => !v)} style={{ ...iconBtn(showTabs || (pa.tabs && pa.tabs.length > 0)), width: '34px', border: '1px solid #cbd5e1' }}>{ICONS.tab}</button>
                  <label title="Kelimeleri satır sonunda hecelerine böl (Türkçe dil kuralıyla, tarayıcı destekliyorsa)" style={{ fontSize: '0.75rem', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <input type="checkbox" checked={hyph} onChange={(e) => setHyph(e.target.checked)} /> Tireleme
                  </label>
                </div>
                <button title="Seçili şık satırlarını asılı girintiye çevirir (7 mm), A) ile metin arasına sekme koyar" onMouseDown={keep} onClick={hangOptions} style={{ ...tbBtn(false), height: '26px', fontSize: '0.75rem' }}>Şıkları hizala</button>
              </div>
            </div>
            {showTabs && <TabsPanel value={pa.tabs} widthMm={availMm} onCommit={(arr) => setPara('tabs', arr)} onClose={() => setShowTabs(false)} />}
            {/* Satır 3: ekle */}
            <div style={rowStyle}>
              <span style={rowTag} title="Ekle">+</span>
              <button title="İmlecin olduğu yere kesir ekle (eklenmiş kesire çift tıklayınca düzenlenir)" onMouseDown={keep} onClick={() => { const r = askFraction(null, false); if (r && (r.num.length || r.den.length)) ed.chain().focus().insertContent({ type: 'fraction', attrs: r }).run(); }} style={tbBtn(false)}>➗ Kesir</button>
              <button title="Tam sayılı kesir (örn. 2 ¾). Çift tıklayınca düzenlenir" onMouseDown={keep} onClick={() => { const r = askFraction(null, true); if (r && (r.num.length || r.den.length)) ed.chain().focus().insertContent({ type: 'fraction', attrs: r }).run(); }} style={tbBtn(false)}>2¾ Tam sayılı</button>
              <button title="Karekök: seçili yazıyı kökün içine alır; seçim yoksa boş kök açar, içine yazın (içine kesir, üs de konabilir)" onMouseDown={keep} onClick={() => insertSqrt(ed)} style={tbBtn(false)}>√ Karekök</button>
              <button title="n. dereceden kök (örn. küp kök için 3 yazın)" onMouseDown={keep} onClick={() => { const n = window.prompt('Kök derecesi (örn. 3 = küp kök):', '3'); if (n && n.trim()) insertSqrt(ed, n.trim()); }} style={tbBtn(false)}>∛ n. kök</button>
              <button title="Mutlak değer |…|: seçili yazıyı içine alır" onMouseDown={keep} onClick={() => insertAbs(ed)} style={tbBtn(false)}>|x| Mutlak</button>
              <span style={{ position: 'relative', display: 'inline-block' }}>
                <button title="Matematik sembolleri (≤ ≥ ≠ π ° ∈ ∪ ∩ ...)" onMouseDown={keep} onClick={() => setShowSym((v) => !v)} style={tbBtn(showSym)}>Σ Semboller</button>
                {showSym && (
                  <div onMouseDown={keep} style={{ position: 'absolute', top: '32px', left: 0, zIndex: 50, width: '320px', padding: '10px', backgroundColor: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px', boxShadow: '0 6px 18px rgba(0,0,0,.15)' }}>
                    {SYMBOL_GROUPS.map((g) => (
                      <div key={g.label} style={{ marginBottom: '6px' }}>
                        <div style={{ fontSize: '0.68rem', color: '#94a3b8', marginBottom: '2px' }}>{g.label}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3px' }}>
                          {g.items.map((c) => (
                            <button key={c} onMouseDown={keep} onClick={() => ed.chain().focus().insertContent(c).run()} style={{ width: '28px', height: '28px', borderRadius: '5px', border: '1px solid #e2e8f0', backgroundColor: '#f8fafc', cursor: 'pointer', fontSize: '0.95rem' }}>{c}</button>
                          ))}
                        </div>
                      </div>
                    ))}
                    <button onMouseDown={keep} onClick={() => setShowSym(false)} style={{ marginTop: '2px', fontSize: '0.75rem', border: 'none', background: 'none', color: '#64748b', cursor: 'pointer' }}>Kapat</button>
                  </div>
                )}
              </span>
              <button title="İmlecin olduğu yere resim ekle" onMouseDown={keep} onClick={() => fileRef.current && fileRef.current.click()} style={tbBtn(false)}>🖼 Resim ekle</button>
              <input ref={fileRef} type="file" accept="image/*,.pdf,.svg" style={{ display: 'none' }} onChange={handleImageFile} />
              {imgSelected && (
                <NumField label="Resim gen." title="Resim genişliği (mm). Sayfa boyutu değişse de sabit kalır" width={52} unit="mm"
                  value={(() => { const a = ed.getAttributes('image'); return a.widthMm != null ? Math.round(a.widthMm * 10) / 10 : Math.round((a.width || 50) * availMm) / 100; })()}
                  onEnterDone={refocus} onCommit={(v) => { if (v > 0) ed.chain().updateAttributes('image', { widthMm: Math.min(v, Math.round(availMm)) }).run(); }} />
              )}
              <span style={{ position: 'relative', display: 'inline-block' }}>
                <button title="Tablo ekle" onMouseDown={keep} onClick={() => setShowTable((v) => !v)} style={tbBtn(showTable)}>▦ Tablo ekle</button>
                {showTable && (
                  <div style={{ position: 'absolute', top: '34px', left: 0, zIndex: 30, backgroundColor: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '10px', boxShadow: '0 4px 14px rgba(0,0,0,0.18)', display: 'flex', gap: '8px', alignItems: 'flex-end', whiteSpace: 'nowrap' }}>
                    <label style={{ fontSize: '0.75rem' }}>Satır<br /><input type="text" inputMode="numeric" value={tRows} onChange={(e) => setTRows(e.target.value)} style={{ width: '50px', height: '28px', boxSizing: 'border-box' }} /></label>
                    <label style={{ fontSize: '0.75rem' }}>Sütun<br /><input type="text" inputMode="numeric" value={tCols} onChange={(e) => setTCols(e.target.value)} style={{ width: '50px', height: '28px', boxSizing: 'border-box' }} /></label>
                    <button onMouseDown={keep} onClick={addTable} style={{ height: '28px', padding: '0 12px', borderRadius: '5px', border: 'none', backgroundColor: '#2563eb', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}>Ekle</button>
                    <div style={{ flexBasis: '100%', borderTop: '1px solid #e2e8f0', paddingTop: '8px', marginTop: '2px' }}>
                      <div style={{ fontSize: '0.72rem', color: '#64748b', marginBottom: '4px' }}>Hazır tablolar</div>
                      {TABLE_TEMPLATES.map((t) => (
                        <button key={t.key} title={t.hint} onMouseDown={keep} onClick={() => { insertTemplate(ed, t.key); setShowTable(false); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '5px 8px', marginBottom: '3px', borderRadius: '5px', border: '1px solid #e2e8f0', backgroundColor: '#f8fafc', cursor: 'pointer', fontSize: '0.78rem' }}>
                          <b>{t.label}</b> <span style={{ color: '#94a3b8' }}>· {t.hint}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </span>
              {!isEdit && <button title="500 sayfalık InDesign dosyasından (her sayfa bir soru) toplu aktarır" onMouseDown={keep} onClick={() => setBulk({ items: null })} style={tbBtn(false)}>📚 Toplu aktar</button>}
              <button title="Soru sayfasının sonuna A–E şık satırları ekler" onMouseDown={keep} onClick={insertOptions} style={tbBtn(false)}>＋ Şık ekle</button>
            </div>
            {/* Satır 4: tablo içindeyken */}
            {inTable && (
              <div style={{ ...rowStyle, borderTop: '1px dashed #cbd5e1', marginTop: '2px' }}>
                <span style={rowTag} title="Tablo">▦</span>
                {[['↑ Üste satır', (c) => c.addRowBefore()], ['↓ Alta satır', (c) => c.addRowAfter()], ['← Sola sütun', (c) => c.addColumnBefore()], ['→ Sağa sütun', (c) => c.addColumnAfter()],
                  ['Satırı sil', (c) => c.deleteRow()], ['Sütunu sil', (c) => c.deleteColumn()], ['Hücreleri birleştir', (c) => c.mergeCells()], ['Hücreyi böl', (c) => c.splitCell()], ['Tabloyu sil', (c) => c.deleteTable()]].map(([t, fn]) => (
                  <button key={t} onMouseDown={keep} onClick={doTable(fn)} style={tbBtn(false)}>{t}</button>
                ))}
              </div>
            )}
            {inTable && ti && (
              <div style={{ ...rowStyle, borderTop: '1px dashed #cbd5e1', marginTop: '2px' }}>
                <span style={rowTag} title="Tablo ayarları">⚙</span>
                <NumField label="Tablo gen." title="Tablonun toplam genişliği (mm); sütunlar eşit bölünür" width={50} unit="mm" value={ti.tableMm == null ? null : Math.round(ti.tableMm * 10) / 10} onEnterDone={refocus} onCommit={(v) => tblSetColW(v, true)} />
                <NumField label="Sütun gen." title="İmlecin olduğu sütunun genişliği (mm)" width={50} unit="mm" value={ti.colMm == null ? null : Math.round(ti.colMm * 10) / 10} onEnterDone={refocus} onCommit={(v) => tblSetColW(v, false)} />
                <NumField label="Satır yük." title="Seçili satırların en az yüksekliği (mm). Yazı sığmazsa hücre otomatik büyür. Boş/0 = otomatik" width={50} unit="mm" value={ti.rowH} onEnterDone={refocus} onCommit={(v) => tblSetRowH(v)} />
                <NumField label="Çerçeve" title="Çerçeve kalınlığı (pt). 0 = çerçevesiz" width={46} unit="pt" value={ti.bw} onEnterDone={refocus} onCommit={(v) => tblSetAttr('borderW', Math.min(6, Math.max(0, v == null ? 0.75 : v)))} />
                <label style={{ fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }} title="Sütun genişlikleri yazıya göre otomatik olur">
                  <input type="checkbox" checked={ti.fit} onMouseDown={keep} onChange={(e) => tblFit(e.target.checked)} />Genişlik yazıya göre
                </label>
                <button title="Elle verilen sütun genişliklerini sıfırlar (sayfaya eşit yayılır)" onMouseDown={keep} onClick={tblResetW} style={tbBtn(false)}>Genişliği sıfırla</button>
              </div>
            )}
            {inTable && ci && (
              <div style={{ ...rowStyle, borderTop: '1px dashed #cbd5e1', marginTop: '2px' }}>
                <span style={rowTag} title="Hücre (fareyle sürükleyerek birden fazla hücre seçebilirsiniz)">▢</span>
                <span style={{ fontSize: '0.72rem', color: '#475569' }}>Yazı yönü</span>
                {[[null, 'Aa →', 'Yatay yazı'], ['down', 'Aa ↓', 'Dikey: yukarıdan aşağı'], ['up', 'Aa ↑', 'Dikey: aşağıdan yukarı']].map(([v, t, tt]) => (
                  <button key={String(v)} title={tt} onMouseDown={keep} onClick={() => setCellAttrs(ed, { vt: v })} style={tbBtn((ci.vt || null) === v)}>{t}</button>
                ))}
                <span style={{ fontSize: '0.72rem', color: '#475569', marginLeft: '6px' }}>Hizala</span>
                {[[null, '⤒', 'Üste'], ['middle', '↕', 'Ortaya'], ['bottom', '⤓', 'Alta']].map(([v, t, tt]) => (
                  <button key={String(v)} title={'Dikey hizalama: ' + tt} onMouseDown={keep} onClick={() => setCellAttrs(ed, { va: v })} style={tbBtn((ci.va || null) === v)}>{t}</button>
                ))}
                <NumField label="Yan boşluk" title="Hücre içi sol/sağ boşluk (mm). Yazının çizgilere uzaklığı" width={44} unit="mm" step={0.5}
                  value={Array.isArray(ci.pad) ? Math.round(ci.pad[3] * 25.4 / 72 * 10) / 10 : null} onEnterDone={refocus}
                  onCommit={(v) => { const h = Math.max(0, (v == null ? 1.2 : v)) * 72 / 25.4; setCellAttrs(ed, (a) => { const o = Array.isArray(a.pad) ? a.pad : [1.4, 3.5, 1.4, 3.5]; return { pad: [o[0], h, o[2], h] }; }); }} />
                <NumField label="Üst/alt boşluk" title="Hücre içi üst/alt boşluk (mm)" width={44} unit="mm" step={0.5}
                  value={Array.isArray(ci.pad) ? Math.round(ci.pad[0] * 25.4 / 72 * 10) / 10 : null} onEnterDone={refocus}
                  onCommit={(v) => { const h = Math.max(0, (v == null ? 0.5 : v)) * 72 / 25.4; setCellAttrs(ed, (a) => { const o = Array.isArray(a.pad) ? a.pad : [1.4, 3.5, 1.4, 3.5]; return { pad: [h, o[1], h, o[3]] }; }); }} />
                <span style={{ fontSize: '0.72rem', color: '#475569', marginLeft: '6px' }}>Zemin</span>
                {[[null, 'Yok'], ['#e5e7eb', ''], ['#cbd5e1', ''], ['#fef3c7', ''], ['#dbeafe', ''], ['#dcfce7', ''], ['#fce7f3', '']].map(([c, t]) => (
                  <button key={String(c)} title={c ? 'Zemin rengi ' + c : 'Zemin yok'} onMouseDown={keep} onClick={() => setCellAttrs(ed, { shade: c })}
                    style={{ width: t ? 'auto' : '22px', height: '22px', padding: t ? '0 6px' : 0, fontSize: '0.7rem', borderRadius: '4px', cursor: 'pointer', border: (ci.shade || null) === c ? '2px solid #2563eb' : '1px solid #94a3b8', backgroundColor: c || '#fff' }}>{t}</button>
                ))}
              </div>
            )}
            {inTable && ci && (
              <div style={{ ...rowStyle, borderTop: '1px dashed #cbd5e1', marginTop: '2px' }}>
                <span style={rowTag} title="Hücre çizgileri">▤</span>
                <label style={{ fontSize: '0.72rem', color: '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>Uygula
                  <select value={bWhole ? 'w' : 's'} onChange={(e) => setBWhole(e.target.value === 'w')} style={{ height: '28px', borderRadius: '5px', border: '1px solid #cbd5e1', fontSize: '0.78rem' }}>
                    <option value="s">Seçili hücreler</option><option value="w">Tüm tablo</option>
                  </select>
                </label>
                <NumField label="Kalınlık" title="Çizgi kalınlığı (pt). 0 yazıp bir kenar düğmesine basarsanız o kenarın çizgisi kalkar" width={44} unit="pt" step={0.25} value={bWeight} onEnterDone={refocus} onCommit={(v) => setBWeight(Math.max(0, v == null ? 0.75 : v))} />
                {[['all', 'Tümü'], ['outer', 'Dış'], ['inner', 'İç'], ['h', 'Yatay'], ['v', 'Dikey'], ['top', 'Üst'], ['bottom', 'Alt'], ['left', 'Sol'], ['right', 'Sağ']].map(([m, t]) => (
                  <button key={m} title={t + ' çizgileri ' + (bWeight > 0 ? bWeight + ' pt çiz' : 'kaldır')} onMouseDown={keep} onClick={() => applyBorders(ed, m, bWeight, bWhole)} style={tbBtn(false)}>{t}</button>
                ))}
                <button title="Seçili hücrelerin (ya da tüm tablonun) bütün çizgilerini kaldırır" onMouseDown={keep} onClick={() => applyBorders(ed, 'none', 0, bWhole)} style={tbBtn(false)}>Çizgisiz</button>
                <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>İpucu: sütun/satır çizgisini fareyle tutup çekebilirsiniz</span>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px', fontSize: '0.8rem', color: '#475569' }}>
            <span title="Sayfa görünümünü büyüt/küçült (kaydedilen PDF'i etkilemez)">🔍 Görünüm</span>
            <button type="button" onClick={() => setZoom(zoom - 25)} style={tbBtn(false)} title="Küçült">−</button>
            <b style={{ minWidth: '44px', textAlign: 'center' }}>%{zoom}</b>
            <button type="button" onClick={() => setZoom(zoom + 25)} style={tbBtn(false)} title="Büyüt">+</button>
            <button type="button" onClick={() => setZoom(100)} style={{ ...tbBtn(false), fontSize: '0.75rem' }} title="Gerçek boyut (yaklaşık, ekranda 1 cm = 40 px)">%100</button>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', marginLeft: '8px' }}><input type="checkbox" checked={sideBySide} onChange={(e) => setSideBySide(e.target.checked)} /> Çözümü soru sayfasının yanına al</label>
          </div>
          <div style={{ display: 'flex', flexDirection: sideBySide ? 'row' : 'column', flexWrap: 'wrap', gap: '14px', alignItems: 'flex-start' }}>
          <div style={{ backgroundColor: '#eef2f7', borderRadius: '12px', padding: '16px', overflowX: 'auto', maxWidth: '100%', flex: '0 0 auto' }}>
            <div style={{ fontWeight: 'bold', fontSize: '0.85rem', marginBottom: '8px', color: active === 'q' ? '#2563eb' : '#475569' }}>
              Soru {qOverflow && <span style={{ color: '#dc2626' }}>⚠ sığmıyor</span>}
            </div>
            {zoomBox(<div ref={qPageRef} className="pq-page" lang="tr" style={pageStyle(qOverflow)}
              onMouseDown={clickBlank(qEditor, 'q')}>
              <EditorContent editor={qEditor} />
            </div>)}
          </div>

          <div style={{ backgroundColor: '#eef2f7', borderRadius: '12px', padding: '16px', overflowX: 'auto', maxWidth: '100%', flex: '0 0 auto' }}>
            <div style={{ fontWeight: 'bold', fontSize: '0.85rem', marginBottom: '8px', color: active === 's' ? '#2563eb' : '#475569' }}>
              💡 Çözüm <span style={{ fontWeight: 'normal', color: '#64748b' }}>(boş bırakırsanız çözüm sayfası oluşturulmaz)</span> {solHasText && sOverflow && <span style={{ color: '#dc2626' }}>⚠ sığmıyor</span>}
            </div>
            {zoomBox(<div ref={sPageRef} className="pq-page" lang="tr" style={pageStyle(solHasText && sOverflow)}
              onMouseDown={clickBlank(sEditor, 's')}>
              <EditorContent editor={sEditor} />
              {solHasText && answer && (
                <div style={{ position: 'absolute', right: `${PAD_X}px`, bottom: '14px', fontSize: '12px', fontFamily: 'Arial, Helvetica, sans-serif' }}>
                  {['A', 'B', 'C', 'D', 'E'].map((L) => (<span key={L}>|<span style={{ fontWeight: L === answer ? 'bold' : 'normal' }}>{L}</span></span>))}|
                </div>
              )}
            </div>)}
          </div>
          </div>
        </div>

        {/* SAĞ: standart alanlar */}
        <div style={{ flex: '0 0 320px', maxWidth: '100%' }}>
          <label style={{ ...lbl, marginTop: 0 }}>Grup Adı</label>
          <input list="pool-editor-groups" style={inp} value={batchName} onChange={(e) => setBatchName(e.target.value)} placeholder='Ör. "Biyoloji Kitabı 1"' />
          <datalist id="pool-editor-groups">{(existingGroups || []).map((g) => <option key={g} value={g} />)}</datalist>

          <CategoryPicker
            lessons={lessonCategories} topics={topics} outcomes={learningOutcomes}
            dersId={dersId} konuId={konuId} kazanimId={kazanimId}
            onChange={(v) => { setDersId(v.dersId); setKonuId(v.konuId); setKazanimId(v.kazanimId); }}
            onCreateLesson={onCreateLesson} onCreateTopic={onCreateTopic} onCreateOutcome={onCreateOutcome}
            labelStyle={lbl} selectStyle={inp}
          />

          {extras.map((x, i) => {
            const ks = topics.filter((t) => String(t.lesson_category_id) === String(x.dersId));
            const zs = learningOutcomes.filter((lo) => String(lo.topic_id) === String(x.konuId));
            return (
              <div key={i} style={{ marginTop: '10px', padding: '8px', border: '1px dashed #94a3b8', borderRadius: '8px', backgroundColor: '#f8fafc' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>
                  <span>Ek etiket {i + 1}</span>
                  <button type="button" onClick={() => setExtras((arr) => arr.filter((_, k) => k !== i))} style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 'bold' }}>✕ kaldır</button>
                </div>
                <select style={{ ...inp, marginBottom: '5px' }} value={x.dersId} onChange={(e) => updExtra(i, { dersId: e.target.value, konuId: '', kazanimId: '' })}>
                  <option value="">Ders seçin</option>
                  {lessonsUniq.map((lc) => <option key={lc.id} value={lc.id}>{lc.name}</option>)}
                </select>
                <select style={{ ...inp, marginBottom: '5px' }} value={x.konuId} disabled={!x.dersId} onChange={(e) => updExtra(i, { konuId: e.target.value, kazanimId: '' })}>
                  <option value="">{x.dersId ? 'Konu seçin' : 'Önce Ders seçin'}</option>
                  {ks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <select style={inp} value={x.kazanimId} disabled={!x.konuId} onChange={(e) => updExtra(i, { kazanimId: e.target.value })}>
                  <option value="">{x.konuId ? 'Kazanım seçin' : 'Önce Konu seçin'}</option>
                  {zs.map((lo) => <option key={lo.id} value={lo.id}>{lo.name}</option>)}
                </select>
              </div>
            );
          })}
          <button type="button" onClick={() => setExtras((arr) => [...arr, { dersId: '', konuId: '', kazanimId: '' }])}
            title="Aynı soru başka bir ders/konu/kazanımda da test üretiminde kullanılsın (ör. KPSS Tarih + MEB-AGS Tarih + TYT)"
            style={{ marginTop: '8px', width: '100%', padding: '7px', borderRadius: '6px', border: '1px dashed #2563eb', backgroundColor: '#fff', color: '#2563eb', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.8rem' }}>
            ＋ Başka ders / kazanımda da kullan
          </button>

          <label style={lbl}>Doğru Cevap</label>
          <select style={inp} value={answer} onChange={(e) => setAnswer(e.target.value)}>
            <option value="">Seçin</option>
            {['A', 'B', 'C', 'D', 'E'].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>

          <label style={lbl}>Soru Grubu Kodu (ortak metne bağlı sorular, opsiyonel)</label>
          <input style={inp} value={setCode} onChange={(e) => setSetCode(e.target.value)} placeholder="Boş = tek soru. Bağlı sorulara aynı kod (G1)" />

          <label style={lbl}>Sayfa boyutu (cm)</label>
          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <input type="text" inputMode="decimal" value={wInput} onChange={(e) => setWInput(e.target.value)} onBlur={() => commitSize('w')} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} style={inp} />
            <span>×</span>
            <input type="text" inputMode="decimal" value={hInput} onChange={(e) => setHInput(e.target.value)} onBlur={() => commitSize('h')} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} style={inp} />
          </div>
          <div style={{ marginTop: '16px' }}>
            <label style={lbl}>🔗 Bağlantılar (resim dosyaları)</label>
            {folderBar}
            {imgLinks.length === 0 && <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>Henüz resim yok.</div>}
            {imgLinks.map((l, i) => (
              <div key={i} onClick={() => selectLink(l)} title="Resmi seç. Dosya adını kopyalamak için sağdaki düğme" style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 8px', border: '1px solid #e2e8f0', borderRadius: '6px', marginBottom: '4px', cursor: 'pointer', fontSize: '0.78rem', backgroundColor: '#f8fafc' }}>
                <span style={{ color: '#64748b', flexShrink: 0 }}>{l.label}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 'bold', color: l.name ? '#1d4ed8' : '#94a3b8' }}>{l.name || '(dosya adı kayıtlı değil)'}</span>
                {l.name && folder.state === 'ready' && (() => { const st = linkStat[keyOfName(l.name)]; if (!st) return null; if (st === 'ok') return <span style={{ color: '#16a34a', flexShrink: 0 }} title="Klasördeki dosyayla aynı">✓ güncel</span>; if (st === 'missing') return <span style={{ color: '#dc2626', flexShrink: 0 }}>klasörde bulunamadı</span>; if (st === 'unknown') return <button onClick={(ev) => { ev.stopPropagation(); updateLinks(false, l); }} style={{ border: '1px solid #cbd5e1', borderRadius: '4px', background: '#fff', cursor: 'pointer', fontSize: '0.7rem', flexShrink: 0 }} title="Eski kayıt: karşılaştırılamadı. Klasördeki dosyayla yenilemek için tıklayın">karşılaştırılamadı · yenile</button>; return <button onClick={(ev) => { ev.stopPropagation(); updateLinks(false, l); }} style={{ border: '1px solid #f59e0b', borderRadius: '4px', background: '#fffbeb', color: '#b45309', cursor: 'pointer', fontSize: '0.7rem', flexShrink: 0 }}>klasörde değişmiş · Güncelle</button>; })()}
                {l.name && <button onClick={(ev) => { ev.stopPropagation(); try { navigator.clipboard.writeText(l.name); } catch (e2) { /* yoksay */ } }} style={{ border: '1px solid #cbd5e1', borderRadius: '4px', background: '#fff', cursor: 'pointer', fontSize: '0.7rem' }}>Kopyala</button>}
              </div>
            ))}
          </div>
          <div style={{ marginTop: '14px', fontSize: '0.75rem', color: '#64748b', lineHeight: 1.5 }}>
            İpucu: Yazı alanına tıklayıp yazın; üstteki araçlar imlecin bulunduğu sayfaya (Soru ya da Çözüm) uygulanır. “＋ Şık ekle” soru sayfasının sonuna A–E satırlarını açar.
          </div>
        </div>
      </div>
    </div>
  );
}
