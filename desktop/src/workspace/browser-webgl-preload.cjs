'use strict';
// 1. Preserve WebGL drawing buffers on guest pages so DOM mirror canvas capture
//    reads crisp alpha-transparent WebGL frames directly via toDataURL().
// 2. Keep rAF + visibility alive while mirrored, even when the desktop window is
//    minimized, occluded, or in a background tab while controlled from phone.
try {
  const { webFrame } = require('electron');
  webFrame.executeJavaScript(`(() => {
    try {
      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      if (origGetCtx && !origGetCtx.__oxPreservePatched) {
        const wrapped = function(type, attrs) {
          if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') {
            attrs = Object.assign({}, attrs || {}, { preserveDrawingBuffer: true });
          }
          return origGetCtx.call(this, type, attrs);
        };
        wrapped.__oxPreservePatched = true;
        HTMLCanvasElement.prototype.getContext = wrapped;
      }

      const hiddenDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden');
      const visDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
      if (hiddenDesc && hiddenDesc.configurable && !hiddenDesc.get.__oxVisPatched) {
        const origHiddenGet = hiddenDesc.get;
        const newHiddenGet = function() {
          if (window.__oxMirrorForceVisible) return false;
          return origHiddenGet.call(this);
        };
        newHiddenGet.__oxVisPatched = true;
        Object.defineProperty(Document.prototype, 'hidden', { get: newHiddenGet, configurable: true });
      }
      if (visDesc && visDesc.configurable && !visDesc.get.__oxVisPatched) {
        const origVisGet = visDesc.get;
        const newVisGet = function() {
          if (window.__oxMirrorForceVisible) return 'visible';
          return origVisGet.call(this);
        };
        newVisGet.__oxVisPatched = true;
        Object.defineProperty(Document.prototype, 'visibilityState', { get: newVisGet, configurable: true });
      }

      const origRaf = window.requestAnimationFrame;
      const origCancelRaf = window.cancelAnimationFrame;
      if (origRaf && !origRaf.__oxRafPatched) {
        let nextId = 1000000;
        const pending = new Map();
        const runEntry = (id, ts) => {
          const entry = pending.get(id);
          if (!entry) return;
          pending.delete(id);
          try { origCancelRaf.call(window, entry.nativeId); } catch {}
          if (entry.timerId) { try { clearTimeout(entry.timerId); } catch {} }
          try { entry.cb(ts || performance.now()); } catch {}
        };
        const wrappedRaf = function(cb) {
          const id = ++nextId;
          const nativeId = origRaf.call(window, (ts) => runEntry(id, ts));
          const timerId = window.__oxMirrorForceVisible
            ? setTimeout(() => runEntry(id, performance.now()), 40)
            : 0;
          pending.set(id, { cb, nativeId, timerId });
          return id;
        };
        wrappedRaf.__oxRafPatched = true;
        window.requestAnimationFrame = wrappedRaf;
        window.cancelAnimationFrame = function(id) {
          const entry = pending.get(id);
          if (entry) {
            pending.delete(id);
            try { origCancelRaf.call(window, entry.nativeId); } catch {}
            if (entry.timerId) { try { clearTimeout(entry.timerId); } catch {} }
            return;
          }
          return origCancelRaf.call(window, id);
        };
        window.__oxWakeMirrorVisibility = () => {
          window.__oxMirrorForceVisible = true;
          try { document.dispatchEvent(new Event('visibilitychange')); } catch {}
          const stuck = [...pending.keys()];
          for (const id of stuck) {
            setTimeout(() => runEntry(id, performance.now()), 16);
          }
        };
      }

      const origAnimate = Element.prototype.animate;
      if (origAnimate && !origAnimate.__oxAnimPatched) {
        const wrappedAnimate = function(keyframes, options) {
          const anim = origAnimate.call(this, keyframes, options);
          try {
            if (window.__oxMirrorForceVisible && anim) {
              const dur = typeof options === 'number'
                ? options
                : (options && typeof options === 'object' ? Number(options.duration) : NaN);
              const delay = (options && typeof options === 'object' && Number.isFinite(Number(options.delay)))
                ? Number(options.delay) : 0;
              const iters = (options && typeof options === 'object' && options.iterations !== undefined)
                ? Number(options.iterations) : 1;
              if (Number.isFinite(dur) && dur >= 0 && Number.isFinite(iters) && iters > 0 && iters <= 4) {
                const totalMs = Math.min(4000, Math.max(40, Math.round(delay + dur * iters) + 60));
                setTimeout(() => {
                  try {
                    if (anim.playState === 'running' || anim.playState === 'pending') {
                      anim.finish();
                    }
                  } catch {}
                }, totalMs);
              }
            }
          } catch {}
          return anim;
        };
        wrappedAnimate.__oxAnimPatched = true;
        Element.prototype.animate = wrappedAnimate;
      }
    } catch {}
  })();`).catch(() => {});
} catch {}
