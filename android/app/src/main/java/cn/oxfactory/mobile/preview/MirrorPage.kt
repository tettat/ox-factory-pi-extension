package cn.oxfactory.mobile.preview

import android.annotation.SuppressLint
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.*
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.*
import org.json.JSONObject
import java.util.UUID
import kotlin.math.abs

private data class DomMirrorState(val epoch: String, val rev: Long, val title: String = "")

internal fun trustedMirrorShell(): String {
    val bytes = ByteArray(24).also { java.security.SecureRandom().nextBytes(it) }
    return DOM_MIRROR_SHELL_HTML.replace("__OX_SHELL_NONCE__", java.util.Base64.getEncoder().encodeToString(bytes))
}

/** A v1 relay can reject unknown fields before the request even reaches the desktop. */
internal suspend fun <T> negotiateMirrorOpen(open: suspend (String?) -> T): T = try {
    open("dom")
} catch (e: java.io.IOException) {
    // Never probe twice on an ambiguous timeout, a grant denial or a busy tab.
    if (e.message !in setOf("INVALID_MIRROR_MESSAGE", "INVALID_MIRROR_MODE")) throw e
    open(null)
}

private const val DOM_MIRROR_SHELL_HTML = """<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-__OX_SHELL_NONCE__'; style-src 'unsafe-inline' https: http:; img-src data: https: http:; font-src data: https: http:; object-src 'none'; frame-src 'none'; form-action 'none'; connect-src 'none'; base-uri https: http:">
<meta name="viewport" content="width=device-width, initial-scale=1.0, minimum-scale=0.25, maximum-scale=5.0, user-scalable=yes">
<base id="__ox_base" href="https://ox-mirror.invalid/">
<style id="__ox_boot">
  html, body { margin: 0; padding: 0; min-height: 100vh; -webkit-tap-highlight-color: rgba(59,130,246,0.22); }
  [data-ox-nid] { touch-action: manipulation; }
</style>
</head>
<body></body>
<script nonce="__OX_SHELL_NONCE__">
(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const nodeMap = new Map();
  let fillTimers = new Map();
  let pointerStart = null;

  function emitAction(payload) {
    try {
      if (window.OxMirrorBridge && typeof window.OxMirrorBridge.onAction === 'function') {
        window.OxMirrorBridge.onAction(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function safeSetAttr(el, name, val) {
    if (!name) return;
    const low = String(name).toLowerCase();
    if (low.startsWith('on') || low === 'srcdoc' || low === 'nonce' || low === 'is') return;
    if (low === 'data-ox-value') {
      if (document.activeElement !== el) {
        try { el.value = String(val ?? ''); } catch (_) {}
      }
      return;
    }
    if (low === 'data-ox-checked') {
      try { el.checked = val === '1' || val === 'true'; } catch (_) {}
      return;
    }
    if ((low === 'href' || low === 'src' || low === 'action') && /^\s*javascript:/i.test(String(val ?? ''))) return;
    try {
      if (val === null || val === undefined) el.removeAttribute(name);
      else el.setAttribute(name, String(val));
    } catch (_) {}
  }

  function createNode(spec) {
    if (!Array.isArray(spec)) return null;
    const type = spec[0];
    const nid = spec[1];
    if (type === 3) {
      const t = document.createTextNode(String(spec[2] ?? ''));
      nodeMap.set(nid, t);
      return t;
    }
    if (type !== 1) return null;
    const tag = String(spec[2] || 'div');
    if (['script','noscript','base','meta','link','iframe','frame','frameset','object','embed','applet','portal','fencedframe'].includes(tag.toLowerCase().split(':').pop())) return null;
    const attrs = spec[3] || {};
    const children = spec[4] || [];
    const isSvg = spec[5] === 1;
    let el;
    try {
      el = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    } catch (_) {
      el = document.createElement('div');
    }
    el.setAttribute('data-ox-nid', String(nid));
    for (const k of Object.keys(attrs)) {
      safeSetAttr(el, k, attrs[k]);
    }
    nodeMap.set(nid, el);
    for (let i = 0; i < children.length; i++) {
      const ch = createNode(children[i]);
      if (ch) el.appendChild(ch);
    }
    if (attrs['data-ox-value'] !== undefined) {
      try { el.value = String(attrs['data-ox-value']); } catch (_) {}
    }
    return el;
  }

  function removeSubtreeFromMap(node) {
    if (!node) return;
    if (node.nodeType === 1) {
      const nid = Number(node.getAttribute('data-ox-nid'));
      if (nid) nodeMap.delete(nid);
    }
    if (node.childNodes) {
      for (let i = 0; i < node.childNodes.length; i++) removeSubtreeFromMap(node.childNodes[i]);
    }
  }

  function paintCanvas(nid, dataUri, w, h) {
    const cv = nodeMap.get(nid);
    if (!cv || cv.tagName !== 'CANVAS' || !dataUri) return;
    const img = new Image();
    img.onload = () => {
      try {
        const nw = img.naturalWidth || w || cv.width || 1;
        const nh = img.naturalHeight || h || cv.height || 1;
        const before = cv.getBoundingClientRect();
        if (cv.width !== nw) cv.width = nw;
        if (cv.height !== nh) cv.height = nh;
        const after = cv.getBoundingClientRect();
        if (before.width > 0 && before.height > 0 && !cv.style.width && !cv.style.height &&
            (Math.abs(after.width - before.width) > 2 || Math.abs(after.height - before.height) > 2)) {
          cv.style.width = before.width + 'px';
          cv.style.height = before.height + 'px';
        }
        const ctx = cv.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, cv.width, cv.height);
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
      } catch (_) {}
    };
    img.src = dataUri;
  }

  function applyCss(css) {
    if (!css) return;
    const head = document.head;
    for (const old of [...head.querySelectorAll('[data-ox-css]')]) old.remove();
    // External CDN stylesheets come BEFORE inline style overrides to preserve CSS cascade order
    const links = Array.isArray(css.externalLinks) ? css.externalLinks : [];
    for (const l of links) {
      if (typeof l.href === 'string' && /^https:\/\//i.test(l.href)) {
        const lnk = document.createElement('link');
        lnk.rel = 'stylesheet';
        lnk.href = l.href;
        lnk.setAttribute('data-ox-css', String(l.id || 'x'));
        head.appendChild(lnk);
      }
    }
    const sheets = Array.isArray(css.sheets) ? css.sheets : [];
    for (const s of sheets) {
      const st = document.createElement('style');
      st.setAttribute('data-ox-css', String(s.id || 's'));
      st.textContent = String(s.text || '');
      head.appendChild(st);
    }
    // Guard against Android WebView collapsing `html, body { height: 100%; overflow: hidden }` to 0px
    const guard = document.createElement('style');
    guard.setAttribute('data-ox-css', '__ox_guard');
    guard.textContent = 'html, body { min-height: 100vh !important; }';
    head.appendChild(guard);
  }

  function applyHtmlAttrs(attrs) {
    if (!attrs || typeof attrs !== 'object') return;
    const root = document.documentElement;
    for (const a of [...root.attributes]) root.removeAttribute(a.name);
    for (const k of Object.keys(attrs)) safeSetAttr(root, k, attrs[k]);
  }

  function applyFull(p) {
    nodeMap.clear();
    if (p.baseUrl && /^https?:\/\//i.test(p.baseUrl)) {
      const b = document.getElementById('__ox_base');
      if (b) b.setAttribute('href', p.baseUrl);
    }
    applyHtmlAttrs(p.htmlAttrs);
    applyCss(p.css);
    const body = document.body;
    for (const a of [...body.attributes]) body.removeAttribute(a.name);
    body.innerHTML = '';
    const tree = p.tree;
    if (Array.isArray(tree) && tree[0] === 1) {
      const bodyNid = tree[1];
      const bodyAttrs = tree[3] || {};
      const bodyChildren = tree[4] || [];
      body.setAttribute('data-ox-nid', String(bodyNid));
      for (const k of Object.keys(bodyAttrs)) safeSetAttr(body, k, bodyAttrs[k]);
      nodeMap.set(bodyNid, body);
      for (let i = 0; i < bodyChildren.length; i++) {
        const ch = createNode(bodyChildren[i]);
        if (ch) body.appendChild(ch);
      }
    }
    const canvases = Array.isArray(p.canvases) ? p.canvases : [];
    for (const c of canvases) {
      paintCanvas(c.nid, c.image, c.w, c.h);
    }
  }

  function applyPatch(p) {
    if (p.css) applyCss(p.css);
    const ops = Array.isArray(p.ops) ? p.ops : [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (!Array.isArray(op) || !op.length) continue;
      const t = op[0];
      if (t === 'a') {
        const parent = nodeMap.get(op[1]);
        if (!parent) continue;
        const prev = op[2] ? nodeMap.get(op[2]) : null;
        const created = createNode(op[3]);
        if (!created) continue;
        if (prev && prev.parentNode === parent) {
          parent.insertBefore(created, prev.nextSibling);
        } else if (!op[2]) {
          parent.insertBefore(created, parent.firstChild);
        } else {
          parent.appendChild(created);
        }
      } else if (t === 'r') {
        const node = nodeMap.get(op[1]);
        if (node) {
          removeSubtreeFromMap(node);
          nodeMap.delete(op[1]);
          if (node.parentNode) node.parentNode.removeChild(node);
        }
      } else if (t === 'u') {
        const el = nodeMap.get(op[1]);
        if (el && el.nodeType === 1) safeSetAttr(el, op[2], op[3]);
      } else if (t === 't') {
        const tn = nodeMap.get(op[1]);
        if (tn && tn.nodeType === 3) tn.nodeValue = String(op[2] ?? '');
      } else if (t === 'p') {
        const el = nodeMap.get(op[1]);
        if (el && el.nodeType === 1) {
          if (op[2] === 'checked') {
            try { el.checked = Boolean(op[3]); } catch (_) {}
          } else if (op[2] === 'value' && document.activeElement !== el) {
            try { el.value = String(op[3] ?? ''); } catch (_) {}
          }
        }
      } else if (t === 'c') {
        paintCanvas(op[1], op[2], op[3], op[4]);
      } else if (t === 'h') {
        applyHtmlAttrs(op[1]);
      }
    }
  }

  function findNidEl(target) {
    let cur = target;
    while (cur && cur.nodeType === 1) {
      const nid = cur.getAttribute('data-ox-nid');
      if (nid) return { el: cur, nid: Number(nid) };
      cur = cur.parentElement;
    }
    return null;
  }

  function isTextInput(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return true;
    if (tag === 'INPUT') {
      const t = (el.type || 'text').toLowerCase();
      return !['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file'].includes(t);
    }
    return false;
  }

  document.addEventListener('click', (e) => {
    // Local controls live under the mirrored BODY (which also has a remote nid).
    if (drawerBtn?.contains(e.target) || e.target === drawerBackdrop) return;
    const hit = findNidEl(e.target);
    if (!hit) return;
    if (hit.el.tagName === 'CANVAS') return;
    if (isTextInput(hit.el)) return;
    e.preventDefault();
    e.stopPropagation();
    emitAction({ op: 'click', ref: 'd' + hit.nid });
    if (drawerOpen && detectedSidebars.some(s => s.contains(hit.el))) setDrawerOpen(false);
  }, true);

  document.addEventListener('input', (e) => {
    const hit = findNidEl(e.target);
    if (!hit || !isTextInput(hit.el)) return;
    const val = hit.el.isContentEditable ? (hit.el.textContent || '') : String(hit.el.value ?? '');
    clearTimeout(fillTimers.get(hit.nid));
    fillTimers.set(hit.nid, setTimeout(() => {
      fillTimers.delete(hit.nid);
      emitAction({ op: 'fill', ref: 'd' + hit.nid, text: val.slice(0, 4000) });
    }, 240));
  }, true);

  document.addEventListener('change', (e) => {
    const hit = findNidEl(e.target);
    if (!hit || !isTextInput(hit.el)) return;
    clearTimeout(fillTimers.get(hit.nid));
    const val = hit.el.isContentEditable ? (hit.el.textContent || '') : String(hit.el.value ?? '');
    emitAction({ op: 'fill', ref: 'd' + hit.nid, text: val.slice(0, 4000) });
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const hit = findNidEl(e.target);
    if (!hit || !isTextInput(hit.el) || hit.el.tagName === 'TEXTAREA') return;
    clearTimeout(fillTimers.get(hit.nid));
    const val = hit.el.isContentEditable ? (hit.el.textContent || '') : String(hit.el.value ?? '');
    emitAction({ op: 'fill', ref: 'd' + hit.nid, text: val.slice(0, 4000) });
    setTimeout(() => emitAction({ op: 'key', ref: 'd' + hit.nid, text: 'Enter' }), 80);
  }, true);

  document.addEventListener('pointerdown', (e) => {
    const hit = findNidEl(e.target);
    if (!hit || hit.el.tagName !== 'CANVAS') { pointerStart = null; return; }
    const r = hit.el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    pointerStart = {
      nid: hit.nid,
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
      cx: e.clientX,
      cy: e.clientY
    };
  }, true);

  document.addEventListener('pointerup', (e) => {
    if (!pointerStart) return;
    const st = pointerStart;
    pointerStart = null;
    const cv = nodeMap.get(st.nid);
    if (!cv) return;
    const r = cv.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const nx = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    const moved = Math.hypot(e.clientX - st.cx, e.clientY - st.cy);
    if (moved > 14) {
      emitAction({ op: 'drag', ref: 'd' + st.nid, frame: 'c' + st.nid, x: st.x, y: st.y, toX: nx, toY: ny });
    } else {
      emitAction({ op: 'tap', ref: 'd' + st.nid, frame: 'c' + st.nid, x: st.x, y: st.y });
    }
  }, true);

  let mobileAdaptEnabled = true;
  let detectedSidebars = [];
  let drawerOpen = false;
  let drawerBtn = null;
  let drawerBackdrop = null;
  let adaptTimer = null;
  let adaptStyle = null;

  function setDrawerOpen(v) {
    drawerOpen = v;
    for (const s of detectedSidebars) s.classList.toggle('__ox-drawer-open', v);
    drawerBackdrop.classList.toggle('open', v);
    drawerBtn.textContent = v ? '✕ 收起' : '☰ 菜单';
    drawerBtn.setAttribute('aria-expanded', String(v));
  }

  function clearMobileAdapt() {
    for (const el of detectedSidebars) {
      el.classList.remove('__ox-drawer-panel', '__ox-drawer-open');
    }
    detectedSidebars = [];
    drawerOpen = false;
    document.documentElement.classList.remove('__ox-mobile-adapt');
    if (drawerBtn) { drawerBtn.remove(); drawerBtn = null; }
    if (drawerBackdrop) { drawerBackdrop.remove(); drawerBackdrop = null; }
    if (adaptStyle) { adaptStyle.remove(); adaptStyle = null; }
  }

  function applyGenericMobileAdapt() {
    clearMobileAdapt();
    if (!mobileAdaptEnabled) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 390;
    const vh = window.innerHeight || document.documentElement.clientHeight || 780;
    if (vw >= 700) return;

    const candidates = [];
    const walk = (el, depth) => {
      if (!el || el.nodeType !== 1 || depth > 8) return;
      const tag = el.tagName;
      if (tag === 'CANVAS' || tag === 'SVG' || tag === 'IMG' || tag === 'TABLE' || tag === 'DIALOG') return;
      const r = el.getBoundingClientRect();
      if (r.width >= 135 && r.width <= Math.min(340, vw * 0.88) && r.height >= vh * 0.45 && r.left >= -8 && r.left <= 48) {
        const parent = el.parentElement;
        if (parent) {
          const sibs = [...parent.children].filter(c => c !== el && c.nodeType === 1);
          const hasRightMain = sibs.some(s => {
            const sr = s.getBoundingClientRect();
            return sr.width >= 140 && sr.height >= vh * 0.35 && sr.left >= r.right - 24;
          });
          if (hasRightMain) {
            candidates.push(el);
            return;
          }
        }
      }
      for (let i = 0; i < el.children.length && i < 24; i++) walk(el.children[i], depth + 1);
    };
    walk(document.body, 0);

    const sidebars = [];
    for (const c of candidates) {
      let target = c;
      const r0 = target.getBoundingClientRect();
      while (target.parentElement && target.parentElement !== document.body) {
        const pr = target.parentElement.getBoundingClientRect();
        if (Math.abs(pr.width - r0.width) <= 10 && Math.abs(pr.left - r0.left) <= 10 && pr.height >= vh * 0.45) {
          target = target.parentElement;
        } else break;
      }
      if (sidebars.some(s => s.el.contains(target) || target.contains(s.el))) continue;
      sidebars.push({ el: target, origW: Math.round(target.getBoundingClientRect().width) });
    }

    const overflows = document.documentElement.scrollWidth > vw * 1.12;
    if (!sidebars.length && !overflows) return;

    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const drawerBg = (!bodyBg || bodyBg === 'rgba(0, 0, 0, 0)' || bodyBg === 'transparent') ? '#ffffff' : bodyBg;

    const style = document.createElement('style');
    style.id = '__ox_mobile_adapt_css';
    style.textContent =
      'html.__ox-mobile-adapt, html.__ox-mobile-adapt body { max-width: 100vw !important; overflow-x: hidden !important; }\n' +
      'html.__ox-mobile-adapt body:has(> canvas, > table) { overflow-x: auto !important; }\n' +
      'html.__ox-mobile-adapt * { min-width: 0 !important; }\n' +
      'html.__ox-mobile-adapt .__ox-drawer-panel { position: fixed !important; top: 0 !important; left: 0 !important; bottom: 0 !important; width: min(78vw, 280px) !important; max-width: 82vw !important; height: 100vh !important; z-index: 2147483640 !important; transform: translateX(-108%) !important; transition: transform 0.2s ease !important; overflow-y: auto !important; box-shadow: 4px 0 24px rgba(0,0,0,0.35) !important; }\n' +
      'html.__ox-mobile-adapt .__ox-drawer-panel.__ox-drawer-open { transform: translateX(0) !important; }\n' +
      '#__ox_drawer_backdrop { position: fixed; inset: 0; z-index: 2147483638; background: rgba(0,0,0,0.42); display: none; }\n' +
      '#__ox_drawer_backdrop.open { display: block; }\n' +
      '#__ox_drawer_btn { position: fixed; left: 12px; bottom: 18px; z-index: 2147483645; height: 38px; padding: 0 14px; border-radius: 19px; border: 0; background: rgba(24,24,27,0.88); color: #fff; font: 600 13px/38px system-ui,sans-serif; box-shadow: 0 4px 16px rgba(0,0,0,0.32); }';
    document.head.appendChild(style);
    adaptStyle = style;
    document.documentElement.classList.add('__ox-mobile-adapt');
    // Use a disposable stylesheet, not mutations of the site's inline style.
    // A live desktop patch remains authoritative when returning to raw mode.
    const overrides = new WeakMap();
    function override(el, prop, value) {
      const nid = el.getAttribute('data-ox-nid');
      if (!nid || !/^\d+$/.test(nid) || !style.sheet) return;
      let rule = overrides.get(el);
      if (!rule) {
        const i = style.sheet.insertRule('html.__ox-mobile-adapt [data-ox-nid="' + nid + '"] {}', style.sheet.cssRules.length);
        rule = style.sheet.cssRules[i]; overrides.set(el, rule);
      }
      rule.style.setProperty(prop, value, 'important');
    }

    const sidebarEls = sidebars.map(s => s.el);
    if (sidebars.length) {
      detectedSidebars = sidebarEls;
      for (const s of sidebars) {
        const scs = getComputedStyle(s.el);
        if (!scs.backgroundColor || scs.backgroundColor === 'rgba(0, 0, 0, 0)' || scs.backgroundColor === 'transparent') {
          override(s.el, 'background-color', drawerBg);
        }
        s.el.classList.add('__ox-drawer-panel');
        const parent = s.el.parentElement;
        if (parent) {
          const pcs = getComputedStyle(parent);
          if (parseFloat(pcs.paddingLeft) >= s.origW - 24) override(parent, 'padding-left', '0px');
          for (const sib of [...parent.children]) {
            if (sib === s.el || sib.nodeType !== 1) continue;
            const bcs = getComputedStyle(sib);
            if (parseFloat(bcs.marginLeft) >= s.origW - 24) override(sib, 'margin-left', '0px');
            if ((bcs.position === 'absolute' || bcs.position === 'fixed') && parseFloat(bcs.left) >= s.origW - 24) {
              override(sib, 'left', '0px');
              override(sib, 'width', '100%');
            }
          }
        }
      }
      drawerBackdrop = document.createElement('div');
      drawerBackdrop.id = '__ox_drawer_backdrop';
      drawerBtn = document.createElement('button');
      drawerBtn.id = '__ox_drawer_btn';
      drawerBtn.type = 'button';
      drawerBtn.textContent = '☰ 菜单';
      setDrawerOpen(false);
      drawerBtn.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); setDrawerOpen(!drawerOpen); }, true);
      drawerBackdrop.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); setDrawerOpen(false); }, true);
      document.body.appendChild(drawerBackdrop);
      document.body.appendChild(drawerBtn);
    }

    {
      const all = document.body.querySelectorAll('div, main, section, article, header, footer');
      for (let i = 0; i < all.length && i < 1500; i++) {
        const el = all[i];
        if (el.id === '__ox_drawer_backdrop' || el.id === '__ox_drawer_btn') continue;
        if (sidebarEls.some(s => s === el || s.contains(el))) continue;
        const r = el.getBoundingClientRect();
        const wideGraphic = el.scrollWidth > el.clientWidth + 1 && el.querySelector('canvas, table');
        if (r.width <= vw * 1.03 && r.left <= 24 && !wideGraphic) continue;
        if (r.left >= 120 && r.width >= 150) {
          const cs0 = getComputedStyle(el);
          if (parseFloat(cs0.marginLeft) >= 120) override(el, 'margin-left', '0px');
          if ((cs0.position === 'absolute' || cs0.position === 'fixed') && parseFloat(cs0.left) >= 120) {
            override(el, 'left', '0px');
          }
        }
        if (el.querySelector('canvas, table')) {
          override(el, 'max-width', '100vw');
          override(el, 'overflow-x', 'auto');
          continue;
        }
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed') {
          override(el, 'max-width', '100%');
          if (parseFloat(cs.width) > vw * 1.03) override(el, 'width', '100%');
          override(el, 'box-sizing', 'border-box');
        }
        if (cs.display === 'flex' && cs.flexWrap === 'nowrap' && el.scrollWidth > vw * 1.05) {
          override(el, 'flex-wrap', 'wrap');
        }
      }
    }
  }

  function scheduleMobileAdapt() {
    clearTimeout(adaptTimer);
    adaptTimer = setTimeout(() => { try { applyGenericMobileAdapt(); } catch (_) {} }, 220);
  }

  window.__oxMirror = {
    apply(rawJson) {
      const p = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
      if (!p) return;
      if (p.kind === 'full') { clearMobileAdapt(); applyFull(p); scheduleMobileAdapt(); }
      else if (p.kind === 'patch') applyPatch(p);
    },
    setAdapt(enabled) {
      mobileAdaptEnabled = Boolean(enabled);
      if (mobileAdaptEnabled) scheduleMobileAdapt();
      else clearMobileAdapt();
    }
  };
})();
</script>
</html>"""

@Composable internal fun MirrorPage(api: HubApi, device: String, back: () -> Unit) {
    val life = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var channel by remember(api, device) { mutableStateOf<MirrorChannel?>(null) }
    var tabs by remember(api, device) { mutableStateOf(listOf<Pair<String, String>>()) }
    var target by remember(api, device) { mutableStateOf("") }
    var view by remember { mutableStateOf("") }
    var doc by remember { mutableStateOf<MirrorDocument?>(null) }
    var domState by remember { mutableStateOf<DomMirrorState?>(null) }
    var isDomMode by remember { mutableStateOf(false) }
    var pendingPayloads by remember { mutableStateOf(listOf<String>()) }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var webViewReady by remember { mutableStateOf(false) }
    var status by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    // Display modes: 0 = 手机适配 (PC untouched, generic mobile reflow), 1 = 电脑窄屏 (PC mobile emulation), 2 = 原版 (raw PC)
    var displayMode by remember(target) { mutableIntStateOf(0) }
    val config = LocalConfiguration.current
    val width = config.screenWidthDp.coerceIn(240, 2048)
    val height = config.screenHeightDp.coerceIn(200, 4096)

    fun deliverToWebView(jsonPayload: String) {
        val wv = webViewRef
        if (wv != null && webViewReady) {
            val js = "window.__oxMirror&&window.__oxMirror.apply(" + JSONObject.quote(jsonPayload) + ");"
            wv.evaluateJavascript(js, null)
        } else {
            pendingPayloads = pendingPayloads + jsonPayload
        }
    }

    LaunchedEffect(webViewRef, webViewReady, pendingPayloads) {
        val wv = webViewRef ?: return@LaunchedEffect
        if (!webViewReady || pendingPayloads.isEmpty()) return@LaunchedEffect
        val batch = pendingPayloads
        pendingPayloads = emptyList()
        for (p in batch) {
            val js = "window.__oxMirror&&window.__oxMirror.apply(" + JSONObject.quote(p) + ");"
            wv.evaluateJavascript(js, null)
        }
    }

    LaunchedEffect(api, device, life, retry) {
        if (device.isEmpty()) { status = "请先选择电脑"; return@LaunchedEffect }
        life.repeatOnLifecycle(Lifecycle.State.STARTED) {
            var pause = 1000L
            while (isActive) {
                val c = MirrorChannel(api, device)
                try {
                    status = "连接中…"
                    c.connect(this)
                    val a = c.call("mirrorList").getJSONArray("tabs")
                    require(a.length() <= 128)
                    tabs = (0 until a.length()).map { a.getJSONObject(it) }.mapNotNull {
                        val id = it.getString("target")
                        if (mirrorId.matches(id)) id to it.optString("title").take(160).ifBlank { "网页" } else null
                    }
                    if (tabs.none { it.first == target }) target = ""
                    channel = c; status = ""; pause = 1000L
                    c.disconnected.await()
                } catch (e: CancellationException) {
                    if (!isActive) throw e
                    status = "连接超时，正在重连…"
                } catch (e: Exception) {
                    status = if (e.message == "BROWSER_DISCONNECTED") "连接波动，正在重连…" else "电脑浏览器未连接"
                } finally {
                    channel = null; doc = null; domState = null; isDomMode = false; c.close()
                }
                delay(pause); pause = (pause * 2).coerceAtMost(20000L)
            }
        }
    }

    val c = channel
    val emulateMobileOnPc = displayMode == 1
    LaunchedEffect(webViewRef, webViewReady, displayMode) {
        val wv = webViewRef ?: return@LaunchedEffect
        if (!webViewReady) return@LaunchedEffect
        val adapt = displayMode == 0
        wv.evaluateJavascript("window.__oxMirror&&window.__oxMirror.setAdapt(${if (adapt) "true" else "false"});", null)
    }
    LaunchedEffect(c, target, width, height, retry, emulateMobileOnPc) {
        doc = null; domState = null; isDomMode = false; pendingPayloads = emptyList(); sending = false
        if (c == null || target.isEmpty()) return@LaunchedEffect
        val t = target; val v = UUID.randomUUID().toString(); view = v
        fun args() = json("target" to t, "view" to v)
        try {
            status = "正在同步页面…"
            val openResp = negotiateMirrorOpen { mode ->
                val body = args().put("width", width).put("height", height)
                if (mode != null) body.put("mode", mode)
                if (mode == "dom" && emulateMobileOnPc) body.put("emulateMobile", true)
                c.call("mirrorOpen", body)
            }
            if (openResp.optString("format") == "dom-v2") {
                isDomMode = true
                var st = DomMirrorState(openResp.getString("epoch"), openResp.getLong("rev"), openResp.optString("title"))
                domState = st
                status = ""
                deliverToWebView(openResp.toString())
                while (isActive) {
                    val signal = withTimeoutOrNull(8000) { c.dirty.receiveCatching() }
                    if (signal != null && signal.isClosed) break
                    if (signal != null && signal.getOrNull() != v) continue
                    val syncResp = c.call("mirrorSync", args().put("epoch", st.epoch).put("rev", st.rev))
                    val kind = syncResp.optString("kind")
                    val nextEpoch = syncResp.optString("epoch", st.epoch)
                    val nextRev = syncResp.optLong("rev", st.rev)
                    val nextTitle = syncResp.optString("title").ifBlank { st.title }
                    if (kind == "full" || kind == "patch") {
                        st = DomMirrorState(nextEpoch, nextRev, nextTitle)
                        domState = st
                        deliverToWebView(syncResp.toString())
                    } else if (kind == "unchanged") {
                        st = DomMirrorState(nextEpoch, nextRev, nextTitle)
                        domState = st
                    }
                }
            } else {
                // Graceful fallback to v1 semantic list if connected to older desktop
                var d = MirrorDocument.apply(null, openResp)
                doc = d; status = ""
                while (isActive) {
                    val signal = withTimeoutOrNull(15000) { c.dirty.receiveCatching() }
                    if (signal != null && signal.isClosed) break
                    if (signal != null && signal.getOrNull() != v) continue
                    val result = c.call("mirrorSync", args().put("epoch", d.epoch).put("rev", d.rev))
                    d = try {
                        MirrorDocument.apply(d, result)
                    } catch (_: IllegalArgumentException) {
                        MirrorDocument.apply(null, c.call("mirrorSync", args().put("epoch", d.epoch).put("rev", 0)))
                    }
                    doc = d
                }
            }
        } catch (e: CancellationException) {
            if (!isActive) throw e
            status = "同步超时"
        } catch (_: Exception) {
            status = "页面已变化，请刷新"
        } finally {
            doc = null; domState = null
            if (c === channel && !c.disconnected.isCompleted) {
                withContext(NonCancellable) {
                    withTimeoutOrNull(800) { runCatching { c.call("mirrorClose", args()) } }
                }
            }
        }
    }

    fun sendDomAction(rawJson: String) {
        val st = domState ?: return
        val link = c ?: return
        val v = view; val t = target
        val msg = runCatching { JSONObject(rawJson) }.getOrNull() ?: return
        val op = msg.optString("op")
        val ref = msg.optString("ref")
        if (op.isEmpty() || ref.isEmpty()) return
        val args = json("target" to t, "view" to v, "epoch" to st.epoch, "rev" to st.rev, "ref" to ref, "op" to op)
        if (msg.has("text")) args.put("text", msg.getString("text"))
        if (msg.has("frame")) args.put("frame", msg.getString("frame"))
        if (msg.has("x")) args.put("x", msg.getDouble("x"))
        if (msg.has("y")) args.put("y", msg.getDouble("y"))
        if (msg.has("toX")) args.put("toX", msg.getDouble("toX"))
        if (msg.has("toY")) args.put("toY", msg.getDouble("toY"))
        scope.launch {
            try {
                link.call("mirrorAct", args)
            } catch (_: Exception) {
                // Re-sync cleanly on stale epoch or network hiccup
            } finally {
                if (view == v) link.dirty.trySend(v)
            }
        }
    }

    fun actV1(n: MirrorNode, op: String, extra: JSONObject) {
        val d = doc ?: return; val link = c ?: return; if (sending) return
        val v = view; val t = target
        val args = json("target" to t, "view" to v, "epoch" to d.epoch, "rev" to d.rev, "ref" to n.ref, "op" to op)
        extra.keys().forEach { args.put(it, extra.get(it)) }
        sending = true
        scope.launch {
            try { link.call("mirrorAct", args) }
            catch (e: CancellationException) { if (!isActive) throw e; status = "请核对操作结果" }
            catch (_: Exception) { status = "请核对操作结果" }
            finally { if (view == v) { sending = false; link.dirty.trySend(v) } }
        }
    }

    BackHandler(target.isNotEmpty()) { target = "" }
    Column(Modifier.fillMaxSize()) {
        Row(
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 2.dp)
        ) {
            TextButton(onClick = { if (target.isEmpty()) back() else target = "" }) { Text("返回") }
            val pageTitle = domState?.title?.ifBlank { tabs.firstOrNull { it.first == target }?.second.orEmpty() }
                ?: tabs.firstOrNull { it.first == target }?.second.orEmpty()
            if (target.isNotEmpty() && pageTitle.isNotEmpty()) {
                Text(
                    pageTitle,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(horizontal = 8.dp)
                )
            }
            if (target.isNotEmpty() && isDomMode) {
                val modeLabel = when (displayMode) {
                    0 -> "适配"
                    1 -> "窄屏"
                    else -> "原版"
                }
                TextButton(onClick = { displayMode = (displayMode + 1) % 3 }) { Text(modeLabel) }
            }
            TextButton(onClick = { retry++ }) { Text("刷新") }
        }
        if (status.isNotEmpty()) {
            Text(status, style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        }
        if (target.isEmpty()) {
            Column(Modifier.fillMaxSize().padding(horizontal = 16.dp)) {
                Text("电脑网页", style = MaterialTheme.typography.headlineSmall)
                if (c != null && tabs.isEmpty()) Text("电脑没有打开的网页")
                LazyColumn {
                    items(tabs, key = { it.first }) { t ->
                        ListItem(
                            headlineContent = { Text(t.second) },
                            modifier = Modifier.clickable(enabled = c != null) { target = t.first }
                        )
                    }
                }
            }
        } else if (isDomMode) {
            MirrorDomWebView(
                modifier = Modifier.weight(1f).fillMaxWidth(),
                onReady = { wv -> webViewRef = wv; webViewReady = true },
                onRelease = { webViewRef = null; webViewReady = false },
                onAction = ::sendDomAction
            )
        } else key(target, doc?.epoch) {
            LazyColumn(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp)
            ) {
                items(doc?.nodes.orEmpty(), key = { it.ref }) { n ->
                    when (n.kind) {
                        "heading" -> Text(n.text, style = MaterialTheme.typography.titleMedium)
                        "button", "link" -> TextButton(enabled = !sending, onClick = { actV1(n, "click", JSONObject()) }) { Text(n.text) }
                        "input" -> {
                            var draft by remember(n.text) { mutableStateOf(n.text) }
                            OutlinedTextField(
                                draft, { draft = it.take(4000) }, singleLine = true, modifier = Modifier.fillMaxWidth(),
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                                keyboardActions = KeyboardActions(onDone = { actV1(n, "fill", json("text" to draft)) })
                            )
                        }
                        "image", "raster" -> MirrorPixels(n, ::actV1)
                        else -> Text(n.text)
                    }
                }
            }
        }
    }
}

internal class MirrorJsBridge(
    private val mainHandler: Handler,
    private val dispatch: (String) -> Unit
) {
    @JavascriptInterface
    fun onAction(json: String) {
        mainHandler.post { dispatch(json) }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun MirrorDomWebView(
    modifier: Modifier,
    onReady: (WebView) -> Unit,
    onRelease: () -> Unit,
    onAction: (String) -> Unit
) {
    val currentReady by rememberUpdatedState(onReady)
    val currentRelease by rememberUpdatedState(onRelease)
    val currentAction by rememberUpdatedState(onAction)
    val mainHandler = remember { Handler(Looper.getMainLooper()) }

    AndroidView(
        modifier = modifier,
        factory = { ctx ->
            WebView(ctx).apply {
                layoutParams = android.view.ViewGroup.LayoutParams(
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                    android.view.ViewGroup.LayoutParams.MATCH_PARENT
                )
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    @Suppress("DEPRECATION") setAllowFileAccessFromFileURLs(false)
                    @Suppress("DEPRECATION") setAllowUniversalAccessFromFileURLs(false)
                    javaScriptCanOpenWindowsAutomatically = false
                    setSupportMultipleWindows(false)
                    setSupportZoom(true)
                    builtInZoomControls = true
                    displayZoomControls = false
                    useWideViewPort = true
                    loadWithOverviewMode = false
                }
                addJavascriptInterface(MirrorJsBridge(mainHandler) { currentAction(it) }, "OxMirrorBridge")
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
                    override fun onPageFinished(view: WebView, url: String?) {
                        currentReady(view)
                    }
                }
                loadDataWithBaseURL("https://ox-mirror.invalid/", trustedMirrorShell(), "text/html", "utf-8", null)
            }
        },
        onRelease = { wv ->
            currentRelease()
            wv.removeJavascriptInterface("OxMirrorBridge")
            wv.destroy()
        },
        update = {}
    )
}

@Composable private fun MirrorPixels(n: MirrorNode, act: (MirrorNode, String, JSONObject) -> Unit) {
    val bitmap by produceState<android.graphics.Bitmap?>(null, n.image) {
        value = withContext(Dispatchers.Default) {
            runCatching {
                val bytes = Base64.decode(n.image.substringAfter(','), Base64.DEFAULT)
                val opt = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opt)
                require(opt.outWidth in 1..4096 && opt.outHeight in 1..4096 && opt.outWidth.toLong() * opt.outHeight <= 8_000_000)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }.getOrNull()
        }
    }
    val currentAct by rememberUpdatedState(act); val image = bitmap
    if (image != null) {
        val pointer = if (n.kind != "raster") Modifier else Modifier.pointerInput(n.ref, n.frame) {
            awaitEachGesture {
                val down = awaitFirstDown(); val start = down.position; down.consume()
                var pos = start; var single = true
                do {
                    val event = awaitPointerEvent(); if (event.changes.size != 1) single = false
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    pos = change.position; change.consume()
                } while (event.changes.any { it.pressed })
                if (single && size.width > 0 && size.height > 0) {
                    fun norm(v: Float, s: Int) = (v / s).toDouble().coerceIn(0.0, 1.0)
                    val args = json("frame" to n.frame, "x" to norm(start.x, size.width), "y" to norm(start.y, size.height))
                    val drag = abs(pos.x - start.x) + abs(pos.y - start.y) > viewConfiguration.touchSlop
                    if (drag) { args.put("toX", norm(pos.x, size.width)); args.put("toY", norm(pos.y, size.height)) }
                    currentAct(n, if (drag) "drag" else "tap", args)
                }
            }
        }
        Image(image.asImageBitmap(), n.text, Modifier.fillMaxWidth().aspectRatio(n.width.toFloat() / n.height).then(pointer), contentScale = ContentScale.FillBounds)
    }
}
