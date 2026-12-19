'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { fail } = require('../core/errors.cjs');
const {
  buildDomMirrorRuntimeExpression,
  buildDomMirrorCleanupExpression,
  coalesceOps,
  parseNid
} = require('./browser-dom-mirror.cjs');

const MAX_WIRE_BYTES = 580000;
const DIRTY_DEBOUNCE_MS = 100;
const HISTORY_LIMIT = 12;
const FRAME_LIMIT = 24;
const ALLOWED_ACTIONS = new Set(['mirrorList', 'mirrorOpen', 'mirrorSync', 'mirrorAct', 'mirrorClose']);
const IDENT_RE = /^[A-Za-z0-9_-]{1,100}$/;
const SENSITIVE_HINT_RE = /(?:password|passwd|pwd|passcode|otp|one[-_ ]?time|captcha|vcode|verify|verification|auth[-_ ]?code|sms[-_ ]?code|sec[-_ ]?code|pin[-_ ]?code|密码|口令|验证码|校验码|动态码|安全码)/i;

const wait = ms => new Promise(r => setTimeout(r, ms));
const isIdent = s => typeof s === 'string' && IDENT_RE.test(s);
const isCoord = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const utf8Bytes = obj => Buffer.byteLength(JSON.stringify(obj), 'utf8');

function shortId(prefix = 'f') {
  return prefix + randomUUID().replace(/-/g, '').slice(0, 12);
}

function isSensitiveFieldDescriptor({ type = '', autocomplete = '', name = '', id = '', placeholder = '', ariaLabel = '', label = '' } = {}) {
  const t = String(type || '').toLowerCase();
  if (t === 'password') return true;
  const ac = String(autocomplete || '').toLowerCase();
  if (ac.includes('password') || ac.includes('one-time-code')) return true;
  const hay = [name, id, placeholder, ariaLabel, label].filter(Boolean).join(' ');
  return SENSITIVE_HINT_RE.test(hay);
}

function buildPageExtractExpression() {
  return `(() => {
    const SYM = Symbol.for('ox.mirror.runtime.v1');
    let rt = window[SYM];
    if (!rt) {
      rt = { seq: 0, elToRef: new WeakMap(), refToEl: new Map() };
      Object.defineProperty(window, SYM, { value: rt, configurable: true });
    }
    const clean = (s, max = 500) => {
      if (typeof s !== 'string') return '';
      const t = s.replace(/\\s+/g, ' ').trim();
      return t.length > max ? t.slice(0, max - 1) + '…' : t;
    };
    const SENSITIVE_RE = ${SENSITIVE_HINT_RE.toString()};
    const isSensitiveInput = (el) => {
      const tag = (el.tagName || '').toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') return false;
      const type = (el.getAttribute('type') || el.type || '').toLowerCase();
      if (type === 'password') return true;
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      if (ac.includes('password') || ac.includes('one-time-code')) return true;
      let lbl = '';
      try {
        if (el.labels && el.labels.length) lbl = [...el.labels].map(l => l.textContent || '').join(' ');
        else if (el.closest('label')) lbl = el.closest('label').textContent || '';
      } catch {}
      const hay = [
        el.getAttribute('name') || '',
        el.id || '',
        el.getAttribute('placeholder') || '',
        el.getAttribute('aria-label') || '',
        lbl
      ].join(' ');
      return SENSITIVE_RE.test(hay);
    };
    const labelFor = (el) => {
      let lbl = el.getAttribute('aria-label') || '';
      if (!lbl) {
        try {
          if (el.labels && el.labels.length) lbl = [...el.labels].map(l => l.textContent || '').join(' ');
          else if (el.closest('label')) {
            const clone = el.closest('label').cloneNode(true);
            for (const inp of clone.querySelectorAll('input,textarea,select')) inp.remove();
            lbl = clone.textContent || '';
          }
        } catch {}
      }
      if (!lbl) lbl = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
      return clean(lbl, 160);
    };
    const getRef = (el, prefix = 'n') => {
      let ref = rt.elToRef.get(el);
      if (!ref) {
        ref = prefix + (++rt.seq);
        rt.elToRef.set(el, ref);
      }
      rt.refToEl.set(ref, el);
      return ref;
    };
    const isVisible = (el) => {
      if (!el || el.hidden) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.02) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 1 && r.height >= 1;
    };
    const canvasSig = (canvas) => {
      try {
        const w = canvas.width | 0, h = canvas.height | 0;
        if (w <= 0 || h <= 0) return 'empty';
        // Fast deterministic 16x16 downsample fingerprint; falls back on tainted canvas.
        const probe = document.createElement('canvas');
        probe.width = 16; probe.height = 16;
        const pctx = probe.getContext('2d');
        pctx.drawImage(canvas, 0, 0, 16, 16);
        const d = pctx.getImageData(0, 0, 16, 16).data;
        let h1 = 2166136261 >>> 0;
        for (let i = 0; i < d.length; i++) {
          h1 ^= d[i];
          h1 = Math.imul(h1, 16777619) >>> 0;
        }
        return w + 'x' + h + ':' + h1.toString(16);
      } catch {
        return 'tainted:' + (canvas.width | 0) + 'x' + (canvas.height | 0) + ':' + Date.now();
      }
    };

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'META', 'LINK', 'HEAD']);
    const INTERACTIVE_TAGS = new Set(['BUTTON', 'A', 'INPUT', 'TEXTAREA', 'SELECT']);
    const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
    const TEXT_CONTAINER_TAGS = new Set(['P', 'LI', 'TD', 'TH', 'DT', 'DD', 'BLOCKQUOTE', 'PRE', 'FIGCAPTION', 'SUMMARY', 'LEGEND', 'HGROUP', 'ARTICLE']);

    const vw = window.innerWidth || document.documentElement.clientWidth || 1;
    const vh = window.innerHeight || document.documentElement.clientHeight || 1;
    const scrollX = window.scrollX || window.pageXOffset || 0;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const items = [];
    const aliveRefs = new Set();
    let rasterArea = 0;
    let textChars = 0;
    let controlCount = 0;

    const pushItem = (item) => {
      if (items.length >= 220) return;
      aliveRefs.add(item.ref);
      items.push(item);
    };

    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.left * 10) / 10,
        y: Math.round(r.top * 10) / 10,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10
      };
    };

    const hasInteractiveOrMediaDescendant = (el) => {
      return Boolean(el.querySelector('h1,h2,h3,h4,h5,h6,button,a[href],input,textarea,select,canvas,img,[role="button"],[role="link"],[role="textbox"],[role="heading"]'));
    };

    const walk = (node) => {
      if (!node || items.length >= 220) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const txt = clean(node.textContent || '', 500);
        if (txt && node.parentElement && isVisible(node.parentElement)) {
          const p = node.parentElement;
          const ref = getRef(p, 't');
          if (!aliveRefs.has(ref)) {
            textChars += txt.length;
            pushItem({ ref, kind: 'text', text: txt, rect: rectOf(p) });
          }
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return;
      if (el.getAttribute('aria-hidden') === 'true') return;
      if (!isVisible(el)) return;

      const role = (el.getAttribute('role') || '').toLowerCase();
      const inputType = tag === 'INPUT' ? (el.getAttribute('type') || el.type || 'text').toLowerCase() : '';

      if (tag === 'INPUT' && inputType === 'hidden') return;

      if (tag === 'CANVAS') {
        const r = rectOf(el);
        if (r.width >= 24 && r.height >= 24) {
          const visW = Math.max(0, Math.min(vw, r.x + r.width) - Math.max(0, r.x));
          const visH = Math.max(0, Math.min(vh, r.y + r.height) - Math.max(0, r.y));
          rasterArea += visW * visH;
          pushItem({
            ref: getRef(el, 'r'),
            kind: 'raster',
            rect: r,
            sig: canvasSig(el)
          });
        }
        return;
      }

      if (tag === 'IMG') {
        const r = rectOf(el);
        if (r.width >= 48 && r.height >= 48) {
          const visW = Math.max(0, Math.min(vw, r.x + r.width) - Math.max(0, r.x));
          const visH = Math.max(0, Math.min(vh, r.y + r.height) - Math.max(0, r.y));
          rasterArea += visW * visH;
          pushItem({
            ref: getRef(el, 'i'),
            kind: 'image',
            text: clean(el.getAttribute('alt') || '', 160),
            rect: r,
            sig: (el.currentSrc || el.src || '').slice(0, 120) + ':' + Math.round(r.width) + 'x' + Math.round(r.height)
          });
        }
        return;
      }

      if (HEADING_TAGS.has(tag) || role === 'heading') {
        const txt = clean(el.innerText || el.textContent || '', 300);
        if (txt) {
          textChars += txt.length;
          pushItem({ ref: getRef(el, 'h'), kind: 'heading', text: txt, rect: rectOf(el) });
        }
        return;
      }

      if (tag === 'BUTTON' || role === 'button' || role === 'tab' || (tag === 'INPUT' && ['button', 'submit', 'reset'].includes(inputType))) {
        const txt = clean(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '按钮', 160);
        controlCount++;
        pushItem({ ref: getRef(el, 'b'), kind: 'button', text: txt || '按钮', rect: rectOf(el) });
        return;
      }

      if ((tag === 'A' && el.hasAttribute('href')) || role === 'link') {
        const txt = clean(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('href') || '', 200);
        if (txt) {
          controlCount++;
          textChars += txt.length;
          pushItem({ ref: getRef(el, 'l'), kind: 'link', text: txt, rect: rectOf(el) });
        }
        return;
      }

      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable || role === 'textbox' || role === 'searchbox' || role === 'combobox') {
        const sensitive = isSensitiveInput(el);
        const lbl = labelFor(el);
        let text = lbl;
        if (!sensitive) {
          let val = '';
          if (tag === 'SELECT') {
            val = clean(el.options?.[el.selectedIndex]?.text || el.value || '', 200);
          } else if (tag === 'INPUT' && (inputType === 'checkbox' || inputType === 'radio')) {
            val = el.checked ? '已勾选' : '未勾选';
          } else if (el.isContentEditable) {
            val = clean(el.innerText || '', 300);
          } else {
            val = clean(String(el.value || ''), 300);
          }
          if (lbl && val) text = lbl + ': ' + val;
          else if (val) text = val;
        } else {
          // NEVER expose password, OTP, or verification-code values in mirrored nodes.
          text = lbl ? (lbl + ' (已隐藏)') : '敏感输入 (已隐藏)';
        }
        controlCount++;
        pushItem({
          ref: getRef(el, 'c'),
          kind: 'input',
          text: text || '输入框',
          sensitive,
          rect: rectOf(el)
        });
        return;
      }

      if (TEXT_CONTAINER_TAGS.has(tag) && !hasInteractiveOrMediaDescendant(el)) {
        const txt = clean(el.innerText || el.textContent || '', 600);
        if (txt) {
          textChars += txt.length;
          pushItem({ ref: getRef(el, 't'), kind: 'text', text: txt, rect: rectOf(el) });
        }
        return;
      }

      // Leaf generic block with direct text and no child elements
      if (el.children.length === 0) {
        const txt = clean(el.innerText || el.textContent || '', 600);
        if (txt) {
          textChars += txt.length;
          pushItem({ ref: getRef(el, 't'), kind: 'text', text: txt, rect: rectOf(el) });
        }
        return;
      }

      for (const child of el.childNodes) {
        walk(child);
      }
    };

    if (document.body) walk(document.body);
    // Prune dead refs occasionally
    if (rt.refToEl.size > 600) {
      for (const k of rt.refToEl.keys()) {
        if (!aliveRefs.has(k)) rt.refToEl.delete(k);
      }
    }

    return {
      title: clean(document.title || '', 160),
      url: location.href,
      viewport: { width: vw, height: vh, scrollX, scrollY },
      stats: { viewportArea: vw * vh, rasterArea, textChars, controlCount },
      items
    };
  })()`;
}

function buildObserverInstallExpression() {
  return `(() => {
    const KEY = Symbol.for('ox.mirror.observer.v1');
    if (window[KEY]?.installed) return { installed: true, existing: true };
    const notify = () => {
      try {
        if (typeof window.__oxMirrorDirty === 'function') window.__oxMirrorDirty('1');
      } catch {}
    };
    let scheduled = null;
    const poke = () => {
      if (scheduled) return;
      scheduled = setTimeout(() => { scheduled = null; notify(); }, 60);
    };
    const mo = new MutationObserver(poke);
    if (document.documentElement) {
      mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'value', 'disabled', 'hidden', 'aria-expanded', 'aria-selected', 'src'] });
    }
    const onInput = () => poke();
    window.addEventListener('input', onInput, true);
    window.addEventListener('change', onInput, true);

    // Lightweight pixel-change watcher for visible <canvas> elements (handles pure canvas redraws
    // without DOM/input mutations, while emitting zero notifications when pixels stay static).
    const canvasHashes = new WeakMap();
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 16; probeCanvas.height = 16;
    const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
    const hashCanvas = (cv) => {
      try {
        const w = cv.width | 0, h = cv.height | 0;
        if (w <= 0 || h <= 0 || !probeCtx) return '';
        probeCtx.clearRect(0, 0, 16, 16);
        probeCtx.drawImage(cv, 0, 0, 16, 16);
        const d = probeCtx.getImageData(0, 0, 16, 16).data;
        let h1 = 2166136261 >>> 0;
        for (let i = 0; i < d.length; i++) {
          h1 ^= d[i];
          h1 = Math.imul(h1, 16777619) >>> 0;
        }
        return w + 'x' + h + ':' + h1.toString(16);
      } catch {
        return '';
      }
    };
    const scanCanvases = () => {
      const list = document.querySelectorAll('canvas');
      if (!list.length) return;
      let changed = false;
      for (let i = 0; i < list.length && i < 16; i++) {
        const cv = list[i];
        const r = cv.getBoundingClientRect();
        if (r.width < 24 || r.height < 24) continue;
        const h = hashCanvas(cv);
        if (!h) continue;
        const prev = canvasHashes.get(cv);
        canvasHashes.set(cv, h);
        if (prev !== undefined && prev !== h) changed = true;
      }
      if (changed) poke();
    };
    scanCanvases();
    const canvasTimer = setInterval(scanCanvases, 300);

    const cleanup = () => {
      try { mo.disconnect(); } catch {}
      try { window.removeEventListener('input', onInput, true); } catch {}
      try { window.removeEventListener('change', onInput, true); } catch {}
      clearInterval(canvasTimer);
      if (scheduled) clearTimeout(scheduled);
      delete window[KEY];
    };
    Object.defineProperty(window, KEY, { value: { installed: true, cleanup }, configurable: true });
    return { installed: true, existing: false };
  })()`;
}

function buildObserverCleanupExpression() {
  return `(() => {
    const KEY = Symbol.for('ox.mirror.observer.v1');
    try { window[KEY]?.cleanup?.(); } catch {}
    return true;
  })()`;
}

function nodeSignature(node) {
  return JSON.stringify({
    ref: node.ref,
    kind: node.kind,
    text: node.text,
    frame: node.frame,
    image: node.image ? createHash('sha1').update(node.image).digest('hex') : undefined,
    width: node.width,
    height: node.height
  });
}

function computeMirrorDiff(prevSnapshot, nextNodes) {
  if (!prevSnapshot) {
    return { kind: 'full', nodes: nextNodes };
  }
  const prevByRef = prevSnapshot.byRef;
  const prevSig = prevSnapshot.sigByRef;
  const prevOrder = prevSnapshot.order;
  const nextOrder = nextNodes.map(n => n.ref);
  const nextSet = new Set(nextOrder);

  const changed = [];
  for (const n of nextNodes) {
    const sig = nodeSignature(n);
    if (!prevByRef.has(n.ref) || prevSig.get(n.ref) !== sig) {
      changed.push(n);
    }
  }
  const remove = [];
  for (const oldRef of prevOrder) {
    if (!nextSet.has(oldRef)) remove.push(oldRef);
  }
  const orderChanged = prevOrder.length !== nextOrder.length || prevOrder.some((r, i) => r !== nextOrder[i]);
  if (changed.length === 0 && remove.length === 0 && !orderChanged) {
    return { kind: 'unchanged' };
  }
  return {
    kind: 'delta',
    nodes: changed,
    ...(remove.length ? { remove } : {}),
    ...(orderChanged ? { order: nextOrder } : {})
  };
}

function shouldUseNarrowFullPage(extracted) {
  const s = extracted?.stats || {};
  const vpArea = Math.max(1, s.viewportArea || 1);
  const ratio = (s.rasterArea || 0) / vpArea;
  const items = extracted?.items || [];
  if (ratio >= 0.65 && (s.textChars || 0) < 80 && (s.controlCount || 0) <= 2) {
    return true;
  }
  if (items.length === 1 && (items[0].kind === 'raster' || items[0].kind === 'image')) {
    const r = items[0].rect || {};
    const vw = extracted.viewport?.width || 1;
    const vh = extracted.viewport?.height || 1;
    if ((r.width || 0) >= vw * 0.7 && (r.height || 0) >= vh * 0.6) {
      return true;
    }
  }
  return false;
}

class BrowserMirror {
  constructor({ mux, interactiveUrl, onDirty = () => {}, getPersistedBrowserTabs = null } = {}) {
    this.mux = mux;
    this.interactiveUrl = interactiveUrl || (() => false);
    this.onDirty = onDirty;
    this.getPersistedBrowserTabs = typeof getPersistedBrowserTabs === 'function' ? getPersistedBrowserTabs : null;
    this.active = null; // Single active remote peer session for v1
    this.lastStatsByTab = new Map();
  }

  statusForTab(tabId) {
    if (!this.active || this.active.tabId !== tabId) {
      return {
        mirrorActive: false,
        mirrorPrincipal: null,
        mirrorMode: null,
        mirrorEmulated: false
      };
    }
    return {
      mirrorActive: true,
      mirrorPrincipal: this.active.principal,
      mirrorMode: this.active.mode,
      mirrorEmulated: Boolean(this.active.emulated)
    };
  }

  getLastStats(tabId) {
    return this.lastStatsByTab.get(tabId) || null;
  }

  _ownerKey(session) {
    return 'mirror:' + session.view;
  }

  _validateTrusted(trusted) {
    if (!trusted || typeof trusted !== 'object' || Array.isArray(trusted)) fail('mirrorDenied');
    if (!isIdent(trusted.peer) || !isIdent(trusted.principal)) fail('mirrorDenied');
    if (!['owner', 'operator'].includes(trusted.role)) fail('mirrorDenied');
    return { peer: trusted.peer, principal: trusted.principal, role: trusted.role };
  }

  _validateRequest(req) {
    if (!req || typeof req !== 'object' || Array.isArray(req)) fail('invalid');
    if (req.type !== 'request' || !isIdent(req.id) || !ALLOWED_ACTIONS.has(req.action)) fail('invalid');
    if (req.action === 'mirrorList') return req;
    if (!isIdent(req.target) || !isIdent(req.view)) fail('invalid');
    if (req.action === 'mirrorClose') return req;
    if (req.action === 'mirrorOpen') {
      if (!Number.isSafeInteger(req.width) || req.width < 240 || req.width > 2048) fail('invalid');
      if (!Number.isSafeInteger(req.height) || req.height < 200 || req.height > 4096) fail('invalid');
      if (req.mode !== undefined && !['semantic', 'dom'].includes(req.mode)) fail('invalid');
      if (req.emulateMobile !== undefined && typeof req.emulateMobile !== 'boolean') fail('invalid');
      return req;
    }
    if (!isIdent(req.epoch) || !Number.isSafeInteger(req.rev) || req.rev < 0) fail('invalid');
    if (req.action === 'mirrorSync') return req;
    if (!isIdent(req.ref)) fail('invalid');
    if (req.op === 'click') return req;
    if (req.op === 'fill' || req.op === 'key') {
      if (typeof req.text !== 'string' || req.text.length > 4000 || req.text.includes('\0')) fail('invalid');
      return req;
    }
    if (req.op === 'tap' || req.op === 'drag') {
      if (!isIdent(req.frame) || !isCoord(req.x) || !isCoord(req.y)) fail('invalid');
      if (req.op === 'drag' && (!isCoord(req.toX) || !isCoord(req.toY))) fail('invalid');
      return req;
    }
    fail('invalid');
  }

  _listTabs(browsers) {
    if (!browsers || !browsers.win || browsers.win.isDestroyed()) fail('mirrorOffline');
    const tabs = [];
    const seen = new Set();
    for (const [id, v] of browsers.tabs) {
      const wc = v?.webContents;
      if (!wc || wc.isDestroyed()) continue;
      const url = wc.getURL();
      if (!this.interactiveUrl(url)) continue;
      let origin = '';
      try { origin = new URL(url).origin; } catch { continue; }
      const target = id.startsWith('browser:') ? id.slice(8) : id;
      seen.add(target);
      tabs.push({
        target,
        title: String(wc.getTitle() || '未命名标签页').slice(0, 140),
        origin
      });
    }
    // Also surface persisted-but-lazy browser tabs (including local 127.0.0.1 services)
    // so the owner can open them on-demand from phone without clicking each tab on PC.
    if (this.getPersistedBrowserTabs) {
      let persisted = [];
      try { persisted = this.getPersistedBrowserTabs() || []; } catch {}
      for (const t of persisted) {
        if (!t || typeof t.id !== 'string' || typeof t.url !== 'string') continue;
        if (!this.interactiveUrl(t.url)) continue;
        const target = t.id.startsWith('browser:') ? t.id.slice(8) : t.id;
        if (seen.has(target)) continue;
        let origin = '';
        try { origin = new URL(t.url).origin; } catch { continue; }
        seen.add(target);
        tabs.push({
          target,
          title: String(t.title || origin).slice(0, 140),
          origin
        });
      }
    }
    return { tabs };
  }

  _scheduleDirty(session) {
    if (!this.active || this.active !== session) return;
    session.dirty = true;
    if (session.dirtyTimer) return;
    session.dirtyTimer = setTimeout(() => {
      session.dirtyTimer = null;
      if (!this.active || this.active !== session) return;
      this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorDirty', {
        peer: session.peer,
        view: session.view,
        epoch: session.epoch,
        rev: session.rev
      });
      try {
        this.onDirty({ peer: session.peer, view: session.view });
      } catch {}
    }, DIRTY_DEBOUNCE_MS);
  }

  async _attachSessionListeners(browsers, session, wc) {
    const ownerKey = this._ownerKey(session);
    this.mux.acquire(wc, ownerKey);
    try { await this.mux.enableDomain(wc, ownerKey, 'Runtime'); } catch {}
    try { await this.mux.enableDomain(wc, ownerKey, 'Page'); } catch {}
    try { await this.mux.send(wc, 'Runtime.addBinding', { name: '__oxMirrorDirty' }, { ownerKey, timeoutMs: 5000 }); } catch {}
    const initExpr = session.protocolMode === 'dom' ? buildDomMirrorRuntimeExpression() : buildObserverInstallExpression();
    try { await this.mux.send(wc, 'Runtime.evaluate', { expression: initExpr, returnByValue: true }, { ownerKey, timeoutMs: 5000 }); } catch {}

    session.unsubCdp = this.mux.onMessage(wc, ownerKey, (method, params) => {
      if (!this.active || this.active !== session) return;
      if (method === 'Runtime.bindingCalled' && params?.name === '__oxMirrorDirty') {
        this._scheduleDirty(session);
        return;
      }
      if (method === 'Page.frameNavigated' && !params?.frame?.parentId) {
        session.epoch = shortId('e');
        session.rev = 0;
        session.domInitialized = false;
        session.patchHistory.clear();
        session.snapshots.clear();
        session.frames.clear();
        session.rasterCache.clear();
        const reinit = session.protocolMode === 'dom' ? buildDomMirrorRuntimeExpression() : buildObserverInstallExpression();
        void this.mux.send(wc, 'Runtime.evaluate', { expression: reinit, returnByValue: true }, { ownerKey, timeoutMs: 5000 }).catch(() => {});
        this._scheduleDirty(session);
        return;
      }
      if (method === 'Page.loadEventFired' || method === 'Page.navigatedWithinDocument') {
        const reinit = session.protocolMode === 'dom' ? buildDomMirrorRuntimeExpression() : buildObserverInstallExpression();
        void this.mux.send(wc, 'Runtime.evaluate', { expression: reinit, returnByValue: true }, { ownerKey, timeoutMs: 5000 }).catch(() => {});
        this._scheduleDirty(session);
        return;
      }
      if (method === 'Page.screencastFrame' && params?.sessionId !== undefined) {
        void this.mux.send(wc, 'Page.screencastFrameAck', { sessionId: params.sessionId }, { ownerKey, timeoutMs: 3000 }).catch(() => {});
      }
    }, () => {
      if (this.active === session) {
        void this._releaseSession(browsers, session, 'debugger_detached');
      }
    });
  }

  async _ensureBackgroundRendering(browsers, session, wc) {
    const ownerKey = this._ownerKey(session);
    const isVisible = browsers.visible === session.tabId && browsers.win && !browsers.win.isDestroyed() && browsers.win.isVisible() && !browsers.win.isMinimized();
    if (isVisible) return;
    if (!session.casting) {
      try {
        await this.mux.send(wc, 'Page.startScreencast', { format: 'jpeg', quality: 10, maxWidth: 320, maxHeight: 240, everyNthFrame: 30 }, { ownerKey, timeoutMs: 4000 });
        session.casting = true;
      } catch {}
    }
    if (session.keepAliveTimer) clearTimeout(session.keepAliveTimer);
    session.keepAliveTimer = setTimeout(() => {
      session.keepAliveTimer = null;
      if (session.casting && !wc.isDestroyed()) {
        session.casting = false;
        void this.mux.send(wc, 'Page.stopScreencast', {}, { ownerKey, timeoutMs: 3000 }).catch(() => {});
      }
    }, 5000);
    session.keepAliveTimer.unref?.();
  }

  async _captureClip(wc, ownerKey, clip, { format = 'jpeg', quality = 65, scale = 1 } = {}) {
    const res = await this.mux.send(wc, 'Page.captureScreenshot', {
      format,
      quality,
      fromSurface: true,
      captureBeyondViewport: false,
      ...(clip ? {
        clip: {
          x: Math.max(0, clip.x),
          y: Math.max(0, clip.y),
          width: Math.max(1, clip.width),
          height: Math.max(1, clip.height),
          scale
        }
      } : {})
    }, { ownerKey, timeoutMs: 12000 });
    const data = res?.data || '';
    if (!data) return null;
    const mime = format === 'webp' ? 'image/webp' : 'image/jpeg';
    return `data:${mime};base64,${data}`;
  }

  async _renderState(browsers, session, { forceFull = false, baseRev = null } = {}) {
    const t0 = Date.now();
    const v = browsers.tabs.get(session.tabId);
    const wc = v?.webContents;
    if (!wc || wc.isDestroyed()) {
      await this._releaseSession(browsers, session, 'tab_closed');
      fail('notFound');
    }
    const ownerKey = this._ownerKey(session);
    // Ensure observer is alive (handles in-place reload or fast open)
    try { await this.mux.send(wc, 'Runtime.evaluate', { expression: buildObserverInstallExpression(), returnByValue: true }, { ownerKey, timeoutMs: 4000 }); } catch {}

    const tExtract0 = Date.now();
    const evalRes = await this.mux.send(wc, 'Runtime.evaluate', {
      expression: buildPageExtractExpression(),
      returnByValue: true,
      awaitPromise: false,
      timeout: 8000
    }, { ownerKey, timeoutMs: 10000 });
    const extractMs = Date.now() - tExtract0;
    const extracted = evalRes?.result?.value;
    if (!extracted || !Array.isArray(extracted.items)) fail('internal');

    const fullFallback = shouldUseNarrowFullPage(extracted);
    const tCap0 = Date.now();
    let captureMs = 0;
    let nodes = [];
    let rasterCount = 0;
    let usedQuality = 68;
    let usedScale = 1;
    const nextMeta = new Map();
    const pendingFrames = [];

    if (fullFallback) {
      session.mode = 'narrow-image';
      if (!session.emulated || session.emulatedWidth !== session.width || session.emulatedHeight !== session.height) {
        await this.mux.setEmulation(wc, ownerKey, {
          width: session.width,
          height: session.height,
          deviceScaleFactor: 1,
          mobile: false
        });
        session.emulated = true;
        session.emulatedWidth = session.width;
        session.emulatedHeight = session.height;
        browsers.send(session.tabId);
        await wait(60);
      }
      await this._ensureBackgroundRendering(browsers, session, wc);

      // Capture narrow viewport as a single raster node (LAN-friendly quality, no destructive drop)
      usedQuality = 72;
      usedScale = 1;
      let dataUri = await this._captureClip(wc, ownerKey, {
        x: extracted.viewport?.scrollX || 0,
        y: extracted.viewport?.scrollY || 0,
        width: session.width,
        height: session.height
      }, { format: 'jpeg', quality: usedQuality, scale: usedScale });
      captureMs = Date.now() - tCap0;
      const imgHash = dataUri ? createHash('sha1').update(dataUri).digest('hex') : 'empty';
      const cached = session.rasterCache.get('full');
      let frameId;
      if (cached && cached.sig === imgHash && cached.width === session.width && cached.height === session.height) {
        frameId = cached.frame;
        dataUri = cached.image;
      } else {
        frameId = shortId('f');
        session.rasterCache.set('full', { sig: imgHash, frame: frameId, image: dataUri, width: session.width, height: session.height });
      }
      const fullNode = {
        ref: 'full',
        kind: 'raster',
        ...(dataUri ? { frame: frameId, image: dataUri } : {}),
        width: session.width,
        height: session.height
      };
      nodes = [fullNode];
      rasterCount = 1;
      nextMeta.set('full', { kind: 'raster', rect: { x: 0, y: 0, width: session.width, height: session.height } });
      if (dataUri) pendingFrames.push({ frameId, ref: 'full', rect: { x: 0, y: 0, width: session.width, height: session.height } });
    } else {
      // Restore desktop viewport if we were previously in narrow-image mode
      if (session.emulated) {
        await this.mux.clearEmulationIfOwned(wc, ownerKey);
        session.emulated = false;
        session.emulatedWidth = 0;
        session.emulatedHeight = 0;
        browsers.send(session.tabId);
      }
      const hasRaster = extracted.items.some(it => it.kind === 'raster');
      session.mode = hasRaster ? 'hybrid-canvas' : 'semantic';
      const vp = extracted.viewport || { width: 1024, height: 768, scrollX: 0, scrollY: 0 };

      const rasterItems = extracted.items.filter(it => it.kind === 'raster' || it.kind === 'image');
      if (rasterItems.length > 0) {
        await this._ensureBackgroundRendering(browsers, session, wc);
      }

      const aliveRasterRefs = new Set();
      for (const it of extracted.items) {
        if (it.kind === 'raster' || it.kind === 'image') {
          aliveRasterRefs.add(it.ref);
          const r = it.rect || { x: 0, y: 0, width: 0, height: 0 };
          const visX = Math.max(0, r.x);
          const visY = Math.max(0, r.y);
          const visRight = Math.min(vp.width, r.x + r.width);
          const visBottom = Math.min(vp.height, r.y + r.height);
          const visW = Math.max(0, visRight - visX);
          const visH = Math.max(0, visBottom - visY);
          const isOnscreen = visW >= 8 && visH >= 8;
          const displayRect = isOnscreen ? { x: visX, y: visY, width: visW, height: visH } : r;
          const w = Math.max(1, Math.round(displayRect.width));
          const h = Math.max(1, Math.round(displayRect.height));
          const clipX = Math.round(visX + vp.scrollX);
          const clipY = Math.round(visY + vp.scrollY);
          const cached = session.rasterCache.get(it.ref);
          const isTainted = typeof it.sig === 'string' && it.sig.startsWith('tainted:');
          let frameId = null;
          let image = null;
          if (!isOnscreen) {
            // Offscreen image/canvas: stable placeholder with no rotating frameId (zero fake deltas)
            frameId = null;
            image = null;
          } else if (!isTainted && cached && cached.sig === it.sig && cached.clipX === clipX && cached.clipY === clipY && cached.width === w && cached.height === h) {
            frameId = cached.frame;
            image = cached.image;
          } else {
            const clip = { x: visX + vp.scrollX, y: visY + vp.scrollY, width: visW, height: visH };
            const maxSide = Math.max(visW, visH);
            usedScale = maxSide > 1280 ? Math.max(0.5, 1280 / maxSide) : 1;
            usedQuality = 70;
            image = await this._captureClip(wc, ownerKey, clip, { format: 'jpeg', quality: usedQuality, scale: usedScale });
            if (image) {
              const imgHash = createHash('sha1').update(image).digest('hex');
              if (cached && cached.imgHash === imgHash && cached.clipX === clipX && cached.clipY === clipY && cached.width === w && cached.height === h) {
                frameId = cached.frame;
                image = cached.image;
              } else {
                frameId = shortId('f');
                session.rasterCache.set(it.ref, { sig: it.sig, imgHash, clipX, clipY, frame: frameId, image, width: w, height: h });
              }
            }
          }
          const node = {
            ref: it.ref,
            kind: it.kind,
            ...(it.text ? { text: it.text } : {}),
            ...(frameId && image ? { frame: frameId, image } : {}),
            width: w,
            height: h
          };
          nodes.push(node);
          rasterCount++;
          nextMeta.set(it.ref, { kind: it.kind, rect: displayRect });
          if (frameId && image) pendingFrames.push({ frameId, ref: it.ref, rect: displayRect });
        } else {
          const node = {
            ref: it.ref,
            kind: it.kind,
            ...(it.text !== undefined ? { text: it.text } : {})
          };
          nodes.push(node);
          nextMeta.set(it.ref, { kind: it.kind, sensitive: Boolean(it.sensitive), rect: it.rect });
        }
      }
      // Prune stale rasterCache entries for removed elements
      for (const k of session.rasterCache.keys()) {
        if (!aliveRasterRefs.has(k)) session.rasterCache.delete(k);
      }
      captureMs = Date.now() - tCap0;
    }

    // Re-check session alive before committing rev/frames (prevents stale writes after disconnect/revoke)
    if (session.closed || this.active !== session) fail('mirrorViewChanged');

    // Step 1: Compare against current HEAD to decide whether to advance rev
    const headSnapshot = session.rev > 0 ? session.snapshots.get(session.rev) : null;
    const headDiff = headSnapshot ? computeMirrorDiff(headSnapshot, nodes) : { kind: 'full', nodes };
    if (headDiff.kind !== 'unchanged') {
      session.rev += 1;
      const byRef = new Map();
      const sigByRef = new Map();
      const order = [];
      for (const n of nodes) {
        byRef.set(n.ref, n);
        sigByRef.set(n.ref, nodeSignature(n));
        order.push(n.ref);
      }
      session.snapshots.set(session.rev, { byRef, sigByRef, order, meta: nextMeta });
      if (session.snapshots.size > HISTORY_LIMIT) {
        const oldest = session.snapshots.keys().next().value;
        session.snapshots.delete(oldest);
      }
      session.currentMeta = nextMeta;
    }
    // Always keep frame map aligned with the live rev's published frames
    session.frames.clear();
    for (const f of pendingFrames) {
      session.frames.set(f.frameId, { ref: f.ref, rect: f.rect, epoch: session.epoch, rev: session.rev });
    }

    // Step 2: Build exact response relative to client's baseRev
    let response;
    if (!forceFull && baseRev !== null && baseRev === session.rev && headDiff.kind === 'unchanged') {
      response = { kind: 'unchanged', epoch: session.epoch, rev: session.rev };
    } else if (!forceFull && baseRev !== null && session.snapshots.has(baseRev)) {
      const baseSnap = session.snapshots.get(baseRev);
      const clientDiff = computeMirrorDiff(baseSnap, nodes);
      if (clientDiff.kind === 'unchanged' && baseRev === session.rev) {
        response = { kind: 'unchanged', epoch: session.epoch, rev: session.rev };
      } else {
        response = {
          kind: 'delta',
          epoch: session.epoch,
          rev: session.rev,
          base: baseRev,
          nodes: clientDiff.kind === 'delta' ? clientDiff.nodes : [],
          ...(clientDiff.remove ? { remove: clientDiff.remove } : {}),
          ...(clientDiff.order ? { order: clientDiff.order } : {})
        };
      }
    } else {
      response = {
        kind: 'full',
        epoch: session.epoch,
        rev: session.rev,
        nodes
      };
    }

    session.dirty = false;

    const totalMs = Date.now() - t0;
    const payloadBytes = utf8Bytes(response);
    const stats = {
      at: Date.now(),
      mode: session.mode,
      responseKind: response.kind,
      epoch: response.epoch,
      rev: response.rev,
      emulated: Boolean(session.emulated),
      extractMs,
      captureMs,
      totalMs,
      payloadBytes,
      nodeCount: nodes.length,
      sentNodeCount: Array.isArray(response.nodes) ? response.nodes.length : 0,
      removedCount: Array.isArray(response.remove) ? response.remove.length : 0,
      rasterCount,
      quality: usedQuality,
      scale: usedScale
    };
    session.lastRenderStats = stats;
    this.lastStatsByTab.set(session.tabId, stats);
    this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorRender', stats);
    return response;
  }

  async _renderDomState(browsers, session, { forceFull = false, baseRev = null } = {}) {
    const t0 = Date.now();
    const v = browsers.tabs.get(session.tabId);
    const wc = v?.webContents;
    if (!wc || wc.isDestroyed()) {
      await this._releaseSession(browsers, session, 'tab_closed');
      fail('notFound');
    }
    const ownerKey = this._ownerKey(session);
    session.mode = 'dom';

    // Optional Desktop Mobile Mode emulation switch (restored automatically on close / toggle off)
    if (session.emulateMobile && (!session.emulated || session.emulatedWidth !== session.width || session.emulatedHeight !== session.height)) {
      await this.mux.setEmulation(wc, ownerKey, {
        width: session.width,
        height: session.height,
        deviceScaleFactor: 2,
        mobile: true
      });
      try {
        await this.mux.send(wc, 'Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, { ownerKey, timeoutMs: 4000 });
      } catch {}
      session.emulated = true;
      session.emulatedWidth = session.width;
      session.emulatedHeight = session.height;
      await wait(240);
    }

    // Ensure guest DOM mirror runtime is installed (handles reloads/SPA navs)
    const initRes = await this.mux.send(wc, 'Runtime.evaluate', {
      expression: buildDomMirrorRuntimeExpression(),
      returnByValue: true,
      timeout: 6000
    }, { ownerKey, timeoutMs: 8000 });
    const wasReinstalled = initRes?.result?.value?.existing === false;
    if (wasReinstalled) await wait(160);
    const needFull = forceFull || !session.domInitialized || wasReinstalled || baseRev === null || baseRev === 0;

    if (!needFull) {
      // Incremental drain
      const drainRes = await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => {
          const rt = window[Symbol.for('ox.domMirror.v2')];
          if (!rt || typeof rt.drainOps !== 'function') return { missing: true };
          return rt.drainOps();
        })()`,
        returnByValue: true,
        timeout: 6000
      }, { ownerKey, timeoutMs: 8000 });
      const drained = drainRes?.result?.value;
      if (drained && !drained.missing) {
        let ops = coalesceOps(drained.ops || []);
        const overflow = ops.length === 1 && ops[0][0] === '__overflow';
        if (!overflow) {
          // Resolve any tainted/WebGL canvas clips via crisp CDP WebP capture
          const resolvedOps = [];
          for (const op of ops) {
            if (op[0] === 'c_tainted') {
              const [, nid, x, y, w, h] = op;
              await this._ensureBackgroundRendering(browsers, session, wc);
              const clipScale = Math.max(w, h) <= 720 ? 2 : 1;
              const img = await this._captureClip(wc, ownerKey, { x, y, width: w, height: h }, { format: 'webp', quality: 90, scale: clipScale });
              if (img) resolvedOps.push(['c', nid, img, w, h]);
            } else {
              resolvedOps.push(op);
            }
          }
          // After a user interaction on a page with WebGL canvases (e.g. 100bcards #pack3d),
          // refresh visible blank-toDataURL/WebGL canvases via CDP clip if their pixels changed.
          if (session.webglRefreshPending && session.domHasCdpCanvases) {
            session.webglRefreshPending = false;
            try {
              const listRes = await this.mux.send(wc, 'Runtime.evaluate', {
                expression: `(() => window[Symbol.for('ox.domMirror.v2')]?.listCdpCanvases?.() || null)()`,
                returnByValue: true, timeout: 4000
              }, { ownerKey, timeoutMs: 5000 });
              const info = listRes?.result?.value;
              if (info && Array.isArray(info.canvases) && info.canvases.length) {
                await this._ensureBackgroundRendering(browsers, session, wc);
                if (!session.domCdpCanvasHashes) session.domCdpCanvasHashes = new Map();
                for (const cv of info.canvases.slice(0, 12)) {
                  if (!cv.rect || cv.rect.width < 8 || cv.rect.height < 8) continue;
                  const clipScale = Math.max(cv.rect.width, cv.rect.height) <= 720 ? 2 : 1;
                  const img = await this._captureClip(wc, ownerKey, {
                    x: Math.max(0, cv.rect.x) + (info.scrollX || 0),
                    y: Math.max(0, cv.rect.y) + (info.scrollY || 0),
                    width: cv.rect.width,
                    height: cv.rect.height
                  }, { format: 'webp', quality: 90, scale: clipScale });
                  if (img) {
                    const h = createHash('sha1').update(img).digest('hex');
                    if (session.domCdpCanvasHashes.get(cv.nid) !== h) {
                      session.domCdpCanvasHashes.set(cv.nid, h);
                      resolvedOps.push(['c', cv.nid, img, cv.w, cv.h]);
                    }
                  }
                }
              }
            } catch {}
          }
          if (session.closed || this.active !== session) fail('mirrorViewChanged');
          if (resolvedOps.length > 0 || drained.css) {
            session.rev += 1;
            session.patchHistory.set(session.rev, { ops: resolvedOps, css: drained.css || null });
            if (session.patchHistory.size > 24) {
              const oldest = session.patchHistory.keys().next().value;
              session.patchHistory.delete(oldest);
            }
          }
          if (baseRev === session.rev) {
            session.dirty = false;
            return { format: 'dom-v2', kind: 'unchanged', epoch: session.epoch, rev: session.rev };
          }
          // Verify continuous patch chain from baseRev+1 .. session.rev
          let continuous = baseRev < session.rev;
          const mergedOps = [];
          let mergedCss = null;
          for (let r = baseRev + 1; continuous && r <= session.rev; r++) {
            const step = session.patchHistory.get(r);
            if (!step) { continuous = false; break; }
            for (const o of step.ops) mergedOps.push(o);
            if (step.css) mergedCss = step.css;
          }
          if (continuous) {
            session.dirty = false;
            const resp = {
              format: 'dom-v2',
              kind: 'patch',
              epoch: session.epoch,
              rev: session.rev,
              base: baseRev,
              ops: coalesceOps(mergedOps),
              ...(mergedCss ? { css: mergedCss } : {}),
              ...(drained.title ? { title: drained.title } : {})
            };
            const stats = {
              at: Date.now(), mode: 'dom', responseKind: 'patch', epoch: resp.epoch, rev: resp.rev,
              totalMs: Date.now() - t0, payloadBytes: utf8Bytes(resp), opCount: resp.ops.length
            };
            session.lastRenderStats = stats;
            this.lastStatsByTab.set(session.tabId, stats);
            this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorRender', stats);
            return resp;
          }
        }
      }
    }

    // Full DOM + CSS snapshot
    const fullRes = await this.mux.send(wc, 'Runtime.evaluate', {
      expression: `(() => {
        const rt = window[Symbol.for('ox.domMirror.v2')];
        if (!rt || typeof rt.captureFull !== 'function') return null;
        return rt.captureFull();
      })()`,
      returnByValue: true,
      timeout: 10000
    }, { ownerKey, timeoutMs: 12000 });
    const full = fullRes?.result?.value;
    if (!full) fail('internal');

    const canvases = [];
    const vp = full.viewport || { scrollX: 0, scrollY: 0 };
    session.domHasCdpCanvases = false;
    session.domCdpCanvasHashes = new Map();
    if (Array.isArray(full.canvases) && full.canvases.length) {
      let cdpClipsDone = 0;
      for (const cv of full.canvases) {
        let img = cv.image || null;
        if (!img && cv.rect && cv.rect.width >= 8 && cv.rect.height >= 8 && cdpClipsDone < 16) {
          session.domHasCdpCanvases = true;
          cdpClipsDone++;
          await this._ensureBackgroundRendering(browsers, session, wc);
          const clipScale = Math.max(cv.rect.width, cv.rect.height) <= 720 ? 2 : 1;
          img = await this._captureClip(wc, ownerKey, {
            x: Math.max(0, cv.rect.x) + (vp.scrollX || 0),
            y: Math.max(0, cv.rect.y) + (vp.scrollY || 0),
            width: cv.rect.width,
            height: cv.rect.height
          }, { format: 'webp', quality: 90, scale: clipScale });
          if (img) {
            session.domCdpCanvasHashes.set(cv.nid, createHash('sha1').update(img).digest('hex'));
          }
        }
        if (img) {
          canvases.push({ nid: cv.nid, image: img, w: cv.w, h: cv.h });
        }
      }
    }

    if (session.closed || this.active !== session) fail('mirrorViewChanged');
    session.rev += 1;
    session.domInitialized = true;
    session.patchHistory.clear();
    session.dirty = false;

    const resp = {
      format: 'dom-v2',
      kind: 'full',
      epoch: session.epoch,
      rev: session.rev,
      title: full.title || '',
      baseUrl: full.baseUrl || '',
      viewport: full.viewport || { width: 1024, height: 768 },
      htmlAttrs: full.htmlAttrs || {},
      css: full.css || { sheets: [], externalLinks: [] },
      tree: full.tree || null,
      canvases
    };
    const stats = {
      at: Date.now(), mode: 'dom', responseKind: 'full', epoch: resp.epoch, rev: resp.rev,
      totalMs: Date.now() - t0, payloadBytes: utf8Bytes(resp), canvasCount: canvases.length,
      cssSheetCount: resp.css.sheets?.length || 0
    };
    session.lastRenderStats = stats;
    this.lastStatsByTab.set(session.tabId, stats);
    this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorRender', stats);
    return resp;
  }

  async _performDomAct(browsers, session, req) {
    const t0 = Date.now();
    const v = browsers.tabs.get(session.tabId);
    const wc = v?.webContents;
    if (!wc || wc.isDestroyed()) {
      await this._releaseSession(browsers, session, 'tab_closed');
      fail('notFound');
    }
    this._assertAlive(session);
    if (req.epoch !== session.epoch) fail('mirrorStaleEpoch');
    const nid = parseNid(req.ref);
    if (!nid) fail('mirrorStaleEpoch');
    const ownerKey = this._ownerKey(session);
    const epochBefore = session.epoch;
    const isVisibleTab = browsers.visible === session.tabId && browsers.win && !browsers.win.isDestroyed() && browsers.win.isVisible() && !browsers.win.isMinimized();

    if (req.op === 'click') {
      const clickRes = await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => {
          const rt = window[Symbol.for('ox.domMirror.v2')];
          const el = rt?.idToNode?.get(${nid});
          if (!el || !el.isConnected || el.nodeType !== 1) return { missing: true };
          // If a top-layer HTML5 modal <dialog> is open and user tapped outside it (or on its backdrop),
          // dispatch the backdrop click directly on the modal <dialog> with outside coordinates so standard
          // backdrop light-dismiss handlers close it cleanly (just like in a real browser).
          const openModals = [...document.querySelectorAll('dialog[open]')].filter(d => {
            try { return d.matches(':modal'); } catch { return false; }
          });
          const topModal = openModals.length ? openModals[openModals.length - 1] : null;
          const isModalBackdropClick = Boolean(topModal && (!topModal.contains(el) || el === topModal));
          const targetEl = isModalBackdropClick ? topModal : el;
          if (!isModalBackdropClick) {
            try { targetEl.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          }
          const r = targetEl.getBoundingClientRect();
          try { targetEl.focus?.(); } catch {}
          const cx = isModalBackdropClick ? -1 : (r.left + r.width / 2);
          const cy = isModalBackdropClick ? -1 : (r.top + r.height / 2);
          const fireEv = (t, btns, det) => {
            const init = {
              bubbles: true, cancelable: true, composed: true, view: window,
              clientX: cx, clientY: cy, screenX: cx, screenY: cy,
              button: 0, buttons: btns, detail: det,
              pointerId: 1, pointerType: 'mouse', isPrimary: true
            };
            if (t.startsWith('pointer') && typeof PointerEvent === 'function') targetEl.dispatchEvent(new PointerEvent(t, init));
            else targetEl.dispatchEvent(new MouseEvent(t, init));
          };
          const origSetPC = Element.prototype.setPointerCapture;
          const origRelPC = Element.prototype.releasePointerCapture;
          const origHasPC = Element.prototype.hasPointerCapture;
          const captured = new WeakMap();
          Element.prototype.setPointerCapture = function(id) {
            try { return origSetPC.call(this, id); } catch { captured.set(this, id); }
          };
          Element.prototype.releasePointerCapture = function(id) {
            try { return origRelPC.call(this, id); } catch { if (captured.get(this) === id) captured.delete(this); }
          };
          Element.prototype.hasPointerCapture = function(id) {
            try { if (origHasPC.call(this)) return true; } catch {}
            return captured.get(this) === id;
          };
          try {
            fireEv('pointerdown', 1, 1);
            fireEv('mousedown', 1, 1);
            fireEv('pointerup', 0, 1);
            fireEv('mouseup', 0, 1);
            if (isModalBackdropClick) {
              fireEv('click', 0, 1);
            } else if (typeof targetEl.click === 'function') {
              targetEl.click();
            } else {
              const clickable = targetEl.closest?.('button, a, label, [role="button"], [tabindex]');
              if (clickable && typeof clickable.click === 'function') clickable.click();
              else fireEv('click', 0, 1);
            }
          } finally {
            Element.prototype.setPointerCapture = origSetPC;
            Element.prototype.releasePointerCapture = origRelPC;
            Element.prototype.hasPointerCapture = origHasPC;
          }
          return { clickedInDom: true, modalBackdrop: isModalBackdropClick };
        })()`,
        returnByValue: true,
        userGesture: true
      }, { ownerKey });
      const info = clickRes?.result?.value;
      if (!info || info.missing) fail('mirrorStaleEpoch');
    } else if (req.op === 'fill') {
      const fillRes = await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => {
          const rt = window[Symbol.for('ox.domMirror.v2')];
          const el = rt?.idToNode?.get(${nid});
          if (!el || !el.isConnected || el.nodeType !== 1) return { missing: true };
          const val = ${JSON.stringify(req.text)};
          try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          try { el.focus(); } catch {}
          if (el.tagName === 'SELECT') {
            for (const opt of el.options) {
              if (opt.value === val || opt.text === val) { el.value = opt.value; break; }
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true };
          }
          if (el.isContentEditable) {
            el.textContent = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return { ok: true };
          }
          if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
            el.checked = val === '1' || val === 'true';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true };
          }
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const desc = Object.getOwnPropertyDescriptor(proto, 'value');
          if (desc && typeof desc.set === 'function') desc.set.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true };
        })()`,
        returnByValue: true,
        userGesture: true
      }, { ownerKey });
      const info = fillRes?.result?.value;
      if (!info || info.missing) fail('mirrorStaleEpoch');
    } else if (req.op === 'tap' || req.op === 'drag') {
      const rectRes = await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => {
          const rt = window[Symbol.for('ox.domMirror.v2')];
          const el = rt?.idToNode?.get(${nid});
          if (!el || !el.isConnected || el.nodeType !== 1) return { missing: true };
          try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return { missing: true };
          const x1 = r.left + ${req.x} * r.width;
          const y1 = r.top + ${req.y} * r.height;
          const x2 = ${req.op === 'drag' ? `r.left + ${req.toX} * r.width` : 'x1'};
          const y2 = ${req.op === 'drag' ? `r.top + ${req.toY} * r.height` : 'y1'};
          const fire = (t, cx, cy, btns, det) => {
            const init = {
              bubbles: true, cancelable: true, composed: true, view: window,
              clientX: cx, clientY: cy, screenX: cx, screenY: cy,
              button: 0, buttons: btns, detail: det,
              pointerId: 1, pointerType: 'mouse', isPrimary: true
            };
            if (t.startsWith('pointer') && typeof PointerEvent === 'function') {
              el.dispatchEvent(new PointerEvent(t, init));
            } else {
              el.dispatchEvent(new MouseEvent(t, init));
            }
          };
          const origSetPC = Element.prototype.setPointerCapture;
          const origRelPC = Element.prototype.releasePointerCapture;
          const origHasPC = Element.prototype.hasPointerCapture;
          const captured = new WeakMap();
          Element.prototype.setPointerCapture = function(id) {
            try { return origSetPC.call(this, id); } catch { captured.set(this, id); }
          };
          Element.prototype.releasePointerCapture = function(id) {
            try { return origRelPC.call(this, id); } catch { if (captured.get(this) === id) captured.delete(this); }
          };
          Element.prototype.hasPointerCapture = function(id) {
            try { if (origHasPC.call(this, id)) return true; } catch {}
            return captured.get(this) === id;
          };
          try {
            try { el.focus?.(); } catch {}
            fire('pointerdown', x1, y1, 1, 1);
            fire('mousedown', x1, y1, 1, 1);
            if (${JSON.stringify(req.op === 'drag')}) {
              for (let i = 1; i <= 6; i++) {
                const ix = x1 + (x2 - x1) * i / 6, iy = y1 + (y2 - y1) * i / 6;
                fire('pointermove', ix, iy, 1, 0);
                fire('mousemove', ix, iy, 1, 0);
              }
            }
            fire('pointerup', x2, y2, 0, 1);
            fire('mouseup', x2, y2, 0, 1);
            if (${JSON.stringify(req.op === 'tap')}) {
              const link = el.closest?.('a[href], label');
              if (link && typeof link.click === 'function') link.click();
              else fire('click', x1, y1, 0, 1);
            }
          } finally {
            Element.prototype.setPointerCapture = origSetPC;
            Element.prototype.releasePointerCapture = origRelPC;
            Element.prototype.hasPointerCapture = origHasPC;
          }
          return { synthetic: true };
        })()`,
        returnByValue: true,
        userGesture: true
      }, { ownerKey });
      const pt = rectRes?.result?.value;
      if (!pt || pt.missing) fail('mirrorStaleEpoch');
    } else if (req.op === 'key') {
      const k = req.text;
      const keyMap = { Enter: ['Enter', 13, '\r'], Backspace: ['Backspace', 8, ''], Escape: ['Escape', 27, ''], Tab: ['Tab', 9, ''] };
      const spec = keyMap[k] || [k, 0, k.length === 1 ? k : ''];
      await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => { const el = window[Symbol.for('ox.domMirror.v2')]?.idToNode?.get(${nid}); el?.focus?.(); return true; })()`,
        returnByValue: true, userGesture: true
      }, { ownerKey });
      if (isVisibleTab) { try { wc.focus(); } catch {} }
      await this.mux.send(wc, 'Input.dispatchKeyEvent', { type: spec[2] ? 'keyDown' : 'rawKeyDown', key: spec[0], windowsVirtualKeyCode: spec[1], ...(spec[2] ? { text: spec[2], unmodifiedText: spec[2] } : {}) }, { ownerKey });
      await this.mux.send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: spec[0], windowsVirtualKeyCode: spec[1] }, { ownerKey });
    }

    await wait(50);
    if (session.closed || this.active !== session) fail('mirrorViewChanged');
    if (session.domHasCdpCanvases) session.webglRefreshPending = true;
    this._scheduleDirty(session);
    this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorAct', {
      op: req.op, ref: req.ref, epochBefore, epochAfter: session.epoch, rev: session.rev, durationMs: Date.now() - t0
    });
    return { accepted: true, epoch: session.epoch, rev: session.rev };
  }

  _assertAlive(session, expectedEpoch = null) {
    if (!session || session.closed || this.active !== session) fail('mirrorViewChanged');
    if (expectedEpoch !== null && session.epoch !== expectedEpoch) fail('mirrorStaleEpoch');
  }

  async _performAct(browsers, session, req) {
    const t0 = Date.now();
    const v = browsers.tabs.get(session.tabId);
    const wc = v?.webContents;
    if (!wc || wc.isDestroyed()) {
      await this._releaseSession(browsers, session, 'tab_closed');
      fail('notFound');
    }
    this._assertAlive(session);
    if (req.epoch !== session.epoch || req.rev !== session.rev) {
      fail('mirrorStaleEpoch');
    }
    const ownerKey = this._ownerKey(session);
    const epochBefore = session.epoch;
    const isVisibleTab = browsers.visible === session.tabId && browsers.win && !browsers.win.isDestroyed() && browsers.win.isVisible() && !browsers.win.isMinimized();

    if (req.op === 'tap' || req.op === 'drag') {
      const f = session.frames.get(req.frame);
      if (!f || f.ref !== req.ref || f.epoch !== session.epoch || f.rev !== session.rev) {
        fail('mirrorStaleEpoch');
      }
      const x1 = f.rect.x + req.x * f.rect.width;
      const y1 = f.rect.y + req.y * f.rect.height;
      if (isVisibleTab) { try { wc.focus(); } catch {} }
      if (req.op === 'tap') {
        this._assertAlive(session, epochBefore);
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', buttons: 0, clickCount: 0 }, { ownerKey });
        this._assertAlive(session, epochBefore);
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 }, { ownerKey });
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 }, { ownerKey });
      } else {
        const x2 = f.rect.x + req.toX * f.rect.width;
        const y2 = f.rect.y + req.toY * f.rect.height;
        this._assertAlive(session, epochBefore);
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', buttons: 0, clickCount: 0 }, { ownerKey });
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 }, { ownerKey });
        const steps = 6;
        for (let i = 1; i <= steps; i++) {
          if (session.closed || this.active !== session || session.epoch !== epochBefore) {
            try { await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', buttons: 0, clickCount: 1 }, { ownerKey }); } catch {}
            this._assertAlive(session, epochBefore);
          }
          const ix = x1 + ((x2 - x1) * i) / steps;
          const iy = y1 + ((y2 - y1) * i) / steps;
          await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: ix, y: iy, button: 'left', buttons: 1, clickCount: 0 }, { ownerKey });
        }
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 }, { ownerKey });
      }
    } else if (req.op === 'click') {
      const meta = session.currentMeta?.get(req.ref);
      if (!meta) fail('mirrorStaleEpoch');
      this._assertAlive(session, epochBefore);
      const locRes = await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => {
          const rt = window[Symbol.for('ox.mirror.runtime.v1')];
          const el = rt?.refToEl?.get(${JSON.stringify(req.ref)});
          if (!el || !el.isConnected) return { missing: true };
          try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return { missing: true };
          if (!${JSON.stringify(isVisibleTab)}) {
            try { el.focus(); } catch {}
            el.click();
            return { clickedInDom: true, x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`,
        returnByValue: true,
        userGesture: true
      }, { ownerKey });
      const loc = locRes?.result?.value;
      if (!loc || loc.missing || !Number.isFinite(loc.x) || !Number.isFinite(loc.y)) fail('mirrorStaleEpoch');
      if (!loc.clickedInDom) {
        this._assertAlive(session, epochBefore);
        try { wc.focus(); } catch {}
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: loc.x, y: loc.y, button: 'none', buttons: 0, clickCount: 0 }, { ownerKey });
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: loc.x, y: loc.y, button: 'left', buttons: 1, clickCount: 1 }, { ownerKey });
        await this.mux.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: loc.x, y: loc.y, button: 'left', buttons: 0, clickCount: 1 }, { ownerKey });
      }
    } else if (req.op === 'fill') {
      const meta = session.currentMeta?.get(req.ref);
      if (!meta || meta.kind !== 'input') fail('mirrorStaleEpoch');
      this._assertAlive(session, epochBefore);
      const focusRes = await this.mux.send(wc, 'Runtime.evaluate', {
        expression: `(() => {
          const rt = window[Symbol.for('ox.mirror.runtime.v1')];
          const el = rt?.refToEl?.get(${JSON.stringify(req.ref)});
          if (!el || !el.isConnected) return { missing: true };
          const tag = el.tagName;
          const editable = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable);
          if (!editable || el.disabled || el.readOnly) return { notEditable: true };
          try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch {}
          el.focus();
          if (typeof el.select === 'function') { try { el.select(); } catch {} }
          const r = el.getBoundingClientRect();
          return { ok: true, focused: document.activeElement === el, x: r.left + r.width / 2, y: r.top + r.height / 2, isSelect: tag === 'SELECT', isContentEditable: Boolean(el.isContentEditable) };
        })()`,
        returnByValue: true,
        userGesture: true
      }, { ownerKey });
      if (focusRes?.exceptionDetails) fail('internal');
      const info = focusRes?.result?.value;
      if (!info || info.missing || info.notEditable) fail('mirrorStaleEpoch');
      this._assertAlive(session, epochBefore);
      if (info.isSelect) {
        const selRes = await this.mux.send(wc, 'Runtime.evaluate', {
          expression: `(() => {
            const rt = window[Symbol.for('ox.mirror.runtime.v1')];
            const el = rt?.refToEl?.get(${JSON.stringify(req.ref)});
            if (!el || !el.isConnected || el.disabled) return { ok: false };
            const target = ${JSON.stringify(req.text)};
            let matched = false;
            for (const opt of el.options) {
              if (opt.value === target || opt.text === target) { el.value = opt.value; matched = true; break; }
            }
            if (!matched) return { ok: false, noOption: true };
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true };
          })()`,
          returnByValue: true,
          userGesture: true
        }, { ownerKey });
        if (selRes?.exceptionDetails || !selRes?.result?.value?.ok) fail('invalid');
      } else {
        if (isVisibleTab && info.focused) {
          try { wc.focus(); } catch {}
          await this.mux.send(wc, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 }, { ownerKey });
          await this.mux.send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 }, { ownerKey });
          await this.mux.send(wc, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, { ownerKey });
          await this.mux.send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, { ownerKey });
          if (req.text.length > 0) {
            await this.mux.send(wc, 'Input.insertText', { text: req.text }, { ownerKey });
          }
        }
        this._assertAlive(session, epochBefore);
        // Verify value applied (and apply via native setter for background/detached WebContentsView)
        const applyRes = await this.mux.send(wc, 'Runtime.evaluate', {
          expression: `(() => {
            const rt = window[Symbol.for('ox.mirror.runtime.v1')];
            const el = rt?.refToEl?.get(${JSON.stringify(req.ref)});
            if (!el || !el.isConnected || el.disabled || el.readOnly) return false;
            const val = ${JSON.stringify(req.text)};
            if (el.isContentEditable) {
              if (el.textContent !== val) {
                el.textContent = val;
                el.dispatchEvent(new Event('input', { bubbles: true }));
              }
              return true;
            }
            if (el.value !== val) {
              const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
              const desc = Object.getOwnPropertyDescriptor(proto, 'value');
              if (desc && typeof desc.set === 'function') desc.set.call(el, val);
              else el.value = val;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return true;
          })()`,
          returnByValue: true,
          userGesture: true
        }, { ownerKey });
        if (applyRes?.exceptionDetails || applyRes?.result?.value !== true) fail('mirrorStaleEpoch');
      }
    }

    await wait(50);
    if (session.closed || this.active !== session) fail('mirrorViewChanged');
    // Invalidate current frames after gesture so old frames cannot be replayed
    session.frames.clear();
    this._scheduleDirty(session);

    const durationMs = Date.now() - t0;
    this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorAct', {
      op: req.op,
      ref: req.ref,
      epochBefore,
      epochAfter: session.epoch,
      rev: session.rev,
      durationMs
    });
    return { accepted: true, epoch: session.epoch, rev: session.rev };
  }

  async _releaseSession(browsers, session, reason = 'closed') {
    if (!session) return { released: false };
    session.closed = true;
    if (this.active === session) this.active = null;
    if (session.dirtyTimer) { clearTimeout(session.dirtyTimer); session.dirtyTimer = null; }
    if (session.keepAliveTimer) { clearTimeout(session.keepAliveTimer); session.keepAliveTimer = null; }
    if (typeof session.unsubCdp === 'function') {
      try { session.unsubCdp(); } catch {}
      session.unsubCdp = null;
    }
    const v = browsers?.tabs?.get(session.tabId);
    const wc = v?.webContents;
    const ownerKey = this._ownerKey(session);
    if (wc && !wc.isDestroyed()) {
      if (session.casting) {
        session.casting = false;
        try { await this.mux.send(wc, 'Page.stopScreencast', {}, { ownerKey, timeoutMs: 3000 }); } catch {}
      }
      try { await this.mux.send(wc, 'Runtime.evaluate', { expression: session.protocolMode === 'dom' ? buildDomMirrorCleanupExpression() : buildObserverCleanupExpression(), returnByValue: true }, { ownerKey, timeoutMs: 3000 }); } catch {}
      if (session.emulated) {
        try { await this.mux.send(wc, 'Emulation.setTouchEmulationEnabled', { enabled: false }, { ownerKey, timeoutMs: 3000 }); } catch {}
      }
      await this.mux.clearEmulationIfOwned(wc, ownerKey);
      await this.mux.release(wc, ownerKey);
    }
    session.emulated = false;
    this.mux.emitTelemetry(session.tabId, 'ox.browser.mirrorSession', {
      event: 'released',
      reason,
      peer: session.peer,
      principal: session.principal,
      view: session.view
    });
    if (browsers && typeof browsers.send === 'function') {
      try { browsers.send(session.tabId); } catch {}
    }
    return { released: true };
  }

  async call(browsers, payload) {
    const trusted = this._validateTrusted(payload?.trusted);
    const req = this._validateRequest(payload?.request);
    const connectorId = typeof payload?.connectorId === 'string' ? payload.connectorId : 'local';

    if (req.action === 'mirrorList') {
      return this._listTabs(browsers);
    }

    if (req.action === 'mirrorOpen') {
      if (!browsers || !browsers.win || browsers.win.isDestroyed()) fail('mirrorOffline');
      const tabId = 'browser:' + req.target;
      let v = browsers.tabs.get(tabId);
      let wc = v?.webContents;
      // On-demand mount persisted-but-unopened browser tabs (including local 127.0.0.1 apps)
      if ((!wc || wc.isDestroyed()) && this.getPersistedBrowserTabs && typeof browsers.action === 'function') {
        let persisted = [];
        try { persisted = this.getPersistedBrowserTabs() || []; } catch {}
        const match = persisted.find(t => t && t.id === tabId && typeof t.url === 'string' && this.interactiveUrl(t.url));
        if (match) {
          try {
            browsers.action({ id: tabId, action: 'open', url: match.url });
            v = browsers.tabs.get(tabId);
            wc = v?.webContents;
            if (wc && !wc.isDestroyed()) {
              await new Promise(resolve => {
                let done = false;
                const finish = () => { if (!done) { done = true; clearTimeout(tm); resolve(); } };
                const tm = setTimeout(finish, 3500);
                wc.once('did-finish-load', () => setTimeout(finish, 300));
                wc.once('did-fail-load', finish);
              });
              try { browsers.send(tabId); } catch {}
            }
          } catch {}
        }
      }
      if (!wc || wc.isDestroyed() || !this.interactiveUrl(wc.getURL())) fail('notFound');

      // Any second live peer (or concurrent opener) gets BROWSER_BUSY; never auto-steal.
      if ((this.openingPeer && this.openingPeer !== trusted.peer) || (this.active && this.active.peer !== trusted.peer)) {
        fail('mirrorBusy');
      }
      this.openingPeer = trusted.peer;
      try {
        if (this.active && this.active.peer === trusted.peer) {
          await this._releaseSession(browsers, this.active, 'reopen');
        }
        const session = {
          peer: trusted.peer,
          principal: trusted.principal,
          role: trusted.role,
          connectorId,
          tabId,
          target: req.target,
          view: req.view,
          width: req.width,
          height: req.height,
          epoch: shortId('e'),
          rev: 0,
          protocolMode: req.mode === 'dom' ? 'dom' : 'semantic',
          emulateMobile: req.emulateMobile === true,
          domInitialized: false,
          patchHistory: new Map(),
          mode: req.mode === 'dom' ? 'dom' : 'semantic',
          closed: false,
          emulated: false,
          emulatedWidth: 0,
          emulatedHeight: 0,
          casting: false,
          dirty: false,
          dirtyTimer: null,
          keepAliveTimer: null,
          unsubCdp: null,
          snapshots: new Map(),
          currentMeta: new Map(),
          frames: new Map(),
          rasterCache: new Map(),
          lastRenderStats: null
        };
        this.active = session;
        try {
          await this._attachSessionListeners(browsers, session, wc);
          this.mux.emitTelemetry(tabId, 'ox.browser.mirrorSession', {
            event: 'opened',
            peer: trusted.peer,
            principal: trusted.principal,
            view: req.view,
            width: req.width,
            height: req.height
          });
          browsers.send(tabId);
          return session.protocolMode === 'dom'
            ? await this._renderDomState(browsers, session, { forceFull: true })
            : await this._renderState(browsers, session, { forceFull: true });
        } catch (e) {
          if (this.active === session) {
            await this._releaseSession(browsers, session, 'open_failed');
          }
          throw e;
        }
      } finally {
        if (this.openingPeer === trusted.peer) this.openingPeer = null;
      }
    }

    const s = this.active;
    if (!s || s.closed || s.peer !== trusted.peer || s.principal !== trusted.principal || s.target !== req.target || s.view !== req.view || (payload?.connectorId && s.connectorId !== connectorId)) {
      fail('mirrorViewChanged');
    }

    if (req.action === 'mirrorClose') {
      await this._releaseSession(browsers, s, 'mirrorClose');
      return { closed: true };
    }

    if (req.action === 'mirrorSync') {
      if (s.protocolMode === 'dom') {
        const sameEpoch = req.epoch === s.epoch;
        return await this._renderDomState(browsers, s, { forceFull: !sameEpoch || req.rev === 0, baseRev: sameEpoch ? req.rev : null });
      }
      const sameEpoch = req.epoch === s.epoch;
      const hasBase = sameEpoch && s.snapshots.has(req.rev);
      return await this._renderState(browsers, s, { forceFull: !hasBase, baseRev: hasBase ? req.rev : null });
    }

    if (req.action === 'mirrorAct') {
      return s.protocolMode === 'dom'
        ? await this._performDomAct(browsers, s, req)
        : await this._performAct(browsers, s, req);
    }

    fail('invalid');
  }

  async release(browsers, { peer, view, connectorId } = {}) {
    const s = this.active;
    if (!s) return { released: false };
    if (peer && s.peer !== peer) return { released: false };
    if (view && s.view !== view) return { released: false };
    if (connectorId && s.connectorId !== connectorId) return { released: false };
    return await this._releaseSession(browsers, s, 'release');
  }

  async onConnectorDisconnect(browsers, connectorId) {
    const s = this.active;
    if (!s || s.connectorId !== connectorId) return { released: false };
    return await this._releaseSession(browsers, s, 'connector_disconnect');
  }

  async revokeAll(browsers, reason = 'core_disconnected') {
    const s = this.active;
    if (!s) return { released: false };
    return await this._releaseSession(browsers, s, reason);
  }

  async revokeForTab(browsers, tabId, reason = 'desktop_revoked') {
    const s = this.active;
    if (!s || s.tabId !== tabId) return { released: false };
    return await this._releaseSession(browsers, s, reason);
  }

  onTabNavigation(browsers, tabId, _wc, _newUrl, inPage = false) {
    const s = this.active;
    if (!s || s.tabId !== tabId) return;
    // In DOM mode, same-document pushState/hash changes keep the exact same document
    // and MutationObserver alive — resetting epoch would drop in-flight taps unnecessarily.
    if (inPage && s.protocolMode === 'dom' && s.domInitialized) {
      this._scheduleDirty(s);
      return;
    }
    s.epoch = shortId('e');
    s.rev = 0;
    s.domInitialized = false;
    s.patchHistory.clear();
    s.snapshots.clear();
    s.frames.clear();
    s.rasterCache.clear();
    this._scheduleDirty(s);
  }

  onTabRebound(browsers, tabId, newWc) {
    const s = this.active;
    if (!s || s.tabId !== tabId) return;
    if (typeof s.unsubCdp === 'function') {
      try { s.unsubCdp(); } catch {}
      s.unsubCdp = null;
    }
    s.emulated = false;
    s.casting = false;
    s.epoch = shortId('e');
    s.rev = 0;
    s.domInitialized = false;
    s.patchHistory.clear();
    s.snapshots.clear();
    s.frames.clear();
    s.rasterCache.clear();
    void this._attachSessionListeners(browsers, s, newWc).then(() => this._scheduleDirty(s)).catch(() => {
      void this._releaseSession(browsers, s, 'rebind_failed');
    });
  }

  onTabClose(browsers, tabId) {
    this.lastStatsByTab.delete(tabId);
    const s = this.active;
    if (!s || s.tabId !== tabId) return;
    void this._releaseSession(browsers, s, 'tab_closed');
  }
}

module.exports = {
  BrowserMirror,
  MAX_WIRE_BYTES,
  isSensitiveFieldDescriptor,
  computeMirrorDiff,
  shouldUseNarrowFullPage
};
