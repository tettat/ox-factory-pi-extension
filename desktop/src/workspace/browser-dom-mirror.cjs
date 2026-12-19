'use strict';
const { randomUUID, createHash } = require('node:crypto');

function shortId(prefix = 'f') {
  return prefix + randomUUID().replace(/-/g, '').slice(0, 12);
}

// Guest-side rrweb-style DOM + CSSOM serializer, MutationObserver incremental patch queue,
// and Canvas pixel-change tracker. Runs inside the real Electron WebContentsView.
// Authority stays 100% on the desktop guest; the phone receives sanitized DOM+CSS+patches
// and sends back only user actions keyed by stable `nid`.
function buildDomMirrorRuntimeExpression() {
  return `(() => {
    const KEY = Symbol.for('ox.domMirror.v2');
    try { window.__oxWakeMirrorVisibility?.(); } catch {}
    if (window[KEY]?.ready) return { ok: true, existing: true };

    const SVG_NS = 'http://www.w3.org/2000/svg';
    const SKIP_TAGS = new Set(['SCRIPT', 'NOSCRIPT', 'BASE', 'TEMPLATE']);
    const URL_ATTRS = new Set(['src', 'href', 'poster', 'xlink:href', 'action']);

    const state = {
      ready: true,
      seq: 0,
      nodeToId: new WeakMap(),
      idToNode: new Map(),
      ops: [],
      canvasHashes: new WeakMap(),
      cssHashes: new Map(),
      mo: null,
      canvasTimer: null,
      dirtyTimer: null,
      probeCanvas: null,
      probeCtx: null,
      maxNodes: 12000
    };

    const getId = (node) => {
      let id = state.nodeToId.get(node);
      if (!id) {
        id = ++state.seq;
        state.nodeToId.set(node, id);
      }
      state.idToNode.set(id, node);
      return id;
    };

    const pokeDirty = () => {
      if (state.dirtyTimer) return;
      state.dirtyTimer = setTimeout(() => {
        state.dirtyTimer = null;
        try {
          if (typeof window.__oxMirrorDirty === 'function') window.__oxMirrorDirty('1');
        } catch {}
      }, 60);
    };

    const resolveUrl = (raw, base) => {
      if (typeof raw !== 'string') return '';
      const v = raw.trim();
      if (!v || v.startsWith('data:') || v.startsWith('#') || v.startsWith('mailto:') || v.startsWith('tel:')) return v;
      if (/^javascript:/i.test(v)) return '#';
      try {
        return new URL(v, base || document.baseURI || location.href).href;
      } catch {
        return v;
      }
    };

    const inlineBlobOrLocalImage = (img) => {
      try {
        const src = img.currentSrc || img.getAttribute('src') || '';
        if (!src) return null;
        const abs = resolveUrl(src);
        const needInline = abs.startsWith('blob:') || /^https?:\\/\\/(?:127\\.|localhost\\b|\\[::1\\]|10\\.|192\\.168\\.)/i.test(abs);
        if (!needInline || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return abs;
        const maxSide = 640;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const cv = document.createElement('canvas');
        cv.width = w; cv.height = h;
        const ctx = cv.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        return cv.toDataURL('image/webp', 0.8);
      } catch {
        return null;
      }
    };

    const probeCanvasPixels = (cv) => {
      try {
        const w = cv.width | 0, h = cv.height | 0;
        if (w <= 0 || h <= 0) return { hash: '', blank: true, tainted: false };
        if (!state.probeCanvas) {
          state.probeCanvas = document.createElement('canvas');
          state.probeCanvas.width = 16; state.probeCanvas.height = 16;
          state.probeCtx = state.probeCanvas.getContext('2d', { willReadFrequently: true });
        }
        state.probeCtx.clearRect(0, 0, 16, 16);
        state.probeCtx.drawImage(cv, 0, 0, 16, 16);
        const d = state.probeCtx.getImageData(0, 0, 16, 16).data;
        let h1 = 2166136261 >>> 0;
        let nonZeroAlpha = 0;
        for (let i = 0; i < d.length; i++) {
          h1 ^= d[i];
          h1 = Math.imul(h1, 16777619) >>> 0;
          if ((i & 3) === 3 && d[i] > 0) nonZeroAlpha++;
        }
        return { hash: w + 'x' + h + ':' + h1.toString(16), blank: nonZeroAlpha === 0, tainted: false };
      } catch {
        return { hash: 'tainted:' + (cv.width | 0) + 'x' + (cv.height | 0), blank: false, tainted: true };
      }
    };

    const hashCanvas = (cv) => probeCanvasPixels(cv).hash;

    const captureCanvasInline = (cv) => {
      try {
        const w = cv.width | 0, h = cv.height | 0;
        if (w <= 0 || h <= 0) return null;
        const maxSide = 2200;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        if (scale < 1) {
          const tmp = document.createElement('canvas');
          tmp.width = Math.max(1, Math.round(w * scale));
          tmp.height = Math.max(1, Math.round(h * scale));
          tmp.getContext('2d').drawImage(cv, 0, 0, tmp.width, tmp.height);
          return tmp.toDataURL('image/webp', 0.90);
        }
        return cv.toDataURL('image/webp', 0.90);
      } catch {
        return null; // tainted canvas — desktop will fallback to CDP clip
      }
    };

    const isCanvasViewportVisible = (el, r) => {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1;
      const vh = window.innerHeight || document.documentElement.clientHeight || 1;
      if (r.width < 2 || r.height < 2) return false;
      if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) return false;
      try {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.01) return false;
      } catch {}
      return true;
    };

    const isFullscreenTransparentOverlay = (el, r) => {
      const vw = window.innerWidth || document.documentElement.clientWidth || 1;
      const vh = window.innerHeight || document.documentElement.clientHeight || 1;
      if (r.width >= vw * 0.9 && r.height >= vh * 0.9) {
        try {
          if (getComputedStyle(el).pointerEvents === 'none') return true;
        } catch {}
      }
      return false;
    };

    const sanitizeAttr = (el, name, val) => {
      const low = name.toLowerCase();
      if (low.startsWith('on')) return null;
      if (low === 'srcdoc' || low === 'nonce' || low === 'integrity' || low === 'crossorigin') return null;
      if (el.tagName === 'LINK') {
        const rel = (el.getAttribute('rel') || '').toLowerCase();
        if (rel.includes('preload') || rel.includes('modulepreload') || rel.includes('prefetch') || rel.includes('stylesheet')) return null;
      }
      if (low === 'srcset') {
        // Rewrite relative URLs inside srcset
        return String(val || '').split(',').map(part => {
          const p = part.trim();
          if (!p) return '';
          const sp = p.split(/\\s+/);
          sp[0] = resolveUrl(sp[0]);
          return sp.join(' ');
        }).filter(Boolean).join(', ');
      }
      if (URL_ATTRS.has(low)) {
        if (el.tagName === 'IMG' && low === 'src') {
          const inlined = inlineBlobOrLocalImage(el);
          if (inlined) return inlined;
        }
        return resolveUrl(val);
      }
      return String(val ?? '');
    };

    let serializedCount = 0;
    const serializeNode = (node, depth = 0, canvasesOut = null) => {
      if (!node || depth > 48 || serializedCount >= state.maxNodes) return null;
      if (node.nodeType === Node.TEXT_NODE) {
        const txt = node.nodeValue || '';
        if (!txt) return null;
        // Skip whitespace-only text inside head/table/html to keep payload lean
        const ptag = node.parentElement?.tagName;
        if (ptag === 'HEAD' || ptag === 'HTML' || ptag === 'STYLE') return null;
        serializedCount++;
        return [3, getId(node), txt];
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return null;
      const el = node;
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return null;
      if (tag === 'STYLE') return null; // CSS is extracted via CSSOM
      if (tag === 'LINK') {
        const rel = (el.getAttribute('rel') || '').toLowerCase();
        if (rel.includes('stylesheet') || rel.includes('preload') || rel.includes('modulepreload') || rel.includes('icon')) return null;
      }

      const nid = getId(el);
      serializedCount++;
      const isSvg = el.namespaceURI === SVG_NS;
      const attrs = {};
      if (el.attributes) {
        for (let i = 0; i < el.attributes.length; i++) {
          const a = el.attributes[i];
          const clean = sanitizeAttr(el, a.name, a.value);
          if (clean !== null) attrs[a.name] = clean;
        }
      }
      if (tag === 'IMG' && !attrs.src && el.currentSrc) {
        const inlined = inlineBlobOrLocalImage(el);
        if (inlined) attrs.src = inlined;
      }
      if (tag === 'DIALOG' && el.hasAttribute('open')) {
        try { if (el.matches(':modal')) attrs['data-ox-modal'] = '1'; } catch {}
      }
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        const t = (el.getAttribute('type') || el.type || '').toLowerCase();
        if (t === 'checkbox' || t === 'radio') {
          if (el.checked) attrs['data-ox-checked'] = '1';
        } else if (tag === 'SELECT') {
          attrs['data-ox-value'] = String(el.value ?? '');
        } else {
          attrs['data-ox-value'] = String(el.value ?? '');
        }
      }
      if (tag === 'CANVAS') {
        const r = el.getBoundingClientRect();
        const isVis = isCanvasViewportVisible(el, r);
        const cw = Math.max(1, Math.round(r.width || el.width || 1));
        const ch = Math.max(1, Math.round(r.height || el.height || 1));
        if (isVis && (!canvasesOut || canvasesOut.length < 24)) {
          const probe = probeCanvasPixels(el);
          if (probe.hash) state.canvasHashes.set(el, probe.hash);
          // Only capture non-blank 2D/WebGL canvases (transparent alpha preserved!) or tainted canvases via CDP.
          // Never CDP-clip blank/unpainted canvases: opaque compositor rectangles would paint backgrounds over DOM.
          if (!probe.blank || probe.tainted) {
            const inlineImg = probe.tainted ? null : captureCanvasInline(el);
            if (canvasesOut) {
              canvasesOut.push({
                nid,
                w: cw,
                h: ch,
                rect: { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, width: cw, height: ch },
                image: inlineImg,
                tainted: probe.tainted
              });
            }
          }
        }
        attrs['data-ox-canvas'] = '1';
        return [1, nid, 'canvas', attrs, [], 0];
      }

      const children = [];
      for (let ch = el.firstChild; ch; ch = ch.nextSibling) {
        const s = serializeNode(ch, depth + 1, canvasesOut);
        if (s) children.push(s);
      }
      return [1, nid, isSvg ? tag : tag.toLowerCase(), attrs, children, isSvg ? 1 : 0];
    };

    const rewriteCssUrls = (cssText, base) => {
      if (!cssText) return '';
      return cssText.replace(/url\\(\\s*(['"]?)([^)'"\\s]+)\\1\\s*\\)/gi, (m, q, u) => {
        if (!u || u.startsWith('data:') || u.startsWith('#') || /^https?:\\/\\//i.test(u)) return m;
        const abs = resolveUrl(u, base);
        return 'url("' + abs.replace(/"/g, '%22') + '")';
      });
    };

    const isPublicHttpsUrl = (u) => {
      if (typeof u !== 'string' || !/^https:\\/\\//i.test(u)) return false;
      if (/^https:\\/\\/(?:127\\.|localhost\\b|\\[::1\\]|10\\.|192\\.168\\.|172\\.(?:1[6-9]|2\\d|3[01])\\.)/i.test(u)) return false;
      return true;
    };

    const collectCss = () => {
      const sheets = [];
      const externalLinks = [];
      const seenHrefs = new Set();
      const seenTexts = new Set();
      const addSheet = (sheet, idx) => {
        const href = sheet.href || '';
        // Public HTTPS CDN stylesheets load directly in phone WebView with native HTTP cache
        // instead of bloating JSON payloads by 10-17MB (e.g. Feishu / Jimeng CDN bundles).
        if (href && isPublicHttpsUrl(href)) {
          if (!seenHrefs.has(href)) {
            seenHrefs.add(href);
            externalLinks.push({ id: 'x' + idx, href });
          }
          return;
        }
        try {
          const rules = sheet.cssRules;
          if (!rules) return;
          const base = href || document.baseURI || location.href;
          let text = '';
          for (let i = 0; i < rules.length; i++) {
            const rt = rules[i].cssText;
            // Skip huge embedded base64 blobs (>64KB) to keep wire frames lean
            if (rt.length > 65536 && rt.includes('data:')) continue;
            text += rt + '\\n';
          }
          text = rewriteCssUrls(text, base);
          const trimmed = text.trim();
          if (trimmed) {
            const sig = trimmed.length + ':' + trimmed.slice(0, 120) + ':' + trimmed.slice(-120);
            if (!seenTexts.has(sig)) {
              seenTexts.add(sig);
              sheets.push({ id: 's' + idx, href, text: trimmed });
            }
          }
        } catch {
          if (href && !seenHrefs.has(href)) {
            seenHrefs.add(href);
            externalLinks.push({ id: 'x' + idx, href });
          }
        }
      };
      try {
        for (let i = 0; i < document.styleSheets.length; i++) {
          addSheet(document.styleSheets[i], i);
        }
      } catch {}
      try {
        if (Array.isArray(document.adoptedStyleSheets)) {
          document.adoptedStyleSheets.forEach((sh, j) => addSheet(sh, 'a' + j));
        }
      } catch {}
      try {
        if (document.querySelector('dialog')) {
          sheets.push({
            id: '__ox_dialog_modal',
            href: '',
            text: 'dialog[data-ox-modal="1"]{position:fixed !important;inset:0 !important;z-index:2147483640 !important;box-shadow:0 0 0 100vmax rgba(0,0,0,0.56) !important;}'
          });
        }
      } catch {}
      return { sheets, externalLinks };
    };

    const cssSignature = (css) => {
      const parts = [];
      for (const s of (css.sheets || [])) parts.push(s.id + ':' + s.text.length + ':' + s.text.slice(0, 48) + ':' + s.text.slice(-48));
      for (const l of (css.externalLinks || [])) parts.push('L:' + l.href);
      return parts.join('|');
    };

    const htmlAttrs = () => {
      const out = {};
      if (document.documentElement?.attributes) {
        for (const a of document.documentElement.attributes) {
          if (!a.name.toLowerCase().startsWith('on')) out[a.name] = a.value;
        }
      }
      return out;
    };

    const captureFull = () => {
      state.ops = [];
      serializedCount = 0;
      const canvases = [];
      const bodyTree = document.body ? serializeNode(document.body, 0, canvases) : null;
      const css = collectCss();
      state.lastCssSig = cssSignature(css);
      return {
        title: document.title || '',
        baseUrl: document.baseURI || location.href,
        viewport: {
          width: window.innerWidth || document.documentElement.clientWidth || 1,
          height: window.innerHeight || document.documentElement.clientHeight || 1,
          scrollX: window.scrollX || 0,
          scrollY: window.scrollY || 0
        },
        htmlAttrs: htmlAttrs(),
        css,
        tree: bodyTree,
        canvases
      };
    };

    const drainOps = () => {
      const ops = state.ops;
      state.ops = [];
      // Check if any <style> / CSSOM / external stylesheet changed
      let cssChanged = null;
      const css = collectCss();
      const sig = cssSignature(css);
      if (sig !== state.lastCssSig) {
        state.lastCssSig = sig;
        cssChanged = css;
      }
      return { ops, css: cssChanged, title: document.title || '' };
    };

    // MutationObserver capturing incremental rrweb patches
    const findPrevSerializedSiblingId = (node) => {
      let prev = node.previousSibling;
      while (prev) {
        const pid = state.nodeToId.get(prev);
        if (pid) return pid;
        prev = prev.previousSibling;
      }
      return 0;
    };

    const mo = new MutationObserver((mutations) => {
      let addedAny = false;
      const batchAdded = new Set();
      const hasAddedAncestor = (node) => {
        let p = node.parentNode;
        while (p) {
          if (batchAdded.has(p)) return true;
          p = p.parentNode;
        }
        return false;
      };
      for (const m of mutations) {
        if (m.type === 'childList') {
          const target = m.target;
          if (target.tagName === 'STYLE' || target.tagName === 'HEAD') {
            addedAny = true;
            continue;
          }
          const parentId = state.nodeToId.get(target);
          if (!parentId) continue;
          for (const rem of m.removedNodes) {
            // If node was moved and is still connected in the live DOM, do not drop it or delete idToNode
            if (rem.isConnected) continue;
            const rid = state.nodeToId.get(rem);
            if (rid) {
              state.ops.push(['r', rid]);
              state.idToNode.delete(rid);
              addedAny = true;
            }
          }
          for (const add of m.addedNodes) {
            if (!add.isConnected) continue;
            if (add.nodeType === Node.ELEMENT_NODE && (SKIP_TAGS.has(add.tagName) || add.tagName === 'STYLE')) continue;
            // Skip nodes already serialized as part of an ancestor added in the same batch
            if (batchAdded.has(add) || hasAddedAncestor(add)) continue;
            // Skip if already serialized under this same parent
            const existingId = state.nodeToId.get(add);
            if (existingId && state.idToNode.get(existingId) === add && m.removedNodes.length === 0) {
              // Still serialize if it was moved from another parent; remove old phone instance first
              state.ops.push(['r', existingId]);
            }
            batchAdded.add(add);
            serializedCount = 0;
            const addedCanvases = [];
            const ser = serializeNode(add, 0, addedCanvases);
            if (ser) {
              const prevId = findPrevSerializedSiblingId(add);
              state.ops.push(['a', parentId, prevId, ser]);
              for (const cv of addedCanvases) {
                if (cv.image) state.ops.push(['c', cv.nid, cv.image, cv.w, cv.h]);
              }
              addedAny = true;
            }
          }
        } else if (m.type === 'attributes') {
          const el = m.target;
          if (el === document.documentElement) {
            state.ops.push(['h', htmlAttrs()]);
            addedAny = true;
            continue;
          }
          const nid = state.nodeToId.get(el);
          if (!nid) continue;
          const attrName = m.attributeName;
          if (!attrName) continue;
          const raw = el.getAttribute(attrName);
          if (raw === null) {
            state.ops.push(['u', nid, attrName, null]);
            if (el.tagName === 'DIALOG' && attrName === 'open') {
              state.ops.push(['u', nid, 'data-ox-modal', null]);
            }
          } else {
            const clean = sanitizeAttr(el, attrName, raw);
            if (clean !== null) state.ops.push(['u', nid, attrName, clean]);
            if (el.tagName === 'DIALOG' && attrName === 'open') {
              let isModal = false;
              try { isModal = el.matches(':modal'); } catch {}
              state.ops.push(['u', nid, 'data-ox-modal', isModal ? '1' : null]);
            }
          }
          addedAny = true;
        } else if (m.type === 'characterData') {
          const tnode = m.target;
          if (tnode.parentElement?.tagName === 'STYLE') {
            addedAny = true;
            continue;
          }
          const nid = state.nodeToId.get(tnode);
          if (nid) {
            state.ops.push(['t', nid, tnode.nodeValue || '']);
            addedAny = true;
          }
        }
      }
      // Cap op queue so a massive SPA rewrite cleanly triggers full resync on next sync
      if (state.ops.length > 2500) {
        state.ops = [['__overflow']];
      }
      if (addedAny) pokeDirty();
    });

    if (document.documentElement) {
      mo.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true
      });
    }
    state.mo = mo;

    const onFormEvent = (ev) => {
      const el = ev.target;
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
      const nid = state.nodeToId.get(el);
      if (!nid) return;
      const t = (el.getAttribute?.('type') || el.type || '').toLowerCase();
      if (t === 'checkbox' || t === 'radio') {
        state.ops.push(['p', nid, 'checked', Boolean(el.checked)]);
      } else if ('value' in el) {
        state.ops.push(['p', nid, 'value', String(el.value ?? '')]);
      }
      pokeDirty();
    };
    window.addEventListener('input', onFormEvent, true);
    window.addEventListener('change', onFormEvent, true);

    // Canvas redraw watcher (full RGBA 16x16 hash, emits patch ONLY when pixels change!)
    const scanCanvases = () => {
      const list = document.querySelectorAll('canvas');
      if (!list.length) return;
      let changed = false;
      let checked = 0;
      for (let i = 0; i < list.length && checked < 24; i++) {
        const cv = list[i];
        const nid = state.nodeToId.get(cv);
        if (!nid) continue;
        const r = cv.getBoundingClientRect();
        if (!isCanvasViewportVisible(cv, r)) continue;
        checked++;
        const probe = probeCanvasPixels(cv);
        if (!probe.hash) continue;
        const prev = state.canvasHashes.get(cv);
        if (prev !== probe.hash) {
          state.canvasHashes.set(cv, probe.hash);
          if (probe.blank && !probe.tainted) continue;
          const img = probe.tainted ? null : captureCanvasInline(cv);
          if (img) {
            state.ops.push(['c', nid, img, Math.round(r.width), Math.round(r.height)]);
          } else if (probe.tainted) {
            state.ops.push(['c_tainted', nid, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]);
          }
          changed = true;
        }
      }
      if (changed) pokeDirty();
    };
    state.canvasTimer = setInterval(scanCanvases, 250);

    state.cleanup = () => {
      try { window.__oxMirrorForceVisible = false; } catch {}
      try { state.mo?.disconnect(); } catch {}
      try { window.removeEventListener('input', onFormEvent, true); } catch {}
      try { window.removeEventListener('change', onFormEvent, true); } catch {}
      if (state.canvasTimer) clearInterval(state.canvasTimer);
      if (state.dirtyTimer) clearTimeout(state.dirtyTimer);
      state.idToNode.clear();
      state.ops = [];
      delete window[KEY];
    };

    const listCdpCanvases = () => {
      const out = [];
      const list = document.querySelectorAll('canvas');
      for (let i = 0; i < list.length && out.length < 16; i++) {
        const cv = list[i];
        const nid = state.nodeToId.get(cv);
        if (!nid) continue;
        const r = cv.getBoundingClientRect();
        if (!isCanvasViewportVisible(cv, r)) continue;
        const probe = probeCanvasPixels(cv);
        if ((probe.blank || probe.tainted) && !(probe.blank && isFullscreenTransparentOverlay(cv, r))) {
          out.push({
            nid,
            w: Math.max(1, Math.round(r.width)),
            h: Math.max(1, Math.round(r.height)),
            rect: { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) }
          });
        }
      }
      return {
        scrollX: window.scrollX || 0,
        scrollY: window.scrollY || 0,
        canvases: out
      };
    };

    state.captureFull = captureFull;
    state.drainOps = drainOps;
    state.listCdpCanvases = listCdpCanvases;
    Object.defineProperty(window, KEY, { value: state, configurable: true });
    return { ok: true, existing: false };
  })()`;
}

function buildDomMirrorCleanupExpression() {
  return `(() => {
    try { window[Symbol.for('ox.domMirror.v2')]?.cleanup?.(); } catch {}
    return true;
  })()`;
}

// Coalesce consecutive ops on the same target to keep patch payloads ultra-compact
function coalesceOps(rawOps) {
  if (!Array.isArray(rawOps) || !rawOps.length) return [];
  const out = [];
  const lastAttrIdx = new Map();
  const lastTextIdx = new Map();
  const lastPropIdx = new Map();
  const lastCanvasIdx = new Map();
  for (const op of rawOps) {
    if (!Array.isArray(op) || !op.length) continue;
    const type = op[0];
    if (type === '__overflow') return [['__overflow']];
    if (type === 'u') {
      const k = op[1] + ':' + op[2];
      if (lastAttrIdx.has(k)) { out[lastAttrIdx.get(k)] = op; continue; }
      lastAttrIdx.set(k, out.length);
      out.push(op);
    } else if (type === 't') {
      const k = op[1];
      if (lastTextIdx.has(k)) { out[lastTextIdx.get(k)] = op; continue; }
      lastTextIdx.set(k, out.length);
      out.push(op);
    } else if (type === 'p') {
      const k = op[1] + ':' + op[2];
      if (lastPropIdx.has(k)) { out[lastPropIdx.get(k)] = op; continue; }
      lastPropIdx.set(k, out.length);
      out.push(op);
    } else if (type === 'c') {
      const k = op[1];
      if (lastCanvasIdx.has(k)) { out[lastCanvasIdx.get(k)] = op; continue; }
      lastCanvasIdx.set(k, out.length);
      out.push(op);
    } else {
      // Structural op ('a', 'r', 'h') breaks coalescing map so order stays exact
      lastAttrIdx.clear();
      lastTextIdx.clear();
      lastPropIdx.clear();
      out.push(op);
    }
  }
  return out;
}

function parseNid(ref) {
  if (typeof ref === 'number' && Number.isSafeInteger(ref) && ref > 0) return ref;
  if (typeof ref === 'string') {
    const m = /^(?:d)?(\d+)$/.exec(ref);
    if (m) return Number(m[1]);
  }
  return 0;
}

module.exports = {
  buildDomMirrorRuntimeExpression,
  buildDomMirrorCleanupExpression,
  coalesceOps,
  parseNid,
  shortId
};
