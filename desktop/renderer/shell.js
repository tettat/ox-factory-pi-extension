'use strict';
(function initShell() {
  const fmt = window.OxFormat;
  const { createDeskController } = window.OxState;
  const el = id => document.getElementById(id);

  function node(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function cloneIcon(tplId) {
    const tpl = el(tplId);
    return tpl ? tpl.content.cloneNode(true) : document.createDocumentFragment();
  }

  function createEmployeeAvatar(avatarUrl, sizeClass = 'avatar-frame-sm') {
    const frame = node('span', 'avatar-frame ' + sizeClass);
    frame.setAttribute('aria-hidden', 'true');
    const placeholder = node('span', 'avatar-placeholder');
    placeholder.append(cloneIcon('avatar-placeholder-tpl'));

    const safeUrl = fmt.safeAvatarUrl(avatarUrl, window.location.origin);
    if (safeUrl) {
      const img = document.createElement('img');
      img.className = 'avatar-img';
      img.alt = '';
      img.decoding = 'async';
      img.src = safeUrl;
      placeholder.hidden = true;
      frame.dataset.avatarState = 'image';
      img.addEventListener('error', () => {
        img.hidden = true;
        placeholder.hidden = false;
        frame.dataset.avatarState = 'fallback';
      }, { once: true });
      frame.append(img, placeholder);
    } else {
      frame.dataset.avatarState = 'placeholder';
      frame.append(placeholder);
    }
    return frame;
  }

  const CUSTOM_MODEL_SENTINEL = '__custom__';
  const THEME_MODES = ['auto', 'light', 'dark'];
  const THEME_LABELS = { auto: '跟随系统', light: '浅色主题', dark: '深色主题' };
  const THEME_ICONS = {
    auto: 'icon-theme-auto-tpl',
    light: 'icon-theme-light-tpl',
    dark: 'icon-theme-dark-tpl'
  };
  let themeMode = 'auto';
  try {
    const saved = window.localStorage && window.localStorage.getItem('oxdesk-theme');
    if (THEME_MODES.includes(saved)) themeMode = saved;
  } catch { /* sandbox may disable storage */ }

  function applyTheme(mode) {
    themeMode = mode;
    if (mode === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', mode);

    const btn = el('theme-toggle');
    const slot = el('theme-icon-slot');
    if (slot) slot.replaceChildren(cloneIcon(THEME_ICONS[mode] || THEME_ICONS.auto));
    const label = THEME_LABELS[mode] || THEME_LABELS.auto;
    if (btn) {
      btn.setAttribute('aria-label', '切换外观主题（当前：' + label + '）');
      btn.title = '外观主题：' + label + '（点击切换）';
    }
    try {
      if (window.localStorage) window.localStorage.setItem('oxdesk-theme', mode);
    } catch { /* ignore */ }
  }

  let drawerOpen = false;
  let tabPickerOpen = false;
  let tabLauncherOpen = false;
  let newMenuOpen = false;
  let newMenuPinned = false;
  let newMenuCloseTimer = null;
  let promoteDialogSessionId = '';
  let promoteDialogFromNewMenu = false;
  let lastSnapshot = null;
  let lastRenderedSessionId = '';
  let lastRenderedTurnsRef = null;
  let lastRenderedTurnsSession = '';
  let lastRenderedTurnsDecoSig = '';
  let lastRenderedLibraryRef = null;
  let lastRenderedLibraryId = '';
  let lastRenderedLibraryDecoSig = '';
  let lastRenderedReceiptSig = '';
  const libraryRowData = new WeakMap();
  let lastRenderedLibraryDraftId = '';
  let lastRenderedQrKey = '';
  let shownBrowserId = '';
  let lastBrowserBoundsSig = '';
  let lastBrowserTabId = '';
  let browserResizeObserver = null;
  let shownPdfId = '';
  let lastPdfBoundsSig = '';
  let pdfResizeObserver = null;
  let sessionContextMenuOpen = false;
  let sessionContextAnchorEl = null;
  let tiledResizeObserver = null;
  let tiledActiveKey = '';
  let tiledActiveConfig = null;
  const tiledMountedSlots = new Map(); // 'col:row' -> HTMLElement
  let tiledSyncRaf = 0;
  let tiledDragState = null;
  let pendingCreatePrefillModel = null;
  let createModelExplicitDefault = false;
  let libraryComposing = false;
  let composerComposing = false;
  const settingsFormDrafts = new Map(); // purpose -> { providerId, model, customModel, dirty }
  let userNearBottom = true;
  let pendingAnchor = null;
  let pendingLibraryAnchor = null;
  let toastTimer = null;
  let librarySearchComposing = false;
  const libraryListRowSig = new WeakMap();
  let hashSyncSuppressed = false;

  const appEl = el('app');
  const backdropEl = el('drawer-backdrop');
  const tabStripEl = el('tab-strip');
  const tabOverviewBtn = el('tab-overview-btn');
  const tabPickerEl = el('tab-picker-popover');
  const tabPickerSearch = el('tab-picker-search');
  const tabAddBtn = el('tab-add-btn');
  const tabLauncherEl = el('tab-launcher-popover');
  const tabLauncherBody = el('tab-launcher-body');
  const browserStageEl = el('browser-stage');
  const pluginWebStageEl = el('plugin-page-web-stage');
  const pdfStageEl = el('files-pdf-stage');
  const sessionContextMenuEl = el('session-context-menu');
  const browserUrlInput = el('browser-url-input');
  const viewportEl = el('messages-viewport');
  const libraryViewportEl = el('library-viewport');
  const composerInput = el('composer-input');
  const composerAttachmentsEl = el('composer-attachments');
  const libraryTalkInput = el('library-talk-input');
  const libraryAttachmentsEl = el('library-attachments');
  const libraryModeGroup = el('library-mode-group');
  const libraryModeQueueBtn = el('library-mode-queue');
  const libraryModeSteerBtn = el('library-mode-steer');
  const createDialog = el('create-dialog');
  const createProviderSelect = el('create-provider-select');
  const createModelSelect = el('create-model-select');
  const createCustomModelWrap = el('create-custom-model-wrap');
  const createCustomModelInput = el('create-custom-model-input');
  const createEffortGroup = el('create-effort-group');
  const createEffortSelect = el('create-effort-select');
  const createEffortStatus = el('create-effort-status');
  const createCodexAccountGroup = el('create-codex-account-group');
  const createCodexAccountSelect = el('create-codex-account-select');
  const createCodexAccountStatus = el('create-codex-account-status');
  const createCodexAccountQuotaBtn = el('create-codex-account-quota-btn');
  const createCodexAccountQuotaNote = el('create-codex-account-quota-note');
  const createInput = el('create-title-input');
  const sessionConfigWrap = el('session-config-wrap');
  const sessionConfigBtn = el('session-config-btn');
  const sessionConfigBtnLabel = el('session-config-btn-label');
  const sessionConfigPopover = el('session-config-popover');
  const sessionConfigForm = el('session-config-form');
  const sessionConfigModelSelect = el('session-config-model-select');
  const sessionConfigModelStatus = el('session-config-model-status');
  const sessionConfigCustomWrap = el('session-config-custom-model-wrap');
  const sessionConfigCustomInput = el('session-config-custom-model-input');
  const sessionConfigEffortField = el('session-config-effort-field');
  const sessionConfigEffortSelect = el('session-config-effort-select');
  const sessionConfigEffortStatus = el('session-config-effort-status');
  const sessionConfigError = el('session-config-error');
  const sessionConfigSaveBtn = el('session-config-save-btn');
  const sessionConfigCancelBtn = el('session-config-cancel-btn');
  const sessionConfigCloseBtn = el('session-config-close-btn');
  const sessionConfigModelBlock = el('session-config-model-block');
  const sessionConfigAccountSection = el('session-config-account-section');
  const sessionConfigAccountSelect = el('session-config-account-select');
  const sessionConfigAccountStatus = el('session-config-account-status');
  const sessionConfigAccountQuotaBtn = el('session-config-account-quota-btn');
  const sessionConfigAccountRefreshBtn = el('session-config-account-refresh-btn');
  const sessionConfigAccountQuotaNote = el('session-config-account-quota-note');
  const sessionConfigAccountReason = el('session-config-account-reason');
  const sessionConfigAccountTransferNote = el('session-config-account-transfer-note');
  const sessionConfigAccountNotice = el('session-config-account-notice');
  const sessionConfigAccountError = el('session-config-account-error');
  const sessionConfigAccountSwitchBtn = el('session-config-account-switch-btn');
  const sessionConfigAccountFollowRow = el('session-config-account-follow-row');
  const sessionConfigAccountFollowOn = el('session-config-account-follow-on');
  const sessionConfigAccountFollowOff = el('session-config-account-follow-off');
  const sessionConfigAccountFollowMeta = el('session-config-account-follow-meta');
  let sessionConfigOpen = false;
  let sessionConfigSessionId = '';
  let sessionConfigDraftModel = '';
  let sessionConfigDraftCustom = '';
  let sessionConfigDraftEffort = '';
  let sessionConfigDraftAccount = '';
  let libraryAccountOpen = false;
  let libraryAccountEmployeeId = '';
  let libraryAccountDraft = '';
  let codexFactoryDraftAccount = '';
  let codexFactoryConfirmOpen = false;
  let codexFactoryConfirmTarget = '';
  const promoteDialog = el('promote-dialog');
  const promoteSessionSelect = el('promote-session-select');
  const promoteNameInput = el('promote-name-input');
  const promoteRoleSelect = el('promote-role-select');
  const newMenuWrap = el('new-menu-wrap');
  const newMenuBtn = el('new-session-btn');
  const newMenuPopover = el('new-menu-popover');
  const newMenuSessionBtn = el('new-menu-session-btn');
  const newMenuEmployeeBtn = el('new-menu-employee-btn');
  const usageDateInput = el('usage-date-input');
  const imageLightboxDialog = el('chat-image-lightbox');
  const imageLightboxTitle = el('chat-image-lightbox-title');
  const imageLightboxStage = el('chat-image-lightbox-stage');
  const imageLightboxImg = el('chat-image-lightbox-img');
  const imageLightboxError = el('chat-image-lightbox-error');
  const imageLightboxZoomBtn = el('chat-image-lightbox-zoom-btn');
  const shortcutsDialog = el('shortcuts-dialog');
  const approvalDialog = el('approval-dialog');
  const approvalForm = el('approval-form');
  const approvalRememberCheck = el('approval-remember-check');
  let activeApprovalRequestId = '';
  const serviceToggleBtn = el('service-toggle-btn');
  const servicePanelEl = el('service-panel');
  const serviceQrCanvas = el('service-qr-canvas');

  function isNarrow() {
    return window.matchMedia('(max-width: 760px)').matches;
  }

  function hideBrowserOnly() {
    if (shownBrowserId) {
      const id = shownBrowserId;
      shownBrowserId = '';
      lastBrowserBoundsSig = '';
      void controller.controlBrowser(id, 'hide');
    }
  }

  function hidePdfImmediate({ sendHide = true } = {}) {
    if (shownPdfId) {
      const id = shownPdfId;
      shownPdfId = '';
      lastPdfBoundsSig = '';
      if (sendHide) {
        void controller.controlPdf(id, 'hide');
      }
    }
  }

  function hideBrowserImmediate() {
    hideBrowserOnly();
    hidePdfImmediate();
  }

  function hasBlockingOverlay() {
    return Boolean(
      drawerOpen ||
      tabPickerOpen ||
      tabLauncherOpen ||
      newMenuOpen ||
      sessionContextMenuOpen ||
      sessionConfigOpen ||
      (lastSnapshot && lastSnapshot.servicePanelOpen) ||
      createDialog.open ||
      promoteDialog.open ||
      (imageLightboxDialog && imageLightboxDialog.open) ||
      (approvalDialog && approvalDialog.open) ||
      shortcutsDialog.open ||
      document.hidden
    );
  }

  function syncPdfVisibility() {
    const snap = lastSnapshot;
    const activePdfId = (
      snap &&
      snap.capabilities.workspacePdf &&
      snap.filesPreviewKind === 'pdf' &&
      !snap.filesPreviewLoading &&
      !snap.filesPreviewError &&
      snap.filesPreviewPdfId
    ) ? snap.filesPreviewPdfId : '';
    const targetId = (
      activePdfId &&
      snap.view === 'files' &&
      !hasBlockingOverlay()
    ) ? activePdfId : '';

    if (shownPdfId && shownPdfId !== targetId) {
      hidePdfImmediate({ sendHide: shownPdfId === activePdfId });
    }
    if (!targetId || !pdfStageEl || pdfStageEl.hidden) return;

    const r = pdfStageEl.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const bounds = {
      x: Math.max(0, Math.round(r.left)),
      y: Math.max(0, Math.round(r.top)),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height))
    };
    const sig = targetId + ':' + bounds.x + ',' + bounds.y + ',' + bounds.width + ',' + bounds.height;
    if (sig === lastPdfBoundsSig && shownPdfId === targetId) return;
    shownPdfId = targetId;
    lastPdfBoundsSig = sig;
    void controller.syncPdfBounds(targetId, bounds);
  }

  function syncBrowserVisibility() {
    const snap = lastSnapshot;
    let targetId = '';
    let stageEl = null;
    if (snap && snap.capabilities.workspaceBrowser && !hasBlockingOverlay()) {
      if (snap.view === 'browser' && snap.activeBrowser && snap.activeBrowser.opened) {
        targetId = snap.activeBrowser.id;
        stageEl = browserStageEl;
      } else if (
        snap.view === 'plugin' &&
        snap.activePluginView &&
        snap.activePluginView.enabled &&
        snap.activePluginView.webView &&
        snap.activePluginView.webView.opened &&
        !snap.activePluginView.webView.error
      ) {
        targetId = snap.activePluginView.webView.browserId;
        stageEl = pluginWebStageEl;
      }
    }

    if (shownBrowserId && shownBrowserId !== targetId) {
      hideBrowserOnly();
    }
    if (targetId && stageEl && !stageEl.hidden) {
      const r = stageEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const bounds = {
          x: Math.round(r.left),
          y: Math.round(r.top),
          width: Math.round(r.width),
          height: Math.round(r.height)
        };
        const sig = targetId + ':' + bounds.x + ',' + bounds.y + ',' + bounds.width + ',' + bounds.height;
        if (sig !== lastBrowserBoundsSig || shownBrowserId !== targetId) {
          shownBrowserId = targetId;
          lastBrowserBoundsSig = sig;
          void controller.syncBrowserBounds(targetId, bounds);
        }
      }
    }
    syncPdfVisibility();
  }

  function closeSessionContextMenu({ restoreFocus = false } = {}) {
    if (!sessionContextMenuOpen) return;
    sessionContextMenuOpen = false;
    if (sessionContextMenuEl) {
      sessionContextMenuEl.hidden = true;
      sessionContextMenuEl.replaceChildren();
    }
    const anchor = sessionContextAnchorEl;
    sessionContextAnchorEl = null;
    if (restoreFocus && anchor && document.contains(anchor) && typeof anchor.focus === 'function') {
      anchor.focus();
    }
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function openSessionContextMenu({ sessionId, archived, x, y, anchorEl }) {
    if (!sessionContextMenuEl || !lastSnapshot || !lastSnapshot.capabilities.sessionArchive || !sessionId) return;
    hideBrowserImmediate();
    sessionContextAnchorEl = anchorEl || null;
    sessionContextMenuEl.replaceChildren();

    const busy = Boolean(lastSnapshot.archivingSessionIds && lastSnapshot.archivingSessionIds.has(sessionId));
    const items = [];
    if (archived) {
      items.push({
        label: '打开查看',
        action: 'open',
        disabled: false,
        run: () => {
          closeSessionContextMenu();
          void controller.selectSession(sessionId);
          if (isNarrow()) setDrawer(false);
        }
      });
      items.push({
        label: busy ? '还原中…' : '还原会话',
        action: 'unarchive',
        disabled: busy,
        run: () => {
          closeSessionContextMenu();
          void controller.archiveSession(sessionId, false);
        }
      });
    } else {
      items.push({
        label: busy ? '归档中…' : '归档会话',
        action: 'archive',
        disabled: busy,
        run: () => {
          closeSessionContextMenu();
          void controller.archiveSession(sessionId, true);
        }
      });
    }

    for (const spec of items) {
      const btn = node('button', 'context-menu-item', spec.label);
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.dataset.menuAction = spec.action;
      btn.dataset.sessionId = sessionId;
      btn.disabled = spec.disabled;
      btn.addEventListener('click', e => {
        e.stopPropagation();
        spec.run();
      });
      sessionContextMenuEl.append(btn);
    }

    sessionContextMenuEl.style.left = '0px';
    sessionContextMenuEl.style.top = '0px';
    sessionContextMenuEl.hidden = false;
    sessionContextMenuOpen = true;

    const rect = sessionContextMenuEl.getBoundingClientRect();
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
    const left = Math.min(Math.max(pad, Math.round(x)), Math.round(maxX));
    const top = Math.min(Math.max(pad, Math.round(y)), Math.round(maxY));
    sessionContextMenuEl.style.left = left + 'px';
    sessionContextMenuEl.style.top = top + 'px';

    const firstEnabled = sessionContextMenuEl.querySelector('button:not(:disabled)');
    if (firstEnabled) firstEnabled.focus();
  }

  function openLibraryContextMenu({ employeeId, x, y, anchorEl }) {
    if (!sessionContextMenuEl || !lastSnapshot || !lastSnapshot.capabilities.library || !employeeId) return;
    const item = (lastSnapshot.libraryItems || []).find(e => e && e.id === employeeId)
      || (lastSnapshot.activeLibrarySession && lastSnapshot.activeLibrarySession.id === employeeId ? lastSnapshot.activeLibrarySession : null);
    if (!item) return;

    hideBrowserImmediate();
    sessionContextAnchorEl = anchorEl || null;
    sessionContextMenuEl.replaceChildren();

    const isManualUnread = Boolean(item.manualUnread);
    const realUnread = fmt.normalizeUnreadCount(item.humanUnreadCount);
    const items = [];
    if (!isManualUnread) {
      items.push({
        label: '标为未读',
        action: 'mark-unread',
        disabled: false,
        run: () => {
          closeSessionContextMenu();
          controller.markLibraryUnread(employeeId);
        }
      });
      if (realUnread > 0 && lastSnapshot.capabilities.libraryMarkRead) {
        items.push({
          label: '标为已读',
          action: 'mark-read',
          disabled: false,
          run: () => {
            closeSessionContextMenu();
            void controller.markLibraryRead(employeeId);
          }
        });
      }
    } else {
      items.push({
        label: '标为已读',
        action: 'mark-read',
        disabled: false,
        run: () => {
          closeSessionContextMenu();
          void controller.markLibraryRead(employeeId);
        }
      });
    }

    for (const spec of items) {
      const btn = node('button', 'context-menu-item', spec.label);
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.dataset.menuAction = spec.action;
      btn.dataset.libraryId = employeeId;
      btn.disabled = spec.disabled;
      btn.addEventListener('click', e => {
        e.stopPropagation();
        spec.run();
      });
      sessionContextMenuEl.append(btn);
    }

    sessionContextMenuEl.style.left = '0px';
    sessionContextMenuEl.style.top = '0px';
    sessionContextMenuEl.hidden = false;
    sessionContextMenuOpen = true;

    const rect = sessionContextMenuEl.getBoundingClientRect();
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
    const left = Math.min(Math.max(pad, Math.round(x)), Math.round(maxX));
    const top = Math.min(Math.max(pad, Math.round(y)), Math.round(maxY));
    sessionContextMenuEl.style.left = left + 'px';
    sessionContextMenuEl.style.top = top + 'px';

    const firstEnabled = sessionContextMenuEl.querySelector('button:not(:disabled)');
    if (firstEnabled) firstEnabled.focus();
  }

  function setDrawer(open) {
    const next = Boolean(open);
    if (next) hideBrowserImmediate();
    drawerOpen = next;
    appEl.setAttribute('data-drawer-open', drawerOpen ? 'true' : 'false');
    backdropEl.hidden = !drawerOpen;
    if (!drawerOpen) window.requestAnimationFrame(syncBrowserVisibility);
  }

  function announce(text) {
    if (!text) return;
    const region = el('sr-announcer');
    region.textContent = '';
    window.requestAnimationFrame(() => {
      region.textContent = text;
    });
  }

  function autoSizeTextarea(textarea) {
    textarea.style.height = 'auto';
    const minH = window.matchMedia('(max-height: 480px)').matches ? 28 : 34;
    const next = Math.min(Math.max(textarea.scrollHeight, minH), 168);
    textarea.style.height = next + 'px';
  }

  function autoSizeComposer() {
    autoSizeTextarea(composerInput);
  }

  function checkNearBottom() {
    const gap = viewportEl.scrollHeight - viewportEl.scrollTop - viewportEl.clientHeight;
    userNearBottom = gap <= 48;
    if (userNearBottom) {
      el('jump-latest-wrap').hidden = true;
    }
  }

  function scrollToBottom() {
    viewportEl.scrollTop = viewportEl.scrollHeight;
    userNearBottom = true;
    el('jump-latest-wrap').hidden = true;
  }

  function syncHash(tab) {
    const target = fmt.buildHashRoute(tab);
    if (window.location.hash !== target) {
      hashSyncSuppressed = true;
      try {
        if (target) {
          window.history.replaceState(null, '', window.location.pathname + target);
        } else if (window.location.hash) {
          window.history.replaceState(null, '', window.location.pathname);
        }
      } catch {
        try {
          if (target) window.location.hash = target;
        } catch { /* ignore */ }
      }
      window.setTimeout(() => { hashSyncSuppressed = false; }, 0);
    }
  }

  function renderToast(notice) {
    const bar = el('toast-bar');
    if (toastTimer) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (!notice || !notice.text) {
      bar.hidden = true;
      return;
    }
    el('toast-text').textContent = notice.text;
    bar.setAttribute('data-tone', notice.tone || 'info');
    bar.hidden = false;
    announce(notice.text);
    if (notice.tone === 'ok' || notice.tone === 'info') {
      toastTimer = window.setTimeout(() => {
        controller.clearNotice();
      }, 3800);
    }
  }

  function syncTabOverflow() {
    const strip = tabStripEl;
    if (!strip) return;
    const leftBtn = el('tab-scroll-left');
    const rightBtn = el('tab-scroll-right');
    // Measure the room available without the overflow controls themselves.
    const gap = parseFloat(getComputedStyle(strip.parentElement).columnGap) || 0;
    const recovered = [leftBtn, rightBtn, tabOverviewBtn].reduce((sum, b) => sum + (b.hidden ? 0 : b.getBoundingClientRect().width + gap), 0);
    const overflow = strip.scrollWidth > strip.clientWidth + recovered + 2;
    leftBtn.hidden = !overflow;
    rightBtn.hidden = !overflow;
    if (overflow) {
      leftBtn.disabled = strip.scrollLeft <= 1;
      rightBtn.disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
    }
    const count = lastSnapshot ? lastSnapshot.tabs.length : 0;
    tabOverviewBtn.hidden = !overflow;
    el('tab-overview-count').textContent = String(count);
  }

  function renderTabPicker(snap) {
    if (!tabPickerOpen || !snap) return;
    const q = (tabPickerSearch.value || '').trim().toLowerCase();
    const loneWorkbench = snap.tabs.length === 1 && snap.tabs[0].kind === 'workbench';
    el('tab-picker-total').textContent = String(snap.tabs.length) + ' 个标签';
    el('tab-picker-search-wrap').hidden = snap.tabs.length <= 6;

    const list = el('tab-picker-list');
    const frag = document.createDocumentFragment();
    for (const tab of snap.tabs) {
      const subText = tab.kind === 'library'
        ? (snap.capabilities.libraryTalk ? '员工' : '员工 · 只读')
        : tab.kind === 'session'
          ? '普通会话 · ' + fmt.providerDisplayName(tab.providerId, snap.providers) + ' · ' + fmt.formatSessionModelLabel(tab.model)
          : tab.kind === 'browser'
            ? '浏览器'
            : tab.kind === 'files'
              ? '文件 · 只读'
              : tab.kind === 'flows'
                ? '协作流程'
                : tab.kind === 'projects'
                  ? '项目工作台'
                  : tab.kind === 'connectors'
                    ? '连接器 · 只读'
                    : tab.kind === 'plugins'
                      ? '插件管理'
                      : tab.kind === 'plugin'
                        ? '插件页'
                        : tab.kind === 'settings'
                          ? '设置 · 默认模型'
                          : tab.kind === 'usage'
                            ? '用量统计'
                            : tab.kind === 'providers'
                              ? '本机 AI 环境'
                              : '工作台';

      if (q && !(tab.title + ' ' + subText).toLowerCase().includes(q)) continue;

      const li = node('li', 'tab-picker-row');
      const btn = node('button', 'tab-picker-item-btn');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      if (tab.id === snap.activeTabId) btn.setAttribute('aria-current', 'true');

      if (tab.kind === 'library') {
        btn.append(createEmployeeAvatar(tab.avatarUrl, 'avatar-frame-sm'));
      } else if (tab.kind === 'session' && snap.runningSessionIds.has(tab.sessionId)) {
        btn.append(node('span', 'running-dot'));
      } else {
        const dot = node('span', 'tab-kind-dot');
        dot.setAttribute('data-kind', tab.kind);
        btn.append(dot);
      }

      const copy = node('span', 'tab-picker-item-copy');
      copy.append(
        node('span', 'tab-picker-item-title', tab.title),
        node('span', 'tab-picker-item-sub', subText)
      );
      btn.append(copy);

      btn.addEventListener('click', () => {
        setTabPicker(false);
        void controller.activateTab(tab.id);
      });
      li.append(btn);

      if (!loneWorkbench) {
        const closeBtn = node('button', 'tab-picker-close-btn', '×');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', '关闭标签 ' + tab.title);
        closeBtn.title = '关闭标签';
        closeBtn.addEventListener('click', e => {
          e.stopPropagation();
          void controller.closeTab(tab.id);
        });
        li.append(closeBtn);
      }
      frag.append(li);
    }

    if (frag.childNodes.length === 0) {
      const empty = node('li', 'sidebar-empty');
      empty.append(node('p', 'empty-desc', '没有匹配的标签'));
      frag.append(empty);
    }
    list.replaceChildren(frag);
    const activeRow = list.querySelector('[aria-current="true"]');
    if (activeRow && typeof activeRow.scrollIntoView === 'function') {
      activeRow.scrollIntoView({ block: 'nearest' });
    }
  }

  function setTabPicker(open) {
    const next = Boolean(open);
    if (next) {
      setTabLauncher(false);
      hideBrowserImmediate();
    }
    tabPickerOpen = next;
    tabPickerEl.hidden = !tabPickerOpen;
    tabOverviewBtn.setAttribute('aria-expanded', tabPickerOpen ? 'true' : 'false');
    if (tabPickerOpen && lastSnapshot) {
      tabPickerSearch.value = '';
      renderTabPicker(lastSnapshot);
      if (!el('tab-picker-search-wrap').hidden) {
        window.requestAnimationFrame(() => tabPickerSearch.focus());
      }
    } else if (!tabPickerOpen) {
      window.requestAnimationFrame(syncBrowserVisibility);
    }
  }

  function hasLauncherChoices(snap) {
    if (!snap) return false;
    return Boolean(
      snap.capabilities.workspaceBrowser ||
      snap.hasFilesFeature
    );
  }

  function renderTabLauncher(snap) {
    if (!tabLauncherOpen || !snap) return;
    const frag = document.createDocumentFragment();

    function addLauncherRow(label, sub, kind, onClick) {
      const btn = node('button', 'launcher-item-btn');
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.dataset.launcherKind = kind;
      const dot = node('span', 'tab-kind-dot');
      dot.setAttribute('data-kind', kind);
      dot.setAttribute('aria-hidden', 'true');
      btn.append(dot);
      btn.append(node('span', 'launcher-item-title', label));
      if (sub) btn.append(node('span', 'launcher-item-sub', sub));
      btn.addEventListener('click', () => {
        setTabLauncher(false);
        onClick();
      });
      frag.append(btn);
    }

    // Strictly up to 3 items: 会话, 浏览器 (if capable), 本地文件 (if capable)
    addLauncherRow('会话', 'Ctrl+N', 'session', () => openCreateDialog());
    if (snap.capabilities.workspaceBrowser) {
      addLauncherRow('浏览器', '', 'browser', () => {
        void controller.openBrowserTab().then(() => {
          window.requestAnimationFrame(() => browserUrlInput.focus());
        });
      });
    }
    if (snap.hasFilesFeature) {
      addLauncherRow('本地文件', '', 'files', () => {
        void controller.openFilesFromLauncher();
      });
    }

    tabLauncherBody.replaceChildren(frag);
  }

  function setTabLauncher(open) {
    const next = Boolean(open);
    if (next) {
      if (tabPickerOpen) setTabPicker(false);
      hideBrowserImmediate();
    }
    tabLauncherOpen = next;
    tabLauncherEl.hidden = !tabLauncherOpen;
    tabAddBtn.setAttribute('aria-expanded', tabLauncherOpen ? 'true' : 'false');
    if (tabLauncherOpen && lastSnapshot) {
      renderTabLauncher(lastSnapshot);
      const btnRect = tabAddBtn.getBoundingClientRect();
      const parentRect = tabLauncherEl.offsetParent
        ? tabLauncherEl.offsetParent.getBoundingClientRect()
        : { left: 0, width: window.innerWidth };
      const maxLeft = Math.max(8, parentRect.width - 280);
      const desired = Math.min(Math.max(8, btnRect.left - parentRect.left), maxLeft);
      tabLauncherEl.style.left = Math.round(desired) + 'px';
    } else if (!tabLauncherOpen) {
      window.requestAnimationFrame(syncBrowserVisibility);
    }
  }

    let activeTabDrag = null;
    let suppressTabClickId = '';
    let suppressTabClickUntil = 0;
    let lastTabStripSig = '';

    function finishTabDrag() {
      if (!activeTabDrag) return;
      const wasDragging = activeTabDrag.dragging;
      const draggedId = activeTabDrag.tabId;
      activeTabDrag = null;
      tabStripEl.removeAttribute('data-reordering');
      for (const elTab of tabStripEl.querySelectorAll('.tab-item[data-dragging="true"]')) {
        elTab.removeAttribute('data-dragging');
      }
      window.removeEventListener('pointermove', onTabDragMove);
      window.removeEventListener('pointerup', finishTabDrag);
      window.removeEventListener('pointercancel', finishTabDrag);
      if (wasDragging) {
        suppressTabClickId = draggedId;
        suppressTabClickUntil = Date.now() + 250;
      }
    }

    function onTabDragMove(e) {
      if (!activeTabDrag) return;
      if (!activeTabDrag.dragging) {
        if (Math.abs(e.clientX - activeTabDrag.startX) < 6) return;
        activeTabDrag.dragging = true;
        tabStripEl.dataset.reordering = 'true';
        const curEl = tabStripEl.querySelector(`.tab-item[data-tab-id="${CSS.escape(activeTabDrag.tabId)}"]`);
        if (curEl) curEl.dataset.dragging = 'true';
      }

      // Gently auto-scroll overflowing tab strip near edges
      const stripRect = tabStripEl.getBoundingClientRect();
      if (tabStripEl.scrollWidth > tabStripEl.clientWidth + 2) {
        if (e.clientX < stripRect.left + 28) tabStripEl.scrollLeft -= 14;
        else if (e.clientX > stripRect.right - 28) tabStripEl.scrollLeft += 14;
      }

      const tabEls = Array.from(tabStripEl.querySelectorAll('.tab-item'));
      if (tabEls.length <= 1) return;
      let targetIdx = tabEls.length - 1;
      for (let i = 0; i < tabEls.length; i++) {
        const r = tabEls[i].getBoundingClientRect();
        if (e.clientX < r.left + r.width / 2) {
          targetIdx = i;
          break;
        }
      }
      controller.reorderTab(activeTabDrag.tabId, targetIdx);
    }

  function renderTitlebar(snap) {
    appEl.setAttribute('data-maximized', snap.windowMaximized ? 'true' : 'false');

    const winControls = el('win-controls');
    winControls.hidden = !snap.capabilities.windowControls;
    if (snap.capabilities.windowControls) {
      const maxBtn = el('win-max-btn');
      const label = snap.windowMaximized ? '向下还原' : '最大化';
      maxBtn.setAttribute('aria-label', label);
      maxBtn.title = label;
      el('win-max-icon').hidden = snap.windowMaximized;
      el('win-restore-icon').hidden = !snap.windowMaximized;
    }

    const addBtn = el('tab-add-btn');
    addBtn.disabled = !snap.bridgeReady;
    addBtn.title = hasLauncherChoices(snap)
      ? '新建标签 (Ctrl+T)'
      : (snap.hasChatProvider ? '新建普通会话 (Ctrl+T / Ctrl+N)' : '查看本机 AI 环境');

    const strip = tabStripEl;
    const loneWorkbench = snap.tabs.length === 1 && snap.tabs[0].kind === 'workbench';
    const tabStripSig = JSON.stringify({
      activeTabId: snap.activeTabId,
      draggingId: activeTabDrag && activeTabDrag.dragging ? activeTabDrag.tabId : '',
      tabs: snap.tabs.map(t => [
        t.id,
        t.kind,
        t.title,
        t.avatarUrl || '',
        t.providerId || '',
        t.model || '',
        t.kind === 'session' ? snap.runningSessionIds.has(t.sessionId) : false,
        t.kind === 'session'
          ? snap.draftSessionIds.has(t.sessionId)
          : (t.kind === 'library' && snap.libraryDraftIds ? snap.libraryDraftIds.has(t.libraryId) : false)
      ])
    });
    if (tabStripSig === lastTabStripSig) {
      return;
    }
    lastTabStripSig = tabStripSig;
    const frag = document.createDocumentFragment();

    for (const tab of snap.tabs) {
      const isActive = tab.id === snap.activeTabId;
      const item = node('div', 'tab-item');
      item.setAttribute('role', 'tab');
      item.setAttribute('aria-selected', isActive ? 'true' : 'false');
      item.setAttribute('tabindex', isActive ? '0' : '-1');
      item.dataset.tabId = tab.id;
      item.dataset.tabKind = tab.kind;
      if (activeTabDrag && activeTabDrag.dragging && activeTabDrag.tabId === tab.id) {
        item.dataset.dragging = 'true';
      }

      let tooltip = tab.title;
      if (tab.kind === 'session' && tab.providerId) {
        tooltip = tab.title + ' · 普通会话 · ' + fmt.providerDisplayName(tab.providerId, snap.providers) + (tab.model ? ' (' + tab.model + ')' : '');
      } else if (tab.kind === 'library') {
        tooltip = tab.title + (snap.capabilities.libraryTalk ? ' · 员工' : ' · 员工（只读）');
      }
      item.title = tooltip;

      if (tab.kind === 'library') {
        item.append(createEmployeeAvatar(tab.avatarUrl, 'avatar-frame-sm'));
      } else if (tab.kind === 'session' && snap.runningSessionIds.has(tab.sessionId)) {
        const rdot = node('span', 'running-dot');
        rdot.setAttribute('aria-label', '等待回复中');
        item.append(rdot);
      } else {
        const dot = node('span', 'tab-kind-dot');
        dot.setAttribute('data-kind', tab.kind);
        dot.setAttribute('aria-hidden', 'true');
        item.append(dot);
      }

      item.append(node('span', 'tab-title', tab.title));

      if (tab.kind === 'library' && snap.libraryDraftIds && snap.libraryDraftIds.has(tab.libraryId)) {
        const ddot = node('span', 'tab-draft-dot');
        ddot.title = '有未发送草稿';
        item.append(ddot);
      } else if (tab.kind === 'session' && snap.draftSessionIds.has(tab.sessionId)) {
        const ddot = node('span', 'tab-draft-dot');
        ddot.title = '有未发送草稿';
        item.append(ddot);
      }

      if (!loneWorkbench) {
        const closeBtn = node('button', 'tab-close-btn');
        closeBtn.type = 'button';
        closeBtn.setAttribute('aria-label', '关闭标签 ' + tab.title);
        closeBtn.title = '关闭标签 (Ctrl+W)';
        closeBtn.textContent = '×';
        closeBtn.addEventListener('click', e => {
          e.stopPropagation();
          void controller.closeTab(tab.id);
        });
        item.append(closeBtn);
      }

      item.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        if (e.target && e.target.closest && e.target.closest('.tab-close-btn')) return;
        // Activate immediately on first pointerdown (Chrome/Edge-style) so focus transitions or background re-renders never swallow the first click
        if (tabLauncherOpen) setTabLauncher(false);
        if (tabPickerOpen) setTabPicker(false);
        suppressTabClickId = tab.id;
        suppressTabClickUntil = Date.now() + 450;
        if (lastSnapshot && Array.isArray(lastSnapshot.tabs) && lastSnapshot.tabs.length > 1) {
          activeTabDrag = { tabId: tab.id, startX: e.clientX, dragging: false };
          window.addEventListener('pointermove', onTabDragMove);
          window.addEventListener('pointerup', finishTabDrag);
          window.addEventListener('pointercancel', finishTabDrag);
        }
        if (lastSnapshot && lastSnapshot.activeTabId !== tab.id) {
          void controller.activateTab(tab.id);
        }
      });

      item.addEventListener('click', () => {
        if (suppressTabClickId === tab.id && Date.now() < suppressTabClickUntil) {
          suppressTabClickId = '';
          return;
        }
        void controller.activateTab(tab.id);
      });

      item.addEventListener('auxclick', e => {
        if (e.button === 1 && !loneWorkbench) {
          e.preventDefault();
          void controller.closeTab(tab.id);
        }
      });

      item.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          void controller.activateTab(tab.id);
        } else if (e.altKey && e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
          e.preventDefault();
          const curIdx = snap.tabs.findIndex(t => t.id === tab.id);
          if (curIdx >= 0) {
            const delta = e.key === 'ArrowRight' ? 1 : -1;
            if (controller.reorderTab(tab.id, curIdx + delta)) {
              const movedEl = tabStripEl.querySelector(`.tab-item[data-tab-id="${CSS.escape(tab.id)}"]`);
              if (movedEl) movedEl.focus();
            }
          }
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          void controller.cycleTab(1);
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          void controller.cycleTab(-1);
        }
      });

      frag.append(item);
    }

    strip.replaceChildren(frag);
    const activeEl = strip.querySelector('[aria-selected="true"]');
    if (!activeTabDrag && activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    syncTabOverflow();
    if (tabPickerOpen) renderTabPicker(snap);
  }

  function renderSidebar(snap) {
    const canNewSession = Boolean(snap.bridgeReady && snap.hasChatProvider);
    const canNewEmployee = Boolean(snap.bridgeReady && snap.hasPromoteFeature);
    const newBtn = el('new-session-btn');
    newBtn.disabled = !snap.bridgeReady || (!canNewSession && !canNewEmployee);
    newBtn.title = canNewSession || canNewEmployee
      ? '新建会话或员工 (Ctrl+N)'
      : '检测到支持对话的本机客户端后即可新建';
    if (newMenuSessionBtn) {
      newMenuSessionBtn.disabled = !canNewSession;
    }
    if (newMenuEmployeeBtn) {
      newMenuEmployeeBtn.disabled = !canNewEmployee;
      const empDesc = el('new-menu-employee-desc');
      if (empDesc) {
        empDesc.textContent = canNewEmployee
          ? '提交正式员工入职申请'
          : '当前宿主暂不支持新建员工申请';
      }
    }

    el('sessions-count').textContent = String(snap.sessions.length);
    const libCountEl = el('library-count');
    const libUnreadBadgeEl = el('library-unread-badge');
    if (snap.capabilities.library) {
      libCountEl.hidden = false;
      libCountEl.textContent = String(snap.libraryItems.length);
      if (libUnreadBadgeEl) {
        const totalUnread = fmt.normalizeUnreadCount(snap.libraryTotalUnreadCount);
        const totalBadge = fmt.formatUnreadBadge(totalUnread);
        if (totalBadge) {
          libUnreadBadgeEl.textContent = totalBadge;
          libUnreadBadgeEl.dataset.unreadCount = String(totalUnread);
          libUnreadBadgeEl.setAttribute('aria-label', totalBadge + ' 条员工未读');
          libUnreadBadgeEl.hidden = false;
        } else {
          libUnreadBadgeEl.textContent = '';
          libUnreadBadgeEl.removeAttribute('data-unread-count');
          libUnreadBadgeEl.hidden = true;
        }
      }
    } else {
      libCountEl.hidden = true;
      if (libUnreadBadgeEl) libUnreadBadgeEl.hidden = true;
    }

    const isSessionsTab = snap.sidebarSection === 'sessions';
    el('nav-tab-sessions').setAttribute('aria-selected', isSessionsTab ? 'true' : 'false');
    el('nav-tab-library').setAttribute('aria-selected', isSessionsTab ? 'false' : 'true');
    el('sidebar-panel-sessions').hidden = !isSessionsTab;
    el('sidebar-panel-library').hidden = isSessionsTab;

    // Desktop Sessions Panel
    const errBox = el('sessions-error');
    if (snap.sessionsError) {
      el('sessions-error-text').textContent = snap.sessionsError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    const listEl = el('sessions-list');
    const frag = document.createDocumentFragment();
    for (const s of snap.sessions) {
      const li = document.createElement('li');
      const btn = node('button', 'session-item-btn');
      btn.type = 'button';
      btn.dataset.sessionId = s.id;
      const pname = fmt.providerDisplayName(s.providerId, snap.providers);
      const modelLabel = fmt.formatSessionModelLabel(s.model);
      btn.title = s.title + ' · ' + pname + ' · ' + modelLabel;
      if (snap.view === 'session' && snap.activeSessionId === s.id) {
        btn.setAttribute('aria-current', 'page');
      }

      const top = node('span', 'session-row-top');
      if (snap.runningSessionIds.has(s.id)) {
        const dot = node('span', 'running-dot');
        dot.setAttribute('aria-label', '等待回复中');
        top.append(dot);
      }
      top.append(node('span', 'session-item-title', s.title));

      const meta = node('span', 'session-row-meta');
      const parts = [pname, modelLabel];
      const rel = fmt.formatRelativeTime(s.updatedAt);
      if (rel) parts.push(rel);
      meta.append(node('span', 'session-meta-text', parts.join(' · ')));
      if (snap.draftSessionIds.has(s.id)) {
        meta.append(node('span', 'draft-chip', '草稿'));
      }

      btn.append(top, meta);
      btn.addEventListener('click', () => {
        void controller.selectSession(s.id);
        if (isNarrow()) setDrawer(false);
      });
      if (snap.capabilities.sessionArchive) {
        btn.addEventListener('contextmenu', e => {
          e.preventDefault();
          openSessionContextMenu({ sessionId: s.id, archived: false, x: e.clientX, y: e.clientY, anchorEl: btn });
        });
        btn.addEventListener('keydown', e => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const r = btn.getBoundingClientRect();
            openSessionContextMenu({ sessionId: s.id, archived: false, x: r.left + 16, y: r.bottom + 2, anchorEl: btn });
          }
        });
      }
      li.append(btn);
      frag.append(li);
    }
    listEl.replaceChildren(frag);

    const emptyBox = el('sessions-empty');
    emptyBox.hidden = snap.sessionsLoading || snap.sessions.length > 0 || Boolean(snap.sessionsError);
    el('sessions-empty-desc').textContent = snap.hasChatProvider
      ? '点击上方「新建」开始，或在员工页发起「独立提问」。'
      : '请先在下方「本机 AI」确认可用客户端。';

    const moreWrap = el('sessions-more-wrap');
    const moreBtn = el('sessions-more-btn');
    moreWrap.hidden = !snap.sessionsNext;
    moreBtn.disabled = snap.sessionsLoadingMore;
    moreBtn.textContent = snap.sessionsLoadingMore ? '加载中…' : '加载更多';

    renderArchivedSessionsSection(snap);

    renderSidebarLibrary(snap);
    renderSidebarWorkspaceNav(snap);

    const dock = fmt.summarizeProvidersDock(
      snap.providers,
      snap.providerChecks,
      snap.providersLoading,
      snap.providersError
    );
    el('provider-dock-dot').setAttribute('data-tone', dock.tone);
    el('provider-dock-sub').textContent = dock.short;
    el('providers-nav-btn').setAttribute('aria-current', snap.view === 'providers' ? 'page' : 'false');

    renderServiceDock(snap);
  }

  function renderArchivedSessionsSection(snap) {
    const section = el('archived-sessions-section');
    if (!section) return;
    if (!snap.capabilities.sessionArchive) {
      section.hidden = true;
      return;
    }
    section.hidden = false;

    const toggleBtn = el('archived-toggle-btn');
    const countEl = el('archived-count');
    const panel = el('archived-panel');
    const errBox = el('archived-error');
    const loadingEl = el('archived-loading');
    const listEl = el('archived-sessions-list');
    const emptyEl = el('archived-empty');
    const moreWrap = el('archived-more-wrap');
    const moreBtn = el('archived-more-btn');

    toggleBtn.setAttribute('aria-expanded', snap.archivedOpen ? 'true' : 'false');
    if (snap.archivedSessions.length > 0) {
      countEl.textContent = String(snap.archivedSessions.length);
      countEl.hidden = false;
    } else {
      countEl.hidden = true;
    }
    panel.hidden = !snap.archivedOpen;
    if (!snap.archivedOpen) return;

    if (snap.archivedSessionsError) {
      el('archived-error-text').textContent = snap.archivedSessionsError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    loadingEl.hidden = !(snap.archivedSessionsLoading && snap.archivedSessions.length === 0);

    const frag = document.createDocumentFragment();
    for (const s of snap.archivedSessions) {
      const li = node('li', 'archived-row');
      const btn = node('button', 'session-item-btn archived-item-btn');
      btn.type = 'button';
      btn.dataset.sessionId = s.id;
      btn.dataset.archived = 'true';
      const pname = fmt.providerDisplayName(s.providerId, snap.providers);
      const modelLabel = fmt.formatSessionModelLabel(s.model);
      btn.title = s.title + ' · ' + pname + ' · ' + modelLabel;
      if (snap.view === 'session' && snap.activeSessionId === s.id) {
        btn.setAttribute('aria-current', 'page');
      }

      const top = node('span', 'session-row-top');
      if (snap.runningSessionIds.has(s.id)) {
        const dot = node('span', 'running-dot');
        dot.setAttribute('aria-label', '等待回复中');
        top.append(dot);
      }
      top.append(node('span', 'session-item-title', s.title));

      const meta = node('span', 'session-row-meta');
      const parts = [pname, modelLabel];
      const rel = fmt.formatRelativeTime(s.updatedAt);
      if (rel) parts.push(rel);
      meta.append(node('span', 'session-meta-text', parts.join(' · ')));
      if (snap.draftSessionIds.has(s.id)) {
        meta.append(node('span', 'draft-chip', '草稿'));
      }

      btn.append(top, meta);
      btn.addEventListener('click', () => {
        void controller.selectSession(s.id);
        if (isNarrow()) setDrawer(false);
      });
      btn.addEventListener('contextmenu', e => {
        e.preventDefault();
        openSessionContextMenu({ sessionId: s.id, archived: true, x: e.clientX, y: e.clientY, anchorEl: btn });
      });
      btn.addEventListener('keydown', e => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          const r = btn.getBoundingClientRect();
          openSessionContextMenu({ sessionId: s.id, archived: true, x: r.left + 16, y: r.bottom + 2, anchorEl: btn });
        }
      });

      const busy = Boolean(snap.archivingSessionIds && snap.archivingSessionIds.has(s.id));
      const restoreBtn = node('button', 'archived-restore-btn', busy ? '还原中…' : '还原');
      restoreBtn.type = 'button';
      restoreBtn.dataset.restoreSessionId = s.id;
      restoreBtn.disabled = busy;
      restoreBtn.title = '还原该会话到会话列表';
      restoreBtn.addEventListener('click', e => {
        e.stopPropagation();
        void controller.archiveSession(s.id, false);
      });

      li.append(btn, restoreBtn);
      frag.append(li);
    }
    listEl.replaceChildren(frag);

    emptyEl.hidden = snap.archivedSessionsLoading || snap.archivedSessions.length > 0 || Boolean(snap.archivedSessionsError);
    moreWrap.hidden = !snap.archivedSessionsNext;
    moreBtn.disabled = snap.archivedSessionsLoadingMore;
    moreBtn.textContent = snap.archivedSessionsLoadingMore ? '加载中…' : '加载更多';
  }

  function renderSidebarWorkspaceNav(snap) {
    // Enabled plugin sidebar items
    const plugNav = el('sidebar-plugins-nav');
    const plugList = el('sidebar-plugins-list');
    const items = snap.pluginSidebarItems || [];
    if (items.length > 0) {
      plugNav.hidden = false;
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const li = document.createElement('li');
        const btn = node('button', 'sidebar-plugin-btn');
        btn.type = 'button';
        btn.dataset.pluginId = item.pluginId;
        btn.dataset.pluginPage = item.page;
        btn.title = item.pluginName + ' · ' + item.title;
        const activeId = 'plugin:' + item.pluginId + ':' + item.page;
        if (snap.activeTabId === activeId) btn.setAttribute('aria-current', 'page');
        const dot = node('span', 'tab-kind-dot');
        dot.setAttribute('data-kind', 'plugin');
        dot.setAttribute('aria-hidden', 'true');
        btn.append(dot, node('span', 'session-item-title', item.title));
        btn.addEventListener('click', () => {
          controller.openPluginPageTab(item.pluginId, item.page);
          if (isNarrow()) setDrawer(false);
        });
        li.append(btn);
        frag.append(li);
      }
      plugList.replaceChildren(frag);
    } else {
      plugNav.hidden = true;
      plugList.replaceChildren();
    }

    // Compact standalone global icon buttons (Projects / Flows / Connectors / Plugins / Usage / Settings; never Browser or Files)
    const globalNav = el('sidebar-global-nav');
    const showProjects = Boolean(snap.hasProjectsFeature);
    const showFlows = Boolean(snap.hasFlowsFeature);
    const showConnectors = Boolean(snap.hasConnectorsFeature);
    const showPlugins = Boolean(snap.hasPluginsFeature);
    const showUsage = Boolean(snap.hasUsageFeature);
    const showSettings = Boolean(snap.hasSettingsFeature);
    globalNav.hidden = !(showProjects || showFlows || showConnectors || showPlugins || showUsage || showSettings);

    const projBtn = el('nav-projects-btn');
    if (projBtn) {
      projBtn.hidden = !showProjects;
      projBtn.setAttribute('aria-current', snap.view === 'projects' ? 'page' : 'false');
    }

    const fBtn = el('nav-flows-btn');
    if (fBtn) {
      fBtn.hidden = !showFlows;
      fBtn.setAttribute('aria-current', snap.view === 'flows' ? 'page' : 'false');
    }

    const connBtn = el('nav-connectors-btn');
    if (connBtn) {
      connBtn.hidden = !showConnectors;
      connBtn.setAttribute('aria-current', snap.view === 'connectors' ? 'page' : 'false');
    }

    const pBtn = el('nav-plugins-btn');
    pBtn.hidden = !showPlugins;
    pBtn.setAttribute('aria-current', snap.view === 'plugins' ? 'page' : 'false');

    const uBtn = el('nav-usage-btn');
    uBtn.hidden = !showUsage;
    uBtn.setAttribute('aria-current', snap.view === 'usage' ? 'page' : 'false');

    const sBtn = el('nav-settings-btn');
    sBtn.hidden = !showSettings;
    sBtn.setAttribute('aria-current', snap.view === 'settings' ? 'page' : 'false');
  }

  function drawQrToCanvas(canvas, modules) {
    if (!canvas || !Array.isArray(modules)) return false;
    const valid = fmt.validateQrMatrix(modules);
    if (!valid.ok) return false;
    const layout = fmt.computeQrCanvasLayout(valid.rows, valid.cols, 196, 4);
    canvas.width = layout.width;
    canvas.height = layout.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, layout.width, layout.height);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < valid.rows; r++) {
      const row = modules[r];
      const y = (layout.quiet + r) * layout.scale;
      for (let c = 0; c < valid.cols; c++) {
        if (row.charCodeAt(c) === 49) {
          ctx.fillRect((layout.quiet + c) * layout.scale, y, layout.scale, layout.scale);
        }
      }
    }
    return true;
  }

  function renderServiceDock(snap) {
    if (!snap.capabilities.service) {
      serviceToggleBtn.hidden = true;
      servicePanelEl.hidden = true;
      return;
    }

    const meta = fmt.serviceStatusMeta(snap.serviceStatus, {
      loading: snap.serviceLoading,
      error: snap.serviceError
    });

    serviceToggleBtn.hidden = false;
    serviceToggleBtn.setAttribute('aria-expanded', snap.servicePanelOpen ? 'true' : 'false');
    el('service-dock-dot').setAttribute('data-tone', meta.coreTone);
    el('service-dock-sub').textContent = meta.dockSub;

    servicePanelEl.hidden = !snap.servicePanelOpen;
    if (!snap.servicePanelOpen) return;

    const badge = el('service-core-badge');
    badge.textContent = meta.coreLabel;
    badge.setAttribute('data-tone', meta.coreTone);

    const refreshBtn = el('service-refresh-btn');
    refreshBtn.disabled = snap.serviceLoading || Boolean(snap.serviceActionBusy);
    refreshBtn.dataset.loading = snap.serviceLoading ? 'true' : 'false';

    const errBox = el('service-error');
    if (snap.serviceError) {
      el('service-error-text').textContent = snap.serviceError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('service-native-val').textContent = meta.nativeLabel;
    el('service-emp-val').textContent = meta.empLabel;
    const empSub = el('service-emp-sub');
    if (meta.empDetail) {
      empSub.textContent = meta.empDetail;
      empSub.hidden = false;
    } else {
      empSub.hidden = true;
    }

    const lanEl = el('service-lan-val');
    const lan = snap.serviceStatus && snap.serviceStatus.lanOrigin;
    lanEl.textContent = lan || '未就绪';
    lanEl.title = lan || '未检测到局域网地址';

    const guardEl = el('service-restart-guard');
    if (meta.restartGuard && meta.coreKey !== 'offline') {
      guardEl.setAttribute('data-tone', meta.restartGuardTone || 'warn');
      el('service-restart-guard-text').textContent = meta.restartGuard;
      guardEl.hidden = false;
    } else {
      guardEl.hidden = true;
    }

    const busy = Boolean(snap.serviceActionBusy);
    const startBtn = el('service-start-btn');
    const showStart = Boolean(snap.capabilities.serviceStart && meta.canStart);
    startBtn.hidden = !showStart;
    startBtn.disabled = busy;
    startBtn.textContent = snap.serviceActionBusy === 'start' ? '启动中…' : '启动服务';

    const restartBtn = el('service-restart-btn');
    const showRestart = Boolean(snap.capabilities.serviceRestart && !showStart);
    restartBtn.hidden = !showRestart;
    restartBtn.disabled = busy || !meta.canRestart;
    restartBtn.textContent = snap.serviceActionBusy === 'restart' ? '重启中…' : '重启桌面核心';
    const recoverBtn=el('service-recover-btn');
    recoverBtn.hidden=typeof window.oxDesktop?.service?.recover!=='function';
    recoverBtn.disabled=busy;

    const pairBtn = el('service-pair-toggle-btn');
    pairBtn.hidden = !snap.capabilities.servicePair;
    pairBtn.setAttribute('aria-expanded', snap.servicePairOpen ? 'true' : 'false');
    pairBtn.textContent = snap.servicePairOpen ? '收起扫码' : '手机扫码';

    const pairBox = el('service-pair-box');
    pairBox.hidden = !snap.capabilities.servicePair || !snap.servicePairOpen;
    let pairShowingSameOrigin = false;
    if (!pairBox.hidden) {
      el('service-pair-loading').hidden = !snap.servicePairLoading;
      const pairErr = el('service-pair-error');
      if (snap.servicePairError) {
        el('service-pair-error-text').textContent = snap.servicePairError.message;
        pairErr.hidden = false;
      } else {
        pairErr.hidden = true;
      }

      const content = el('service-pair-content');
      if (snap.servicePair && !snap.servicePairLoading && !snap.servicePairError) {
        content.hidden = false;
        el('service-pair-origin').textContent = snap.servicePair.origin;
        el('service-pair-origin').title = snap.servicePair.origin;
        pairShowingSameOrigin = Boolean(lan && snap.servicePair.origin === lan);
        const qrKey = snap.servicePair.origin + '|' + snap.servicePair.modules.join('\n');
        if (qrKey !== lastRenderedQrKey) {
          if (drawQrToCanvas(serviceQrCanvas, snap.servicePair.modules)) {
            lastRenderedQrKey = qrKey;
          }
        }
      } else {
        content.hidden = true;
      }
    }
    el('service-lan-metric').hidden = pairShowingSameOrigin;
  }

  function renderSidebarLibrary(snap) {
    const unsupportedEl = el('library-unsupported');
    const shellEl = el('library-supported-shell');
    if (!snap.capabilities.library) {
      unsupportedEl.hidden = false;
      shellEl.hidden = true;
      return;
    }
    unsupportedEl.hidden = true;
    shellEl.hidden = false;

    const src = snap.librarySource || { connected: false, label: '' };
    el('library-source-dot').setAttribute('data-tone', src.connected ? 'ok' : 'muted');
    const srcText = src.connected
      ? (src.label || '已连接工厂目录')
      : (src.label || '未连接工厂目录');
    el('library-source-label').textContent = srcText;
    el('library-source-label').title = srcText;

    const chooseBtn = el('library-choose-btn');
    chooseBtn.hidden = !snap.capabilities.libraryChooseSource;
    chooseBtn.disabled = snap.libraryChoosingSource;
    const chooseLabel = src.connected ? '切换工厂目录' : '选择工厂目录';
    chooseBtn.setAttribute('aria-label', chooseLabel);
    chooseBtn.title = chooseLabel;

    const errBox = el('library-error');
    if (snap.libraryError) {
      el('library-error-text').textContent = snap.libraryError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    const loadingBox = el('library-loading');
    const isSearchingHost = Boolean(snap.librarySearchPending && snap.libraryQuery.trim());
    const showLoadingBox = Boolean(snap.libraryLoading || isSearchingHost);
    loadingBox.hidden = !showLoadingBox;
    if (showLoadingBox) {
      const labelSpan = loadingBox.querySelector('span:last-child');
      if (labelSpan) {
        labelSpan.textContent = isSearchingHost ? '搜索全部员工…' : '读取员工名单…';
      }
    }

    const unreadFilterBtn = el('library-unread-filter-btn');
    if (unreadFilterBtn) {
      const unreadEmpCount = fmt.normalizeUnreadCount(snap.libraryUnreadEmployeeCount);
      const showFilter = Boolean(src.connected && (unreadEmpCount > 0 || snap.libraryUnreadOnly));
      unreadFilterBtn.hidden = !showFilter;
      unreadFilterBtn.setAttribute('aria-pressed', snap.libraryUnreadOnly ? 'true' : 'false');
      unreadFilterBtn.textContent = unreadEmpCount > 0 ? ('未读 ' + unreadEmpCount) : '未读';
    }

    const visibleItems = Array.isArray(snap.libraryVisibleItems) ? snap.libraryVisibleItems : snap.libraryItems;
    const listEl = el('library-list');
    const existingRows = new Map(Array.from(listEl.children, li => [li.dataset.libraryId, li]));
    const keepIds = new Set(visibleItems.map(item => item.id));
    for (const [id, li] of existingRows) {
      if (!keepIds.has(id)) li.remove();
    }

    let cursorNode = listEl.firstElementChild;
    for (const item of visibleItems) {
      const sub = fmt.formatEmployeeListSubline(item);
      const effUnread = fmt.normalizeUnreadCount(
        typeof item.effectiveUnreadCount === 'number' ? item.effectiveUnreadCount : item.humanUnreadCount
      );
      const realUnread = fmt.normalizeUnreadCount(item.humanUnreadCount);
      const isManualUnread = Boolean(item.manualUnread);
      const unreadText = fmt.formatUnreadBadge(effUnread);
      const isCurrent = Boolean(snap.view === 'library' && snap.activeLibraryId === item.id);
      const hasDraft = Boolean(snap.libraryDraftIds && snap.libraryDraftIds.has(item.id));
      const isReadonly = !snap.capabilities.libraryTalk;
      const avatarSrc = item.avatarUrl || item.avatar || '';
      const rowSig = [
        item.title || '',
        sub.kind,
        sub.text,
        unreadText,
        String(effUnread),
        isManualUnread ? '1' : '0',
        avatarSrc,
        isCurrent ? '1' : '0',
        hasDraft ? '1' : '0',
        isReadonly ? '1' : '0'
      ].join('\0');

      let li = existingRows.get(item.id);
      if (!li || libraryListRowSig.get(li) !== rowSig) {
        const fresh = document.createElement('li');
        fresh.className = 'employee-list-row';
        fresh.dataset.libraryId = item.id;
        const btn = node('button', 'session-item-btn employee-list-btn');
        btn.type = 'button';
        btn.dataset.libraryId = item.id;
        btn.title = [item.title, isReadonly ? '只读' : ''].filter(Boolean).join(' · ');
        if (isCurrent) {
          btn.setAttribute('aria-current', 'page');
        }

        btn.append(createEmployeeAvatar(avatarSrc, 'avatar-frame-md'));

        const copy = node('span', 'employee-list-copy');
        const topRow = node('span', 'employee-row-top');
        topRow.append(node('span', 'session-item-title', item.title));
        if (unreadText) {
          const badge = node('span', 'unread-badge', unreadText);
          badge.dataset.unreadCount = String(effUnread);
          badge.dataset.manualUnread = isManualUnread ? 'true' : 'false';
          badge.setAttribute('aria-label', isManualUnread && realUnread === 0 ? '手动标为未读提醒' : (unreadText + ' 条未读消息'));
          topRow.append(badge);
        }
        copy.append(topRow);

        const meta = node('span', 'session-row-meta');
        if (isReadonly) {
          meta.append(node('span', 'meta-chip meta-chip-readonly', '只读'));
        }
        if (sub.text) {
          const subEl = node('span', 'session-meta-text employee-preview-text', sub.text);
          subEl.dataset.previewKind = sub.kind;
          meta.append(subEl);
        }
        if (hasDraft) {
          meta.append(node('span', 'draft-chip', '草稿'));
        }
        if (meta.childNodes.length > 0) {
          copy.append(meta);
        }
        btn.append(copy);
        btn.addEventListener('click', () => {
          void controller.selectLibrarySession(item.id);
          if (isNarrow()) setDrawer(false);
        });
        btn.addEventListener('contextmenu', e => {
          e.preventDefault();
          openLibraryContextMenu({ employeeId: item.id, x: e.clientX, y: e.clientY, anchorEl: btn });
        });
        btn.addEventListener('keydown', e => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
            e.preventDefault();
            const r = btn.getBoundingClientRect();
            openLibraryContextMenu({ employeeId: item.id, x: r.left + 16, y: r.bottom + 2, anchorEl: btn });
          }
        });

        const menuBtn = node('button', 'employee-row-menu-btn', '⋯');
        menuBtn.type = 'button';
        menuBtn.dataset.libraryMenuId = item.id;
        menuBtn.setAttribute('aria-label', item.title + ' 更多操作');
        menuBtn.title = isManualUnread ? '标为已读' : '标为未读';
        menuBtn.addEventListener('click', e => {
          e.stopPropagation();
          const r = menuBtn.getBoundingClientRect();
          openLibraryContextMenu({ employeeId: item.id, x: r.right - 120, y: r.bottom + 4, anchorEl: menuBtn });
        });

        fresh.append(btn, menuBtn);
        libraryListRowSig.set(fresh, rowSig);
        if (li) {
          if (li === cursorNode) cursorNode = fresh;
          li.replaceWith(fresh);
        }
        li = fresh;
      }

      if (li !== cursorNode) {
        listEl.insertBefore(li, cursorNode);
      }
      cursorNode = li.nextElementSibling;
    }

    const emptyBox = el('library-empty');
    const showEmpty = !snap.libraryLoading && !isSearchingHost && visibleItems.length === 0 && !snap.libraryError;
    emptyBox.hidden = !showEmpty;
    if (showEmpty) {
      const emptyBtn = el('library-empty-choose-btn');
      const showAllBtn = el('library-empty-show-all-btn');
      if (!src.connected) {
        el('library-empty-title').textContent = '未连接工厂目录';
        el('library-empty-desc').textContent = '选择现有目录后可浏览员工历史记录。';
        emptyBtn.hidden = !snap.capabilities.libraryChooseSource;
        if (showAllBtn) showAllBtn.hidden = true;
      } else if (snap.libraryUnreadOnly) {
        el('library-empty-title').textContent = '暂无未读员工';
        el('library-empty-desc').textContent = '当前没有未读消息或手动未读提醒。';
        emptyBtn.hidden = true;
        if (showAllBtn) showAllBtn.hidden = false;
      } else if (snap.libraryQuery.trim()) {
        el('library-empty-title').textContent = '没有匹配的员工';
        el('library-empty-desc').textContent = '试试换个关键词，或清空搜索框。';
        emptyBtn.hidden = true;
        if (showAllBtn) showAllBtn.hidden = true;
      } else {
        el('library-empty-title').textContent = '暂无员工记录';
        el('library-empty-desc').textContent = '服务离线时仍可浏览已有历史。';
        emptyBtn.hidden = !snap.capabilities.libraryChooseSource;
        if (showAllBtn) showAllBtn.hidden = true;
      }
    }

    const moreWrap = el('library-more-wrap');
    const moreBtn = el('library-more-btn');
    moreWrap.hidden = !snap.libraryNext;
    moreBtn.disabled = snap.libraryLoadingMore;
    moreBtn.textContent = snap.libraryLoadingMore ? '加载中…' : '加载更多';
  }

  function renderWorkbench(snap) {
    const newBtn = el('welcome-new-btn');
    newBtn.disabled = !snap.hasChatProvider;

    const refreshBtn = el('welcome-refresh-btn');
    refreshBtn.disabled = snap.providersLoading;
    refreshBtn.dataset.loading = snap.providersLoading ? 'true' : 'false';

    if (snap.providersLoading && snap.providers.length === 0) {
      el('welcome-status-hint').textContent = '正在检测本机 AI 客户端…';
    } else if (snap.hasChatProvider) {
      const count = snap.chatProviders.length;
      el('welcome-status-hint').textContent = snap.capabilities.library
        ? count + ' 个本机 AI 可对话 · 点选员工直接交流，或新建独立普通会话'
        : count + ' 个本机 AI 可对话 · 普通会话记录保存在本机';
    } else {
      el('welcome-status-hint').textContent = '未发现可对话客户端，请安装官方 CLI 并登录后刷新检测。';
    }

    // Section 1: Employees Quick Grid
    const libCard = el('welcome-library-card');
    if (snap.capabilities.library) {
      libCard.hidden = false;
      const src = snap.librarySource || { connected: false, label: '' };
      el('welcome-library-source').textContent = src.connected
        ? (src.label || '已连接')
        : '未连接目录';

      const chooseBtn = el('welcome-library-choose');
      chooseBtn.hidden = !snap.capabilities.libraryChooseSource;
      chooseBtn.disabled = snap.libraryChoosingSource;
      const lbl = src.connected ? '切换工厂目录' : '选择工厂目录';
      chooseBtn.setAttribute('aria-label', lbl);
      chooseBtn.title = lbl;

      const libList = el('welcome-library-list');
      const libEmpty = el('welcome-library-empty');
      const preview = snap.libraryItems.slice(0, 4);
      if (preview.length > 0) {
        const lfrag = document.createDocumentFragment();
        for (const item of preview) {
          const li = document.createElement('li');
          const btn = node('button', 'employee-quick-card');
          btn.type = 'button';
          btn.dataset.libraryId = item.id;
          btn.title = item.title;
          btn.append(createEmployeeAvatar(item.avatarUrl || item.avatar, 'avatar-frame-lg'));
          const copy = node('div', 'employee-quick-copy');
          const topRow = node('div', 'employee-quick-top');
          topRow.append(node('span', 'employee-quick-name', item.title));
          const effUnread = fmt.normalizeUnreadCount(
            typeof item.effectiveUnreadCount === 'number' ? item.effectiveUnreadCount : item.humanUnreadCount
          );
          const realUnread = fmt.normalizeUnreadCount(item.humanUnreadCount);
          const isManualUnread = Boolean(item.manualUnread);
          const unreadText = fmt.formatUnreadBadge(effUnread);
          if (unreadText) {
            const badge = node('span', 'unread-badge', unreadText);
            badge.dataset.unreadCount = String(effUnread);
            badge.dataset.manualUnread = isManualUnread ? 'true' : 'false';
            badge.setAttribute('aria-label', isManualUnread && realUnread === 0 ? '手动标为未读提醒' : (unreadText + ' 条未读消息'));
            topRow.append(badge);
          }
          copy.append(topRow);
          const sub = fmt.formatEmployeeListSubline(item);
          if (sub.text) {
            const metaEl = node('span', 'employee-quick-meta', sub.text);
            metaEl.dataset.previewKind = sub.kind;
            copy.append(metaEl);
          }
          const chev = node('span', 'employee-quick-chevron');
          chev.setAttribute('aria-hidden', 'true');
          chev.append(cloneIcon('icon-chevron-tpl'));
          btn.append(copy, chev);
          btn.addEventListener('click', () => { void controller.selectLibrarySession(item.id); });
          btn.addEventListener('contextmenu', e => {
            e.preventDefault();
            openLibraryContextMenu({ employeeId: item.id, x: e.clientX, y: e.clientY, anchorEl: btn });
          });
          btn.addEventListener('keydown', e => {
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
              e.preventDefault();
              const r = btn.getBoundingClientRect();
              openLibraryContextMenu({ employeeId: item.id, x: r.left + 16, y: r.bottom + 2, anchorEl: btn });
            }
          });
          li.append(btn);
          lfrag.append(li);
        }
        libList.replaceChildren(lfrag);
        libList.hidden = false;
        libEmpty.hidden = true;
      } else {
        libList.replaceChildren();
        libList.hidden = true;
        libEmpty.hidden = false;
        libEmpty.textContent = snap.libraryLoading
          ? '正在读取员工名单…'
          : src.connected
            ? '当前目录暂无可展示的员工记录。'
            : '尚未连接工厂目录，点击上方文件夹图标选择。';
      }
    } else {
      libCard.hidden = true;
    }

    // Section 2: Compact Local AI Client Status List
    const miniList = el('welcome-providers-list');
    const frag = document.createDocumentFragment();
    for (const p of snap.providers) {
      const m = fmt.providerStatusMeta(p, snap.providerChecks[p.id]);
      const li = node('li', 'provider-mini-row');
      const left = node('div', 'provider-mini-left');
      const dot = node('span', 'status-dot');
      dot.setAttribute('data-tone', m.tone);
      dot.setAttribute('aria-hidden', 'true');
      left.append(dot, node('span', 'provider-mini-name', p.name));

      const right = node('div', 'provider-mini-right');
      const badge = node('span', 'badge', m.badge);
      badge.setAttribute('data-tone', m.tone);
      right.append(badge);

      if (p.id === 'zcode' && snap.capabilities.providerConfigure) {
        const cfgBtn = node(
          'button',
          'ghost-btn compact-btn',
          snap.configuringProviderIds && snap.configuringProviderIds.has(p.id)
            ? '选择中…'
            : p.found ? '更改安装' : '选择已有安装'
        );
        cfgBtn.type = 'button';
        cfgBtn.dataset.configureProvider = p.id;
        cfgBtn.disabled = Boolean(snap.configuringProviderIds && snap.configuringProviderIds.has(p.id));
        cfgBtn.addEventListener('click', () => { void controller.configureProvider(p.id); });
        right.append(cfgBtn);
      }

      if (m.canCheck) {
        const chk = node('button', 'subtle-btn compact-action',
          snap.providerChecks[p.id]?.status === 'checking' ? '检查中…' : '检查');
        chk.type = 'button';
        chk.title = '检查 ' + p.name + ' 可用性';
        chk.disabled = snap.providerChecks[p.id]?.status === 'checking';
        chk.addEventListener('click', () => { void controller.checkProvider(p.id); });
        right.append(chk);
      }

      if (m.canChat) {
        const chatBtn = node('button', 'icon-btn icon-btn-sm');
        chatBtn.type = 'button';
        chatBtn.setAttribute('aria-label', '使用 ' + p.name + ' 新建对话');
        chatBtn.title = '使用 ' + p.name + ' 新建普通会话';
        chatBtn.append(cloneIcon('icon-plus-tpl'));
        chatBtn.addEventListener('click', () => openCreateDialog(p.id));
        right.append(chatBtn);
      }

      li.append(left, right);
      frag.append(li);
    }
    miniList.replaceChildren(frag);
  }

  function renderProvidersView(snap) {
    const refreshBtn = el('providers-refresh-btn');
    refreshBtn.disabled = snap.providersLoading;
    refreshBtn.textContent = snap.providersLoading ? '检测中…' : '重新检测';

    const errBox = el('providers-error');
    if (snap.providersError) {
      el('providers-error-text').textContent = snap.providersError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    const grid = el('providers-grid');
    const frag = document.createDocumentFragment();
    for (const p of snap.providers) {
      const checkState = snap.providerChecks[p.id];
      const meta = fmt.providerStatusMeta(p, checkState);
      const card = node('article', 'provider-card');
      card.setAttribute('data-provider-id', p.id);
      card.setAttribute('data-chat', meta.canChat ? 'true' : 'false');

      const head = node('div', 'provider-card-head');
      head.append(node('h2', 'provider-card-name', p.name));
      const badge = node('span', 'badge', meta.badge);
      badge.setAttribute('data-tone', meta.tone);
      head.append(badge);

      const subMeta = node('div', 'provider-card-meta');
      subMeta.append(
        node('span', '', meta.installLabel),
        node('span', '', '·'),
        node('span', '', meta.capabilityLabel)
      );

      const desc = node('p', 'provider-card-summary', meta.summary);
      card.append(head, subMeta, desc);

      if (p.id === 'codex' && snap.capabilities && snap.capabilities.codexAccounts) {
        const profiles = snap.codexProfiles || { items: [], defaultId: '' };
        if (profiles.items.length > 0) {
          const bar = node('div', 'provider-codex-account-bar');
          bar.append(node('span', 'provider-codex-account-label', '默认账号'));
          const controls = node('div', 'provider-codex-account-controls');
          const sel = node('select', 'select-input provider-codex-account-select');
          sel.setAttribute('aria-label', 'Codex 默认账号');
          sel.dataset.codexDefaultSelect = 'providers';
          for (const item of profiles.items) {
            sel.append(new Option(item.label, item.id));
          }
          if (profiles.defaultId && profiles.items.some(x => x.id === profiles.defaultId)) {
            sel.value = profiles.defaultId;
          }
          sel.disabled = Boolean(snap.codexProfilesSavingId || snap.codexProfilesLoading);
          sel.addEventListener('change', () => {
            if (sel.value) void controller.setDefaultCodexProfile(sel.value);
          });
          const manageBtn = node('button', 'text-btn', '额度与账号');
          manageBtn.type = 'button';
          manageBtn.addEventListener('click', () => controller.openSettingsTab());
          controls.append(sel, manageBtn);
          bar.append(controls);
          card.append(bar);
        }
      }

      const canConfigure = p.id === 'zcode' && snap.capabilities.providerConfigure;
      if (meta.canCheck || meta.canChat || canConfigure) {
        const actions = node('div', 'provider-card-actions');
        if (canConfigure) {
          const cfgBtn = node(
            'button',
            'ghost-btn compact-btn',
            snap.configuringProviderIds && snap.configuringProviderIds.has(p.id)
              ? '选择中…'
              : p.found ? '重新指定安装' : '选择已有安装'
          );
          cfgBtn.type = 'button';
          cfgBtn.dataset.configureProvider = p.id;
          cfgBtn.disabled = Boolean(snap.configuringProviderIds && snap.configuringProviderIds.has(p.id));
          cfgBtn.addEventListener('click', () => { void controller.configureProvider(p.id); });
          actions.append(cfgBtn);
        }
        if (meta.canCheck) {
          const checkBtn = node(
            'button',
            'subtle-btn compact-btn',
            checkState && checkState.status === 'checking' ? '检查中…' : '检查可用性'
          );
          checkBtn.type = 'button';
          checkBtn.disabled = Boolean(checkState && checkState.status === 'checking');
          checkBtn.addEventListener('click', () => { void controller.checkProvider(p.id); });
          actions.append(checkBtn);
        }
        if (meta.canChat) {
          const chatBtn = node('button', 'ghost-btn compact-btn', '新建对话');
          chatBtn.type = 'button';
          chatBtn.title = '使用 ' + p.name + ' 新建普通会话';
          chatBtn.addEventListener('click', () => openCreateDialog(p.id));
          actions.append(chatBtn);
        }
        card.append(actions);
      }

      frag.append(card);
    }
    grid.replaceChildren(frag);
  }

  function createCopyIconButton(getText, label = '复制消息内容', tooltip = '复制') {
    const btn = node('button', 'icon-btn icon-btn-sm msg-copy-btn');
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    btn.title = tooltip;
    btn.append(cloneIcon('icon-copy-tpl'));
    btn.addEventListener('click', () => { void copyText(getText(), btn); });
    return btn;
  }

  function createMathDomNode(tex, raw, displayMode) {
    const isDisplay = Boolean(displayMode);
    const wrap = node(isDisplay ? 'div' : 'span', isDisplay ? 'md-math md-math-block' : 'md-math md-math-inline');
    wrap.dataset.mathDisplay = isDisplay ? 'true' : 'false';
    const katexApi = typeof window !== 'undefined' ? window.katex : null;
    if (katexApi && typeof katexApi.render === 'function' && typeof tex === 'string' && tex.trim()) {
      try {
        const inner = node('span', 'md-math-render');
        // Pure DOM construction via KaTeX toNode() with output:'html' (strict CSP-safe, trust:false)
        katexApi.render(tex, inner, {
          displayMode: isDisplay,
          throwOnError: true,
          strict: 'ignore',
          trust: false,
          output: 'html',
          maxSize: 20,
          maxExpand: 200
        });
        wrap.setAttribute('role', 'math');
        wrap.setAttribute('aria-label', tex);
        wrap.dataset.mathRendered = 'true';
        wrap.append(inner);
        return wrap;
      } catch {
        // Fall through to honest raw fallback without disrupting the surrounding message
      }
    }
    wrap.dataset.mathRendered = 'false';
    wrap.append(node('code', 'md-math-fallback', raw || tex || ''));
    return wrap;
  }

  // Strictly safe DOM Markdown renderer (createElement/textContent only, no raw HTML or remote images/scripts)
  function appendMarkdownInlines(parent, inlines, opts) {
    if (!Array.isArray(inlines)) return;
    const linkContext = opts && opts.linkContext ? opts.linkContext : null;
    for (const tok of inlines) {
      if (!tok) continue;
      if (tok.type === 'text') {
        parent.append(document.createTextNode(tok.text || ''));
      } else if (tok.type === 'br') {
        parent.append(document.createElement('br'));
      } else if (tok.type === 'code') {
        parent.append(node('code', 'md-inline-code', tok.text || ''));
      } else if (tok.type === 'strong') {
        const elStrong = document.createElement('strong');
        appendMarkdownInlines(elStrong, tok.children, opts);
        parent.append(elStrong);
      } else if (tok.type === 'em') {
        const elEm = document.createElement('em');
        appendMarkdownInlines(elEm, tok.children, opts);
        parent.append(elEm);
      } else if (tok.type === 'del') {
        const elDel = document.createElement('del');
        appendMarkdownInlines(elDel, tok.children, opts);
        parent.append(elDel);
      } else if (tok.type === 'math') {
        parent.append(createMathDomNode(tok.tex, tok.raw, tok.display));
      } else if (tok.type === 'link') {
        const linkKind = tok.kind === 'file' ? 'file' : 'web';
        const rawTarget = tok.target || tok.href || '';
        const hasLinksTool = Boolean(lastSnapshot && lastSnapshot.hasLinksOpenFeature);
        const hasBrowserCap = Boolean(lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.workspaceBrowser);

        if (linkKind === 'web') {
          const safeHref = fmt.safeMarkdownHref(rawTarget);
          if (safeHref && (hasLinksTool || hasBrowserCap)) {
            const a = node('a', 'md-link');
            a.href = safeHref;
            a.rel = 'noopener noreferrer';
            a.title = '打开网页链接：' + safeHref;
            const openWeb = () => {
              void controller.openLink({
                target: safeHref,
                kind: 'web',
                ...(linkContext || {})
              });
            };
            a.addEventListener('click', e => {
              e.preventDefault();
              const sel = window.getSelection ? window.getSelection() : null;
              if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
              openWeb();
            });
            a.addEventListener('auxclick', e => {
              if (e.button === 1) {
                e.preventDefault();
                openWeb();
              }
            });
            appendMarkdownInlines(a, tok.children, opts);
            parent.append(a);
          } else {
            appendMarkdownInlines(parent, tok.children, opts);
          }
        } else if (rawTarget && hasLinksTool) {
          // NEVER expose file: or local paths inside a native <a href>; use an inline accessible link span
          const span = node('span', 'md-link md-file-link');
          span.setAttribute('role', 'link');
          span.setAttribute('tabindex', '0');
          span.dataset.fileTarget = rawTarget;
          span.title = '打开本地文件：' + rawTarget;
          const openFile = () => {
            void controller.openLink({
              target: rawTarget,
              kind: 'file',
              ...(linkContext || {})
            });
          };
          span.addEventListener('click', e => {
            e.preventDefault();
            const sel = window.getSelection ? window.getSelection() : null;
            if (sel && !sel.isCollapsed && sel.toString().length > 0) return;
            openFile();
          });
          span.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openFile();
            }
          });
          appendMarkdownInlines(span, tok.children, opts);
          parent.append(span);
        } else {
          appendMarkdownInlines(parent, tok.children, opts);
        }
      }
    }
  }

  function appendMarkdownBlocks(parent, blocks, opts) {
    if (!Array.isArray(blocks)) return;
    for (const blk of blocks) {
      if (!blk) continue;
      if (blk.type === 'paragraph') {
        const p = node('p', 'md-p');
        appendMarkdownInlines(p, blk.inlines, opts);
        parent.append(p);
      } else if (blk.type === 'heading') {
        const lvl = Math.min(6, Math.max(1, Number(blk.level) || 2));
        const h = node('h' + lvl, 'md-h md-h' + lvl);
        appendMarkdownInlines(h, blk.inlines, opts);
        parent.append(h);
      } else if (blk.type === 'hr') {
        parent.append(node('hr', 'md-hr'));
      } else if (blk.type === 'math') {
        parent.append(createMathDomNode(blk.tex, blk.raw, true));
      } else if (blk.type === 'code') {
        const wrap = node('div', 'md-code-wrap');
        const head = node('div', 'md-code-head');
        head.append(node('span', 'md-code-lang', blk.lang || '代码'));
        head.append(createCopyIconButton(() => blk.text || '', '复制代码块', '复制代码'));
        const pre = node('pre', 'md-code-block');
        pre.append(node('code', '', blk.text || ''));
        wrap.append(head, pre);
        parent.append(wrap);
      } else if (blk.type === 'blockquote') {
        const q = node('blockquote', 'md-quote');
        appendMarkdownBlocks(q, blk.blocks, opts);
        parent.append(q);
      } else if (blk.type === 'list') {
        const listEl = node(blk.ordered ? 'ol' : 'ul', blk.ordered ? 'md-list md-ol' : 'md-list md-ul');
        if (blk.ordered && blk.start && blk.start !== 1) listEl.start = blk.start;
        for (const item of (blk.items || [])) {
          const li = document.createElement('li');
          const inlines = Array.isArray(item) ? item : (item && item.inlines);
          const task = item && !Array.isArray(item) ? item.task : null;
          const children = item && !Array.isArray(item) && Array.isArray(item.children) ? item.children : [];
          if (task === 'todo' || task === 'done') {
            li.className = 'md-task-item';
            const box = node('span', 'md-task-box', task === 'done' ? '✓' : '');
            box.setAttribute('data-done', task === 'done' ? 'true' : 'false');
            box.setAttribute('aria-label', task === 'done' ? '已完成' : '未完成');
            li.append(box);
            const span = node('span', 'md-task-text');
            appendMarkdownInlines(span, inlines, opts);
            li.append(span);
          } else {
            appendMarkdownInlines(li, inlines, opts);
          }
          if (children.length > 0) {
            appendMarkdownBlocks(li, children, opts);
          }
          listEl.append(li);
        }
        parent.append(listEl);
      } else if (blk.type === 'table') {
        const wrap = node('div', 'md-table-wrap');
        const table = node('table', 'md-table');
        const aligns = Array.isArray(blk.alignments) ? blk.alignments : [];
        const thead = document.createElement('thead');
        const htr = document.createElement('tr');
        for (let c = 0; c < (blk.headers || []).length; c++) {
          const th = document.createElement('th');
          if (aligns[c]) th.setAttribute('data-align', aligns[c]);
          appendMarkdownInlines(th, blk.headers[c], opts);
          htr.append(th);
        }
        thead.append(htr);
        table.append(thead);
        if (Array.isArray(blk.rows) && blk.rows.length > 0) {
          const tbody = document.createElement('tbody');
          for (const row of blk.rows) {
            const tr = document.createElement('tr');
            for (let c = 0; c < row.length; c++) {
              const td = document.createElement('td');
              if (aligns[c]) td.setAttribute('data-align', aligns[c]);
              appendMarkdownInlines(td, row[c], opts);
              tr.append(td);
            }
            tbody.append(tr);
          }
          table.append(tbody);
        }
        wrap.append(table);
        parent.append(wrap);
      }
    }
  }

  function renderMarkdownInto(container, text, opts) {
    if (!container) return;
    const blocks = fmt.parseMarkdown(typeof text === 'string' ? text : '');
    const frag = document.createDocumentFragment();
    appendMarkdownBlocks(frag, blocks, opts);
    container.replaceChildren(frag);
  }

  async function copyText(text, buttonEl) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        const origLabel = buttonEl.dataset.origLabel || buttonEl.getAttribute('aria-label') || '复制内容';
        const origTitle = buttonEl.dataset.origTitle || buttonEl.title || '复制';
        buttonEl.dataset.origLabel = origLabel;
        buttonEl.dataset.origTitle = origTitle;
        await navigator.clipboard.writeText(text);
        buttonEl.dataset.copied = 'true';
        buttonEl.setAttribute('aria-label', '已复制');
        buttonEl.title = '已复制';
        buttonEl.replaceChildren(cloneIcon('icon-check-tpl'));
        announce('已复制');
        window.setTimeout(() => {
          buttonEl.dataset.copied = 'false';
          buttonEl.setAttribute('aria-label', origLabel);
          buttonEl.title = origTitle;
          buttonEl.replaceChildren(cloneIcon('icon-copy-tpl'));
        }, 1600);
        return;
      }
    } catch { /* fallback below */ }
    controller.setNotice('当前环境不支持自动复制，请手动选中文本复制。', 'info');
  }

  function renderSessionContextBanner(snap) {
    const banner = el('session-context-banner');
    const textEl = el('session-context-text');
    const actionsEl = el('session-context-actions');
    actionsEl.replaceChildren();

    const pid = snap.activeSession ? snap.activeSession.providerId : '';
    const pname = fmt.providerDisplayName(pid, snap.providers);

    if (snap.activeBindingBlocked) {
      banner.setAttribute('data-tone', 'error');
      textEl.textContent = '无法确认此会话的原生绑定编号。历史已完整保留，请新建对话继续。';
      if (snap.hasChatProvider) {
        const btn = node('button', 'primary-btn compact-btn', '新建对话');
        btn.type = 'button';
        btn.addEventListener('click', () => openCreateDialog(pid));
        actionsEl.append(btn);
      }
      banner.hidden = false;
      return;
    }

    if (!snap.activeProviderReady && !snap.providersLoading) {
      const providerRow = snap.providers.find(p => p.id === pid);
      const meta = fmt.providerStatusMeta(providerRow, snap.providerChecks[pid]);
      banner.setAttribute('data-tone', 'warn');
      textEl.textContent = meta.summary;
      const envBtn = node('button', 'ghost-btn compact-btn', '本机 AI 环境');
      envBtn.type = 'button';
      envBtn.addEventListener('click', () => controller.openProviders());
      const reBtn = node('button', 'ghost-btn compact-btn', '重新检测');
      reBtn.type = 'button';
      reBtn.addEventListener('click', () => { void controller.loadProviders(); });
      actionsEl.append(envBtn, reBtn);
      banner.hidden = false;
      return;
    }

    const pCheck = pid ? snap.providerChecks[pid] : null;
    if (pCheck && pCheck.status === 'error' && pCheck.error) {
      banner.setAttribute('data-tone', pCheck.error.code === 'login' ? 'warn' : 'error');
      textEl.textContent = pname + ' 检查未通过：' + pCheck.error.message;
      const recheck = node('button', 'ghost-btn compact-btn', '重新检查');
      recheck.type = 'button';
      recheck.addEventListener('click', () => { void controller.checkProvider(pid); });
      actionsEl.append(recheck);
      banner.hidden = false;
      return;
    }

    banner.hidden = true;
  }

  function appendPluginMessageDecos(container, decorators, slot) {
    if (!Array.isArray(decorators) || decorators.length === 0) return;
    for (const d of decorators) {
      const txt = slot === 'prefix' ? d.prefix : d.suffix;
      if (txt) {
        container.append(node('div', 'plugin-msg-deco plugin-msg-' + slot, txt));
      }
    }
  }

  function createMessageAttachmentsNode(rawAttachments) {
    const items = fmt.normalizeChatAttachments(rawAttachments, window.location.origin);
    if (items.length === 0) return null;
    const grid = node('div', 'msg-attachments');
    grid.dataset.layout = items.length === 1 ? 'single' : 'grid';
    grid.dataset.count = String(items.length);
    for (const att of items) {
      const btn = node('button', 'msg-att-btn');
      btn.type = 'button';
      btn.dataset.attachmentId = att.id;
      btn.setAttribute('aria-label', '查看大图');
      btn.title = '查看大图';

      const img = document.createElement('img');
      img.className = 'msg-att-img';
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.src = att.url;
      img.addEventListener('error', () => {
        btn.dataset.broken = 'true';
        img.hidden = true;
      });
      btn.append(img);
      btn.addEventListener('click', () => openChatImageLightbox(att));
      grid.append(btn);
    }
    return grid;
  }

  function renderComposerAttachments(container, attachments, { disabled = false, onRemove } = {}) {
    if (!container) return;
    const items = fmt.normalizeChatAttachments(attachments, window.location.origin);
    if (items.length === 0) {
      container.hidden = true;
      container.replaceChildren();
      return;
    }
    container.hidden = false;
    const frag = document.createDocumentFragment();
    for (const att of items) {
      const itemEl = node('div', 'composer-att-item');
      itemEl.setAttribute('role', 'listitem');
      itemEl.dataset.attachmentId = att.id;

      const thumbBtn = node('button', 'composer-att-thumb-btn');
      thumbBtn.type = 'button';
      thumbBtn.setAttribute('aria-label', '预览图片');
      thumbBtn.title = '预览图片';
      const img = document.createElement('img');
      img.className = 'composer-att-thumb';
      img.alt = '';
      img.decoding = 'async';
      img.src = att.url;
      img.addEventListener('error', () => {
        thumbBtn.dataset.broken = 'true';
        img.hidden = true;
      });
      thumbBtn.append(img);
      thumbBtn.addEventListener('click', () => openChatImageLightbox(att));

      const rmBtn = node('button', 'composer-att-remove', '×');
      rmBtn.type = 'button';
      rmBtn.disabled = Boolean(disabled);
      rmBtn.setAttribute('aria-label', '移除图片');
      rmBtn.title = '移除图片';
      rmBtn.addEventListener('click', e => {
        e.stopPropagation();
        if (typeof onRemove === 'function') onRemove(att.id);
      });

      itemEl.append(thumbBtn, rmBtn);
      frag.append(itemEl);
    }
    container.replaceChildren(frag);
  }

  function extractClipboardImageFiles(clipboardData) {
    if (!clipboardData) return [];
    const files = [];
    if (clipboardData.items && clipboardData.items.length > 0) {
      for (const item of clipboardData.items) {
        if (!item || item.kind !== 'file') continue;
        const mime = typeof item.type === 'string' ? item.type.toLowerCase() : '';
        if (!mime.startsWith('image/')) continue;
        const f = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        if (f) files.push(f);
      }
    }
    if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
      for (const f of clipboardData.files) {
        const mime = f && typeof f.type === 'string' ? f.type.toLowerCase() : '';
        if (mime.startsWith('image/')) files.push(f);
      }
    }
    return files;
  }

  // Local presentation preference only: IDs, never drafts, prompts or errors.
  const dismissedKey = 'oxdesk-dismissed-notices-v1';
  const dismissedNotices = new Set();
  try {
    const saved = JSON.parse(window.localStorage.getItem(dismissedKey) || '[]');
    if (Array.isArray(saved)) for (const key of saved.slice(-500)) {
      if (typeof key === 'string' && key.length <= 768) dismissedNotices.add(key);
    }
  } catch { /* storage unavailable: retain dismissals for this window */ }

  function employeeNoticeKey(snap, id) {
    return JSON.stringify(['employee', snap.librarySource?.sourceId || snap.librarySource?.id || '', snap.activeLibraryId, id]);
  }

  function dismissButton(key, onDismiss) {
    const button = node('button', 'ghost-btn compact-btn', '移除提示');
    button.type = 'button';
    button.dataset.action = 'dismiss-notice';
    button.title = '仅在本机移除提示，不删除历史消息，也不会重新发送';
    button.addEventListener('click', () => {
      dismissedNotices.add(key);
      if (dismissedNotices.size > 500) dismissedNotices.delete(dismissedNotices.values().next().value);
      try { window.localStorage.setItem(dismissedKey, JSON.stringify([...dismissedNotices])); }
      catch { /* keep in memory */ }
      onDismiss();
    });
    return button;
  }

  function renderTurnNode(turn, sessionId, providerName, decorators = [], { canConfigureCodex = false } = {}) {
    const li = node('li', 'turn-item');
    li.dataset.seq = String(turn.seq);

    const userWrap = node('div', 'turn-user-wrap');
    const userMeta = node('div', 'turn-meta-line');
    const timeEl = node('time', '', fmt.formatClockTime(turn.createdAt));
    timeEl.title = fmt.formatFullTime(turn.createdAt);
    userMeta.append(node('span', '', '我'), timeEl);
    if (turn.state === 'sending') {
      userMeta.append(node('span', 'bubble-sending-pill', '发送中…'));
    } else if (turn.prompt) {
      userMeta.append(createCopyIconButton(() => turn.prompt || '', '复制我发送的原文', '复制原文'));
    }

    const bubble = node('div', 'turn-user-bubble');
    if (turn.state === 'sending') bubble.dataset.sending = 'true';
    const userAtts = createMessageAttachmentsNode(turn.attachments);
    if (userAtts) bubble.append(userAtts);
    if (turn.prompt || !userAtts) {
      const userMd = node('div', 'message-markdown md-body md-user-body');
      renderMarkdownInto(userMd, turn.prompt || '');
      bubble.append(userMd);
    }
    userWrap.append(userMeta, bubble);
    li.append(userWrap);
    const noticeKey = JSON.stringify(['session', sessionId, turn.operationId || turn.seq]);
    const dismissible = turn.state === 'failed' || turn.state === 'interrupted';
    if (turn.state === 'sending' || (dismissible && dismissedNotices.has(noticeKey))) return li;

    const card = node('div', 'turn-assistant-card');
    card.setAttribute('data-state', turn.state);

    const head = node('div', 'turn-card-head');
    const titleBox = node('div', 'turn-card-title');
    titleBox.append(node('span', '', providerName));

    const metaRight = node('div', 'turn-meta-line');

    if (turn.state === 'running') {
      head.append(titleBox, metaRight);
      card.append(head);

      card.append(node(
        'p',
        'turn-state-note turn-waiting-note',
        '正在回复…'
      ));
    } else if (turn.state === 'completed') {
      if (turn.finishedAt) {
        const doneTime = node('time', '', fmt.formatClockTime(turn.finishedAt));
        doneTime.title = fmt.formatFullTime(turn.finishedAt);
        metaRight.append(doneTime);
        const dur = fmt.formatDuration(turn.createdAt, turn.finishedAt);
        if (dur) metaRight.append(node('span', '', dur));
      }
      metaRight.append(createCopyIconButton(() => turn.answer || ''));

      head.append(titleBox, metaRight);
      card.append(head);
      appendPluginMessageDecos(card, decorators, 'prefix');
      const mdBody = node('div', 'message-markdown md-body');
      renderMarkdownInto(mdBody, turn.answer || '');
      card.append(mdBody);
      appendPluginMessageDecos(card, decorators, 'suffix');
    } else if (turn.state === 'interrupted') {
      const badge = node('span', 'badge', '已中断');
      badge.setAttribute('data-tone', 'warn');
      titleBox.append(badge);
      if (turn.finishedAt) metaRight.append(node('time', '', fmt.formatClockTime(turn.finishedAt)));
      head.append(titleBox, metaRight);
      card.append(head);
      card.append(node('p', 'turn-state-note', (turn.error && turn.error.message) || '上次运行已中断，未自动重发。'));

      const actions = node('div', 'turn-card-actions');
      const refill = node('button', 'ghost-btn compact-btn', '填回输入框');
      refill.type = 'button';
      refill.addEventListener('click', () => controller.restorePromptToDraft(sessionId, turn.prompt));
      actions.append(refill);
      card.append(actions);
    } else {
      const code = turn.error ? turn.error.code : 'cli';
      const badge = node('span', 'badge', fmt.errorLabel(code));
      badge.setAttribute('data-tone', 'error');
      titleBox.append(badge);
      if (turn.finishedAt) metaRight.append(node('time', '', fmt.formatClockTime(turn.finishedAt)));
      head.append(titleBox, metaRight);
      card.append(head);
      card.append(node('p', 'turn-state-note', (turn.error && turn.error.message) || '本轮未完成。'));

      const actions = node('div', 'turn-card-actions');
      if (code === 'binding') {
        const newBtn = node('button', 'primary-btn compact-btn', '新建对话');
        newBtn.type = 'button';
        newBtn.addEventListener('click', () => openCreateDialog());
        actions.append(newBtn);
      } else {
        const refill = node('button', 'ghost-btn compact-btn', '填回输入框');
        refill.type = 'button';
        refill.addEventListener('click', () => controller.restorePromptToDraft(sessionId, turn.prompt));
        actions.append(refill);
        if (canConfigureCodex && (code === 'codexModelUnavailable' || code === 'codexEffortUnavailable')) {
          const cfgBtn = node(
            'button',
            'primary-btn compact-btn',
            code === 'codexEffortUnavailable' ? '调整思考深度' : '切换模型'
          );
          cfgBtn.type = 'button';
          cfgBtn.dataset.action = 'open-session-config';
          cfgBtn.addEventListener('click', e => {
            e.stopPropagation();
            openSessionConfigPopover({
              focusTarget: code === 'codexEffortUnavailable' ? 'effort' : 'model'
            });
          });
          actions.append(cfgBtn);
        }
        if (code === 'login' || code === 'missing' || code === 'incompatible') {
          const envBtn = node('button', 'ghost-btn compact-btn', '本机 AI 环境');
          envBtn.type = 'button';
          envBtn.addEventListener('click', () => controller.openProviders());
          actions.append(envBtn);
        }
      }
      card.append(actions);
    }

    if (dismissible) card.querySelector('.turn-card-actions').append(dismissButton(noticeKey, () => card.remove()));
    li.append(card);
    return li;
  }

  function renderSessionView(snap) {
    const session = snap.activeSession;
    const pname = session ? fmt.providerDisplayName(session.providerId, snap.providers) : '本机 AI';

    const titleEl = el('session-title');
    titleEl.textContent = session ? session.title : '加载对话中…';
    titleEl.title = session ? session.title : '';

    const metaParts = ['普通会话', pname, fmt.formatSessionModelLabel(session && session.model)];
    if (session && session.providerId === 'codex' && session.effort) {
      const effortMeta = fmt.formatSessionEffortMeta(session.effort);
      if (effortMeta) metaParts.push(effortMeta);
    }
    if (session && session.providerId === 'codex' && session.codexAccount) {
      const profiles = (snap.codexProfiles && snap.codexProfiles.items) || [];
      const bindingData = snap.codexAccountBindings && snap.codexAccountBindings['session:' + session.id] && snap.codexAccountBindings['session:' + session.id].data;
      const bindingItems = (bindingData && bindingData.items) || [];
      const hit = bindingItems.find(x => x && x.id === session.codexAccount) || profiles.find(x => x && x.id === session.codexAccount);
      metaParts.push('账号 ' + (hit ? hit.label : session.codexAccount));
    }
    if (session && session.updatedAt) metaParts.push(fmt.formatRelativeTime(session.updatedAt));
    const metaEl = el('session-meta');
    metaEl.textContent = metaParts.join(' · ');
    metaEl.title = session ? fmt.formatFullTime(session.updatedAt) : '';

    const archivedPill = el('session-archived-pill');
    const isArchived = Boolean(session && session.archived);
    if (archivedPill) archivedPill.hidden = !isArchived;
    el('session-running-pill').hidden = !snap.activeRunning;

    const promoteWrap = el('session-promote-actions');
    const unarchiveBtn = el('session-unarchive-btn');
    const promoteBadge = el('session-promote-badge');
    const promoteBtn = el('session-promote-btn');
    const canUnarchive = Boolean(snap.capabilities.sessionArchive && isArchived && snap.activeSessionId);
    const canShowPromote = Boolean(snap.hasPromoteFeature && snap.activeSessionId);
    if (unarchiveBtn) {
      const busyUnarchive = Boolean(snap.archivingSessionIds && snap.archivingSessionIds.has(snap.activeSessionId));
      unarchiveBtn.hidden = !canUnarchive;
      unarchiveBtn.disabled = busyUnarchive;
      unarchiveBtn.textContent = busyUnarchive ? '还原中…' : '还原会话';
    }
    if (canShowPromote || canUnarchive) {
      promoteWrap.hidden = false;
      if (canShowPromote) {
        const promo = snap.activeSessionPromotion || { state: 'none', requestId: '', loading: false, submitting: false };
        const pMeta = fmt.promotionStateMeta(promo.state);

        if (pMeta.label) {
          promoteBadge.textContent = pMeta.label;
          promoteBadge.setAttribute('data-tone', pMeta.tone);
          promoteBadge.title = promo.requestId ? ('申请单号：' + promo.requestId) : pMeta.label;
          promoteBadge.hidden = false;
        } else {
          promoteBadge.hidden = true;
        }

        if (pMeta.canApply) {
          promoteBtn.hidden = false;
          promoteBtn.disabled = Boolean(promo.submitting);
          promoteBtn.textContent = promo.submitting ? '提交中…' : '申请转员工';
          promoteBtn.title = '向管理员提交正式入职申请，不改变当前普通会话';
        } else if (pMeta.canCheck) {
          promoteBtn.hidden = false;
          promoteBtn.disabled = Boolean(promo.loading);
          promoteBtn.textContent = promo.loading
            ? '检查中…'
            : (promo.state === 'unknown' ? '检查申请状态' : '刷新状态');
          promoteBtn.title = '查询当前入职申请状态，不会重复提交';
        } else {
          promoteBtn.hidden = true;
        }
      } else {
        promoteBadge.hidden = true;
        promoteBtn.hidden = true;
      }
    } else {
      promoteWrap.hidden = true;
    }

    renderSessionContextBanner(snap);

    const olderWrap = el('older-turns-wrap');
    const olderBtn = el('older-turns-btn');
    olderWrap.hidden = !snap.nextBeforeSeq;
    olderBtn.disabled = snap.turnsLoadingOlder;
    olderBtn.textContent = snap.turnsLoadingOlder ? '加载中…' : '加载更早消息';

    const errBox = el('turns-error');
    if (snap.turnsError) {
      el('turns-error-text').textContent = snap.turnsError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('turns-loading').hidden = !snap.turnsLoading;

    const emptyBox = el('turns-empty');
    emptyBox.hidden = snap.turnsLoading || Boolean(snap.turnsError) || snap.turns.length > 0;
    if (session) {
      el('turns-empty-title').textContent = '开始与 ' + pname + ' 对话';
    }

    const canConfigureCodex = Boolean(
      session &&
      session.providerId === 'codex' &&
      !snap.activeBindingBlocked &&
      (snap.capabilities.sessionConfigure || snap.capabilities.sessionEffort)
    );
    const decoSig = JSON.stringify(snap.pluginMessageDecorators || []) + '|cfg:' + (canConfigureCodex ? '1' : '0');
    const turnsChanged = lastRenderedTurnsRef !== snap.turns || lastRenderedTurnsSession !== snap.activeSessionId || lastRenderedTurnsDecoSig !== decoSig;
    if (turnsChanged) {
      const prevHeight = pendingAnchor ? pendingAnchor.scrollHeight : 0;
      const prevTop = pendingAnchor ? pendingAnchor.scrollTop : 0;

      const turnsList = el('turns-list');
      const frag = document.createDocumentFragment();
      for (const turn of snap.turns) {
        frag.append(renderTurnNode(turn, snap.activeSessionId, pname, snap.pluginMessageDecorators, { canConfigureCodex }));
      }
      turnsList.replaceChildren(frag);
      lastRenderedTurnsRef = snap.turns;
      lastRenderedTurnsSession = snap.activeSessionId;
      lastRenderedTurnsDecoSig = decoSig;

      if (snap.meta && snap.meta.type === 'turns-older' && pendingAnchor) {
        const delta = viewportEl.scrollHeight - prevHeight;
        viewportEl.scrollTop = prevTop + Math.max(delta, 0);
        pendingAnchor = null;
      } else if (snap.meta && (
        snap.meta.type === 'sending' ||
        snap.meta.type === 'sent' ||
        (snap.meta.type === 'turns-loaded' && (snap.meta.initial || snap.meta.source === 'send' || snap.meta.source === 'select'))
      )) {
        scrollToBottom();
      } else if (snap.meta && snap.meta.type === 'turns-loaded' && (snap.meta.addedCount > 0 || snap.meta.updatedTerminal)) {
        if (userNearBottom) scrollToBottom();
        else el('jump-latest-wrap').hidden = false;
      }
    }

    const retryBar = el('retry-bar');
    if (snap.activePending && snap.activePending.retryable) {
      el('retry-bar-text').textContent = snap.activePending.errorMessage || '上次发送未收到确认回执，可用同一请求编号安全重试。';
      el('retry-same-op-btn').disabled = snap.activeSending || !snap.activeProviderReady;
      retryBar.hidden = false;
    } else {
      retryBar.hidden = true;
    }

    const switchedSession = lastRenderedSessionId !== snap.activeSessionId;
    const forceSyncDraft = switchedSession ||
      (snap.meta && (snap.meta.type === 'sending' || snap.meta.type === 'sent' || snap.meta.type === 'send-error' || snap.meta.type === 'restore-draft'));
    if (forceSyncDraft && !composerComposing && composerInput.value !== snap.activeDraft) {
      composerInput.value = snap.activeDraft;
      autoSizeComposer();
    }
    if (snap.meta && snap.meta.type === 'restore-draft') {
      composerInput.focus();
      composerInput.setSelectionRange(composerInput.value.length, composerInput.value.length);
    }
    lastRenderedSessionId = snap.activeSessionId;

    renderComposerAttachments(composerAttachmentsEl, snap.activeAttachments, {
      disabled: snap.activeSending || snap.activeBindingBlocked,
      onRemove: attId => { void controller.removeSessionImage(snap.activeSessionId, attId); }
    });

    composerInput.disabled = !snap.bridgeReady || snap.activeBindingBlocked;

    renderSessionConfigControl(snap);

    const hintEl = el('composer-hint');
    let composerBlockReason = '';
    if (snap.activeBindingBlocked) {
      composerBlockReason = '会话已只读保留，请新建对话继续';
    } else if (!snap.activeProviderReady) {
      composerBlockReason = '未检测到可用的 ' + pname;
    } else if (snap.activeRunning) {
      composerBlockReason = '等待 ' + pname + ' 回复中，本轮结束后可继续发送';
    } else if (snap.activeStagingImages) {
      composerBlockReason = '正在添加图片…';
    } else if (snap.activeSending) {
      composerBlockReason = '发送中…';
    }
    hintEl.textContent = composerBlockReason || 'Ctrl+Enter 发送';

    const sendBtn = el('composer-send');
    sendBtn.disabled = !snap.canSendActive;
    sendBtn.textContent = snap.activeSending ? '发送中…' : '发送';
    sendBtn.title = snap.canSendActive
      ? '发送 (Ctrl+Enter)'
      : (composerBlockReason || '请输入消息内容');
  }

  function closeSessionConfigPopover({ restoreFocus = false } = {}) {
    if (!sessionConfigOpen && (!sessionConfigPopover || sessionConfigPopover.hidden)) return;
    sessionConfigOpen = false;
    sessionConfigSessionId = '';
    sessionConfigDraftAccount = '';
    if (sessionConfigPopover) sessionConfigPopover.hidden = true;
    if (sessionConfigBtn) sessionConfigBtn.setAttribute('aria-expanded', 'false');
    if (sessionConfigError) {
      sessionConfigError.textContent = '';
      sessionConfigError.hidden = true;
    }
    if (restoreFocus && sessionConfigBtn && !sessionConfigBtn.hidden) {
      sessionConfigBtn.focus();
    }
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function openSessionConfigPopover({ focusTarget = 'model' } = {}) {
    const snap = lastSnapshot;
    const session = snap && snap.activeSession;
    if (
      !snap ||
      !session ||
      session.providerId !== 'codex' ||
      snap.activeBindingBlocked ||
      (!snap.capabilities.sessionConfigure && !snap.capabilities.sessionEffort && !snap.capabilities.codexAccountSwitch) ||
      !sessionConfigPopover
    ) {
      return;
    }
    hideBrowserImmediate();
    sessionConfigSessionId = session.id;
    sessionConfigDraftModel = (typeof session.model === 'string' && session.model.trim()) ? session.model.trim() : '';
    sessionConfigDraftCustom = '';
    sessionConfigDraftEffort = (typeof session.effort === 'string' && session.effort.trim()) ? session.effort.trim() : '';
    sessionConfigDraftAccount = '';
    sessionConfigOpen = true;
    if (sessionConfigError) {
      sessionConfigError.textContent = '';
      sessionConfigError.hidden = true;
    }
    sessionConfigPopover.hidden = false;
    if (sessionConfigBtn) sessionConfigBtn.setAttribute('aria-expanded', 'true');
    renderSessionConfigPopoverFields(snap);

    if (snap.capabilities.providerModels && (snap.capabilities.sessionConfigure || snap.capabilities.sessionEffort)) {
      void controller.loadProviderModels('codex', { force: true });
    }
    if (snap.capabilities.codexAccountSwitch) {
      void controller.loadCodexAccountBinding('session', session.id, { silent: false });
    }

    const canEditModel = Boolean(snap.capabilities.sessionConfigure);
    const wantEffort = focusTarget === 'effort' || !canEditModel;
    const targetEl = (wantEffort && sessionConfigEffortField && !sessionConfigEffortField.hidden)
      ? sessionConfigEffortSelect
      : sessionConfigModelSelect;
    if (targetEl && !targetEl.disabled) {
      window.requestAnimationFrame(() => targetEl.focus());
    }
  }

  function renderSessionConfigPopoverFields(snap) {
    if (!sessionConfigOpen || !sessionConfigPopover) return;
    const session = snap && snap.activeSession;
    if (
      !session ||
      session.id !== sessionConfigSessionId ||
      session.providerId !== 'codex' ||
      snap.view !== 'session' ||
      snap.activeBindingBlocked
    ) {
      closeSessionConfigPopover();
      return;
    }

    const canEditModel = Boolean(snap.capabilities.sessionConfigure);
    const entry = snap.modelsByProvider ? snap.modelsByProvider.codex : null;
    const loading = Boolean(snap.capabilities.providerModels && (!entry || entry.status === 'loading'));
    const storedModel = (typeof session.model === 'string' && session.model.trim()) ? session.model.trim() : '';
    const storedEffort = (typeof session.effort === 'string' && session.effort.trim()) ? session.effort.trim() : '';
    const catalogItems = (entry && entry.status === 'ready' && Array.isArray(entry.items))
      ? entry.items.filter(it => it && typeof it.id === 'string' && it.id.trim())
      : [];
    const catalogIds = new Set(catalogItems.map(it => it.id.trim()));
    const storedModelNotInCatalog = Boolean(storedModel && entry && entry.status === 'ready' && !catalogIds.has(storedModel));

    const defaultModelLabel = (entry && entry.status === 'ready' && entry.defaultModel)
      ? ('跟随默认（' + entry.defaultModel + '）')
      : '跟随默认';
    const modelOpts = [new Option(defaultModelLabel, '')];
    if (storedModel && !catalogIds.has(storedModel)) {
      const currentSuffix = entry && entry.status === 'ready' ? '（当前，不在账号列表）' : '（当前）';
      modelOpts.push(new Option(storedModel + currentSuffix, storedModel));
    }
    for (const item of catalogItems) {
      modelOpts.push(new Option(item.label || item.id, item.id));
    }
    if (canEditModel && entry && entry.status === 'ready' && entry.allowCustom) {
      modelOpts.push(new Option('自定义模型…', CUSTOM_MODEL_SENTINEL));
    }

    sessionConfigModelSelect.replaceChildren(...modelOpts);
    const modelStillValid = modelOpts.some(o => o.value === sessionConfigDraftModel);
    if (!modelStillValid) sessionConfigDraftModel = '';
    sessionConfigModelSelect.value = sessionConfigDraftModel;
    sessionConfigModelSelect.disabled = Boolean(!canEditModel || snap.activeSessionConfigSaving);

    const isCustom = canEditModel && sessionConfigModelSelect.value === CUSTOM_MODEL_SENTINEL;
    if (sessionConfigCustomWrap) sessionConfigCustomWrap.hidden = !isCustom;
    if (sessionConfigCustomInput) {
      if (sessionConfigCustomInput.value !== sessionConfigDraftCustom) {
        sessionConfigCustomInput.value = sessionConfigDraftCustom;
      }
      sessionConfigCustomInput.disabled = Boolean(snap.activeSessionConfigSaving);
    }

    if (sessionConfigModelStatus) {
      if (!canEditModel) {
        sessionConfigModelStatus.textContent = '仅支持调整深度';
      } else if (loading) {
        sessionConfigModelStatus.textContent = '加载中…';
      } else if (entry && entry.status === 'error') {
        sessionConfigModelStatus.textContent = '未获取列表';
      } else if (storedModelNotInCatalog && sessionConfigModelSelect.value === storedModel) {
        sessionConfigModelStatus.textContent = '当前不在列表';
      } else if (isCustom) {
        sessionConfigModelStatus.textContent = '自定义';
      } else if (sessionConfigModelSelect.value) {
        sessionConfigModelStatus.textContent = '账号模型';
      } else if (entry && entry.defaultModel) {
        sessionConfigModelStatus.textContent = '默认 ' + entry.defaultModel;
      } else {
        sessionConfigModelStatus.textContent = '跟随默认';
      }
    }

    const effectiveModel = isCustom ? sessionConfigDraftCustom.trim() : sessionConfigModelSelect.value;
    const sameModelAsStored = !isCustom && effectiveModel === storedModel;
    const cfg = fmt.resolveModelEffortConfig(entry, effectiveModel, { isCustom });

    if (loading) {
      if (sessionConfigEffortField) sessionConfigEffortField.hidden = false;
      sessionConfigEffortSelect.replaceChildren(new Option('跟随默认', ''));
      sessionConfigEffortSelect.value = '';
      sessionConfigEffortSelect.disabled = true;
      if (sessionConfigEffortStatus) sessionConfigEffortStatus.textContent = '加载中…';
    } else if (!cfg.supported && !(sameModelAsStored && storedEffort)) {
      if (sessionConfigEffortField) sessionConfigEffortField.hidden = true;
      sessionConfigDraftEffort = '';
    } else {
      if (sessionConfigEffortField) sessionConfigEffortField.hidden = false;
      const effSpecs = [
        { value: '', label: fmt.formatDefaultEffortOptionLabel(cfg.defaultEffort) },
        ...cfg.levels.map(lvl => ({ value: lvl, label: fmt.formatEffortLabel(lvl) }))
      ];
      if (sameModelAsStored && storedEffort && !cfg.levels.includes(storedEffort)) {
        effSpecs.push({ value: storedEffort, label: fmt.formatEffortLabel(storedEffort) + '（当前）' });
      }
      const validEffValues = new Set(effSpecs.map(o => o.value));
      if (!validEffValues.has(sessionConfigDraftEffort)) {
        sessionConfigDraftEffort = '';
      }
      sessionConfigEffortSelect.replaceChildren(...effSpecs.map(o => new Option(o.label, o.value)));
      sessionConfigEffortSelect.value = sessionConfigDraftEffort;
      sessionConfigEffortSelect.disabled = Boolean(snap.activeSessionConfigSaving);
      if (sessionConfigEffortStatus) {
        if (sessionConfigDraftEffort) {
          sessionConfigEffortStatus.textContent = '已选 ' + fmt.formatEffortLabel(sessionConfigDraftEffort);
        } else if (cfg.defaultEffort) {
          sessionConfigEffortStatus.textContent = '默认 ' + fmt.formatEffortLabel(cfg.defaultEffort);
        } else {
          sessionConfigEffortStatus.textContent = '跟随默认';
        }
      }
    }

    if (sessionConfigSaveBtn) {
      sessionConfigSaveBtn.disabled = Boolean(snap.activeSessionConfigSaving || !snap.bridgeReady);
      sessionConfigSaveBtn.textContent = snap.activeSessionConfigSaving ? '应用中…' : '应用';
    }
    if (sessionConfigCancelBtn) {
      sessionConfigCancelBtn.disabled = Boolean(snap.activeSessionConfigSaving);
    }

    if (sessionConfigModelBlock) {
      sessionConfigModelBlock.hidden = !Boolean(snap.capabilities.sessionConfigure || snap.capabilities.sessionEffort);
    }

    renderCodexTransferPanel({
      snap,
      kind: 'session',
      targetId: session.id,
      draftValue: sessionConfigDraftAccount,
      setDraftValue: v => { sessionConfigDraftAccount = v; },
      els: {
        section: sessionConfigAccountSection,
        followRow: sessionConfigAccountFollowRow,
        followOnBtn: sessionConfigAccountFollowOn,
        followOffBtn: sessionConfigAccountFollowOff,
        followMeta: sessionConfigAccountFollowMeta,
        select: sessionConfigAccountSelect,
        status: sessionConfigAccountStatus,
        quotaBtn: sessionConfigAccountQuotaBtn,
        refreshBtn: sessionConfigAccountRefreshBtn,
        quotaNote: sessionConfigAccountQuotaNote,
        reason: sessionConfigAccountReason,
        transferNote: sessionConfigAccountTransferNote,
        notice: sessionConfigAccountNotice,
        error: sessionConfigAccountError,
        switchBtn: sessionConfigAccountSwitchBtn
      }
    });
  }

  function renderCodexTransferPanel({ snap, kind, targetId, draftValue, setDraftValue, els }) {
    if (!els.select) return;
    const supported = Boolean(snap && snap.capabilities && snap.capabilities.codexAccountSwitch && targetId);
    if (els.section) {
      if (!supported) {
        els.section.hidden = true;
        return;
      }
      els.section.hidden = false;
    } else if (!supported) {
      return;
    }

    const key = kind + ':' + targetId;
    const entry = (snap.codexAccountBindings && snap.codexAccountBindings[key]) || { loading: false, switching: false, followSaving: false, data: null, error: null, notice: '' };
    const data = entry.data || null;
    const items = (data && Array.isArray(data.items)) ? data.items : [];
    const currentId = (data && data.accountId) || '';
    const busy = Boolean(entry.loading || entry.switching || entry.followSaving);

    if (els.refreshBtn) els.refreshBtn.disabled = busy;

    if (entry.loading && !data) {
      els.select.replaceChildren(new Option('读取账号中…', ''));
      els.select.value = '';
      els.select.disabled = true;
      if (els.followRow) els.followRow.hidden = true;
      if (els.status) els.status.textContent = '读取中…';
      if (els.quotaBtn) els.quotaBtn.hidden = true;
      if (els.quotaNote) els.quotaNote.hidden = true;
      if (els.reason) els.reason.hidden = true;
      if (els.transferNote) els.transferNote.hidden = true;
      if (els.notice) els.notice.hidden = true;
      if (els.error) els.error.hidden = true;
      if (els.switchBtn) {
        els.switchBtn.disabled = true;
        els.switchBtn.textContent = '切换账号';
      }
      return;
    }

    const canFollow = Boolean(snap.capabilities && snap.capabilities.codexAccountFollow && data && typeof data.follow === 'boolean');
    if (els.followRow) {
      if (!canFollow) {
        els.followRow.hidden = true;
      } else {
        els.followRow.hidden = false;
        const isFollowing = data.follow === true;
        const followDisabled = Boolean(busy || !data.canSwitch || !data.expected);
        if (els.followOnBtn) {
          els.followOnBtn.setAttribute('aria-pressed', isFollowing ? 'true' : 'false');
          els.followOnBtn.disabled = followDisabled;
          els.followOnBtn.textContent = (entry.followSaving && !isFollowing) ? '切换中…' : '跟随全厂';
        }
        if (els.followOffBtn) {
          els.followOffBtn.setAttribute('aria-pressed', isFollowing ? 'false' : 'true');
          els.followOffBtn.disabled = followDisabled;
          els.followOffBtn.textContent = (entry.followSaving && isFollowing) ? '固定中…' : '固定当前';
        }
        if (els.followMeta) {
          if (isFollowing) {
            if (data.factoryAccountId) {
              const fItem = items.find(x => x.id === data.factoryAccountId);
              const fLabel = (fItem && fItem.label) || data.factoryAccountId;
              els.followMeta.textContent = '随全厂 · ' + fLabel;
              els.followMeta.title = '当前跟随全厂账号：' + fLabel;
            } else {
              els.followMeta.textContent = '全厂暂未指定';
              els.followMeta.title = '已设为跟随全厂，全厂暂未指定账号';
            }
          } else {
            els.followMeta.textContent = '不随全厂切换';
            els.followMeta.title = '已固定当前账号，不随全厂切换';
          }
        }
      }
    }

    const validIds = new Set(items.map(x => x.id));
    let selectedId = draftValue;
    if (!selectedId || !validIds.has(selectedId)) {
      selectedId = validIds.has(currentId) ? currentId : (items[0] ? items[0].id : '');
      setDraftValue(selectedId);
    }

    const opts = items.map(item => new Option(
      item.id === currentId ? (item.label + '（当前）') : item.label,
      item.id
    ));
    if (opts.length === 0) opts.push(new Option('暂无可用账号', ''));
    els.select.replaceChildren(...opts);
    els.select.value = selectedId || '';
    els.select.disabled = busy || !data || !data.canSwitch || items.length === 0;

    const currentItem = items.find(x => x.id === currentId);
    if (els.status) {
      els.status.textContent = currentItem ? ('当前 ' + currentItem.label) : (currentId ? ('当前 ' + currentId) : '未绑定');
    }

    const canQuota = Boolean(
      selectedId &&
      (snap.capabilities.codexAccounts || typeof window.oxDesktop?.accounts?.profileQuota === 'function')
    );
    const qEntry = (selectedId && snap.codexProfileQuotas) ? snap.codexProfileQuotas[selectedId] : null;
    if (els.quotaBtn) {
      els.quotaBtn.hidden = !canQuota;
      els.quotaBtn.disabled = Boolean(qEntry && qEntry.loading);
      els.quotaBtn.textContent = (qEntry && qEntry.loading) ? '查询中…' : (qEntry && qEntry.data ? '刷新额度' : '查额度');
    }
    if (els.quotaNote) {
      if (qEntry && qEntry.error && !qEntry.data) {
        els.quotaNote.textContent = qEntry.error.message || '暂时无法读取额度';
        els.quotaNote.setAttribute('data-tone', 'warn');
        els.quotaNote.hidden = false;
      } else if (qEntry && qEntry.data) {
        const sum = fmt.formatCodexProfileQuotaSummary(qEntry.data);
        els.quotaNote.textContent = sum.lines.length > 0 ? sum.lines.join(' ｜ ') : sum.text;
        els.quotaNote.setAttribute('data-tone', sum.tone);
        els.quotaNote.hidden = false;
      } else {
        els.quotaNote.hidden = true;
        els.quotaNote.textContent = '';
      }
    }

    const willSwitch = Boolean(data && data.canSwitch && selectedId && selectedId !== currentId);
    if (els.reason) {
      if (data && !data.canSwitch) {
        els.reason.textContent = data.reason || '当前暂不可切换账号。';
        els.reason.hidden = false;
      } else {
        els.reason.hidden = true;
      }
    }
    if (els.transferNote) {
      els.transferNote.textContent = canFollow
        ? '切换后将自动固定为所选账号，并用新账号开启底层线程、带入最近公开对话；下一条消息生效，不会重发，不改全局默认，不保证复制完整历史。'
        : '切换后将用新账号开启底层线程，带入最近公开对话；下一条消息生效，不会重发，不改全局默认，不保证复制完整历史。';
      els.transferNote.hidden = !willSwitch;
    }
    if (els.notice) {
      if (entry.notice && !willSwitch) {
        els.notice.textContent = entry.notice;
        els.notice.hidden = false;
      } else {
        els.notice.hidden = true;
      }
    }
    if (els.error) {
      if (entry.error) {
        els.error.textContent = entry.error.message || '操作失败。';
        els.error.hidden = false;
      } else {
        els.error.hidden = true;
      }
    }
    if (els.switchBtn) {
      els.switchBtn.disabled = Boolean(!willSwitch || busy || !data || !data.expected);
      els.switchBtn.textContent = entry.switching ? '切换中…' : '切换账号';
    }
  }

  function renderSessionConfigControl(snap) {
    if (!sessionConfigWrap || !sessionConfigBtn) return;
    const session = snap && snap.activeSession;
    const canShow = Boolean(
      session &&
      session.providerId === 'codex' &&
      !snap.activeBindingBlocked &&
      (snap.capabilities.sessionConfigure || snap.capabilities.sessionEffort || snap.capabilities.codexAccountSwitch)
    );
    if (!canShow) {
      sessionConfigWrap.hidden = true;
      const acctSec = el('session-config-account-section');
      if (acctSec) acctSec.hidden = true;
      if (sessionConfigOpen) closeSessionConfigPopover();
      return;
    }

    sessionConfigWrap.hidden = false;
    if (sessionConfigBtnLabel) {
      sessionConfigBtnLabel.textContent = (snap.capabilities.sessionConfigure || snap.capabilities.sessionEffort)
        ? fmt.formatSessionConfigPillLabel(session.model, session.effort)
        : '账号设置';
    }
    sessionConfigBtn.disabled = Boolean(snap.activeSessionConfigSaving || !snap.bridgeReady);
    sessionConfigBtn.title = snap.activeSessionConfigSaving
      ? '正在更新会话设置…'
      : (snap.capabilities.codexAccountSwitch
        ? '调整此会话下次发送的模型、思考深度与登录账号'
        : '调整此会话下次发送的模型与思考深度');
    if (sessionConfigOpen) {
      renderSessionConfigPopoverFields(snap);
    }
  }

  function receiptNotice(snap, rec) {
    const meta = fmt.receiptStatusMeta(rec.status);
    const employeeId = snap.activeLibraryId;
    const excBar = node('div', 'receipt-exception-bar');
    excBar.setAttribute('data-tone', meta.tone);

    const excLeft = node('div', 'receipt-exception-copy');
    const badge = node('span', 'badge', meta.label);
    badge.setAttribute('data-tone', meta.tone);
    excLeft.append(badge);

    const noteText = rec.status === 'unknown'
      ? '暂未收到回执，请先检查状态，勿盲目重发。'
      : rec.status === 'cancelled'
        ? '本轮已停止，未自动重发。'
        : (rec.error || '未能完成处理，未自动重发。');
    excLeft.append(node('span', 'receipt-exception-note', noteText));
    excBar.append(excLeft);

    if (rec.status === 'unknown' && snap.capabilities.libraryReceipt) {
      const chkBtn = node('button', 'ghost-btn compact-btn', rec.checking ? '检查中…' : '检查状态');
      chkBtn.type = 'button';
      chkBtn.disabled = Boolean(rec.checking);
      chkBtn.addEventListener('click', () => {
        void controller.checkLibraryReceipt(employeeId, rec.operationId);
      });
      excBar.append(chkBtn);
    } else if ((rec.status === 'failed' || rec.status === 'cancelled') && rec.text) {
      const refillBtn = node('button', 'ghost-btn compact-btn', '填回输入框');
      refillBtn.type = 'button';
      refillBtn.addEventListener('click', () => {
        controller.setLibraryDraft(employeeId, rec.text);
        libraryTalkInput.value = rec.text;
        autoSizeTextarea(libraryTalkInput);
        libraryTalkInput.focus();
      });
      excBar.append(refillBtn);
    }
    if (rec.status === 'failed' || rec.status === 'cancelled') {
      const key = employeeNoticeKey(snap, rec.jobId || rec.operationId);
      excBar.append(dismissButton(key, () => {
        if (lastSnapshot?.view !== 'library' || lastSnapshot.activeLibraryId !== employeeId) return;
        lastRenderedLibraryRef = null;
        renderLibraryView(lastSnapshot);
      }));
    }
    return excBar;
  }

  function renderLibraryMessageNode(msg, providerName, decorators = [], decoSig = '') {
    const li = node('li', 'turn-item');
    li.dataset.msgId = msg.id;
    libraryRowData.set(li, { msg, providerName, decoSig });

    if (msg.role === 'user') {
      const userWrap = node('div', 'turn-user-wrap');
      const userMeta = node('div', 'turn-meta-line');
      const timeEl = node('time', '', fmt.formatClockTime(msg.time));
      timeEl.title = fmt.formatFullTime(msg.time);
      userMeta.append(node('span', '', msg.authorLabel || '我'), timeEl);
      if (msg.text) {
        userMeta.append(createCopyIconButton(() => libraryRowData.get(li).msg.text || '', '复制原文', '复制原文'));
      }
      const bubble = node('div', 'turn-user-bubble');
      const userAtts = createMessageAttachmentsNode(msg.attachments);
      if (userAtts) bubble.append(userAtts);
      if (msg.text || !userAtts) {
        const userMd = node('div', 'message-markdown md-body md-user-body');
        renderMarkdownInto(userMd, msg.text || '');
        bubble.append(userMd);
      }
      userWrap.append(userMeta, bubble);
      if (msg.receiptNotice) userWrap.append(receiptNotice(lastSnapshot, msg.receiptNotice));
      li.append(userWrap);
    } else {
      const card = node('div', 'turn-assistant-card');
      card.setAttribute('data-state', msg.kind==='progress'?'progress':'completed');
      const head = node('div', 'turn-card-head');
      const titleBox = node('div', 'turn-card-title');
      titleBox.append(node('span', '', providerName));
      const metaRight = node('div', 'turn-meta-line');
      if (msg.time) {
        const t = node('time', '', fmt.formatClockTime(msg.time));
        t.title = fmt.formatFullTime(msg.time);
        metaRight.append(t);
      }
      if (msg.text) {
        metaRight.append(createCopyIconButton(() => libraryRowData.get(li).msg.text || ''));
      }
      head.append(titleBox, metaRight);
      card.append(head);
      appendPluginMessageDecos(card, decorators, 'prefix');
      const segments = fmt.buildInterleavedMessageSegments(msg.text || '', msg.attachments, window.location.origin);
      if (segments.length === 0) {
        const mdBody = node('div', 'message-markdown md-body');
        renderMarkdownInto(mdBody, '');
        card.append(mdBody);
      } else {
        for (const seg of segments) {
          if (seg.kind === 'text') {
            const mdBody = node('div', 'message-markdown md-body');
            renderMarkdownInto(mdBody, seg.text);
            card.append(mdBody);
          } else if (seg.kind === 'attachments') {
            const attNode = createMessageAttachmentsNode(seg.attachments);
            if (attNode) card.append(attNode);
          }
        }
      }
      appendPluginMessageDecos(card, decorators, 'suffix');
      li.append(card);
    }
    return li;
  }

  // Reconcile by public message ID. Typing in one bubble must not tear down
  // earlier bubbles (including a user's selection, scroll anchor or focus).
  function patchLibraryRows(list, messages, providerName, decorators = [], decoSig = '') {
    const existing = new Map(Array.from(list.children, li => [li.dataset.msgId, li]));
    const keep = new Set(messages.map(m => m.id));
    for (const [id, li] of existing) if (!keep.has(id)) li.remove();
    let at = list.firstElementChild;
    for (const m of messages) {
      let li = existing.get(m.id);
      const prior = li && libraryRowData.get(li);
      const attChanged = !prior || fmt.chatAttachmentsSignature(prior.msg.attachments) !== fmt.chatAttachmentsSignature(m.attachments);
      if (!prior || attChanged || prior.msg.receiptNotice?.status !== m.receiptNotice?.status ||
          prior.msg.receiptNotice?.error !== m.receiptNotice?.error || prior.msg.receiptNotice?.text !== m.receiptNotice?.text ||
          prior.providerName !== providerName || prior.decoSig !== decoSig || prior.msg.role !== m.role || prior.msg.kind !== m.kind ||
          prior.msg.time !== m.time || prior.msg.authorLabel !== m.authorLabel) {
        const fresh = renderLibraryMessageNode(m, providerName, decorators, decoSig);
        if (li) { if (li === at) at = fresh; li.replaceWith(fresh); }
        li = fresh;
      } else if (prior.msg !== m) {
        if (prior.msg.text !== m.text) {
          const hasInlineAtts = Array.isArray(m.attachments) && m.attachments.some(a => a && Number.isSafeInteger(a.afterLine));
          if (hasInlineAtts) {
            const fresh = renderLibraryMessageNode(m, providerName, decorators, decoSig);
            if (li === at) at = fresh;
            li.replaceWith(fresh);
            li = fresh;
          } else {
            const body = li.querySelector('.message-markdown');
            if (body) renderMarkdownInto(body, m.text || '');
            libraryRowData.set(li, { msg: m, providerName, decoSig });
          }
        } else {
          libraryRowData.set(li, { msg: m, providerName, decoSig });
        }
      }
      if (li !== at) list.insertBefore(li, at);
      at = li.nextElementSibling;
    }
  }

  function renderLibraryReceipts(snap, items) {
    const wrap = el('library-receipts-wrap');
    const list = el('library-receipts-list');
    if (items.length === 0) {
      wrap.hidden = true;
      list.replaceChildren();
      return;
    }
    const normalInFlightCount = items.filter(r => r.status === 'pending' || r.status === 'accepted' || r.status === 'processing').length;
    const hasActiveWork = Boolean(snap.activeLibraryWatching || items.some(r => r.status === 'processing'));

    wrap.hidden = false;
    const frag = document.createDocumentFragment();
    for (const rec of items) {
      const isExc = fmt.isReceiptException(rec.status);
      const li = node('li', 'receipt-card');
      li.dataset.operationId = rec.operationId;
      li.dataset.kind = isExc ? 'exception' : 'normal';
      li.dataset.status = rec.status || 'unknown';

      const userWrap = node('div', 'turn-user-wrap receipt-user-wrap');
      const metaLine = node('div', 'turn-meta-line');
      const isQueuedBehind =
        !isExc &&
        rec.mode !== 'steer' &&
        (rec.status === 'pending' || rec.status === 'accepted') &&
        (hasActiveWork || normalInFlightCount > 1);
      const authorText = rec.mode === 'steer'
        ? '我 · 插话'
        : (isQueuedBehind ? '我 · 排队' : '我');
      metaLine.append(node('span', '', authorText));
      const timeEl = node('time', 'receipt-id', fmt.formatClockTime(rec.createdAt));
      timeEl.title = fmt.formatFullTime(rec.createdAt);
      metaLine.append(timeEl);
      if (rec.status === 'sending') {
        metaLine.append(node('span', 'bubble-sending-pill', '发送中…'));
      } else if (!isExc && ['pending', 'accepted', 'processing'].includes(rec.status) && snap.activeLibraryEmployee && typeof window.oxDesktop?.library?.queueControl === 'function') {
        const empId = snap.activeLibraryEmployee.id;
        if (isQueuedBehind && rec.mode !== 'steer') {
          const promoteBtn = node('button', 'btn-inline-action receipt-queue-btn', '插话优先');
          promoteBtn.type = 'button';
          promoteBtn.title = '将该排队消息提升为插话优先';
          promoteBtn.addEventListener('click', async () => {
            promoteBtn.disabled = true;
            try {
              const res = await window.oxDesktop.library.queueControl({
                id: empId,
                action: 'promote',
                operationId: rec.operationId,
                ...(rec.jobId ? { jobId: rec.jobId } : {})
              });
              if (res && res.ok && res.value && res.value.ok) {
                controller.setNotice('已提升为插话优先。', 'ok');
              } else {
                controller.setNotice((res && res.value && res.value.error) || (res && res.error && res.error.message) || '当前无法提升插话。', 'warn');
              }
            } finally {
              promoteBtn.disabled = false;
            }
          });
          metaLine.append(promoteBtn);
        }
        const cancelBtn = node('button', 'btn-inline-action receipt-queue-btn', rec.status === 'processing' ? '中止' : '取消排队');
        cancelBtn.type = 'button';
        cancelBtn.title = rec.status === 'processing' ? '中止当前执行中的任务' : '取消这条排队中的消息';
        cancelBtn.addEventListener('click', async () => {
          cancelBtn.disabled = true;
          try {
            const res = await window.oxDesktop.library.queueControl({
              id: empId,
              action: 'cancel',
              operationId: rec.operationId,
              ...(rec.jobId ? { jobId: rec.jobId } : {})
            });
            if (res && res.ok && res.value && res.value.ok) {
              controller.setNotice(rec.status === 'processing' ? '已中止当前任务。' : '已取消排队消息。', 'info');
            } else {
              controller.setNotice((res && res.value && res.value.error) || (res && res.error && res.error.message) || '当前无法取消该任务。', 'warn');
            }
          } finally {
            cancelBtn.disabled = false;
          }
        });
        metaLine.append(cancelBtn);
      }
      userWrap.append(metaLine);

      const recAtts = createMessageAttachmentsNode(rec.attachments);
      if (rec.text || recAtts) {
        const bubble = node('div', 'turn-user-bubble receipt-user-bubble');
        if (rec.status === 'sending') bubble.dataset.sending = 'true';
        if (recAtts) bubble.append(recAtts);
        if (rec.text) {
          const promptBox = node('div', 'receipt-prompt message-markdown md-body md-user-body');
          renderMarkdownInto(promptBox, rec.text);
          bubble.append(promptBox);
        }
        userWrap.append(bubble);
      }

      // Normal in-flight / completed messages carry ZERO redundant status pills in the message list.
      // Only per-message exceptions needing user awareness or action show explicit state & recovery controls.
      if (isExc) {
        userWrap.append(receiptNotice(snap, rec));
      }

      li.append(userWrap);
      frag.append(li);
    }
    list.replaceChildren(frag);
  }

  const modelSwitchState = { open: false, employeeId: null, pollTimer: null, seq: 0, activeSwitchId: null };
  const assignedUiState = {
    employeeId: '',
    expanded: false,
    lastStripSig: '',
    lastDrawerSig: ''
  };

  function assignedStripSignature(items, activeId, expanded) {
    if (!Array.isArray(items) || items.length === 0) return '';
    return [
      activeId || '',
      expanded ? '1' : '0',
      ...items.map(x => `${x.id}|${x.status}|${x.active ? 1 : 0}|${x.title || ''}|${x.updatedAt || 0}|${x.taskSummary || ''}`)
    ].join('\n');
  }

  function assignedDrawerSignature(activeId, detail, summaryItem) {
    if (!activeId) return '';
    const t = detail && detail.task;
    const blocksSig = t && Array.isArray(t.progressBlocks)
      ? t.progressBlocks.map(b => `${b.id}:${b.text}`).join('\u0001')
      : '';
    return [
      activeId,
      detail && detail.loading ? '1' : '0',
      detail && detail.error ? `${detail.error.code || ''}:${detail.error.message || ''}` : '',
      summaryItem ? `${summaryItem.status}|${summaryItem.title}|${summaryItem.updatedAt || 0}` : '',
      t ? `${t.status}|${t.active ? 1 : 0}|${t.title}|${t.project || ''}|${t.updatedAt || 0}|${t.taskBody || ''}|${t.finalOutput || ''}|${t.error || ''}|${blocksSig}` : ''
    ].join('\u0002');
  }

  function renderLibraryAssignedTasks(snap) {
    const bar = el('library-assigned-bar');
    const strip = el('library-assigned-strip');
    const drawer = el('library-assigned-drawer');
    if (!bar || !strip || !drawer) return;

    const empId = snap.activeLibraryId || '';
    if (assignedUiState.employeeId !== empId) {
      assignedUiState.employeeId = empId;
      assignedUiState.expanded = false;
      assignedUiState.lastStripSig = '';
      assignedUiState.lastDrawerSig = '';
    }

    const assigned = snap.activeLibraryAssignedTasks || { items: [], hasActive: false, loaded: false };
    const items = Array.isArray(assigned.items) ? assigned.items : [];
    const activeId = snap.activeAssignedTaskId || '';
    const supported = Boolean(snap.capabilities.libraryAssignedTasks);

    if (!supported || (items.length === 0 && !activeId)) {
      bar.hidden = true;
      drawer.hidden = true;
      if (assignedUiState.lastStripSig) {
        strip.replaceChildren();
        assignedUiState.lastStripSig = '';
      }
      if (assignedUiState.lastDrawerSig) {
        el('library-assigned-drawer-body').replaceChildren();
        assignedUiState.lastDrawerSig = '';
      }
      return;
    }

    bar.hidden = false;

    const stripSig = assignedStripSignature(items, activeId, assignedUiState.expanded);
    if (stripSig !== assignedUiState.lastStripSig) {
      assignedUiState.lastStripSig = stripSig;
      const frag = document.createDocumentFragment();
      const collapsedLimit = 4;
      const visibleItems = (!assignedUiState.expanded && items.length > collapsedLimit)
        ? items.slice(0, collapsedLimit)
        : items;

      // Ensure currently open item stays visible even if it is beyond index 3
      if (!assignedUiState.expanded && activeId && !visibleItems.some(x => x.id === activeId)) {
        const hit = items.find(x => x.id === activeId);
        if (hit) visibleItems.push(hit);
      }

      for (const item of visibleItems) {
        const stMeta = fmt.assignedTaskStatusMeta(item.status);
        const btn = node('button', 'library-assigned-pill');
        btn.type = 'button';
        btn.dataset.jobId = item.id;
        btn.dataset.status = item.status || 'done';
        btn.setAttribute('aria-pressed', activeId === item.id ? 'true' : 'false');
        const labelText = `${item.title || '工厂派活'} · ${stMeta.label}`;
        const tipParts = [labelText];
        if (item.project) tipParts.push(item.project);
        if (item.taskSummary) tipParts.push(item.taskSummary);
        if (item.updatedAt) {
          const rel = fmt.formatRelativeTime(item.updatedAt);
          if (rel) tipParts.push(rel);
        }
        btn.title = tipParts.join(' · ');

        const dot = node('span', 'library-assigned-pill-dot');
        dot.setAttribute('aria-hidden', 'true');
        const label = node('span', 'library-assigned-pill-label', labelText);
        btn.append(dot, label);
        btn.addEventListener('click', () => {
          void controller.openLibraryAssignedTask(item.id, { toggle: true });
        });
        frag.append(btn);
      }

      if (items.length > collapsedLimit) {
        const remain = items.length - collapsedLimit;
        const moreBtn = node(
          'button',
          'library-assigned-more-btn',
          assignedUiState.expanded ? '收起' : `更多 (${remain})`
        );
        moreBtn.type = 'button';
        moreBtn.addEventListener('click', () => {
          assignedUiState.expanded = !assignedUiState.expanded;
          assignedUiState.lastStripSig = '';
          if (lastSnapshot) renderLibraryAssignedTasks(lastSnapshot);
        });
        frag.append(moreBtn);
      }

      strip.replaceChildren(frag);
    }

    if (!activeId) {
      drawer.hidden = true;
      if (assignedUiState.lastDrawerSig) {
        el('library-assigned-drawer-body').replaceChildren();
        assignedUiState.lastDrawerSig = '';
      }
      return;
    }

    drawer.hidden = false;
    const detail = snap.activeAssignedTaskDetail || { loading: false, task: null, error: null };
    const summaryItem = items.find(x => x && x.id === activeId) || null;
    const task = detail.task || null;
    const drawerSig = assignedDrawerSignature(activeId, detail, summaryItem);

    const headStatus = (task && task.status) || (summaryItem && summaryItem.status) || 'running';
    const headMeta = fmt.assignedTaskStatusMeta(headStatus);
    const titleEl = el('library-assigned-drawer-title');
    titleEl.textContent = (task && task.title) || (summaryItem && summaryItem.title) || '工厂派活';

    const statusBadge = el('library-assigned-drawer-status');
    statusBadge.textContent = headMeta.label;
    statusBadge.setAttribute('data-tone', headMeta.tone);

    const projectEl = el('library-assigned-drawer-project');
    const projectName = (task && task.project) || (summaryItem && summaryItem.project) || '';
    projectEl.textContent = projectName ? `项目：${projectName}` : '';
    projectEl.hidden = !projectName;

    const timeEl = el('library-assigned-drawer-time');
    const ts = (task && task.updatedAt) || (summaryItem && summaryItem.updatedAt) || 0;
    const relTime = ts ? fmt.formatRelativeTime(ts) : '';
    timeEl.textContent = relTime;
    timeEl.title = ts ? fmt.formatFullTime(ts) : '';
    timeEl.hidden = !relTime;

    const refreshBtn = el('library-assigned-drawer-refresh');
    if (refreshBtn) {
      refreshBtn.disabled = Boolean(detail.loading);
      refreshBtn.dataset.loading = detail.loading ? 'true' : 'false';
    }

    if (drawerSig === assignedUiState.lastDrawerSig) return;
    assignedUiState.lastDrawerSig = drawerSig;

    const body = el('library-assigned-drawer-body');
    const wasNearBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 64;
    const frag = document.createDocumentFragment();

    if (detail.error) {
      const errBox = node('div', 'library-assigned-error-box');
      errBox.setAttribute('role', 'alert');
      errBox.append(node('span', '', detail.error.message || fmt.errorLabel(detail.error.code)));
      const retryBtn = node('button', 'ghost-btn compact-btn', '重试');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', () => {
        void controller.loadLibraryAssignedTaskDetail(empId, activeId, { silent: false });
      });
      errBox.append(retryBtn);
      frag.append(errBox);
    }

    if (detail.loading && !task) {
      const loadingRow = node('div', 'library-assigned-state-note');
      const spin = node('span', 'spinner');
      spin.setAttribute('aria-hidden', 'true');
      loadingRow.append(spin, node('span', '', '正在读取派活进度…'));
      frag.append(loadingRow);
      body.replaceChildren(frag);
      return;
    }

    if (!task) {
      if (!detail.error) {
        frag.append(node('div', 'library-assigned-state-note', '暂无可展示的公开记录。'));
      }
      body.replaceChildren(frag);
      return;
    }

    if (task.taskBody) {
      const briefWrap = node('div', 'library-assigned-section');
      if (task.taskBody.length > 160) {
        const det = node('details', 'library-assigned-brief');
        det.append(node('summary', '', `派活要求：${task.taskSummary || task.taskBody.slice(0, 72)}`));
        det.append(node('p', 'library-assigned-brief-text', task.taskBody));
        briefWrap.append(det);
      } else {
        const box = node('div', 'library-assigned-brief');
        box.append(node('p', 'library-assigned-brief-text library-assigned-brief-text--plain', `派活要求：${task.taskBody}`));
        briefWrap.append(box);
      }
      frag.append(briefWrap);
    }

    const blocks = Array.isArray(task.progressBlocks) ? task.progressBlocks : [];
    if (blocks.length > 0) {
      const sec = node('div', 'library-assigned-section');
      const head = node('div', 'library-assigned-section-head');
      head.append(node('span', 'library-assigned-section-title', task.active ? '实时公开输出' : '公开输出'));
      sec.append(head);
      const list = node('div', 'library-assigned-stream-list');
      for (const blk of blocks) {
        const itemEl = node('div', 'library-assigned-stream-block');
        if (blk.time) {
          const tLabel = fmt.formatClockTime(blk.time);
          if (tLabel) itemEl.append(node('div', 'library-assigned-stream-time', tLabel));
        }
        const md = node('div', 'md-body');
        renderMarkdownInto(md, blk.text || '');
        itemEl.append(md);
        list.append(itemEl);
      }
      sec.append(list);
      frag.append(sec);
    }

    if (task.active && blocks.length === 0) {
      const note = node('div', 'library-assigned-state-note');
      if (task.status === 'running') {
        const spin = node('span', 'spinner');
        spin.setAttribute('aria-hidden', 'true');
        note.append(spin, node('span', '', '进行中，等待公开输出…'));
      } else {
        note.append(node('span', '', '已进入派活队列，等待员工开始执行…'));
      }
      frag.append(note);
    }

    if (task.finalOutput) {
      const sec = node('div', 'library-assigned-section');
      const head = node('div', 'library-assigned-section-head');
      head.append(node('span', 'library-assigned-section-title', '最终结果'));
      const copyBtn = node('button', 'ghost-btn compact-btn', '复制结果');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => {
        void copyText(task.finalOutput, copyBtn);
      });
      head.append(copyBtn);
      sec.append(head);

      const card = node('div', 'library-assigned-result-card');
      const md = node('div', 'md-body');
      renderMarkdownInto(md, task.finalOutput);
      card.append(md);
      sec.append(card);
      frag.append(sec);
    } else if (!task.active && task.error) {
      const errNote = node('div', 'library-assigned-error-box');
      errNote.append(node('span', '', task.error));
      frag.append(errNote);
    } else if (!task.active && blocks.length === 0) {
      frag.append(node('div', 'library-assigned-state-note', '该派活已结束，无公开文本输出。'));
    }

    body.replaceChildren(frag);
    if (wasNearBottom && task.active && blocks.length > 0) {
      body.scrollTop = body.scrollHeight;
    }
  }

  function renderLibraryView(snap) {
    const s = snap.activeLibrarySession;
    const employeeName = (s && s.title) ? s.title : '员工';
    const st = snap.activeLibraryStatus || { checked: false, loading: false, online: false, canSend: false, reason: '', error: null, transientError: false };
    const statusPending = Boolean(!st.checked || (st.loading && !st.online));

    const titleEl = el('library-title');
    titleEl.textContent = s ? s.title : '读取员工记录…';
    titleEl.title = s ? s.title : '';

    const headerAvatarSlot = el('library-header-avatar');
    if (headerAvatarSlot) {
      headerAvatarSlot.replaceChildren(createEmployeeAvatar(s ? (s.avatarUrl || s.avatar) : '', 'avatar-frame-lg'));
    }

    const statusPill = el('library-status-pill');
    const banner = el('library-context-banner');
    const bannerText = el('library-context-text');

    const shownReplies = new Set((snap.libraryMessages || []).filter(m => m.role === 'assistant').map(m => m.id));
    const activeWorkReceipts = (snap.activeLibraryReceipts || []).filter(r => !(r && r.jobId && shownReplies.has(r.jobId + ':a')));
    const workState = fmt.summarizeEmployeeWorkState({
      canTalk: Boolean(snap.capabilities.libraryTalk),
      status: st,
      receipts: activeWorkReceipts,
      hasLiveWatch: Boolean(snap.activeLibraryWatching),
      talking: Boolean(snap.activeLibraryTalking)
    });
    statusPill.textContent = workState.label;
    statusPill.setAttribute('data-tone', workState.tone);
    statusPill.setAttribute('data-variant', workState.variant);
    statusPill.setAttribute('data-busy', workState.busy ? 'true' : 'false');

    if (!snap.capabilities.libraryTalk) {
      banner.setAttribute('data-tone', 'info');
      bannerText.textContent = '当前仅开放只读浏览，不改动原记录；需要继续对话可点击右上角「独立提问」。';
    } else if (statusPending || (st.online && st.canSend)) {
      banner.setAttribute('data-tone', 'info');
      bannerText.textContent = '';
    } else if (st.online && !st.canSend) {
      banner.setAttribute('data-tone', 'warn');
      bannerText.textContent = st.reason || '员工当前暂不可接收新消息，历史记录仍可浏览。';
    } else {
      banner.setAttribute('data-tone', 'warn');
      bannerText.textContent = st.reason || '当前离线，草稿已保留，上线后会自动恢复发送。';
    }

    banner.hidden = Boolean(statusPending || (st.checked && st.online && st.canSend));
    renderLibraryAssignedTasks(snap);

    const modelPill = el('library-model-pill');
    const modelMeta = fmt.formatEmployeeModelMeta(s && s.model, s && s.modelSource);
    const canSwitchModel = Boolean(
      snap.capabilities.libraryModelSwitch &&
      snap.activeLibraryId &&
      ['codex', 'agy'].includes(s && s.providerId)
    );
    if (modelSwitchState.open && modelSwitchState.employeeId !== snap.activeLibraryId) {
      closeModelSwitchPopover();
    }
    renderLibraryAccountSwitchControl(snap);
    if (modelPill) {
      if (modelMeta.text || canSwitchModel) {
        modelPill.hidden = false;
        modelPill.disabled = !canSwitchModel;
        modelPill.classList.toggle('employee-model-pill--interactive', canSwitchModel);
        if (modelMeta.model) modelPill.dataset.model = modelMeta.model;
        else modelPill.removeAttribute('data-model');
        if (modelMeta.source) modelPill.dataset.modelSource = modelMeta.source;
        else modelPill.removeAttribute('data-model-source');
        modelPill.title = canSwitchModel
          ? (modelMeta.text ? `${modelMeta.text} · 点击切换模型` : '点击切换员工模型')
          : modelMeta.text;
        const frag = document.createDocumentFragment();
        frag.append(node('span', 'employee-model-name', modelMeta.model || '选择模型'));
        if (modelMeta.sourceLabel) {
          frag.append(node('span', 'employee-model-sep', '·'));
          frag.append(node('span', 'employee-model-source', modelMeta.sourceLabel));
        }
        if (canSwitchModel) {
          const chev = node('span', 'employee-model-chevron', '▾');
          chev.setAttribute('aria-hidden', 'true');
          frag.append(chev);
        }
        modelPill.replaceChildren(frag);
      } else {
        modelPill.hidden = true;
        modelPill.disabled = true;
        modelPill.classList.remove('employee-model-pill--interactive');
        modelPill.replaceChildren();
        modelPill.removeAttribute('data-model');
        modelPill.removeAttribute('data-model-source');
        modelPill.title = '';
      }
    }

    const relUpdated = s ? fmt.formatRelativeTime(s.updatedAt) : '';
    const metaEl = el('library-meta');
    metaEl.textContent = relUpdated;
    metaEl.hidden = !relUpdated;
    const metaTooltip = [s && s.sourceLabel, s && fmt.formatFullTime(s.updatedAt)].filter(Boolean).join(' · ');
    metaEl.title = metaTooltip;

    const refreshBtn = el('library-refresh-btn');
    const refreshing = Boolean(snap.libraryDetailLoading || st.loading);
    refreshBtn.disabled = refreshing;
    refreshBtn.dataset.loading = refreshing ? 'true' : 'false';
    refreshBtn.setAttribute('aria-label', refreshing ? '正在刷新状态与记录' : '刷新状态与记录');
    refreshBtn.title = refreshing ? '刷新中…' : '刷新状态与记录';

    const canBranch = Boolean(snap.capabilities.libraryBranch && snap.activeLibraryId);
    const branching = snap.branchingLibraryId === snap.activeLibraryId && Boolean(snap.branchingLibraryId);
    const branchTopBtn = el('library-branch-btn');
    branchTopBtn.hidden = !snap.capabilities.libraryBranch;
    branchTopBtn.disabled = !canBranch || branching;
    branchTopBtn.textContent = branching ? '创建中…' : '独立提问';

    const branchFooterBtn = el('library-branch-footer-btn');
    branchFooterBtn.hidden = !snap.capabilities.libraryBranch;
    branchFooterBtn.disabled = !canBranch || branching;
    branchFooterBtn.textContent = branching ? '创建中…' : '独立提问';

    const olderWrap = el('library-older-wrap');
    const olderBtn = el('library-older-btn');
    olderWrap.hidden = !snap.libraryNextBefore;
    olderBtn.disabled = snap.libraryDetailLoadingOlder;
    olderBtn.textContent = snap.libraryDetailLoadingOlder ? '加载中…' : '加载更早记录';

    const errBox = el('library-detail-error');
    if (snap.libraryDetailError) {
      el('library-detail-error-text').textContent = snap.libraryDetailError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('library-detail-loading').hidden = !snap.libraryDetailLoading;
    el('library-detail-empty').hidden =
      snap.libraryDetailLoading || Boolean(snap.libraryDetailError) || snap.libraryMessages.length > 0;

    const libDecoSig = JSON.stringify(snap.pluginMessageDecorators || []);
    const receipts = snap.activeLibraryReceipts || [];
    const plan = fmt.planLibraryReceipts(snap.libraryMessages, receipts, id => dismissedNotices.has(employeeNoticeKey(snap, id)));
    const receiptSig = JSON.stringify(receipts.filter(r => r.status === 'failed' || r.status === 'cancelled')
      .map(r => [r.jobId, r.operationId, r.status, r.error]));
    const changed = lastRenderedLibraryRef !== snap.libraryMessages || lastRenderedLibraryId !== snap.activeLibraryId ||
      lastRenderedLibraryDecoSig !== libDecoSig || lastRenderedReceiptSig !== receiptSig;
    if (changed) {
      const prevHeight = pendingLibraryAnchor ? pendingLibraryAnchor.scrollHeight : 0;
      const prevTop = pendingLibraryAnchor ? pendingLibraryAnchor.scrollTop : 0;

      const list = el('library-messages-list');
      const follow = Boolean(snap.meta?.patchLatest);
      const nearBottom = follow && libraryViewportEl.scrollHeight - libraryViewportEl.scrollTop - libraryViewportEl.clientHeight < 80;
      const viewportTop = follow ? libraryViewportEl.getBoundingClientRect().top : 0;
      const anchor = follow && !nearBottom ? [...list.children].find(e => e.getBoundingClientRect().bottom > viewportTop) : null;
      const anchorTop = anchor?.getBoundingClientRect().top;
      if (lastRenderedLibraryId !== snap.activeLibraryId) list.replaceChildren();
      patchLibraryRows(list, plan.messages, employeeName, snap.pluginMessageDecorators, libDecoSig);
      lastRenderedReceiptSig = receiptSig;
      lastRenderedLibraryRef = snap.libraryMessages;
      lastRenderedLibraryId = snap.activeLibraryId;
      lastRenderedLibraryDecoSig = libDecoSig;

      if (snap.meta && snap.meta.type === 'library-older' && pendingLibraryAnchor) {
        const delta = libraryViewportEl.scrollHeight - prevHeight;
        libraryViewportEl.scrollTop = prevTop + Math.max(delta, 0);
        pendingLibraryAnchor = null;
      } else if (snap.meta && snap.meta.type === 'library-loaded' && snap.meta.initial) {
        libraryViewportEl.scrollTop = libraryViewportEl.scrollHeight;
      } else if (follow) {
        if (nearBottom) libraryViewportEl.scrollTop = libraryViewportEl.scrollHeight;
        else if (anchor) {
          const found = [...list.children].find(e => e.dataset.msgId === anchor.dataset.msgId);
          if (found) libraryViewportEl.scrollTop += found.getBoundingClientRect().top - anchorTop;
        }
      }
    }

    renderLibraryReceipts(snap, plan.floating);
    if (snap.meta && (snap.meta.type === 'library-talking' || snap.meta.type === 'library-talked')) {
      libraryViewportEl.scrollTop = libraryViewportEl.scrollHeight;
    }

    const talkDock = el('library-composer-dock');
    const roFooter = el('library-readonly-footer');
    if (snap.capabilities.libraryTalk) {
      talkDock.hidden = false;
      roFooter.hidden = true;

      const switchedWorker = lastRenderedLibraryDraftId !== snap.activeLibraryId;
      const forceSync = switchedWorker || (snap.meta && (snap.meta.type === 'library-talking' || snap.meta.type === 'library-talked' || snap.meta.type === 'library-talk-error'));
      if (forceSync && !libraryComposing && libraryTalkInput.value !== snap.activeLibraryDraft) {
        libraryTalkInput.value = snap.activeLibraryDraft;
        autoSizeTextarea(libraryTalkInput);
      }
      lastRenderedLibraryDraftId = snap.activeLibraryId;

      const isSteer = snap.activeLibraryMode === 'steer';
      libraryModeQueueBtn.setAttribute('aria-checked', isSteer ? 'false' : 'true');
      libraryModeQueueBtn.tabIndex = isSteer ? -1 : 0;
      libraryModeSteerBtn.setAttribute('aria-checked', isSteer ? 'true' : 'false');
      libraryModeSteerBtn.tabIndex = isSteer ? 0 : -1;

      // Never disable the draft input or block next message while previous bubble is sending in background.
      libraryTalkInput.disabled = false;
      libraryModeQueueBtn.disabled = false;
      libraryModeSteerBtn.disabled = false;
      libraryTalkInput.placeholder = s && s.title ? '给 ' + s.title + ' 发消息…' : '发消息…';

      renderComposerAttachments(libraryAttachmentsEl, snap.activeLibraryAttachments, {
        disabled: false,
        onRemove: attId => { void controller.removeLibraryImage(snap.activeLibraryId, attId); }
      });

      const hintEl = el('library-talk-hint');
      let talkBlockReason = '';
      if (snap.activeLibraryStagingImages) {
        talkBlockReason = '正在添加图片…';
      } else if (statusPending) {
        talkBlockReason = '正在检查员工在线状态…';
      } else if (!st.online) {
        talkBlockReason = st.reason || '当前离线，草稿已保留，上线后自动恢复';
      } else if (!st.canSend) {
        talkBlockReason = st.reason || '员工当前暂不可接收新消息';
      }
      hintEl.textContent = talkBlockReason || 'Ctrl+Enter 发送';

      const sendBtn = el('library-talk-send');
      sendBtn.disabled = !snap.canTalkActiveLibrary;
      sendBtn.textContent = '发送';
      sendBtn.title = snap.canTalkActiveLibrary
        ? '发送 (Ctrl+Enter)'
        : (talkBlockReason || '请输入消息内容');
    } else {
      talkDock.hidden = true;
      roFooter.hidden = false;
    }
  }

  function renderCreateModelOptions(snap) {
    if (!createDialog.open) return;
    const pid = createProviderSelect.value;
    const entry = pid && snap.modelsByProvider ? snap.modelsByProvider[pid] : null;
    const statusEl = el('create-model-status');
    const prevVal = createModelSelect.value;

    const options = [new Option(fmt.CLIENT_DEFAULT_MODEL_LABEL, '')];

    if (!snap.capabilities.providerModels) {
      statusEl.textContent = fmt.CLIENT_DEFAULT_MODEL_LABEL;
    } else if (!entry || entry.status === 'loading') {
      statusEl.textContent = '加载中…';
    } else if (entry.status === 'error') {
      statusEl.textContent = (entry.error && entry.error.message) || ('未获取列表，可用' + fmt.CLIENT_DEFAULT_MODEL_LABEL);
    } else {
      for (const item of entry.items) {
        if (item && item.id) {
          options.push(new Option(item.label || item.id, item.id));
        }
      }
      if (entry.allowCustom) {
        options.push(new Option('自定义模型…', CUSTOM_MODEL_SENTINEL));
      }
      statusEl.textContent = entry.items.length > 0
        ? entry.items.length + ' 个推荐模型'
        : (entry.allowCustom ? (fmt.CLIENT_DEFAULT_MODEL_LABEL + '（支持自定义）') : fmt.CLIENT_DEFAULT_MODEL_LABEL);
    }

    let targetVal = prevVal;
    if (pendingCreatePrefillModel) {
      const wanted = pendingCreatePrefillModel;
      if (entry && entry.status === 'ready') {
        if (options.some(o => o.value === wanted)) {
          targetVal = wanted;
        } else if (entry.allowCustom) {
          targetVal = CUSTOM_MODEL_SENTINEL;
          createCustomModelInput.value = wanted;
        } else {
          options.push(new Option(wanted, wanted));
          targetVal = wanted;
        }
        pendingCreatePrefillModel = null;
      } else {
        if (!options.some(o => o.value === wanted)) {
          options.push(new Option(wanted, wanted));
        }
        targetVal = wanted;
      }
    }

    createModelSelect.replaceChildren(...options);
    const stillValid = options.some(o => o.value === targetVal);
    createModelSelect.value = stillValid ? targetVal : '';
    createCustomModelWrap.hidden = createModelSelect.value !== CUSTOM_MODEL_SENTINEL;
    renderCreateCodexAccountOptions(snap);
    renderCreateEffortOptions(snap);
  }

  function renderCreateCodexAccountOptions(snap) {
    if (!createCodexAccountGroup || !createCodexAccountSelect) return;
    if (!createDialog.open) return;
    const pid = createProviderSelect.value;
    const supported = Boolean(snap && snap.capabilities && snap.capabilities.codexAccounts);
    if (pid !== 'codex' || !supported) {
      createCodexAccountGroup.hidden = true;
      createCodexAccountSelect.value = '';
      if (createCodexAccountQuotaNote) {
        createCodexAccountQuotaNote.hidden = true;
        createCodexAccountQuotaNote.textContent = '';
      }
      if (createCodexAccountQuotaBtn) createCodexAccountQuotaBtn.hidden = true;
      return;
    }

    const profiles = (snap && snap.codexProfiles) || { items: [], defaultId: '' };
    const items = Array.isArray(profiles.items) ? profiles.items : [];
    const defaultId = profiles.defaultId || '';

    if (snap.codexProfilesLoading && !snap.codexProfilesLoaded) {
      createCodexAccountGroup.hidden = false;
      createCodexAccountSelect.replaceChildren(new Option('加载账号中…', ''));
      createCodexAccountSelect.value = '';
      createCodexAccountSelect.disabled = true;
      if (createCodexAccountStatus) createCodexAccountStatus.textContent = '加载中…';
      if (createCodexAccountQuotaBtn) createCodexAccountQuotaBtn.hidden = true;
      if (createCodexAccountQuotaNote) createCodexAccountQuotaNote.hidden = true;
      return;
    }

    if (items.length === 0) {
      if (snap.codexProfilesError) {
        createCodexAccountGroup.hidden = false;
        createCodexAccountSelect.replaceChildren(new Option('跟随默认', ''));
        createCodexAccountSelect.value = '';
        createCodexAccountSelect.disabled = false;
        if (createCodexAccountStatus) createCodexAccountStatus.textContent = '未读取到账号列表';
        if (createCodexAccountQuotaBtn) createCodexAccountQuotaBtn.hidden = true;
        if (createCodexAccountQuotaNote) {
          createCodexAccountQuotaNote.textContent = snap.codexProfilesError.message || '账号列表读取失败，将使用默认账号。';
          createCodexAccountQuotaNote.setAttribute('data-tone', 'warn');
          createCodexAccountQuotaNote.hidden = false;
        }
      } else {
        createCodexAccountGroup.hidden = true;
        createCodexAccountSelect.value = '';
      }
      return;
    }

    const prevVal = createCodexAccountSelect.value;
    const opts = [
      new Option(fmt.formatCodexDefaultAccountOptionLabel(items, defaultId), ''),
      ...items.map(item => new Option(item.label, item.id))
    ];
    createCodexAccountSelect.replaceChildren(...opts);
    createCodexAccountSelect.disabled = false;
    createCodexAccountSelect.value = (prevVal && items.some(x => x.id === prevVal)) ? prevVal : '';
    createCodexAccountGroup.hidden = false;

    const effectiveId = createCodexAccountSelect.value || defaultId;
    const quotas = (snap && snap.codexProfileQuotas) || {};
    const qEntry = effectiveId ? quotas[effectiveId] : null;
    if (createCodexAccountQuotaBtn) {
      createCodexAccountQuotaBtn.hidden = !effectiveId;
      createCodexAccountQuotaBtn.disabled = Boolean(qEntry && qEntry.loading);
      createCodexAccountQuotaBtn.textContent = (qEntry && qEntry.loading) ? '查询中…' : (qEntry && qEntry.data ? '刷新额度' : '查额度');
    }

    if (createCodexAccountStatus) {
      const selectedItem = items.find(x => x.id === createCodexAccountSelect.value);
      createCodexAccountStatus.textContent = selectedItem ? ('已选 ' + selectedItem.label) : '跟随默认';
    }

    if (createCodexAccountQuotaNote) {
      if (qEntry && qEntry.error && !qEntry.data) {
        createCodexAccountQuotaNote.textContent = qEntry.error.message || '暂时无法读取额度';
        createCodexAccountQuotaNote.setAttribute('data-tone', 'warn');
        createCodexAccountQuotaNote.hidden = false;
      } else if (qEntry && qEntry.data) {
        const sum = fmt.formatCodexProfileQuotaSummary(qEntry.data);
        createCodexAccountQuotaNote.textContent = sum.lines.length > 0 ? sum.lines.join(' ｜ ') : sum.text;
        createCodexAccountQuotaNote.setAttribute('data-tone', sum.tone);
        createCodexAccountQuotaNote.hidden = false;
      } else {
        createCodexAccountQuotaNote.hidden = true;
        createCodexAccountQuotaNote.textContent = '';
      }
    }
  }

  function renderCreateEffortOptions(snap) {
    if (!createEffortGroup || !createEffortSelect) return;
    if (!createDialog.open) return;
    const pid = createProviderSelect.value;
    if (pid !== 'codex') {
      createEffortGroup.hidden = true;
      createEffortSelect.value = '';
      return;
    }

    const entry = snap && snap.modelsByProvider ? snap.modelsByProvider[pid] : null;
    if (!snap || !snap.capabilities || !snap.capabilities.providerModels) {
      createEffortGroup.hidden = true;
      createEffortSelect.value = '';
      return;
    }
    if (!entry || entry.status === 'loading') {
      createEffortGroup.hidden = false;
      createEffortSelect.replaceChildren(new Option('跟随默认', ''));
      createEffortSelect.value = '';
      createEffortSelect.disabled = true;
      if (createEffortStatus) createEffortStatus.textContent = '加载中…';
      return;
    }

    const selectedModel = createModelSelect.value;
    const isCustom = selectedModel === CUSTOM_MODEL_SENTINEL;
    const effectiveModel = isCustom ? createCustomModelInput.value.trim() : selectedModel;
    const cfg = fmt.resolveModelEffortConfig(entry, effectiveModel, { isCustom });
    if (!cfg.supported) {
      createEffortGroup.hidden = true;
      createEffortSelect.value = '';
      return;
    }

    const prevVal = createEffortSelect.value;
    const effortOptions = [
      new Option(fmt.formatDefaultEffortOptionLabel(cfg.defaultEffort), ''),
      ...cfg.levels.map(lvl => new Option(fmt.formatEffortLabel(lvl), lvl))
    ];
    createEffortSelect.replaceChildren(...effortOptions);
    createEffortSelect.disabled = false;
    createEffortSelect.value = (prevVal && cfg.levels.includes(prevVal)) ? prevVal : '';
    createEffortGroup.hidden = false;
    if (createEffortStatus) {
      if (createEffortSelect.value) {
        createEffortStatus.textContent = '已选 ' + fmt.formatEffortLabel(createEffortSelect.value);
      } else if (cfg.defaultEffort) {
        createEffortStatus.textContent = '默认 ' + fmt.formatEffortLabel(cfg.defaultEffort);
      } else {
        createEffortStatus.textContent = '跟随默认';
      }
    }
  }

  function renderBrowserView(snap) {
    const b = snap.activeBrowser;
    if (!b) return;
    el('browser-back-btn').disabled = !b.canBack;
    el('browser-forward-btn').disabled = !b.canForward;
    el('browser-reload-btn').disabled = !b.opened;
    el('browser-login-btn').hidden = !b.opened || !/^https:\/\//i.test(b.url || '') || fmt.isLocalOrPrivateWebUrl(b.url);

    const tabSwitched = lastBrowserTabId !== b.id;
    lastBrowserTabId = b.id;
    if (tabSwitched || document.activeElement !== browserUrlInput) {
      browserUrlInput.value = b.url || '';
    }

    const errBox = el('browser-error');
    if (b.error) {
      el('browser-error-text').textContent = b.error;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    const mirrorBtn = el('browser-mirror-btn');
    const mirrorLbl = el('browser-mirror-btn-label');
    if (mirrorBtn && mirrorLbl) {
      const mActive = Boolean(b.opened && b.mirrorActive);
      mirrorBtn.hidden = !mActive;
      if (mActive) {
        mirrorLbl.textContent = b.mirrorEmulated ? '手机控制中(窄屏) · 断开' : '手机控制中 · 断开';
        mirrorBtn.title = '手机远程控制中（' + (b.mirrorPrincipal || '已配对设备') + '），点击立即断开并恢复视口';
      }
    }

    const agentBtn = el('browser-agent-btn');
    const agentStatus = el('browser-agent-status');
    if (agentBtn && agentStatus) {
      const operating = Boolean(b.opened && b.agentGranted);
      agentStatus.hidden = !operating;
      agentBtn.hidden = !operating;
    }

    const noticeBox = el('browser-agent-notice');
    const noticeText = el('browser-agent-notice-text');
    if (noticeBox && noticeText) {
      const reason = !b.agentGranted && b.agentHandoffReason ? String(b.agentHandoffReason) : '';
      if (reason) {
        noticeText.textContent = reason;
        noticeBox.hidden = false;
      } else {
        noticeBox.hidden = true;
      }
    }

    el('browser-stage-empty').hidden = Boolean(b.opened && b.url);
  }

  const FILE_KIND_ICON_TPLS = {
    folder: 'icon-file-folder-tpl',
    markdown: 'icon-file-markdown-tpl',
    image: 'icon-file-image-tpl',
    code: 'icon-file-code-tpl',
    text: 'icon-file-text-tpl',
    file: 'icon-file-generic-tpl'
  };

  function clearTiledViewport() {
    if (tiledSyncRaf) {
      window.cancelAnimationFrame(tiledSyncRaf);
      tiledSyncRaf = 0;
    }
    tiledActiveKey = '';
    tiledActiveConfig = null;
    tiledDragState = null;
    tiledMountedSlots.clear();
    const canvas = el('files-tiled-canvas');
    if (canvas) {
      canvas.replaceChildren();
      canvas.style.width = '';
      canvas.style.height = '';
    }
    const vp = el('files-tiled-viewport');
    if (vp) {
      vp.dataset.dragging = 'false';
      vp.scrollLeft = 0;
      vp.scrollTop = 0;
    }
    const pos = el('files-tiled-pos');
    if (pos) pos.textContent = '';
  }

  function syncTiledViewport() {
    tiledSyncRaf = 0;
    const cfg = tiledActiveConfig;
    const wrap = el('files-tiled-wrap');
    const vp = el('files-tiled-viewport');
    const canvas = el('files-tiled-canvas');
    if (!cfg || !wrap || wrap.hidden || !vp || !canvas) return;

    const vw = vp.clientWidth || 640;
    const vh = vp.clientHeight || 420;
    const range = fmt.computeVisibleTileRange({
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
      viewportWidth: vw,
      viewportHeight: vh,
      imageWidth: cfg.imageWidth,
      imageHeight: cfg.imageHeight,
      tileSize: cfg.tileSize
    });

    const visibleKeys = new Set();
    for (const t of range.tiles) visibleKeys.add(t.key);

    // Immediately unmount out-of-viewport tiles so only visible tiles remain mounted
    for (const [key, slot] of tiledMountedSlots.entries()) {
      if (!visibleKeys.has(key)) {
        slot.remove();
        tiledMountedSlots.delete(key);
      }
    }

    // Mount ONLY currently visible tiles (never prefetch offscreen tiles)
    for (const t of range.tiles) {
      if (tiledMountedSlots.has(t.key)) continue;
      const tileUrl = fmt.buildLocalTileUrl(cfg.tileBase, t.col, t.row, {
        expectedId: cfg.expectedId,
        currentOrigin: window.location.origin
      });
      if (!tileUrl) continue;

      const slot = node('div', 'files-tile-slot');
      slot.dataset.tileKey = t.key;
      slot.dataset.tileCol = String(t.col);
      slot.dataset.tileRow = String(t.row);
      slot.dataset.state = 'loading';
      slot.style.left = t.left + 'px';
      slot.style.top = t.top + 'px';
      slot.style.width = t.width + 'px';
      slot.style.height = t.height + 'px';

      const img = document.createElement('img');
      img.className = 'files-tile-img';
      img.alt = '';
      img.draggable = false;
      img.decoding = 'async';
      img.addEventListener('load', () => {
        if (tiledMountedSlots.get(t.key) !== slot) return;
        slot.dataset.state = 'loaded';
      });
      img.addEventListener('error', () => {
        if (tiledMountedSlots.get(t.key) !== slot) return;
        slot.dataset.state = 'error';
        slot.replaceChildren(node('span', '', '分块加载失败'));
      });
      img.src = tileUrl;
      slot.append(img);
      canvas.append(slot);
      tiledMountedSlots.set(t.key, slot);
    }

    const posEl = el('files-tiled-pos');
    if (posEl) {
      const sx = Math.round(vp.scrollLeft);
      const sy = Math.round(vp.scrollTop);
      posEl.textContent =
        '视窗 (' + sx.toLocaleString('en-US') + ', ' + sy.toLocaleString('en-US') + ') / ' +
        cfg.imageWidth.toLocaleString('en-US') + ' × ' + cfg.imageHeight.toLocaleString('en-US') +
        ' · 可见 ' + range.tiles.length + ' 块 · 拖动或滚轮浏览';
    }
  }

  function scheduleTiledSync() {
    if (tiledSyncRaf || !tiledActiveConfig) return;
    tiledSyncRaf = window.requestAnimationFrame(syncTiledViewport);
  }

  function renderFilesView(snap) {
    const root = snap.filesRoot;
    const hasComputer = Boolean(snap.hasFilesComputerFeature);
    const inComputer = Boolean(snap.filesInComputerView);

    el('files-root-label').textContent = root
      ? root.label
      : (inComputer ? '此电脑' : '未选择目录');
    const pathChip = el('files-path-label');
    if (root && snap.filesPath) {
      pathChip.textContent = '/' + snap.filesPath;
      pathChip.hidden = false;
    } else {
      pathChip.hidden = true;
    }
    el('files-truncated-badge').hidden = inComputer || !snap.filesTruncated;
    const canGoUp = Boolean(
      root &&
      !snap.filesSingleFile &&
      !snap.filesLoading &&
      (snap.filesPath || hasComputer)
    );
    el('files-up-btn').disabled = !canGoUp;
    el('files-pick-btn').disabled = !snap.capabilities.workspacePickFolder;

    const showLocBtns = Boolean(root && snap.hasFilesOpenLocationFeature);
    const folderBtn = el('files-open-folder-btn');
    const termBtn = el('files-open-terminal-btn');
    if (folderBtn) {
      folderBtn.hidden = !showLocBtns;
      folderBtn.disabled = !showLocBtns || Boolean(snap.filesOpenLocationBusy);
    }
    if (termBtn) {
      termBtn.hidden = !showLocBtns;
      termBtn.disabled = !showLocBtns || Boolean(snap.filesOpenLocationBusy);
    }

    // Clickable Breadcrumbs (with 此电脑 root when files.computer is supported)
    const crumbsEl = el('files-breadcrumbs');
    if ((root || inComputer) && !snap.filesSingleFile) {
      crumbsEl.hidden = false;
      const cfrag = document.createDocumentFragment();
      if (hasComputer) {
        const pcBtn = node('button', 'files-crumb-btn', '此电脑');
        pcBtn.type = 'button';
        pcBtn.dataset.crumbComputer = 'true';
        if (!root) pcBtn.setAttribute('aria-current', 'location');
        pcBtn.addEventListener('click', () => {
          void controller.openFilesComputer();
        });
        cfrag.append(pcBtn);
      }
      if (root) {
        if (hasComputer) cfrag.append(node('span', 'files-crumb-sep', '/'));
        const parts = snap.filesPath ? snap.filesPath.split('/').filter(Boolean) : [];
        const rootBtn = node('button', 'files-crumb-btn', root.label);
        rootBtn.type = 'button';
        rootBtn.dataset.crumbPath = '';
        if (parts.length === 0) rootBtn.setAttribute('aria-current', 'location');
        rootBtn.addEventListener('click', () => {
          controller.setFilesFilter('');
          void controller.loadFilesList('');
        });
        cfrag.append(rootBtn);
        let acc = '';
        for (let i = 0; i < parts.length; i++) {
          const seg = parts[i];
          acc = acc ? acc + '/' + seg : seg;
          const targetPath = acc;
          cfrag.append(node('span', 'files-crumb-sep', '/'));
          const segBtn = node('button', 'files-crumb-btn', seg);
          segBtn.type = 'button';
          segBtn.dataset.crumbPath = targetPath;
          if (i === parts.length - 1) segBtn.setAttribute('aria-current', 'location');
          segBtn.addEventListener('click', () => {
            controller.setFilesFilter('');
            void controller.loadFilesList(targetPath);
          });
          cfrag.append(segBtn);
        }
      }
      crumbsEl.replaceChildren(cfrag);
    } else {
      crumbsEl.hidden = true;
      crumbsEl.replaceChildren();
    }

    // Switch between 「此电脑」 Drive Overview and Split Directory/Preview Workspace
    const computerView = el('files-computer-view');
    const splitBody = el('files-split-body');
    if (computerView) computerView.hidden = !inComputer;
    if (splitBody) splitBody.hidden = inComputer;

    if (inComputer) {
      clearTiledViewport();
      el('files-error').hidden = true;
      const pcErr = el('files-computer-error');
      if (snap.filesComputerError) {
        el('files-computer-error-text').textContent = snap.filesComputerError.message || '读取本机磁盘失败。';
        pcErr.hidden = false;
      } else {
        pcErr.hidden = true;
      }
      const pcRefresh = el('files-computer-refresh-btn');
      if (pcRefresh) pcRefresh.disabled = Boolean(snap.filesComputerLoading || snap.filesOpeningDriveId);
      el('files-computer-loading').hidden = !snap.filesComputerLoading;

      const pcMeta = snap.filesComputerMeta || fmt.fileAccessMeta(snap.filesComputerMode);
      const authCard = el('files-computer-auth');
      const drivesGrid = el('files-drives-grid');
      const drivesEmpty = el('files-drives-empty');

      if (!pcMeta.allowed) {
        authCard.hidden = false;
        drivesGrid.hidden = true;
        drivesGrid.replaceChildren();
        drivesEmpty.hidden = true;
        const authBadge = el('files-computer-auth-badge');
        if (authBadge) {
          authBadge.textContent = pcMeta.label;
          authBadge.setAttribute('data-tone', pcMeta.tone);
          authBadge.dataset.mode = pcMeta.mode;
        }
        const allowBtn = el('files-computer-allow-btn');
        if (allowBtn) {
          allowBtn.hidden = !snap.hasFileAccessFeature;
          allowBtn.disabled = Boolean(snap.fileAccessSaving || snap.filesComputerLoading);
          allowBtn.textContent = snap.fileAccessSaving === 'request' ? '等待系统确认…' : '允许访问本机磁盘';
        }
        const pickBtn = el('files-computer-pick-btn');
        if (pickBtn) {
          pickBtn.hidden = !snap.capabilities.workspacePickFolder;
          pickBtn.disabled = Boolean(snap.fileAccessSaving);
        }
      } else {
        authCard.hidden = true;
        const drives = Array.isArray(snap.filesComputerDrives) ? snap.filesComputerDrives : [];
        if (drives.length > 0) {
          const dfrag = document.createDocumentFragment();
          for (const drv of drives) {
            const card = node('button', 'files-drive-card');
            card.type = 'button';
            card.setAttribute('role', 'listitem');
            card.dataset.driveId = drv.id;
            const openingThis = snap.filesOpeningDriveId === drv.id;
            card.disabled = Boolean(snap.filesOpeningDriveId);

            const ico = node('span', 'files-drive-icon');
            ico.setAttribute('aria-hidden', 'true');
            ico.append(cloneIcon('icon-drive-tpl'));

            const copy = node('span', 'files-drive-copy');
            copy.append(node('span', 'files-drive-label', drv.label || drv.id));
            copy.append(node('span', 'files-drive-meta', openingThis ? '正在打开…' : '本机磁盘 · 只读浏览'));

            const chev = node('span', 'files-drive-chevron');
            chev.setAttribute('aria-hidden', 'true');
            chev.append(cloneIcon('icon-chevron-tpl'));

            card.append(ico, copy, chev);
            card.addEventListener('click', () => {
              void controller.openFilesDrive(drv.id);
            });
            dfrag.append(card);
          }
          drivesGrid.replaceChildren(dfrag);
          drivesGrid.hidden = false;
          drivesEmpty.hidden = true;
        } else {
          drivesGrid.replaceChildren();
          drivesGrid.hidden = true;
          drivesEmpty.hidden = Boolean(snap.filesComputerLoading);
        }
      }
      renderFilesAssistant(snap);
      return;
    }

    // Instant Filter Input
    const filterWrap = el('files-filter-wrap');
    const filterInput = el('files-filter-input');
    const showFilter = Boolean(root && !snap.filesSingleFile);
    filterWrap.hidden = !showFilter;
    if (showFilter && document.activeElement !== filterInput && filterInput.value !== (snap.filesFilter || '')) {
      filterInput.value = snap.filesFilter || '';
    }

    const errBox = el('files-error');
    if (snap.filesError) {
      el('files-error-text').textContent = snap.filesError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('files-loading').hidden = !snap.filesLoading;
    const listEl = el('files-entries-list');
    const emptyEl = el('files-empty');

    const query = (snap.filesFilter || '').trim().toLowerCase();
    const visibleEntries = query
      ? snap.filesEntries.filter(e => String(e.name || '').toLowerCase().includes(query))
      : snap.filesEntries;

    if (!root) {
      listEl.replaceChildren();
      emptyEl.hidden = false;
      el('files-empty-title').textContent = '选择目录以只读浏览文件';
    } else if (!snap.filesLoading && visibleEntries.length === 0 && !snap.filesError) {
      listEl.replaceChildren();
      emptyEl.hidden = false;
      el('files-empty-title').textContent = query ? '没有匹配的文件' : '当前目录为空';
    } else {
      emptyEl.hidden = true;
      const frag = document.createDocumentFragment();
      for (const entry of visibleEntries) {
        const li = document.createElement('li');
        const btn = node('button', 'files-entry-btn');
        btn.type = 'button';
        const fullRel = fmt.joinRelPath(snap.filesPath, entry.name);
        const kind = fmt.fileEntryKind(entry.name, entry.type);
        btn.dataset.entryName = entry.name;
        btn.dataset.entryType = entry.type;
        btn.dataset.entryKind = kind;
        btn.dataset.entryRel = fullRel;
        if (entry.type === 'file' && fullRel === snap.filesSelectedPath) {
          btn.setAttribute('aria-current', 'true');
        }
        const iconSpan = node('span', 'files-entry-icon');
        iconSpan.dataset.kind = kind;
        iconSpan.setAttribute('aria-hidden', 'true');
        iconSpan.append(cloneIcon(FILE_KIND_ICON_TPLS[kind] || FILE_KIND_ICON_TPLS.file));

        const label = entry.type === 'folder' ? entry.name + '/' : entry.name;
        btn.append(
          iconSpan,
          node('span', 'files-entry-name', label),
          node('span', 'files-entry-meta', entry.type === 'folder' ? '目录' : fmt.formatFileSize(entry.size))
        );
        btn.title = label;
        btn.addEventListener('click', () => {
          void controller.openFilesEntry(entry);
        });
        li.append(btn);
        frag.append(li);
      }
      listEl.replaceChildren(frag);
    }

    // Preview Pane (text / markdown / image / unsupported)
    const hasSel = Boolean(snap.filesSelectedPath);
    el('files-preview-head').hidden = !hasSel;
    el('files-preview-name').textContent = snap.filesSelectedPath || snap.filesPreviewName || '';
    const lineBadge = el('files-preview-line-badge');
    const isTextLike = snap.filesPreviewKind === 'text' || snap.filesPreviewKind === 'markdown';
    if (hasSel && isTextLike && typeof snap.filesRevealLine === 'number' && snap.filesRevealLine > 0) {
      lineBadge.textContent = '第 ' + snap.filesRevealLine + ' 行';
      lineBadge.hidden = false;
    } else {
      lineBadge.hidden = true;
    }
    el('files-preview-truncated').hidden = !snap.filesPreviewTruncated;

    const previewReady = hasSel && !snap.filesPreviewLoading && !snap.filesPreviewError;
    const canSysOpen = Boolean(previewReady && snap.filesPreviewCanOpenSystem && snap.hasLinksOpenFeature);
    el('files-open-system-btn').hidden = !canSysOpen;

    el('files-preview-loading').hidden = !snap.filesPreviewLoading;
    const prevErr = el('files-preview-error');
    if (snap.filesPreviewError) {
      el('files-preview-error-text').textContent = snap.filesPreviewError.message;
      prevErr.hidden = false;
    } else {
      prevErr.hidden = true;
    }

    el('files-preview-empty').hidden = hasSel;
    const preEl = el('files-preview-text');
    const mdEl = el('files-preview-md');
    const imgWrap = el('files-preview-img-wrap');
    const imgEl = el('files-preview-img');
    const tiledWrap = el('files-tiled-wrap');
    const imgMetaChip = el('files-img-meta-chip');
    const imgZoomBtn = el('files-img-zoom-btn');
    const unsupEl = el('files-preview-unsupported');
    const pagerEl = el('files-text-pager');
    const pageErrEl = el('files-page-error');

    preEl.hidden = true;
    mdEl.hidden = true;
    imgWrap.hidden = true;
    if (tiledWrap) tiledWrap.hidden = true;
    if (pdfStageEl) {
      pdfStageEl.hidden = true;
      delete pdfStageEl.dataset.pdfId;
    }
    if (imgMetaChip) imgMetaChip.hidden = true;
    if (imgZoomBtn) imgZoomBtn.hidden = true;
    if (pagerEl) pagerEl.hidden = true;
    if (pageErrEl) pageErrEl.hidden = true;
    unsupEl.hidden = true;

    let keepTiledActive = false;

    if (previewReady) {
      const pKind = snap.filesPreviewKind || 'text';
      if (pKind === 'markdown' || pKind === 'text') {
        if (pagerEl && snap.filesTextHasPagination) {
          pagerEl.hidden = false;
          const infoEl = el('files-page-info');
          const totalStr = typeof snap.filesTextPageSize === 'number' ? fmt.formatFileSize(snap.filesTextPageSize) : '';
          if (snap.filesTextPageLoading === 'all') {
            infoEl.textContent = '正在读取全文…' + (snap.filesTextPageLoadedBytes ? (' 已读 ' + fmt.formatFileSize(snap.filesTextPageLoadedBytes) + (totalStr ? ' / ' + totalStr : '')) : '');
          } else if (snap.filesTextPageAllLoaded) {
            infoEl.textContent = '已读完全文' + (totalStr ? ' · 共 ' + totalStr : '');
          } else {
            const pageNum = (snap.filesTextPageIndex || 0) + 1;
            const startStr = fmt.formatFileSize(snap.filesTextPageOffset || 0);
            const endBytes = snap.filesTextPageNextOffset !== null
              ? snap.filesTextPageNextOffset
              : (typeof snap.filesTextPageSize === 'number' ? snap.filesTextPageSize : snap.filesTextPageLoadedBytes);
            const endStr = typeof endBytes === 'number' ? fmt.formatFileSize(endBytes) : '';
            const rangePart = endStr ? (' · ' + startStr + ' – ' + endStr + (totalStr ? ' / ' + totalStr : '')) : '';
            infoEl.textContent = '第 ' + pageNum + ' 页' + rangePart;
          }
          const prevBtn = el('files-page-prev-btn');
          const nextBtn = el('files-page-next-btn');
          const allBtn = el('files-page-all-btn');
          const firstBtn = el('files-page-first-btn');
          prevBtn.disabled = !snap.filesTextCanPrev;
          prevBtn.hidden = Boolean(snap.filesTextPageAllLoaded);
          nextBtn.disabled = !snap.filesTextCanNext;
          nextBtn.hidden = Boolean(snap.filesTextPageAllLoaded);
          nextBtn.textContent = snap.filesTextPageLoading === 'next' ? '加载中…' : '下一页';
          prevBtn.textContent = snap.filesTextPageLoading === 'prev' ? '加载中…' : '上一页';
          if (allBtn) {
            allBtn.hidden = Boolean(snap.filesTextPageAllLoaded) || !snap.hasFilesTextPageFeature;
            allBtn.disabled = !snap.filesTextCanReadAll;
            allBtn.textContent = snap.filesTextPageLoading === 'all' ? '读取中…' : '读完全文';
          }
          if (firstBtn) {
            firstBtn.hidden = !snap.filesTextPageAllLoaded;
            firstBtn.disabled = Boolean(snap.filesTextPageLoading);
          }
        }
        if (pageErrEl && snap.filesTextPageError) {
          el('files-page-error-text').textContent = snap.filesTextPageError.message || '分页读取失败。';
          pageErrEl.hidden = false;
        }
        if (pKind === 'markdown') {
          mdEl.hidden = false;
          const linkContext = root
            ? { rootId: root.rootId, basePath: fmt.parentRelPath(snap.filesSelectedPath) }
            : null;
          renderMarkdownInto(mdEl, snap.filesPreviewText || '', { linkContext });
        } else {
          preEl.hidden = false;
          preEl.textContent = snap.filesPreviewText || '';
        }
      } else if (pKind === 'image') {
        const safeImgUrl = fmt.safeFilePreviewUrl(snap.filesPreviewUrl, window.location.origin);
        const fitTileId = fmt.parseLocalTileFitId(safeImgUrl, window.location.origin);
        const safeTileBase = (
          snap.filesPreviewImageMode === 'tiled' &&
          fitTileId
        ) ? fmt.safeLocalTileBaseUrl(snap.filesPreviewTileBase, fitTileId, window.location.origin) : '';
        const isValidTiled = Boolean(
          safeTileBase &&
          Number.isSafeInteger(snap.filesPreviewImageWidth) && snap.filesPreviewImageWidth > 0 &&
          Number.isSafeInteger(snap.filesPreviewImageHeight) && snap.filesPreviewImageHeight > 0 &&
          Number.isSafeInteger(snap.filesPreviewTileSize) && snap.filesPreviewTileSize > 0
        );

        if (safeImgUrl && !snap.filesPreviewImgError) {
          const zoomMode = snap.filesPreviewImgZoom === 'actual' ? 'actual' : 'fit';
          if (imgZoomBtn) {
            imgZoomBtn.hidden = false;
            imgZoomBtn.textContent = zoomMode === 'actual' ? '适应窗口' : '原寸 1:1';
          }
          if (imgMetaChip) {
            let dims = '';
            if (isValidTiled) {
              dims = snap.filesPreviewImageWidth.toLocaleString('en-US') + ' × ' + snap.filesPreviewImageHeight.toLocaleString('en-US');
            } else if (imgEl.complete && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0 && imgEl.dataset.expectedUrl === safeImgUrl) {
              dims = imgEl.naturalWidth + ' × ' + imgEl.naturalHeight;
            }
            const sizeStr = fmt.formatFileSize(snap.filesPreviewSize);
            const parts = [dims, sizeStr].filter(Boolean);
            imgMetaChip.textContent = parts.join(' · ');
            imgMetaChip.hidden = parts.length === 0;
          }

          if (zoomMode === 'actual' && isValidTiled && tiledWrap) {
            keepTiledActive = true;
            tiledWrap.hidden = false;
            const nextKey = safeTileBase + '|' + snap.filesPreviewImageWidth + 'x' + snap.filesPreviewImageHeight + '@' + snap.filesPreviewTileSize;
            const canvas = el('files-tiled-canvas');
            const vp = el('files-tiled-viewport');
            if (tiledActiveKey !== nextKey) {
              clearTiledViewport();
              tiledActiveKey = nextKey;
              tiledActiveConfig = {
                expectedId: fitTileId,
                tileBase: safeTileBase,
                imageWidth: snap.filesPreviewImageWidth,
                imageHeight: snap.filesPreviewImageHeight,
                tileSize: snap.filesPreviewTileSize
              };
              if (canvas) {
                canvas.style.width = snap.filesPreviewImageWidth + 'px';
                canvas.style.height = snap.filesPreviewImageHeight + 'px';
              }
              if (vp) {
                vp.scrollLeft = 0;
                vp.scrollTop = 0;
              }
            }
            syncTiledViewport();
            scheduleTiledSync();
          } else {
            imgEl.dataset.expectedUrl = safeImgUrl;
            if (imgEl.getAttribute('src') !== safeImgUrl) {
              imgEl.src = safeImgUrl;
            }
            imgEl.alt = snap.filesPreviewName || snap.filesSelectedPath || '图片预览';
            imgWrap.dataset.zoom = zoomMode;
            imgWrap.hidden = false;
          }
        } else {
          unsupEl.hidden = false;
          el('files-preview-unsupported-title').textContent = snap.filesPreviewName || '图片预览不可用';
          el('files-preview-unsupported-meta').textContent = safeImgUrl
            ? '图片加载失败或文件不是受支持的图像格式，无法在应用内查看。'
            : '图片地址未通过安全校验，暂不支持应用内预览。';
          el('files-preview-unsupported-open').hidden = !canSysOpen;
        }
      } else if (pKind === 'pdf' && snap.filesPreviewPdfId && pdfStageEl) {
        pdfStageEl.dataset.pdfId = snap.filesPreviewPdfId;
        pdfStageEl.hidden = false;
      } else if (pKind === 'unsupported') {
        unsupEl.hidden = false;
        el('files-preview-unsupported-title').textContent = snap.filesPreviewName || snap.filesSelectedPath || '暂不支持预览';
        const sizeLabel = fmt.formatFileSize(snap.filesPreviewSize);
        el('files-preview-unsupported-meta').textContent = (sizeLabel ? sizeLabel + ' · ' : '') + '当前文件类型暂不支持应用内预览';
        el('files-preview-unsupported-open').hidden = !canSysOpen;
      }
    }

    if (!keepTiledActive && tiledActiveKey) {
      clearTiledViewport();
    }

    renderFilesAssistant(snap);
  }

  function renderFilesAssistant(snap) {
    const dock = el('files-assistant-dock');
    if (!dock) return;
    const actions = Array.isArray(snap.activeFilesAssistantActions) ? snap.activeFilesAssistantActions : [];
    if (actions.length === 0) {
      dock.hidden = true;
      return;
    }
    dock.hidden = false;

    const run = (snap.fileActionRun && snap.fileActionRun.contextId === snap.filesPreviewContextId)
      ? snap.fileActionRun
      : null;
    const isBusy = Boolean(run && (run.state === 'submitting' || run.state === 'running' || run.state === 'pending'));

    const fab = el('files-assistant-fab');
    const panel = el('files-assistant-panel');
    const fabDot = el('files-assistant-fab-dot');
    const open = Boolean(snap.fileActionPanelOpen);
    panel.hidden = !open;
    fab.setAttribute('aria-expanded', open ? 'true' : 'false');
    fab.dataset.busy = isBusy ? 'true' : 'false';
    if (fabDot) fabDot.hidden = !isBusy;

    if (!open) return;

    const fileChip = el('files-assistant-file-chip');
    if (fileChip) {
      fileChip.textContent = snap.filesPreviewName || (snap.filesSelectedPath ? snap.filesSelectedPath.split('/').pop() : '');
    }

    const actionsWrap = el('files-assistant-actions');
    const aFrag = document.createDocumentFragment();
    const multiPlugin = new Set(actions.map(a => a.pluginId)).size > 1;
    for (const act of actions) {
      const btn = node('button', 'ghost-btn compact-btn files-assistant-action-btn');
      btn.type = 'button';
      btn.dataset.fileActionPlugin = act.pluginId;
      btn.dataset.fileActionId = act.id;
      const runningThis = Boolean(isBusy && run && run.pluginId === act.pluginId && run.actionId === act.id);
      btn.disabled = runningThis;
      btn.append(node('span', '', runningThis ? (act.title + '…') : act.title));
      if (multiPlugin) {
        btn.append(node('span', 'files-assistant-action-sub', act.pluginName));
      }
      btn.addEventListener('click', () => {
        void controller.runPluginFileAction({ pluginId: act.pluginId, actionId: act.id });
      });
      aFrag.append(btn);
    }
    actionsWrap.replaceChildren(aFrag);

    const resultBox = el('files-assistant-result');
    if (!run) {
      resultBox.hidden = true;
      return;
    }
    resultBox.hidden = false;

    el('files-assistant-run-title').textContent = run.actionTitle || run.actionId;
    const modelChip = el('files-assistant-model-chip');
    if (run.providerId) {
      modelChip.textContent = fmt.providerDisplayName(run.providerId, snap.providers) + ' · ' + fmt.formatSessionModelLabel(run.model);
      modelChip.hidden = false;
    } else {
      modelChip.hidden = true;
    }

    const badge = el('files-assistant-state-badge');
    const stateMap = {
      submitting: { text: '提交中…', tone: 'info' },
      pending: { text: '排队中…', tone: 'info' },
      running: { text: '生成中…', tone: 'info' },
      completed: { text: '已完成', tone: 'ok' },
      cancelled: { text: '已取消', tone: 'muted' },
      interrupted: { text: '已中断', tone: 'warn' },
      failed: { text: (run.error && run.error.code === 'denied') ? '已拒绝' : '失败', tone: 'error' }
    };
    const stMeta = stateMap[run.state] || stateMap.running;
    badge.textContent = stMeta.text;
    badge.setAttribute('data-tone', stMeta.tone);
    badge.dataset.runState = run.state;

    el('files-assistant-cancel-btn').hidden = !isBusy;
    el('files-assistant-truncated').hidden = !run.truncated;

    const errBox = el('files-assistant-error');
    if (run.error) {
      el('files-assistant-error-text').textContent = run.error.message || '执行失败。';
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('files-assistant-loading').hidden = !isBusy;

    const ansEl = el('files-assistant-answer');
    if (typeof run.answer === 'string' && run.answer.trim()) {
      ansEl.hidden = false;
      renderMarkdownInto(ansEl, run.answer);
    } else {
      ansEl.hidden = true;
      ansEl.replaceChildren();
    }

    const openSessBtn = el('files-assistant-open-session-btn');
    const copyBtn = el('files-assistant-copy-btn');
    const retryBtn = el('files-assistant-retry-btn');
    openSessBtn.hidden = !run.sessionId;
    copyBtn.hidden = !(typeof run.answer === 'string' && run.answer.trim());
    retryBtn.hidden = !(run.state === 'failed' || run.state === 'interrupted' || run.state === 'cancelled');
    el('files-assistant-result-foot').hidden = openSessBtn.hidden && copyBtn.hidden && retryBtn.hidden;
  }

  const pluginSettingsDrafts = new Map(); // `${pluginId}:${key}` -> { providerId, model, customModel, dirty }

  function getPluginSettingDraft(pluginId, key, savedSlot) {
    const dk = pluginId + ':' + key;
    const existing = pluginSettingsDrafts.get(dk);
    if (existing && existing.dirty) return existing;
    const next = {
      providerId: savedSlot ? savedSlot.providerId : '',
      model: savedSlot && savedSlot.model ? savedSlot.model : '',
      customModel: '',
      dirty: false
    };
    pluginSettingsDrafts.set(dk, next);
    return next;
  }

  function renderPluginsView(snap) {
    const enabledCount = (snap.enabledPlugins || []).length;
    const total = (snap.plugins || []).length;
    el('plugins-summary').textContent = total > 0
      ? ('已启用 ' + enabledCount + ' / ' + total)
      : '本地受控扩展';

    const refBtn = el('plugins-refresh-btn');
    refBtn.disabled = snap.pluginsLoading;
    refBtn.dataset.loading = snap.pluginsLoading ? 'true' : 'false';

    const errBox = el('plugins-error');
    if (snap.pluginsError) {
      el('plugins-error-text').textContent = snap.pluginsError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('plugins-loading').hidden = !snap.pluginsLoading;
    el('plugins-empty').hidden = snap.pluginsLoading || total > 0 || Boolean(snap.pluginsError);

    const grid = el('plugins-list');
    const frag = document.createDocumentFragment();
    for (const p of snap.plugins) {
      const card = node('article', 'provider-card');
      card.dataset.pluginId = p.id;
      const head = node('div', 'provider-card-head');
      head.append(node('h2', 'provider-card-name', p.name || p.id));
      const badge = node('span', 'badge', p.enabled ? '已启用' : '已停用');
      badge.setAttribute('data-tone', p.enabled ? 'ok' : 'muted');
      head.append(badge);

      const meta = node('div', 'provider-card-meta');
      meta.append(node('span', '', p.source === 'builtin' ? '内置' : '本地'));
      if (p.needsApproval && !p.enabled) {
        meta.append(node('span', '', '·'), node('span', '', '启用需宿主确认'));
      }
      card.append(head, meta);

      const declaredWebPages = (p.contributes && Array.isArray(p.contributes.pages))
        ? p.contributes.pages.filter(pg => pg && (pg.url || pg.entry))
        : [];
      if ((Array.isArray(p.capabilities) && p.capabilities.length > 0) || declaredWebPages.length > 0) {
        const caps = node('div', 'plugin-caps-row');
        for (const cap of (p.capabilities || [])) {
          caps.append(node('span', 'meta-chip', String(cap)));
        }
        for (const pg of declaredWebPages) {
          const label = pg.url ? ('网页 ' + fmt.pluginPageWebBadge(pg)) : ('静态页 ' + pg.entry);
          const chip = node('span', 'meta-chip', label);
          chip.title = pg.url || pg.entry;
          caps.append(chip);
        }
        card.append(caps);
      }

      const actions = node('div', 'provider-card-actions');
      const busy = snap.pluginBusyIds && snap.pluginBusyIds.has(p.id);
      const toggleBtn = node(
        'button',
        p.enabled ? 'ghost-btn compact-btn' : 'primary-btn compact-btn',
        busy ? '处理中…' : (p.enabled ? '停用' : '启用')
      );
      toggleBtn.type = 'button';
      toggleBtn.disabled = busy;
      toggleBtn.dataset.pluginToggle = p.id;
      toggleBtn.addEventListener('click', () => {
        void controller.togglePluginEnabled(p.id, !p.enabled);
      });
      actions.append(toggleBtn);

      const pages = p.enabled && p.contributes && Array.isArray(p.contributes.pages) ? p.contributes.pages : [];
      for (const pg of pages) {
        const openBtn = node('button', 'subtle-btn compact-btn', '打开 ' + pg.title);
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => {
          controller.openPluginPageTab(p.id, pg.id);
        });
        actions.append(openBtn);
      }

      card.append(actions);

      const modelSettings = snap.hasPluginSettingsFeature && Array.isArray(p.settings)
        ? p.settings.filter(s => s && typeof s.id === 'string' && s.id && s.type === 'model')
        : [];
      if (modelSettings.length > 0) {
        const pSettingsEntry = (snap.pluginSettingsByPlugin && snap.pluginSettingsByPlugin[p.id]) || { values: {}, loaded: false, loading: false, savingKey: '', error: null };
        const settingsBox = node('div', 'plugin-settings-box');
        settingsBox.dataset.pluginSettingsFor = p.id;
        if (pSettingsEntry.error) {
          const errAlert = node('div', 'inline-alert');
          errAlert.setAttribute('role', 'alert');
          errAlert.append(node('p', '', pSettingsEntry.error.message || '插件配置读取失败。'));
          settingsBox.append(errAlert);
        }

        for (const st of modelSettings) {
          const saved = (pSettingsEntry.values && pSettingsEntry.values[st.id]) || null;
          const draft = getPluginSettingDraft(p.id, st.id, saved);
          const dk = p.id + ':' + st.id;
          const savingThis = pSettingsEntry.savingKey === st.id;
          const anySaving = Boolean(pSettingsEntry.savingKey);
          const savedReady = Boolean(saved && snap.chatProviders.some(cp => cp.id === saved.providerId));

          const row = node('div', 'plugin-setting-row');
          row.dataset.pluginSettingKey = st.id;

          const sHead = node('div', 'plugin-setting-head');
          sHead.append(node('span', 'plugin-setting-title', st.title || st.id));
          const sBadgeText = !saved
            ? '跟随默认'
            : (fmt.providerDisplayName(saved.providerId, snap.providers) + ' · ' + fmt.formatSessionModelLabel(saved.model) + (savedReady ? '' : '（不可用）'));
          const sBadge = node('span', 'badge', sBadgeText);
          sBadge.setAttribute('data-tone', !saved ? 'muted' : (savedReady ? 'info' : 'warn'));
          sBadge.dataset.pluginSettingBadge = dk;
          sHead.append(sBadge);
          row.append(sHead);

          const controls = node('div', 'plugin-setting-controls');

          const provSel = node('select', 'select-input');
          provSel.dataset.pluginSettingProvider = dk;
          provSel.setAttribute('aria-label', (p.name || p.id) + ' · ' + (st.title || st.id) + ' 客户端');
          provSel.disabled = anySaving;
          const provOpts = [new Option('跟随默认', '')];
          for (const cp of snap.chatProviders) {
            provOpts.push(new Option(cp.name, cp.id));
          }
          if (draft.providerId && !provOpts.some(o => o.value === draft.providerId)) {
            const unavailOpt = new Option(fmt.providerDisplayName(draft.providerId, snap.providers) + '（当前不可用）', draft.providerId);
            unavailOpt.disabled = true;
            provOpts.push(unavailOpt);
          }
          provSel.replaceChildren(...provOpts);
          provSel.value = draft.providerId || '';
          provSel.addEventListener('change', () => {
            const nextPid = provSel.value;
            pluginSettingsDrafts.set(dk, { providerId: nextPid, model: '', customModel: '', dirty: true });
            if (nextPid && snap.capabilities.providerModels) {
              void controller.loadProviderModels(nextPid);
            }
            renderPluginsView(lastSnapshot || snap);
          });

          const modSel = node('select', 'select-input');
          modSel.dataset.pluginSettingModel = dk;
          modSel.setAttribute('aria-label', (p.name || p.id) + ' · ' + (st.title || st.id) + ' 模型');
          const draftPidReady = Boolean(draft.providerId && snap.chatProviders.some(cp => cp.id === draft.providerId));
          modSel.disabled = anySaving || !draftPidReady;

          const mEntry = draft.providerId && snap.modelsByProvider ? snap.modelsByProvider[draft.providerId] : null;
          const modOpts = [new Option(fmt.CLIENT_DEFAULT_MODEL_LABEL, '')];
          if (mEntry && mEntry.status === 'ready') {
            for (const item of mEntry.items) {
              if (item && item.id) modOpts.push(new Option(item.label || item.id, item.id));
            }
            if (mEntry.allowCustom) {
              modOpts.push(new Option('自定义模型…', CUSTOM_MODEL_SENTINEL));
            }
          }
          let selModVal = draft.model;
          let customVal = draft.customModel || '';
          if (selModVal && selModVal !== CUSTOM_MODEL_SENTINEL && !modOpts.some(o => o.value === selModVal)) {
            if (mEntry && mEntry.status === 'ready' && mEntry.allowCustom) {
              customVal = selModVal;
              selModVal = CUSTOM_MODEL_SENTINEL;
            } else {
              modOpts.push(new Option(selModVal, selModVal));
            }
          }
          modSel.replaceChildren(...modOpts);
          modSel.value = modOpts.some(o => o.value === selModVal) ? selModVal : '';
          modSel.addEventListener('change', () => {
            const cur = pluginSettingsDrafts.get(dk) || draft;
            pluginSettingsDrafts.set(dk, {
              providerId: cur.providerId,
              model: modSel.value,
              customModel: modSel.value === CUSTOM_MODEL_SENTINEL ? cur.customModel : '',
              dirty: true
            });
            renderPluginsView(lastSnapshot || snap);
          });

          controls.append(provSel, modSel);
          row.append(controls);

          const isCustom = modSel.value === CUSTOM_MODEL_SENTINEL;
          const customInput = node('input', 'text-input');
          customInput.type = 'text';
          customInput.maxLength = fmt.MODEL_MAX;
          customInput.placeholder = '输入自定义模型名称';
          customInput.value = customVal;
          customInput.disabled = anySaving;
          customInput.hidden = !isCustom;
          customInput.dataset.pluginSettingCustom = dk;
          customInput.addEventListener('input', () => {
            const cur = pluginSettingsDrafts.get(dk) || draft;
            pluginSettingsDrafts.set(dk, {
              providerId: cur.providerId,
              model: CUSTOM_MODEL_SENTINEL,
              customModel: customInput.value,
              dirty: true
            });
          });
          if (isCustom) row.append(customInput);

          const sActions = node('div', 'plugin-setting-actions');
          const saveBtn = node('button', 'primary-btn compact-btn', savingThis ? '保存中…' : '保存');
          saveBtn.type = 'button';
          saveBtn.disabled = anySaving || (Boolean(provSel.value) && !draftPidReady);
          saveBtn.dataset.pluginSettingSave = dk;
          saveBtn.addEventListener('click', async () => {
            const pid = provSel.value || null;
            let value = null;
            if (pid) {
              let modVal = null;
              if (modSel.value === CUSTOM_MODEL_SENTINEL) {
                const check = fmt.validateCustomModel(customInput.value);
                if (!check.ok) {
                  controller.setNotice(check.error, 'warn');
                  customInput.focus();
                  return;
                }
                modVal = check.trimmed;
              } else {
                modVal = modSel.value || null;
              }
              value = modVal ? { providerId: pid, model: modVal } : { providerId: pid };
            }
            const res = await controller.setPluginSetting({ pluginId: p.id, key: st.id, value });
            if (res && res.ok) {
              pluginSettingsDrafts.delete(dk);
              controller.setNotice('已保存「' + (st.title || st.id) + '」。', 'ok');
              renderPluginsView(lastSnapshot || snap);
            }
          });

          const resetBtn = node('button', 'ghost-btn compact-btn', '恢复默认');
          resetBtn.type = 'button';
          resetBtn.disabled = anySaving || (!saved && !draft.providerId);
          resetBtn.dataset.pluginSettingReset = dk;
          resetBtn.addEventListener('click', async () => {
            const res = await controller.setPluginSetting({ pluginId: p.id, key: st.id, value: null });
            if (res && res.ok) {
              pluginSettingsDrafts.delete(dk);
              controller.setNotice('已恢复「' + (st.title || st.id) + '」为默认。', 'info');
              renderPluginsView(lastSnapshot || snap);
            }
          });

          sActions.append(saveBtn, resetBtn);
          row.append(sActions);
          settingsBox.append(row);
        }
        card.append(settingsBox);
      }

      frag.append(card);
    }
    grid.replaceChildren(frag);
  }

  function renderPluginPageView(snap) {
    const info = snap.activePluginView;
    if (!info) return;
    el('plugin-page-title').textContent = (info.page && info.page.title) || (info.plugin && info.plugin.name) || '插件页';
    el('plugin-page-meta').textContent = info.plugin ? info.plugin.name : info.pluginId;

    const disabledBanner = el('plugin-page-disabled');
    if (!info.enabled) {
      el('plugin-page-disabled-text').textContent = '插件「' + ((info.plugin && info.plugin.name) || info.pluginId) + '」已停用，请在插件管理中重新启用。';
      disabledBanner.hidden = false;
    } else {
      disabledBanner.hidden = true;
    }

    const webControls = el('plugin-page-web-controls');
    const webOriginPill = el('plugin-page-web-origin');
    const headerActionsEl = el('plugin-page-header-actions');
    const webErrorWrap = el('plugin-page-web-error');
    const webErrorText = el('plugin-page-web-error-text');
    const scrollWrap = el('plugin-page-scroll');
    const isWebMode = Boolean(info.enabled && info.webUrl && snap.capabilities && snap.capabilities.workspaceBrowser);

    if (isWebMode) {
      const wv = info.webView || null;
      if (webControls) webControls.hidden = false;
      if (webOriginPill) {
        webOriginPill.textContent = info.webBadge || '';
        webOriginPill.title = info.webUrl;
        webOriginPill.hidden = !info.webBadge;
      }
      const backBtn = el('plugin-web-back-btn');
      const fwdBtn = el('plugin-web-forward-btn');
      if (backBtn) backBtn.disabled = !(wv && wv.canBack);
      if (fwdBtn) fwdBtn.disabled = !(wv && wv.canForward);

      if (headerActionsEl) {
        const acts = Array.isArray(info.page && info.page.actions) ? info.page.actions : [];
        if (acts.length > 0) {
          const frag = document.createDocumentFragment();
          for (const act of acts) {
            const btn = node('button', 'ghost-btn compact-btn', info.busy ? '执行中…' : (act.title || act.id));
            btn.type = 'button';
            btn.disabled = info.busy;
            btn.dataset.pluginAction = act.id;
            btn.addEventListener('click', () => {
              void controller.runPluginAction(info.pluginId, act.id);
            });
            frag.append(btn);
          }
          headerActionsEl.replaceChildren(frag);
          headerActionsEl.hidden = false;
        } else {
          headerActionsEl.replaceChildren();
          headerActionsEl.hidden = true;
        }
      }

      if (scrollWrap) scrollWrap.hidden = true;
      if (wv && wv.error) {
        if (webErrorText) webErrorText.textContent = wv.error + (info.webUrl ? '（' + info.webUrl + '）' : '');
        if (webErrorWrap) webErrorWrap.hidden = false;
        if (pluginWebStageEl) pluginWebStageEl.hidden = true;
      } else {
        if (webErrorWrap) webErrorWrap.hidden = true;
        if (pluginWebStageEl) pluginWebStageEl.hidden = false;
      }
      return;
    }

    if (webControls) webControls.hidden = true;
    if (webErrorWrap) webErrorWrap.hidden = true;
    if (pluginWebStageEl) pluginWebStageEl.hidden = true;
    if (scrollWrap) scrollWrap.hidden = false;

    const card = el('plugin-page-card');
    const textEl = el('plugin-page-text');
    const actionsEl = el('plugin-page-actions');
    if (info.enabled && info.page) {
      card.hidden = false;
      if (typeof info.page.text === 'string' && info.page.text.length > 0) {
        renderMarkdownInto(textEl, info.page.text);
        textEl.hidden = false;
      } else {
        textEl.replaceChildren();
        textEl.hidden = true;
      }
      const acts = Array.isArray(info.page.actions) ? info.page.actions : [];
      if (acts.length > 0) {
        const frag = document.createDocumentFragment();
        for (const act of acts) {
          const btn = node('button', 'ghost-btn compact-btn', info.busy ? '执行中…' : (act.title || act.id));
          btn.type = 'button';
          btn.disabled = info.busy;
          btn.dataset.pluginAction = act.id;
          btn.addEventListener('click', () => {
            void controller.runPluginAction(info.pluginId, act.id);
          });
          frag.append(btn);
        }
        actionsEl.replaceChildren(frag);
        actionsEl.hidden = false;
      } else {
        actionsEl.replaceChildren();
        actionsEl.hidden = true;
      }
    } else {
      card.hidden = true;
    }

    const resWrap = el('plugin-page-result-wrap');
    if (info.enabled && info.lastResult) {
      resWrap.hidden = false;
      el('plugin-page-result-label').textContent = info.lastResult.ok
        ? ('执行结果 · ' + info.lastResult.action)
        : ('执行失败 · ' + info.lastResult.action);
      el('plugin-page-result-pre').textContent = info.lastResult.ok
        ? info.lastResult.text
        : info.lastResult.error;
    } else {
      resWrap.hidden = true;
    }
  }

  const SETTINGS_PURPOSE_SPECS = [
    {
      purpose: 'session',
      title: '新会话默认模型',
      desc: '新建普通会话时自动预填；手动选择或显式选“客户端默认”时以本次选择为准。'
    },
    {
      purpose: 'title',
      title: '标题生成模型',
      desc: '仅配置后生效；普通会话发送首条用户消息时用于生成标题。'
    },
    {
      purpose: 'image',
      title: '生图默认模型',
      desc: '仅保存模型偏好；当前无图像适配器，暂不支持生成图片。'
    }
  ];

  function getSettingsDraft(purpose, savedSlot) {
    const existing = settingsFormDrafts.get(purpose);
    if (existing && existing.dirty) return existing;
    const next = {
      providerId: savedSlot ? savedSlot.providerId : '',
      model: savedSlot && savedSlot.model ? savedSlot.model : '',
      customModel: '',
      dirty: false
    };
    settingsFormDrafts.set(purpose, next);
    return next;
  }

  let codexAddPanelOpen = false;

  function renderSettingsCodexFactory(snap) {
    const panel = el('settings-codex-factory-panel');
    if (!panel) return;
    if (!snap || !snap.capabilities || !snap.capabilities.codexFactorySwitch) {
      panel.hidden = true;
      codexFactoryConfirmOpen = false;
      codexFactoryConfirmTarget = '';
      return;
    }
    if (snap.view !== 'settings') {
      codexFactoryConfirmOpen = false;
      codexFactoryConfirmTarget = '';
    }
    panel.hidden = false;

    const status = snap.codexFactoryStatus || null;
    const loading = Boolean(snap.codexFactoryLoading);
    const switching = Boolean(snap.codexFactorySwitching);
    const items = (status && Array.isArray(status.items) && status.items.length > 0)
      ? status.items
      : ((snap.codexProfiles && Array.isArray(snap.codexProfiles.items)) ? snap.codexProfiles.items : []);
    const currentId = (status && status.accountId) || '';
    const running = Boolean(status && status.running);
    panel.setAttribute('data-running', running ? 'true' : 'false');

    const currentBadge = el('settings-codex-factory-current');
    if (currentBadge) {
      const curItem = items.find(x => x.id === currentId);
      if (currentId) {
        currentBadge.textContent = '当前 ' + ((curItem && curItem.label) || currentId);
        currentBadge.setAttribute('data-tone', 'accent');
      } else if (loading && !status) {
        currentBadge.textContent = '读取中…';
        currentBadge.setAttribute('data-tone', 'muted');
      } else {
        currentBadge.textContent = '未指定';
        currentBadge.setAttribute('data-tone', 'muted');
      }
    }

    const stateBadge = el('settings-codex-factory-badge');
    if (stateBadge) {
      if (switching) {
        stateBadge.textContent = '提交中…';
        stateBadge.setAttribute('data-tone', 'info');
        stateBadge.hidden = false;
      } else if (running) {
        stateBadge.textContent = '推进中…';
        stateBadge.setAttribute('data-tone', 'info');
        stateBadge.hidden = false;
      } else if (status && status.failed > 0) {
        stateBadge.textContent = '失败 ' + status.failed;
        stateBadge.setAttribute('data-tone', 'warn');
        stateBadge.hidden = false;
      } else if (currentId) {
        stateBadge.textContent = '已同步';
        stateBadge.setAttribute('data-tone', 'ok');
        stateBadge.hidden = false;
      } else {
        stateBadge.hidden = true;
      }
    }

    const refreshBtn = el('settings-codex-factory-refresh');
    if (refreshBtn) {
      refreshBtn.disabled = loading || switching;
      refreshBtn.textContent = loading ? '刷新中…' : '刷新';
    }

    const selectEl = el('settings-codex-factory-select');
    const triggerBtn = el('settings-codex-factory-trigger-btn');
    const validIds = new Set(items.map(x => x.id));
    if (!codexFactoryDraftAccount || !validIds.has(codexFactoryDraftAccount)) {
      codexFactoryDraftAccount = validIds.has(currentId) ? currentId : (items[0] ? items[0].id : '');
    }

    if (selectEl) {
      if (loading && !status && items.length === 0) {
        selectEl.replaceChildren(new Option('读取账号中…', ''));
        selectEl.value = '';
        selectEl.disabled = true;
      } else {
        const opts = items.map(item => new Option(
          item.id === currentId ? (item.label + '（当前全厂）') : item.label,
          item.id
        ));
        if (opts.length === 0) opts.push(new Option('暂无可用账号', ''));
        selectEl.replaceChildren(...opts);
        selectEl.value = codexFactoryDraftAccount || '';
        selectEl.disabled = Boolean(switching || (loading && !status) || items.length === 0);
      }
    }

    const sameTarget = Boolean(currentId && codexFactoryDraftAccount && codexFactoryDraftAccount === currentId);
    const hasFailures = Boolean(status && (status.failed > 0 || status.errors.length > 0));
    if (triggerBtn) {
      triggerBtn.disabled = Boolean(
        switching ||
        (loading && !status) ||
        !codexFactoryDraftAccount ||
        !status ||
        !status.expected
      );
      if (switching) {
        triggerBtn.textContent = '提交中…';
      } else if (sameTarget) {
        triggerBtn.textContent = hasFailures ? '重试全厂切换' : '重新应用';
      } else {
        triggerBtn.textContent = '切换全厂';
      }
    }

    const confirmBox = el('settings-codex-factory-confirm');
    const confirmText = el('settings-codex-factory-confirm-text');
    const confirmBtn = el('settings-codex-factory-confirm-btn');
    const cancelBtn = el('settings-codex-factory-cancel-btn');
    if (confirmBox) {
      const showConfirm = Boolean(
        codexFactoryConfirmOpen &&
        codexFactoryConfirmTarget &&
        validIds.has(codexFactoryConfirmTarget) &&
        status &&
        status.expected &&
        !switching
      );
      if (!showConfirm) {
        confirmBox.hidden = true;
      } else {
        const tItem = items.find(x => x.id === codexFactoryConfirmTarget);
        const tLabel = (tItem && tItem.label) || codexFactoryConfirmTarget;
        if (confirmText) {
          confirmText.textContent = codexFactoryConfirmTarget === currentId
            ? ('确认重新将全厂同步至「' + tLabel + '」？将重试未完成项，新建默认与跟随项保持同步，已固定项不变。')
            : ('确认将全厂切换至「' + tLabel + '」？新建默认与跟随项一起切；空闲立即切，忙碌项结束后自动切；已固定项不变。');
        }
        if (confirmBtn) confirmBtn.disabled = switching;
        if (cancelBtn) cancelBtn.disabled = switching;
        confirmBox.hidden = false;
      }
    }

    const statsEl = el('settings-codex-factory-stats');
    if (statsEl) {
      const showStats = Boolean(
        status && (
          status.accountId ||
          status.running ||
          status.applied > 0 ||
          status.waiting > 0 ||
          status.pinned > 0 ||
          status.failed > 0
        )
      );
      if (!showStats) {
        statsEl.hidden = true;
        statsEl.replaceChildren();
      } else {
        const frag = document.createDocumentFragment();
        const addStat = (label, value, tone) => {
          const pill = node('span', 'codex-factory-stat', label + ' ' + String(value));
          pill.setAttribute('data-tone', tone);
          frag.append(pill);
        };
        addStat('已切换', status.applied, status.applied > 0 ? 'ok' : 'muted');
        addStat('等待空闲', status.waiting, status.waiting > 0 ? 'info' : 'muted');
        addStat('已固定', status.pinned, 'muted');
        addStat('失败', status.failed, status.failed > 0 ? 'error' : 'muted');
        statsEl.replaceChildren(frag);
        statsEl.hidden = false;
      }
    }

    const noticeEl = el('settings-codex-factory-notice');
    if (noticeEl) {
      if (snap.codexFactoryNotice && !snap.codexFactoryError) {
        noticeEl.textContent = snap.codexFactoryNotice;
        noticeEl.hidden = false;
      } else {
        noticeEl.hidden = true;
      }
    }

    const errEl = el('settings-codex-factory-error');
    if (errEl) {
      if (snap.codexFactoryError) {
        errEl.textContent = snap.codexFactoryError.message || '全厂切换操作失败。';
        errEl.hidden = false;
      } else {
        errEl.hidden = true;
      }
    }

    const errorsBox = el('settings-codex-factory-errors-box');
    const errorsTitle = el('settings-codex-factory-errors-title');
    const errorsList = el('settings-codex-factory-errors-list');
    const retryBtn = el('settings-codex-factory-retry-btn');
    if (errorsBox && errorsList) {
      if (status && (status.errors.length > 0 || status.failed > 0)) {
        const failCount = Math.max(status.failed, status.errors.length);
        if (errorsTitle) errorsTitle.textContent = '切换失败项（' + failCount + '）';
        if (retryBtn) {
          retryBtn.hidden = !status.accountId;
          retryBtn.disabled = Boolean(switching || !status.accountId || !status.expected);
          retryBtn.textContent = switching ? '重试中…' : '重试';
        }
        const frag = document.createDocumentFragment();
        for (const errItem of status.errors) {
          const li = node('li', 'codex-factory-error-item');
          li.append(
            node('span', 'codex-factory-error-label', errItem.label),
            node('span', 'codex-factory-error-reason', errItem.reason)
          );
          frag.append(li);
        }
        errorsList.replaceChildren(frag);
        errorsBox.hidden = false;
      } else {
        errorsBox.hidden = true;
        errorsList.replaceChildren();
      }
    }
  }

  function renderSettingsCodexProfiles(snap) {
    const section = el('settings-codex-profiles-section');
    if (!section) return;
    const hasProfiles = Boolean(snap.capabilities && snap.capabilities.codexAccounts);
    const hasFactory = Boolean(snap.capabilities && snap.capabilities.codexFactorySwitch);
    if (!hasProfiles && !hasFactory) {
      section.hidden = true;
      return;
    }
    section.hidden = false;

    const canLogin = Boolean(snap.capabilities.codexAccountLogin);
    const loginPending = snap.codexLoginPending || null;

    const hintEl = el('settings-codex-profiles-hint');
    if (hintEl) {
      const canSwitch = Boolean(snap.capabilities.codexAccountSwitch);
      let scopeHint = '默认账号仅用于新建 Codex 会话，修改默认不会自动改动已有会话';
      if (hasFactory) {
        scopeHint = '「全厂切换」同步新建默认与跟随项（空闲即切，忙碌项结束后切，已固定项不变）；下方「新建默认」仅用于新建会话';
      } else if (canSwitch) {
        scopeHint = '默认账号仅用于新建 Codex 会话，修改默认不影响已有会话或员工（单个 Codex 会话/员工可在各自设置中手动切号）';
      }
      hintEl.textContent = canLogin
        ? scopeHint + '；新账号通过本机系统浏览器完成官方登录。'
        : scopeHint + '；新增或登录请在本机 CLI 完成。';
    }

    renderSettingsCodexFactory(snap);

    if (!hasProfiles) {
      for (const id of [
        'settings-codex-add-btn',
        'settings-codex-add-panel',
        'settings-codex-login-status',
        'settings-codex-profiles-refresh',
        'settings-codex-profiles-error',
        'settings-codex-default-row',
        'settings-codex-profiles-list'
      ]) {
        const nodeEl = el(id);
        if (nodeEl) nodeEl.hidden = true;
      }
      return;
    }
    const profilesRefresh = el('settings-codex-profiles-refresh');
    if (profilesRefresh) profilesRefresh.hidden = false;

    const defaultLabel = el('settings-codex-default-label');
    const defaultHint = el('settings-codex-default-hint');
    if (defaultLabel) {
      defaultLabel.textContent = hasFactory ? '新建默认账号' : '默认 Codex 账号';
    }
    if (defaultHint) {
      defaultHint.textContent = hasFactory
        ? '仅新建 Codex 会话选择“跟随默认”时生效，不触发全厂切换'
        : '新建 Codex 会话选择“跟随默认”时生效';
    }

    const addBtn = el('settings-codex-add-btn');
    if (addBtn) {
      addBtn.hidden = !canLogin;
      addBtn.disabled = Boolean(loginPending);
      addBtn.textContent = (loginPending && loginPending.mode === 'create') ? '登录中…' : '添加账号';
    }

    const addPanel = el('settings-codex-add-panel');
    if (addPanel) {
      if (!canLogin) codexAddPanelOpen = false;
      addPanel.hidden = !canLogin || !codexAddPanelOpen;
      const addInput = el('settings-codex-add-label');
      const addSubmit = el('settings-codex-add-submit');
      const addCancel = el('settings-codex-add-cancel');
      if (addInput) addInput.disabled = Boolean(loginPending);
      if (addSubmit) {
        addSubmit.disabled = Boolean(loginPending);
        addSubmit.textContent = (loginPending && loginPending.mode === 'create') ? '等待浏览器登录…' : '打开官方登录';
      }
      if (addCancel) addCancel.disabled = Boolean(loginPending);
    }

    const loginStatusEl = el('settings-codex-login-status');
    const loginSpinnerEl = el('settings-codex-login-spinner');
    const loginStatusTextEl = el('settings-codex-login-status-text');
    if (loginStatusEl && loginStatusTextEl) {
      if (loginPending) {
        loginStatusEl.hidden = false;
        loginStatusEl.setAttribute('data-tone', 'info');
        if (loginSpinnerEl) loginSpinnerEl.hidden = false;
        loginStatusTextEl.textContent = `正在本机浏览器完成「${loginPending.label}」官方登录… 可自由切换其他页面`;
      } else if (snap.codexLoginNotice) {
        loginStatusEl.hidden = false;
        loginStatusEl.setAttribute('data-tone', 'ok');
        if (loginSpinnerEl) loginSpinnerEl.hidden = true;
        loginStatusTextEl.textContent = snap.codexLoginNotice;
      } else {
        loginStatusEl.hidden = true;
      }
    }

    const refreshBtn = el('settings-codex-profiles-refresh');
    if (refreshBtn) {
      refreshBtn.disabled = Boolean(snap.codexProfilesLoading || snap.codexProfilesSavingId);
      refreshBtn.textContent = snap.codexProfilesLoading ? '刷新中…' : '刷新账号';
    }

    const errBox = el('settings-codex-profiles-error');
    const retryBtn = el('settings-codex-profiles-retry');
    const activeErr = snap.codexLoginError || snap.codexProfilesError;
    if (errBox) {
      if (activeErr) {
        el('settings-codex-profiles-error-text').textContent = activeErr.message || '操作失败。';
        errBox.hidden = false;
      } else {
        errBox.hidden = true;
      }
    }
    if (retryBtn) {
      const showProfileRetry = Boolean(snap.codexProfilesError && !snap.codexLoginError);
      retryBtn.hidden = !showProfileRetry;
      retryBtn.disabled = Boolean(snap.codexProfilesLoading || snap.codexProfilesSavingId);
    }

    const profiles = snap.codexProfiles || { items: [], defaultId: '' };
    const items = Array.isArray(profiles.items) ? profiles.items : [];
    const defaultId = profiles.defaultId || '';
    const quotas = snap.codexProfileQuotas || {};

    const defaultRow = el('settings-codex-default-row');
    const defaultSelect = el('settings-codex-default-select');
    if (defaultRow && defaultSelect) {
      if (items.length > 0) {
        defaultRow.hidden = false;
        const opts = items.map(item => new Option(item.label, item.id));
        defaultSelect.replaceChildren(...opts);
        if (defaultId && items.some(x => x.id === defaultId)) {
          defaultSelect.value = defaultId;
        }
        defaultSelect.disabled = Boolean(snap.codexProfilesSavingId || snap.codexProfilesLoading);
      } else {
        defaultRow.hidden = true;
        defaultSelect.replaceChildren();
      }
    }

    const listEl = el('settings-codex-profiles-list');
    if (!listEl) return;

    if (snap.codexProfilesLoading && !snap.codexProfilesLoaded) {
      listEl.hidden = false;
      const row = node('div', 'settings-opening-row');
      row.append(node('span', 'settings-opening-desc', '正在读取本机 Codex 账号…'));
      listEl.replaceChildren(row);
      return;
    }

    if (items.length === 0) {
      if (!snap.codexProfilesLoaded || snap.codexProfilesError) {
        listEl.hidden = true;
        listEl.replaceChildren();
        return;
      }
      listEl.hidden = false;
      const row = node('div', 'settings-opening-row');
      row.append(node('span', 'settings-opening-desc', '尚未发现可用 Codex 账号，请先在本机 CLI 登录。'));
      listEl.replaceChildren(row);
      return;
    }

    listEl.hidden = false;

    const frag = document.createDocumentFragment();
    for (const item of items) {
      const isDefault = item.id === defaultId;
      const isSaving = snap.codexProfilesSavingId === item.id;
      const qEntry = quotas[item.id] || null;

      const row = node('div', 'settings-opening-row codex-profile-row');
      row.dataset.codexProfileId = item.id;

      const copy = node('div', 'settings-opening-copy');
      const head = node('div', 'codex-profile-head');
      head.append(node('span', 'settings-opening-label', item.label));
      if (isDefault) {
        const badge = node('span', 'ws-badge ws-badge-xs', '默认');
        badge.setAttribute('data-tone', 'accent');
        head.append(badge);
      }
      copy.append(head);

      const quotaWrap = node('div', 'codex-quota-lines');
      if (qEntry && qEntry.loading && !qEntry.data) {
        const line = node('span', 'codex-quota-line', '正在查询独立额度…');
        line.setAttribute('data-tone', 'muted');
        quotaWrap.append(line);
      } else if (qEntry && qEntry.data) {
        const summary = fmt.formatCodexProfileQuotaSummary(qEntry.data);
        const lines = summary.lines.length > 0 ? summary.lines : [summary.text];
        for (const textLine of lines) {
          const lineEl = node('span', 'codex-quota-line', textLine);
          lineEl.setAttribute('data-tone', summary.tone);
          quotaWrap.append(lineEl);
        }
        if (qEntry.error) {
          const errLine = node('span', 'codex-quota-line', qEntry.error.message || '刷新失败，保留上次结果');
          errLine.setAttribute('data-tone', 'warn');
          quotaWrap.append(errLine);
        }
      } else if (qEntry && qEntry.error) {
        const errLine = node('span', 'codex-quota-line', qEntry.error.message || '暂不可用');
        errLine.setAttribute('data-tone', 'error');
        quotaWrap.append(errLine);
      } else {
        const idle = node('span', 'codex-quota-line', '独立额度未查询');
        idle.setAttribute('data-tone', 'muted');
        quotaWrap.append(idle);
      }
      copy.append(quotaWrap);

      const actions = node('div', 'codex-profile-actions');
      if (canLogin && fmt.canLoginCodexProfile(item, qEntry)) {
        const isLoggingThis = Boolean(loginPending && loginPending.mode === 'existing' && loginPending.id === item.id);
        const loginBtn = node('button', 'primary-btn compact-btn', isLoggingThis ? '登录中…' : '登录');
        loginBtn.type = 'button';
        loginBtn.dataset.codexLoginBtn = item.id;
        loginBtn.disabled = Boolean(loginPending);
        loginBtn.addEventListener('click', () => {
          void controller.loginCodexProfile({ id: item.id });
        });
        actions.append(loginBtn);
      }
      const quotaBtn = node(
        'button',
        'ghost-btn compact-btn',
        (qEntry && qEntry.loading) ? '查询中…' : (qEntry && qEntry.data ? '刷新额度' : '查额度')
      );
      quotaBtn.type = 'button';
      quotaBtn.dataset.codexQuotaBtn = item.id;
      quotaBtn.disabled = Boolean(qEntry && qEntry.loading);
      quotaBtn.addEventListener('click', () => {
        void controller.loadCodexProfileQuota(item.id, { silent: false });
      });
      actions.append(quotaBtn);

      if (!isDefault) {
        const defBtn = node('button', 'subtle-btn compact-btn', isSaving ? '设置中…' : '设为默认');
        defBtn.type = 'button';
        defBtn.dataset.codexSetDefaultBtn = item.id;
        defBtn.disabled = Boolean(snap.codexProfilesSavingId || snap.codexProfilesLoading);
        defBtn.addEventListener('click', () => {
          void controller.setDefaultCodexProfile(item.id);
        });
        actions.append(defBtn);
      }

      row.append(copy, actions);
      frag.append(row);
    }
    listEl.replaceChildren(frag);
  }

  function renderSettingsView(snap) {
    renderSettingsCodexProfiles(snap);
    const quotas=el('settings-account-quota');
    if(quotas)quotas.hidden=typeof window.oxDesktop?.accounts?.quota!=='function';
    const refBtn = el('settings-refresh-btn');
    refBtn.disabled = snap.settingsLoading || snap.openingPrefsLoading || snap.fileAccessLoading || Boolean(snap.settingsSavingPurpose) || Boolean(snap.openingPrefsSaving) || Boolean(snap.fileAccessSaving);
    refBtn.dataset.loading = (snap.settingsLoading || snap.openingPrefsLoading || snap.fileAccessLoading) ? 'true' : 'false';

    // 0. Operator-Only Local File Read Access (Allow / Revoke)
    const fileAccessSection = el('settings-file-access-section');
    if (fileAccessSection) {
      if (snap.hasFileAccessFeature) {
        fileAccessSection.hidden = false;
        const meta = snap.fileAccessMeta || fmt.fileAccessMeta(snap.fileAccessMode);
        const savingAccess = Boolean(snap.fileAccessSaving);
        const badge = el('settings-file-access-badge');
        badge.textContent = meta.label;
        badge.setAttribute('data-tone', meta.tone);
        badge.dataset.mode = meta.mode;

        const allowBtn = el('settings-file-access-allow-btn');
        const revokeBtn = el('settings-file-access-revoke-btn');
        allowBtn.hidden = meta.allowed;
        revokeBtn.hidden = !meta.allowed;
        allowBtn.disabled = savingAccess || snap.fileAccessLoading;
        revokeBtn.disabled = savingAccess || snap.fileAccessLoading;
        allowBtn.textContent = snap.fileAccessSaving === 'request' ? '处理中…' : '允许';
        revokeBtn.textContent = snap.fileAccessSaving === 'revoke' ? '处理中…' : '撤销';

        const faErrBox = el('settings-file-access-error');
        if (snap.fileAccessError) {
          el('settings-file-access-error-text').textContent = snap.fileAccessError.message;
          faErrBox.hidden = false;
        } else {
          faErrBox.hidden = true;
        }
      } else {
        fileAccessSection.hidden = true;
      }
    }

    // 1. Link Opening Preferences (web / files -> tab | system)
    const openingSection = el('settings-opening-section');
    if (snap.hasOpeningSettingsFeature) {
      openingSection.hidden = false;
      const prefs = snap.openingPrefs || fmt.normalizeOpeningPrefs(null);
      const savingOpen = Boolean(snap.openingPrefsSaving);

      const webTabBtn = el('settings-opening-web-tab');
      const webSysBtn = el('settings-opening-web-system');
      webTabBtn.setAttribute('aria-checked', prefs.web === 'tab' ? 'true' : 'false');
      webTabBtn.tabIndex = prefs.web === 'tab' ? 0 : -1;
      webTabBtn.disabled = savingOpen;
      webSysBtn.setAttribute('aria-checked', prefs.web === 'system' ? 'true' : 'false');
      webSysBtn.tabIndex = prefs.web === 'system' ? 0 : -1;
      webSysBtn.disabled = savingOpen;

      const filesTabBtn = el('settings-opening-files-tab');
      const filesSysBtn = el('settings-opening-files-system');
      filesTabBtn.setAttribute('aria-checked', prefs.files === 'tab' ? 'true' : 'false');
      filesTabBtn.tabIndex = prefs.files === 'tab' ? 0 : -1;
      filesTabBtn.disabled = savingOpen;
      filesSysBtn.setAttribute('aria-checked', prefs.files === 'system' ? 'true' : 'false');
      filesSysBtn.tabIndex = prefs.files === 'system' ? 0 : -1;
      filesSysBtn.disabled = savingOpen;

      const openErrBox = el('settings-opening-error');
      if (snap.openingPrefsError) {
        el('settings-opening-error-text').textContent = snap.openingPrefsError.message;
        openErrBox.hidden = false;
      } else {
        openErrBox.hidden = true;
      }
    } else {
      openingSection.hidden = true;
    }

    // 2. Remembered Auto-Approve Rules (Compact Chips)
    const approvalsSection = el('settings-approvals-section');
    if (approvalsSection) {
      const rules = Array.isArray(snap.approvalRules) ? snap.approvalRules : [];
      if (snap.capabilities && snap.capabilities.approvals && rules.length > 0) {
        approvalsSection.hidden = false;
        const titleEl = el('settings-approvals-title');
        if (titleEl) titleEl.textContent = '已记住的自动通过（' + rules.length + '）';
        const listEl = el('settings-approvals-list');
        if (listEl) {
          const expanded = listEl.dataset.expanded === 'true';
          const limit = expanded ? rules.length : 8;
          const visibleRules = rules.slice(0, limit);
          const chipWrap = node('div', 'approval-rules-chips');
          for (const rule of visibleRules) {
            const displayLabel = fmt.formatApprovalRuleLabel(rule.key, rule.label);
            const chip = node('span', 'approval-rule-chip');
            chip.title = displayLabel + '（' + rule.key + '）';
            chip.append(node('span', 'approval-rule-chip-text', displayLabel));
            const removeBtn = node('button', 'approval-rule-chip-remove', '×');
            removeBtn.type = 'button';
            removeBtn.setAttribute('aria-label', '撤销自动通过：' + displayLabel);
            removeBtn.title = '撤销「' + displayLabel + '」';
            removeBtn.addEventListener('click', () => {
              void controller.revokeApprovalRule(rule.key);
            });
            chip.append(removeBtn);
            chipWrap.append(chip);
          }
          if (rules.length > 8) {
            const toggleBtn = node(
              'button',
              'approval-rules-toggle-btn',
              expanded ? '收起' : ('展开其余 ' + (rules.length - 8) + ' 项')
            );
            toggleBtn.type = 'button';
            toggleBtn.addEventListener('click', () => {
              listEl.dataset.expanded = expanded ? 'false' : 'true';
              if (lastSnapshot) renderSettingsView(lastSnapshot);
            });
            chipWrap.append(toggleBtn);
          }
          listEl.replaceChildren(chipWrap);
        }
      } else {
        approvalsSection.hidden = true;
      }
    }

    const errBox = el('settings-error');
    if (snap.settingsError) {
      el('settings-error-text').textContent = snap.settingsError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    el('settings-loading').hidden = !snap.settingsLoading;

    const grid = el('settings-models-grid');
    const frag = document.createDocumentFragment();
    const modelsCfg = snap.settingsModels || fmt.normalizeSettingsModels(null);

    for (const spec of SETTINGS_PURPOSE_SPECS) {
      const saved = modelsCfg[spec.purpose] || null;
      const draft = getSettingsDraft(spec.purpose, saved);
      const savingThis = snap.settingsSavingPurpose === spec.purpose;
      const anySaving = Boolean(snap.settingsSavingPurpose);

      const card = node('article', 'settings-card');
      card.dataset.settingsPurpose = spec.purpose;

      const head = node('div', 'settings-card-head');
      const titleRow = node('div', 'settings-card-title-row');
      titleRow.append(node('h2', 'provider-card-name', spec.title));
      if (spec.purpose === 'image' && !modelsCfg.imageAdapter) {
        const noImg = node('span', 'badge', '无图像适配器');
        noImg.setAttribute('data-tone', 'muted');
        titleRow.append(noImg);
      }
      head.append(titleRow);

      const savedBadge = node(
        'span',
        'badge',
        saved
          ? (fmt.providerDisplayName(saved.providerId, snap.providers) + ' · ' + fmt.formatSessionModelLabel(saved.model))
          : '未设置'
      );
      savedBadge.setAttribute('data-tone', saved ? 'info' : 'muted');
      savedBadge.dataset.settingsSavedBadge = spec.purpose;
      head.append(savedBadge);

      const desc = node('p', 'settings-card-desc', spec.desc);
      card.append(head, desc);

      const fields = node('div', 'settings-fields');

      // Provider select (reuse providers.list)
      const provGroup = node('div', 'field-group');
      const provId = 'settings-provider-' + spec.purpose;
      const provLabel = node('label', 'field-label', '客户端');
      provLabel.htmlFor = provId;
      const provSelect = node('select', 'select-input');
      provSelect.id = provId;
      provSelect.dataset.settingsProvider = spec.purpose;
      provSelect.disabled = anySaving;

      const provCandidates = spec.purpose === 'image'
        ? snap.providers.filter(p => p && p.found)
        : snap.chatProviders;
      const provOpts = [new Option('未设置', '')];
      for (const p of provCandidates) {
        provOpts.push(new Option(p.name, p.id));
      }
      if (draft.providerId && !provOpts.some(o => o.value === draft.providerId)) {
        provOpts.push(new Option(fmt.providerDisplayName(draft.providerId, snap.providers), draft.providerId));
      }
      provSelect.replaceChildren(...provOpts);
      provSelect.value = draft.providerId;
      provSelect.addEventListener('change', () => {
        const nextPid = provSelect.value;
        settingsFormDrafts.set(spec.purpose, {
          providerId: nextPid,
          model: '',
          customModel: '',
          dirty: true
        });
        if (nextPid && snap.capabilities.providerModels) {
          void controller.loadProviderModels(nextPid);
        }
        renderSettingsView(lastSnapshot || snap);
      });
      provGroup.append(provLabel, provSelect);

      // Model select (reuse providers.models)
      const modGroup = node('div', 'field-group');
      const modId = 'settings-model-' + spec.purpose;
      const modLabel = node('label', 'field-label', '模型');
      modLabel.htmlFor = modId;
      const modSelect = node('select', 'select-input');
      modSelect.id = modId;
      modSelect.dataset.settingsModel = spec.purpose;
      modSelect.disabled = anySaving || !draft.providerId;

      const entry = draft.providerId && snap.modelsByProvider ? snap.modelsByProvider[draft.providerId] : null;
      const modOpts = [new Option(fmt.CLIENT_DEFAULT_MODEL_LABEL, '')];
      if (entry && entry.status === 'ready') {
        for (const item of entry.items) {
          if (item && item.id) modOpts.push(new Option(item.label || item.id, item.id));
        }
        if (entry.allowCustom) {
          modOpts.push(new Option('自定义模型…', CUSTOM_MODEL_SENTINEL));
        }
      }

      let selectedModelVal = draft.model;
      let customVal = draft.customModel || '';
      if (selectedModelVal && selectedModelVal !== CUSTOM_MODEL_SENTINEL && !modOpts.some(o => o.value === selectedModelVal)) {
        if (entry && entry.status === 'ready' && entry.allowCustom) {
          customVal = selectedModelVal;
          selectedModelVal = CUSTOM_MODEL_SENTINEL;
        } else {
          modOpts.push(new Option(selectedModelVal, selectedModelVal));
        }
      }
      modSelect.replaceChildren(...modOpts);
      modSelect.value = modOpts.some(o => o.value === selectedModelVal) ? selectedModelVal : '';
      modSelect.addEventListener('change', () => {
        const cur = settingsFormDrafts.get(spec.purpose) || draft;
        settingsFormDrafts.set(spec.purpose, {
          providerId: cur.providerId,
          model: modSelect.value,
          customModel: modSelect.value === CUSTOM_MODEL_SENTINEL ? cur.customModel : '',
          dirty: true
        });
        renderSettingsView(lastSnapshot || snap);
      });
      modGroup.append(modLabel, modSelect);

      const isCustom = modSelect.value === CUSTOM_MODEL_SENTINEL;
      const customWrap = node('div', 'custom-model-wrap');
      customWrap.hidden = !isCustom;
      const customInput = node('input', 'text-input');
      customInput.type = 'text';
      customInput.maxLength = fmt.MODEL_MAX;
      customInput.placeholder = '输入自定义模型名称';
      customInput.setAttribute('aria-label', spec.title + '自定义模型名称');
      customInput.value = customVal;
      customInput.disabled = anySaving;
      customInput.dataset.settingsCustomModel = spec.purpose;
      customInput.addEventListener('input', () => {
        const cur = settingsFormDrafts.get(spec.purpose) || draft;
        settingsFormDrafts.set(spec.purpose, {
          providerId: cur.providerId,
          model: CUSTOM_MODEL_SENTINEL,
          customModel: customInput.value,
          dirty: true
        });
      });
      customWrap.append(customInput);
      modGroup.append(customWrap);

      fields.append(provGroup, modGroup);
      card.append(fields);

      const actions = node('div', 'settings-card-actions');
      const saveBtn = node('button', 'primary-btn compact-btn', savingThis ? '保存中…' : '保存');
      saveBtn.type = 'button';
      saveBtn.disabled = anySaving;
      saveBtn.dataset.settingsSave = spec.purpose;
      saveBtn.addEventListener('click', async () => {
        const pid = provSelect.value || null;
        let modelVal = null;
        if (pid) {
          if (modSelect.value === CUSTOM_MODEL_SENTINEL) {
            const check = fmt.validateCustomModel(customInput.value);
            if (!check.ok) {
              controller.setNotice(check.error, 'warn');
              customInput.focus();
              return;
            }
            modelVal = check.trimmed;
          } else {
            modelVal = modSelect.value || null;
          }
        }
        const res = await controller.setSettingsModel({ purpose: spec.purpose, providerId: pid, model: modelVal });
        if (res && res.ok) {
          settingsFormDrafts.delete(spec.purpose);
          controller.setNotice('已保存「' + spec.title + '」。', 'ok');
          renderSettingsView(lastSnapshot || snap);
        }
      });

      const clearBtn = node('button', 'ghost-btn compact-btn', '清除');
      clearBtn.type = 'button';
      clearBtn.disabled = anySaving || (!saved && !draft.providerId);
      clearBtn.dataset.settingsClear = spec.purpose;
      clearBtn.addEventListener('click', async () => {
        const res = await controller.setSettingsModel({ purpose: spec.purpose, providerId: null, model: null });
        if (res && res.ok) {
          settingsFormDrafts.delete(spec.purpose);
          controller.setNotice('已清除「' + spec.title + '」。', 'info');
          renderSettingsView(lastSnapshot || snap);
        }
      });

      actions.append(saveBtn, clearBtn);
      card.append(actions);
      frag.append(card);
    }

    grid.replaceChildren(frag);
  }

  const SVG_NS = 'http:' + '//www.w3.org/2000/svg';

  function svgNode(tag, className, attrs = {}) {
    const e = document.createElementNS(SVG_NS, tag);
    if (className) e.setAttribute('class', className);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) e.setAttribute(k, String(v));
    }
    return e;
  }

  function createUsageMetricTile({ key, label, rawVal, totalVal, inputVal, available, stateName, unitMode }) {
    const box = node('div', 'usage-metric-tile');
    box.dataset.metricKey = key;

    const top = node('div', 'usage-metric-top');
    const labelWrap = node('span', 'usage-metric-label-wrap');
    const dot = node('span', 'usage-legend-dot');
    dot.dataset.series = key;
    dot.setAttribute('aria-hidden', 'true');
    labelWrap.append(dot, node('span', 'usage-metric-label', label));
    top.append(labelWrap, node('span', 'usage-metric-unit', 'Tokens'));

    const measured = Boolean(available && fmt.isMeasuredTokenCount(rawVal));
    const primaryText = measured
      ? fmt.formatUsageCompact(rawVal, { withUnit: false })
      : '—';
    const valEl = node('strong', 'usage-metric-val', primaryText);
    if (measured) {
      valEl.title = fmt.formatUsageExact(rawVal, { withUnit: true });
    }

    let subText = '未计量';
    if (!available) {
      subText = stateName === 'loading' ? '分项读取中…' : '离线 / 未计量';
    } else if (measured) {
      if (key === 'cached') {
        subText = (fmt.isMeasuredTokenCount(inputVal) && inputVal > 0)
          ? ('含于输入 ' + fmt.formatUsageShare(rawVal, inputVal))
          : '含于输入';
      } else if (key !== 'total' && fmt.isMeasuredTokenCount(totalVal) && totalVal > 0) {
        subText = '占比 ' + fmt.formatUsageShare(rawVal, totalVal);
      } else {
        subText = key === 'total' ? '当日总计' : 'Tokens';
      }
    }
    const subEl = node('span', 'usage-metric-sub', subText);

    box.append(top, valEl, subEl);
    return box;
  }

  function createUsageCompositionCard({ title, totals, available, unitMode }) {
    const card = node('div', 'usage-composition-card');
    const head = node('div', 'usage-comp-head');
    head.append(node('span', 'usage-comp-title', title));

    const parts = available && totals
      ? fmt.decomposeUsageTokens(totals)
      : fmt.decomposeUsageTokens(null);
    const denom = parts.effectiveTotal;
    const hasSplitInput = parts.input !== null && parts.cached !== null;

    const legend = node('div', 'usage-legend-row');
    const legendSpecs = hasSplitInput
      ? [
        { key: 'input', label: '非缓存输入', val: parts.uncachedInput },
        { key: 'cached', label: '缓存（含于输入）', val: parts.cachedSeg },
        { key: 'output', label: '输出', val: parts.output }
      ]
      : [
        { key: 'input', label: '输入', val: parts.input },
        { key: 'output', label: '输出', val: parts.output },
        { key: 'cached', label: '缓存', val: parts.cached }
      ];
    for (const sp of legendSpecs) {
      const item = node('span', 'usage-legend-item');
      const dot = node('span', 'usage-legend-dot');
      dot.dataset.series = sp.key;
      const valStr = sp.val !== null
        ? (fmt.formatUsageTokens(sp.val, { mode: unitMode, withUnit: false }) + ' (' + fmt.formatUsageShare(sp.val, denom) + ')')
        : '—';
      item.append(dot, node('span', '', sp.label + ' ' + valStr));
      legend.append(item);
    }
    head.append(legend);

    const svg = svgNode('svg', 'usage-comp-svg', {
      viewBox: '0 0 600 10',
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': title,
      'data-denom': denom,
      'data-uncached-input': parts.uncachedInput,
      'data-cached': parts.cachedSeg,
      'data-output': parts.outputSeg
    });
    svg.append(svgNode('rect', 'chart-track-bg', { x: 0, y: 0, width: 600, height: 10 }));

    if (denom > 0) {
      const barSpecs = [
        { key: 'input', val: parts.uncachedInput },
        { key: 'cached', val: parts.cachedSeg },
        { key: 'output', val: parts.outputSeg }
      ];
      let cum = 0;
      let curX = 0;
      for (const sp of barSpecs) {
        if (sp.val > 0 && curX < 600) {
          const nextCum = cum + sp.val;
          const targetEnd = Math.min(600, Math.round((nextCum / denom) * 600));
          const w = Math.min(600 - curX, Math.max(2, targetEnd - curX));
          if (w > 0) {
            svg.append(svgNode('rect', 'chart-bar-' + sp.key, {
              x: curX,
              y: 0,
              width: w,
              height: 10
            }));
            curX += w;
          }
          cum = nextCum;
        }
      }
      if (parts.segmentSum === 0 && denom > 0) {
        svg.append(svgNode('rect', 'chart-bar-total', { x: 0, y: 0, width: 600, height: 10 }));
      }
    }

    card.append(head, svg);
    return card;
  }

  function createUsageCellValueNode(val, unitMode, isStrong = false) {
    const td = node('td', 'usage-col-num' + (isStrong ? ' usage-col-strong' : ''));
    if (!fmt.isMeasuredTokenCount(val)) {
      td.textContent = '—';
      return td;
    }
    const compact = fmt.formatUsageCompact(val, { withUnit: false });
    const raw = fmt.formatUsageNumber(val);
    td.title = raw + ' Tokens';
    td.append(node('span', 'usage-cell-primary', compact));
    return td;
  }

  function buildUsageTrendChartPanel(snap, trendRows, trendMeta) {
    const panel = node('div', 'usage-chart-panel');
    panel.id = 'usage-trend-chart-panel';

    const head = node('div', 'usage-chart-head');
    const titleWrap = node('div', 'usage-chart-title-wrap');
    titleWrap.append(
      node('h3', 'usage-sub-title', '近 ' + snap.usageDays + ' 日 Token 趋势图'),
      node('span', 'usage-chart-note', '按日叠加非缓存输入 / 缓存 / 输出与总计折线（缓存已含于输入）· 点击柱体查看单日详情')
    );
    const legend = node('div', 'usage-legend-row');
    for (const [key, label] of [['input', '非缓存输入'], ['cached', '缓存（含于输入）'], ['output', '输出'], ['total', '总计趋势']]) {
      const item = node('span', 'usage-legend-item');
      const dot = node('span', 'usage-legend-dot');
      dot.dataset.series = key;
      item.append(dot, node('span', '', label));
      legend.append(item);
    }
    head.append(titleWrap, legend);

    const stage = node('div', 'usage-chart-stage');
    stage.id = 'usage-trend-chart-stage';

    const svg = svgNode('svg', 'usage-trend-svg', {
      id: 'usage-trend-svg',
      viewBox: '0 0 720 196',
      role: 'img',
      'aria-label': '近 ' + snap.usageDays + ' 日工厂 Token 用量趋势图'
    });

    const padLeft = 58;
    const padRight = 18;
    const padTop = 20;
    const plotW = 720 - padLeft - padRight;
    const plotH = 144;
    const baseY = padTop + plotH;

    // Sort trend rows chronologically left-to-right for the chart
    const chronological = trendRows.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
    const decomposedRows = chronological.map(r => fmt.decomposeUsageTokens(r));
    const rowTotals = decomposedRows.map(p => p.effectiveTotal);
    const peak = chronological.length > 0 ? Math.max(1, ...rowTotals) : 0;
    svg.setAttribute('data-peak', String(peak));

    // 4 Reference Gridlines (Fixed geometry in every state)
    const levels = [1, 0.66, 0.33, 0];
    for (const ratio of levels) {
      const y = Math.round(baseY - plotH * ratio);
      svg.append(svgNode('line', ratio === 0 ? 'chart-base-line' : 'chart-grid-line', {
        x1: padLeft,
        x2: 720 - padRight,
        y1: y,
        y2: y
      }));
      const tickText = peak > 0
        ? fmt.formatUsageCompact(Math.round(peak * ratio), { withUnit: false })
        : (ratio === 0 ? '0' : '—');
      const lbl = svgNode('text', 'chart-axis-text', {
        x: padLeft - 8,
        y: y + 4,
        'text-anchor': 'end'
      });
      lbl.textContent = tickText;
      svg.append(lbl);
    }

    const selectedDate = (snap.usageSelectedTrendDate && chronological.some(r => r.date === snap.usageSelectedTrendDate))
      ? snap.usageSelectedTrendDate
      : (chronological.length > 0 ? chronological[chronological.length - 1].date : '');

    if (chronological.length > 0) {
      const count = chronological.length;
      const slotW = plotW / count;
      const barW = Math.min(44, Math.max(10, Math.floor(slotW * 0.46)));
      const linePoints = [];

      chronological.forEach((row, idx) => {
        const cx = Math.round(padLeft + slotW * (idx + 0.5));
        const barX = Math.round(cx - barW / 2);
        const isSelected = row.date === selectedDate;
        const parts = decomposedRows[idx];
        const tot = parts.effectiveTotal;

        const g = svgNode('g', 'chart-day-group', {
          'data-trend-date': row.date || '',
          'data-selected': isSelected ? 'true' : 'false',
          'data-effective-total': tot,
          'data-uncached-input': parts.uncachedInput,
          'data-cached': parts.cachedSeg,
          'data-output': parts.outputSeg
        });

        const hit = svgNode('rect', 'chart-hit-rect', {
          x: Math.round(padLeft + slotW * idx + 2),
          y: padTop - 10,
          width: Math.max(8, Math.round(slotW - 4)),
          height: plotH + 34,
          rx: 6
        });
        g.append(hit);

        let cum = 0;
        let curBottom = baseY;
        const drawSeg = (val, cls) => {
          if (val <= 0 || peak <= 0 || curBottom <= padTop) return;
          const nextCum = cum + val;
          const targetTop = Math.max(padTop, Math.round(baseY - (nextCum / peak) * plotH));
          const topY = Math.min(curBottom - 1, targetTop);
          const actualH = Math.max(0, curBottom - Math.max(padTop, topY));
          const clampedTop = curBottom - actualH;
          if (actualH > 0) {
            g.append(svgNode('rect', 'chart-bar-seg ' + cls, {
              x: barX,
              y: clampedTop,
              width: barW,
              height: actualH,
              rx: 2
            }));
            curBottom = clampedTop;
          }
          cum = nextCum;
        };

        drawSeg(parts.uncachedInput, 'chart-bar-input');
        drawSeg(parts.cachedSeg, 'chart-bar-cached');
        drawSeg(parts.outputSeg, 'chart-bar-output');
        if (parts.segmentSum === 0 && tot > 0) {
          drawSeg(tot, 'chart-bar-total');
        }

        const topY = peak > 0 ? Math.max(padTop, Math.round(baseY - (tot / peak) * plotH)) : baseY;
        linePoints.push({ x: cx, y: topY, tot, row, isSelected });

        if (count <= 14 || isSelected || idx === count - 1 || idx === 0) {
          const valLbl = svgNode('text', 'chart-val-label', {
            x: cx,
            y: Math.max(12, topY - 6),
            'text-anchor': 'middle'
          });
          valLbl.textContent = fmt.isMeasuredTokenCount(row.total)
            ? fmt.formatUsageCompact(row.total, { withUnit: false })
            : (tot > 0 ? fmt.formatUsageCompact(tot, { withUnit: false }) : '—');
          g.append(valLbl);
        }

        if (count <= 10 || isSelected || idx % Math.ceil(count / 8) === 0 || idx === count - 1) {
          const shortDate = typeof row.date === 'string' && row.date.length >= 10
            ? row.date.slice(5)
            : (row.date || '—');
          const xLbl = svgNode('text', 'chart-x-label', {
            x: cx,
            y: baseY + 18,
            'text-anchor': 'middle'
          });
          xLbl.textContent = shortDate;
          g.append(xLbl);
        }

        g.addEventListener('click', () => {
          if (row.date) controller.setUsageSelectedTrendDate(row.date);
        });
        svg.append(g);
      });

      if (linePoints.length > 1) {
        const ptsAttr = linePoints.map(p => p.x + ',' + p.y).join(' ');
        svg.append(svgNode('polyline', 'chart-trend-line', { points: ptsAttr }));
      }
      for (const p of linePoints) {
        svg.append(svgNode('circle', 'chart-trend-point', {
          cx: p.x,
          cy: p.y,
          r: p.isSelected ? 4 : 3
        }));
      }
    } else if (trendMeta.state === 'loading') {
      const skelHeights = [52, 78, 64, 98, 84, 112, 92];
      const slotW = plotW / skelHeights.length;
      skelHeights.forEach((h, idx) => {
        const cx = Math.round(padLeft + slotW * (idx + 0.5));
        svg.append(svgNode('rect', 'chart-bar-skeleton', {
          x: cx - 14,
          y: baseY - h,
          width: 28,
          height: h,
          rx: 3
        }));
      });
      const msg = svgNode('text', 'chart-empty-svg-text', {
        x: Math.round(padLeft + plotW / 2),
        y: Math.round(padTop + plotH / 2),
        'text-anchor': 'middle'
      });
      msg.textContent = '正在后台加载趋势图表数据…';
      svg.append(msg);
    } else {
      const msg = svgNode('text', 'chart-empty-svg-text', {
        x: Math.round(padLeft + plotW / 2),
        y: Math.round(padTop + plotH / 2),
        'text-anchor': 'middle'
      });
      msg.textContent = trendMeta.isAvailable ? '当前周期暂无趋势图表数据（—）' : '工厂离线或趋势未计量（—）';
      svg.append(msg);
    }

    const inspector = node('div', 'usage-chart-inspector');
    inspector.id = 'usage-trend-inspector';
    const activeRow = chronological.find(r => r.date === selectedDate) || chronological[chronological.length - 1] || null;
    if (activeRow) {
      const fmtShort = val => fmt.isMeasuredTokenCount(val) ? fmt.formatUsageCompact(val) : '—';
      const fmtTotal = val => fmt.isMeasuredTokenCount(val)
        ? fmt.formatUsageCompact(val, { withUnit: true })
        : '—';
      inspector.append(
        node('span', '', '日期 ' + (activeRow.date || '—')),
        node('span', '', '输入 ' + fmtShort(activeRow.input) + '（含缓存 ' + fmtShort(activeRow.cached) + '） · 输出 ' + fmtShort(activeRow.output) + ' · 总计 ' + fmtTotal(activeRow.total))
      );
    } else {
      inspector.append(
        node('span', '', trendMeta.state === 'loading' ? '正在同步趋势分项数据…' : '暂无选中日期趋势明细（—）')
      );
    }

    stage.append(svg, inspector);
    panel.append(head, stage);
    return panel;
  }

  function buildUsageWorkersChartStage(visibleWorkers, factoryTotal, reportMeta, unitMode) {
    const stage = node('div', 'usage-workers-chart-stage');
    stage.id = 'usage-workers-chart-stage';

    const svg = svgNode('svg', 'usage-workers-svg', {
      id: 'usage-workers-svg',
      viewBox: '0 0 720 164',
      role: 'img',
      'aria-label': '员工 Token 用量对比图'
    });

    const chartWorkers = visibleWorkers.slice(0, 5);
    const trackX = 118;
    const trackW = 412;
    const rightTextX = 710;

    if (chartWorkers.length > 0) {
      const workerParts = chartWorkers.map(w => fmt.decomposeUsageTokens(w));
      const maxWorkerTotal = Math.max(
        1,
        ...workerParts.map(p => p.effectiveTotal)
      );
      svg.setAttribute('data-max-worker-total', String(maxWorkerTotal));
      const denomTotal = fmt.isMeasuredTokenCount(factoryTotal) && factoryTotal > 0
        ? factoryTotal
        : workerParts.reduce((acc, p) => acc + p.effectiveTotal, 0);

      const rowH = 30;
      const startY = 14;
      chartWorkers.forEach((w, idx) => {
        const y = startY + idx * rowH;
        const parts = workerParts[idx];
        const tot = parts.effectiveTotal;
        const g = svgNode('g', 'chart-worker-row', {
          'data-worker-name': w.name || '',
          'data-effective-total': tot,
          'data-uncached-input': parts.uncachedInput,
          'data-cached': parts.cachedSeg,
          'data-output': parts.outputSeg
        });

        const nameText = svgNode('text', 'chart-worker-name', {
          x: trackX - 10,
          y: y + 14,
          'text-anchor': 'end'
        });
        const rawName = String(w.name || '—');
        nameText.textContent = rawName.length > 9 ? rawName.slice(0, 8) + '…' : rawName;
        g.append(nameText);

        g.append(svgNode('rect', 'chart-track-bg', {
          x: trackX,
          y: y + 3,
          width: trackW,
          height: 14,
          rx: 4
        }));

        let cum = 0;
        let curX = trackX;
        const maxRight = trackX + trackW;
        const addSeg = (val, cls) => {
          if (val <= 0 || curX >= maxRight) return;
          const nextCum = cum + val;
          const targetEnd = Math.min(maxRight, trackX + Math.round((nextCum / maxWorkerTotal) * trackW));
          const clamped = Math.min(maxRight - curX, Math.max(2, targetEnd - curX));
          if (clamped > 0) {
            g.append(svgNode('rect', cls, {
              x: curX,
              y: y + 3,
              width: clamped,
              height: 14,
              rx: 2
            }));
            curX += clamped;
          }
          cum = nextCum;
        };
        addSeg(parts.uncachedInput, 'chart-bar-input');
        addSeg(parts.cachedSeg, 'chart-bar-cached');
        addSeg(parts.outputSeg, 'chart-bar-output');
        if (parts.segmentSum === 0 && tot > 0) {
          addSeg(tot, 'chart-bar-total');
        }

        const valText = svgNode('text', 'chart-worker-val', {
          x: rightTextX,
          y: y + 14,
          'text-anchor': 'end'
        });
        const tokLabel = fmt.isMeasuredTokenCount(w.total)
          ? fmt.formatUsageTokens(w.total, { mode: unitMode, withUnit: false })
          : '—';
        const shareLabel = fmt.formatUsageShare(w.total, denomTotal);
        valText.textContent = tokLabel + ' Tokens · ' + shareLabel;
        g.append(valText);

        svg.append(g);
      });
    } else {
      for (let i = 0; i < 3; i++) {
        const y = 26 + i * 38;
        svg.append(svgNode('rect', 'chart-bar-skeleton', {
          x: trackX,
          y,
          width: Math.round(trackW * (0.85 - i * 0.22)),
          height: 14,
          rx: 4
        }));
      }
      const msg = svgNode('text', 'chart-empty-svg-text', {
        x: 360,
        y: 86,
        'text-anchor': 'middle'
      });
      msg.textContent = reportMeta.state === 'loading'
        ? '正在后台加载员工用量对比图…'
        : (reportMeta.isAvailable ? '当日暂无员工用量对比数据（—）' : '工厂离线或员工用量未计量（—）');
      svg.append(msg);
    }

    stage.append(svg);
    return stage;
  }

  function renderUsageView(snap) {
    if (usageDateInput && usageDateInput.value !== snap.usageDate) {
      usageDateInput.value = snap.usageDate;
    }
    if (usageDateInput) usageDateInput.disabled = Boolean(snap.usageLoading);

    const refBtn = el('usage-refresh-btn');
    refBtn.disabled = Boolean(snap.usageLoading);
    refBtn.dataset.loading = (snap.usageLoading || snap.usageFactoryUpdating) ? 'true' : 'false';

    const daysGroup = el('usage-days-group');
    if (daysGroup) {
      for (const btn of daysGroup.querySelectorAll('[data-usage-days]')) {
        const d = Number(btn.dataset.usageDays);
        const active = d === snap.usageDays;
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      }
    }

    const data = snap.usageData;
    const unitMode = 'compact';
    const reportMeta = snap.usageReportMeta || fmt.usageSectionStateMeta('unavailable', false);
    const trendMeta = snap.usageTrendMeta || fmt.usageSectionStateMeta('unavailable', false);

    el('usage-summary-meta').textContent =
      (data && data.date ? data.date : snap.usageDate) +
      ' · 近 ' + snap.usageDays + ' 日 · 缓存已含于输入 · 未计量显示 —';

    const errBox = el('usage-error');
    if (snap.usageError) {
      el('usage-error-text').textContent = snap.usageError.message;
      errBox.hidden = false;
    } else {
      errBox.hidden = true;
    }

    const loadingBox = el('usage-loading');
    const loadingText = el('usage-loading-text');
    const isBusy = Boolean(snap.usageLoading || snap.usageFactoryUpdating);
    loadingBox.hidden = !isBusy;
    if (loadingText) {
      loadingText.textContent = snap.usageLoading ? '读取用量统计…' : '后台分项更新中…';
    }

    const container = el('usage-content');
    const frag = document.createDocumentFragment();

    const factory = data && data.factory ? data.factory : { available: false, totals: null, workers: [], trend: [] };
    const desktop = data && data.desktop ? data.desktop : { available: false, totals: null, measuredTurns: null, totalTurns: null };
    const fTotals = factory.totals || {};
    const factoryTotalsReady = Boolean(
      reportMeta.isAvailable ||
      (reportMeta.state !== 'unavailable' && (
        fmt.isMeasuredTokenCount(fTotals.total) ||
        fmt.isMeasuredTokenCount(fTotals.input) ||
        fmt.isMeasuredTokenCount(fTotals.output) ||
        fmt.isMeasuredTokenCount(fTotals.cached)
      ))
    );

    // 1. Factory Totals, Charts & Paginated Lists
    const factoryCard = node('section', 'usage-section-card');
    factoryCard.dataset.usageSection = 'factory';
    factoryCard.dataset.reportState = reportMeta.state;
    factoryCard.dataset.trendState = trendMeta.state;
    const fHead = node('div', 'usage-section-head');
    const fTitleGroup = node('div', 'usage-section-title-group');
    fTitleGroup.append(node('h2', 'wb-section-title', '工厂用量'));
    const fHeadRight = node('div', 'usage-section-head-right');
    if (reportMeta.showBadge && reportMeta.label) {
      const fBadge = node('span', 'badge', reportMeta.label);
      fBadge.setAttribute('data-tone', reportMeta.tone);
      fBadge.dataset.usageStateBadge = 'report';
      fBadge.dataset.state = reportMeta.state;
      fHeadRight.append(fBadge);
    }

    if (trendMeta.showBadge && trendMeta.label) {
      const tBadge = node('span', 'badge', '趋势 · ' + trendMeta.label);
      tBadge.setAttribute('data-tone', trendMeta.tone);
      tBadge.dataset.usageStateBadge = 'trend';
      tBadge.dataset.state = trendMeta.state;
      fHeadRight.append(tBadge);
    }

    fHead.append(fTitleGroup);
    if (fHeadRight.childNodes.length > 0) fHead.append(fHeadRight);
    factoryCard.append(fHead);

    const fGrid = node('div', 'usage-metrics-grid');
    fGrid.append(
      createUsageMetricTile({ key: 'input', label: '输入', rawVal: fTotals.input, totalVal: fTotals.total, inputVal: fTotals.input, available: factoryTotalsReady, stateName: reportMeta.state, unitMode }),
      createUsageMetricTile({ key: 'output', label: '输出', rawVal: fTotals.output, totalVal: fTotals.total, inputVal: fTotals.input, available: factoryTotalsReady, stateName: reportMeta.state, unitMode }),
      createUsageMetricTile({ key: 'cached', label: '缓存', rawVal: fTotals.cached, totalVal: fTotals.total, inputVal: fTotals.input, available: factoryTotalsReady, stateName: reportMeta.state, unitMode }),
      createUsageMetricTile({ key: 'total', label: '总计', rawVal: fTotals.total, totalVal: fTotals.total, inputVal: fTotals.input, available: factoryTotalsReady, stateName: reportMeta.state, unitMode })
    );
    factoryCard.append(fGrid);

    factoryCard.append(createUsageCompositionCard({
      title: '工厂 Token 构成比例（缓存已含于输入）',
      totals: fTotals,
      available: factoryTotalsReady,
      unitMode
    }));

    // Chart 1: Fixed-Height Trend Chart
    const allTrendRows = (trendMeta.state !== 'unavailable' && Array.isArray(factory.trend) && (trendMeta.isAvailable || factory.available || factory.trend.length > 0))
      ? factory.trend
      : [];
    factoryCard.append(buildUsageTrendChartPanel(snap, allTrendRows, trendMeta));

    // Chart 2 + Paginated Workers Breakdown (supports both inline factory.workers & usage.workers cursor pagination)
    const workersBlock = node('div', 'usage-list-block');
    workersBlock.id = 'usage-workers-section';
    const wHead = node('div', 'usage-list-head');
    wHead.append(
      node('h3', 'usage-sub-title', '员工明细与对比图'),
      node('span', 'usage-chart-note', '共 ' + snap.usageWorkersTotal + ' 位员工 · 单位：Tokens')
    );
    workersBlock.append(wHead);

    const visibleWorkers = snap.usageWorkersVisible || [];
    const workersChartPanel = node('div', 'usage-chart-panel');
    workersChartPanel.append(buildUsageWorkersChartStage(visibleWorkers, fTotals.total, reportMeta, unitMode));
    workersBlock.append(workersChartPanel);

    if (visibleWorkers.length > 0) {
      const wrap = node('div', 'usage-table-wrap');
      const table = node('table', 'usage-table');
      table.id = 'usage-workers-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const col of ['员工', '输入 (Tokens)', '输出 (Tokens)', '缓存 (Tokens)', '总计 (Tokens)', '占比']) {
        hr.append(node('th', '', col));
      }
      thead.append(hr);
      const tbody = document.createElement('tbody');
      for (const w of visibleWorkers) {
        const tr = document.createElement('tr');
        const shareTd = node('td', 'usage-col-num');
        shareTd.append(node('span', 'usage-share-pill', fmt.formatUsageShare(w.total, fTotals.total)));
        tr.append(
          node('td', 'usage-col-name', w.name || '—'),
          createUsageCellValueNode(w.input, unitMode, false),
          createUsageCellValueNode(w.output, unitMode, false),
          createUsageCellValueNode(w.cached, unitMode, false),
          createUsageCellValueNode(w.total, unitMode, true),
          shareTd
        );
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      workersBlock.append(wrap);

      const pageBar = node('div', 'usage-pagination-bar');
      pageBar.id = 'usage-workers-pagination';
      const info = node('span', 'usage-pagination-info', '已显示 ' + visibleWorkers.length + ' / ' + snap.usageWorkersTotal + ' 位员工 · 单位：Tokens');
      info.id = 'usage-workers-page-info';
      const actions = node('div', 'usage-pagination-actions');

      if (snap.usageWorkersHasMore) {
        const moreLabel = snap.usageWorkersLoadingMore
          ? '加载中…'
          : (snap.usageWorkersRemaining > 0 ? ('加载更多（剩余 ' + snap.usageWorkersRemaining + ' 位）') : '加载更多');
        const moreBtn = node('button', 'ghost-btn compact-btn', moreLabel);
        moreBtn.type = 'button';
        moreBtn.id = 'usage-workers-more-btn';
        moreBtn.disabled = Boolean(snap.usageWorkersLoadingMore);
        moreBtn.addEventListener('click', () => {
          controller.loadMoreUsageWorkers();
        });
        actions.append(moreBtn);

        if (!snap.usageWorkersNext && snap.usageWorkersRemaining > snap.usageWorkersPageSize) {
          const allBtn = node('button', 'text-btn', '展开全部');
          allBtn.type = 'button';
          allBtn.id = 'usage-workers-all-btn';
          allBtn.addEventListener('click', () => {
            controller.loadMoreUsageWorkers(snap.usageWorkersRemaining);
          });
          actions.append(allBtn);
        }
      } else if (snap.usageWorkersTotal > snap.usageWorkersPageSize) {
        const collapseBtn = node('button', 'text-btn', '收起列表');
        collapseBtn.type = 'button';
        collapseBtn.id = 'usage-workers-collapse-btn';
        collapseBtn.addEventListener('click', () => {
          controller.resetUsageWorkersPagination();
        });
        actions.append(collapseBtn);
      }

      pageBar.append(info, actions);
      workersBlock.append(pageBar);
    } else {
      const hintText = (reportMeta.state === 'loading' || snap.usageWorkersLoading)
        ? '正在读取员工用量明细…'
        : (snap.usageWorkersError
          ? (snap.usageWorkersError.message || '员工明细暂不可用（—）')
          : (reportMeta.isAvailable ? '当日暂无员工用量明细（—）' : '工厂离线或未计量（—）'));
      workersBlock.append(node('p', 'usage-empty-hint', hintText));
    }
    factoryCard.append(workersBlock);

    // Paginated Trend Breakdown Table
    const trendBlock = node('div', 'usage-list-block');
    trendBlock.id = 'usage-trend-section';
    const tHead = node('div', 'usage-list-head');
    tHead.append(
      node('h3', 'usage-sub-title', '近 ' + snap.usageDays + ' 日趋势明细'),
      node('span', 'usage-chart-note', '共 ' + snap.usageTrendTotal + ' 日记录 · 单位：Tokens')
    );
    trendBlock.append(tHead);

    const visibleTrend = snap.usageTrendVisible || [];
    if (visibleTrend.length > 0) {
      const wrap = node('div', 'usage-table-wrap');
      const table = node('table', 'usage-table');
      table.id = 'usage-trend-table';
      const thead = document.createElement('thead');
      const hr = document.createElement('tr');
      for (const col of ['日期', '输入 (Tokens)', '输出 (Tokens)', '缓存 (Tokens)', '总计 (Tokens)']) {
        hr.append(node('th', '', col));
      }
      thead.append(hr);
      const tbody = document.createElement('tbody');
      for (const row of visibleTrend) {
        const tr = document.createElement('tr');
        tr.append(
          node('td', 'usage-col-date', row.date || '—'),
          createUsageCellValueNode(row.input, unitMode, false),
          createUsageCellValueNode(row.output, unitMode, false),
          createUsageCellValueNode(row.cached, unitMode, false),
          createUsageCellValueNode(row.total, unitMode, true)
        );
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      trendBlock.append(wrap);

      const pageBar = node('div', 'usage-pagination-bar');
      pageBar.id = 'usage-trend-pagination';
      const info = node('span', 'usage-pagination-info', '已显示 ' + visibleTrend.length + ' / ' + snap.usageTrendTotal + ' 日记录 · 单位：Tokens');
      info.id = 'usage-trend-page-info';
      const actions = node('div', 'usage-pagination-actions');

      if (snap.usageTrendHasMore) {
        const moreBtn = node('button', 'ghost-btn compact-btn', '加载更多（剩余 ' + snap.usageTrendRemaining + ' 日）');
        moreBtn.type = 'button';
        moreBtn.id = 'usage-trend-more-btn';
        moreBtn.addEventListener('click', () => {
          controller.loadMoreUsageTrend();
        });
        actions.append(moreBtn);
      } else if (snap.usageTrendTotal > snap.usageTrendPageSize) {
        const collapseBtn = node('button', 'text-btn', '收起列表');
        collapseBtn.type = 'button';
        collapseBtn.id = 'usage-trend-collapse-btn';
        collapseBtn.addEventListener('click', () => {
          controller.resetUsageTrendPagination();
        });
        actions.append(collapseBtn);
      }

      pageBar.append(info, actions);
      trendBlock.append(pageBar);
    } else {
      const hintText = trendMeta.state === 'loading'
        ? '正在后台计算趋势明细…'
        : (trendMeta.isAvailable ? '暂无趋势数据（—）' : '工厂离线或未计量（—）');
      trendBlock.append(node('p', 'usage-empty-hint', hintText));
    }
    factoryCard.append(trendBlock);

    frag.append(factoryCard);

    // 2. Desktop Ordinary Session Totals (0 turns is an honest normal state, NEVER an error/offline state!)
    const desktopCard = node('section', 'usage-section-card');
    desktopCard.dataset.usageSection = 'desktop';
    desktopCard.dataset.available = desktop.available ? 'true' : 'false';
    const dHead = node('div', 'usage-section-head');
    const dTitleGroup = node('div', 'usage-section-title-group');
    dTitleGroup.append(node('h2', 'wb-section-title', '桌面普通会话用量'));
    const dHeadRight = node('div', 'usage-section-head-right');
    const hasTurnCounts = (
      desktop.available &&
      typeof desktop.measuredTurns === 'number' &&
      Number.isFinite(desktop.measuredTurns) &&
      typeof desktop.totalTurns === 'number' &&
      Number.isFinite(desktop.totalTurns)
    );
    const turnsText = hasTurnCounts
      ? ('已计量轮次 ' + desktop.measuredTurns + ' / ' + desktop.totalTurns)
      : '已计量轮次 —';
    dHeadRight.append(node('span', 'wb-section-meta', turnsText));
    if (!desktop.available) {
      const dBadge = node('span', 'badge', '未计量');
      dBadge.setAttribute('data-tone', 'muted');
      dBadge.dataset.usageBadge = 'desktop';
      dHeadRight.append(dBadge);
    }
    dHead.append(dTitleGroup, dHeadRight);
    desktopCard.append(dHead);

    const dTotals = desktop.totals || {};
    const dGrid = node('div', 'usage-metrics-grid');
    dGrid.append(
      createUsageMetricTile({ key: 'input', label: '输入', rawVal: dTotals.input, totalVal: dTotals.total, inputVal: dTotals.input, available: Boolean(desktop.available), stateName: desktop.available ? 'ready' : 'unavailable', unitMode }),
      createUsageMetricTile({ key: 'output', label: '输出', rawVal: dTotals.output, totalVal: dTotals.total, inputVal: dTotals.input, available: Boolean(desktop.available), stateName: desktop.available ? 'ready' : 'unavailable', unitMode }),
      createUsageMetricTile({ key: 'cached', label: '缓存', rawVal: dTotals.cached, totalVal: dTotals.total, inputVal: dTotals.input, available: Boolean(desktop.available), stateName: desktop.available ? 'ready' : 'unavailable', unitMode }),
      createUsageMetricTile({ key: 'total', label: '总计', rawVal: dTotals.total, totalVal: dTotals.total, inputVal: dTotals.input, available: Boolean(desktop.available), stateName: desktop.available ? 'ready' : 'unavailable', unitMode })
    );
    desktopCard.append(dGrid);
    desktopCard.append(createUsageCompositionCard({
      title: '桌面会话 Token 构成比例（缓存已含于输入）',
      totals: dTotals,
      available: Boolean(desktop.available),
      unitMode
    }));
    if (hasTurnCounts && desktop.totalTurns === 0) {
      desktopCard.append(node('p', 'usage-empty-hint', '当日暂无普通会话轮次（0 轮）'));
    }
    frag.append(desktopCard);

    container.replaceChildren(frag);
  }

  function render(snap) {
    lastSnapshot = snap;

    const fatal = el('bridge-fatal');
    const workbenchView = el('view-workbench');
    const providersView = el('view-providers');
    const sessionView = el('view-session');
    const libraryView = el('view-library');
    const browserView = el('view-browser');
    const filesView = el('view-files');
    const pluginsView = el('view-plugins');
    const flowsView = el('view-flows');
    const projectsView = el('view-projects');
    const connectorsView = el('view-connectors');
    const pluginPageView = el('view-plugin-page');
    const settingsView = el('view-settings');
    const usageView = el('view-usage');

    renderTitlebar(snap);

    if (!snap.bridgeReady) {
      hideBrowserImmediate();
      el('bridge-fatal-text').textContent = snap.bridgeError;
      fatal.hidden = false;
      workbenchView.hidden = true;
      providersView.hidden = true;
      sessionView.hidden = true;
      libraryView.hidden = true;
      browserView.hidden = true;
      filesView.hidden = true;
      if (flowsView) flowsView.hidden = true;
      if (projectsView) projectsView.hidden = true;
      if (connectorsView) connectorsView.hidden = true;
      pluginsView.hidden = true;
      pluginPageView.hidden = true;
      settingsView.hidden = true;
      usageView.hidden = true;
      renderSidebar(snap);
      return;
    }

    fatal.hidden = true;
    renderSidebar(snap);
    renderToast(snap.notice);

    workbenchView.hidden = snap.view !== 'workbench';
    providersView.hidden = snap.view !== 'providers';
    sessionView.hidden = snap.view !== 'session';
    libraryView.hidden = snap.view !== 'library';
    browserView.hidden = snap.view !== 'browser';
    filesView.hidden = snap.view !== 'files';
    if (flowsView) flowsView.hidden = snap.view !== 'flows';
    if (projectsView) projectsView.hidden = snap.view !== 'projects';
    if (connectorsView) connectorsView.hidden = snap.view !== 'connectors';
    pluginsView.hidden = snap.view !== 'plugins';
    pluginPageView.hidden = snap.view !== 'plugin';
    settingsView.hidden = snap.view !== 'settings';
    usageView.hidden = snap.view !== 'usage';

    const isPluginWebActive = Boolean(
      snap.view === 'plugin' &&
      snap.activePluginView &&
      snap.activePluginView.enabled &&
      snap.activePluginView.webView &&
      snap.activePluginView.webView.opened &&
      !snap.activePluginView.webView.error
    );
    if ((snap.view !== 'browser' && !isPluginWebActive) || snap.servicePanelOpen) {
      hideBrowserOnly();
    }
    const activePdfId = (
      snap.capabilities.workspacePdf &&
      snap.filesPreviewKind === 'pdf' &&
      !snap.filesPreviewLoading &&
      !snap.filesPreviewError &&
      snap.filesPreviewPdfId
    ) ? snap.filesPreviewPdfId : '';
    if (snap.view !== 'files' || snap.servicePanelOpen || !activePdfId) {
      hidePdfImmediate({ sendHide: Boolean(shownPdfId && shownPdfId === activePdfId) });
    }

    if (sessionConfigOpen && snap.view !== 'session') {
      closeSessionConfigPopover();
    }

    if (snap.view === 'workbench') renderWorkbench(snap);
    else if (snap.view === 'providers') renderProvidersView(snap);
    else if (snap.view === 'session') renderSessionView(snap);
    else if (snap.view === 'library') renderLibraryView(snap);
    else if (snap.view === 'browser') renderBrowserView(snap);
    else if (snap.view === 'files') renderFilesView(snap);
    else if (snap.view === 'flows' && flowsViewCtrl) flowsViewCtrl.render(snap);
    else if (snap.view === 'projects' && projectsViewCtrl) projectsViewCtrl.render(snap);
    else if (snap.view === 'connectors' && connectorsViewCtrl) connectorsViewCtrl.render(snap);
    else if (snap.view === 'plugins') renderPluginsView(snap);
    else if (snap.view === 'plugin') renderPluginPageView(snap);
    else if (snap.view === 'settings') renderSettingsView(snap);
    else if (snap.view === 'usage') renderUsageView(snap);

    if (tabLauncherOpen) renderTabLauncher(snap);
    if (createDialog.open) renderCreateModelOptions(snap);
    renderApprovalDialog(snap);

    syncHash(snap.activeTab);
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function openCreateDialog(preferredProviderId) {
    if (!lastSnapshot || !lastSnapshot.bridgeReady) return;
    hideBrowserImmediate();
    if (!lastSnapshot.hasChatProvider) {
      controller.openProviders();
      controller.setNotice('请先安装支持对话的本机客户端并重新检测。', 'warn');
      return;
    }

    const ready = lastSnapshot.chatProviders;
    createProviderSelect.replaceChildren(
      ...ready.map(p => new Option(p.name, p.id))
    );
    const sessionDefault = lastSnapshot.settingsModels && lastSnapshot.settingsModels.session;
    const defaultPid = sessionDefault && sessionDefault.providerId && ready.some(p => p.id === sessionDefault.providerId)
      ? sessionDefault.providerId
      : '';
    const targetPid = preferredProviderId && ready.some(p => p.id === preferredProviderId)
      ? preferredProviderId
      : (defaultPid || ready[0].id);
    createProviderSelect.value = targetPid;

    pendingCreatePrefillModel = (sessionDefault && sessionDefault.providerId === targetPid && sessionDefault.model)
      ? sessionDefault.model
      : null;
    createModelExplicitDefault = false;

    createModelSelect.replaceChildren(new Option(fmt.CLIENT_DEFAULT_MODEL_LABEL, ''));
    createModelSelect.value = '';
    createCustomModelInput.value = '';
    createCustomModelWrap.hidden = true;
    if (createEffortSelect) {
      createEffortSelect.replaceChildren(new Option('跟随默认', ''));
      createEffortSelect.value = '';
      createEffortSelect.disabled = false;
    }
    if (createEffortGroup) createEffortGroup.hidden = true;
    if (createEffortStatus) createEffortStatus.textContent = '跟随默认';
    if (createCodexAccountSelect) {
      createCodexAccountSelect.replaceChildren(new Option('跟随默认', ''));
      createCodexAccountSelect.value = '';
      createCodexAccountSelect.disabled = false;
    }
    if (createCodexAccountGroup) createCodexAccountGroup.hidden = true;
    if (createCodexAccountQuotaNote) {
      createCodexAccountQuotaNote.hidden = true;
      createCodexAccountQuotaNote.textContent = '';
    }

    createInput.value = '';
    el('create-title-count').textContent = '0 / ' + fmt.TITLE_MAX;
    el('create-error').hidden = true;
    el('create-submit-btn').disabled = false;
    el('create-submit-btn').textContent = '创建';

    if (typeof createDialog.showModal === 'function') {
      if (!createDialog.open) createDialog.showModal();
    } else {
      createDialog.setAttribute('open', '');
    }

    renderCreateModelOptions(lastSnapshot);
    void controller.loadProviderModels(targetPid);
    if (targetPid === 'codex' && lastSnapshot.capabilities && lastSnapshot.capabilities.codexAccounts) {
      void controller.loadCodexProfiles({ silent: lastSnapshot.codexProfilesLoaded });
    }
    createInput.focus();
  }

  function closeCreateDialog() {
    pendingCreatePrefillModel = null;
    createModelExplicitDefault = false;
    if (createDialog.open && typeof createDialog.close === 'function') createDialog.close();
    else createDialog.removeAttribute('open');
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function clearNewMenuCloseTimer() {
    if (newMenuCloseTimer !== null) {
      window.clearTimeout(newMenuCloseTimer);
      newMenuCloseTimer = null;
    }
  }

  function setNewMenu(open, { pinned = false, focusFirst = false, restoreFocus = false } = {}) {
    clearNewMenuCloseTimer();
    const next = Boolean(open);
    if (next) {
      if (tabPickerOpen) setTabPicker(false);
      if (tabLauncherOpen) setTabLauncher(false);
      if (lastSnapshot && lastSnapshot.servicePanelOpen) controller.setServicePanelOpen(false);
      hideBrowserImmediate();
    }
    newMenuOpen = next;
    newMenuPinned = next ? Boolean(pinned) : false;
    if (newMenuPopover) newMenuPopover.hidden = !next;
    if (newMenuBtn) newMenuBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (next && focusFirst) {
      window.requestAnimationFrame(() => {
        const items = [newMenuSessionBtn, newMenuEmployeeBtn].filter(b => b && !b.disabled);
        if (items[0]) items[0].focus();
      });
    } else if (!next) {
      if (restoreFocus && newMenuBtn && !newMenuBtn.disabled) {
        newMenuBtn.focus();
      }
      window.requestAnimationFrame(syncBrowserVisibility);
    }
  }

  function openNewEmployeeEntry() {
    if (!lastSnapshot || !lastSnapshot.bridgeReady) return;
    if (!lastSnapshot.hasPromoteFeature) {
      controller.setNotice('当前桌面宿主暂不支持新建员工申请。', 'warn');
      return;
    }
    openPromoteDialog({ fromNewMenu: true });
  }

  function openPromoteDialog({ sessionId = '', fromNewMenu = false } = {}) {
    if (!lastSnapshot || !lastSnapshot.bridgeReady) return;
    hideBrowserImmediate();
    promoteDialogFromNewMenu = Boolean(fromNewMenu);

    const titleEl = el('promote-dialog-title');
    const noteEl = el('promote-honest-note');
    const emptyBox = el('promote-no-session-box');
    const fieldsWrap = el('promote-fields-wrap');
    const sessionGroup = el('promote-session-group');
    const submitBtn = el('promote-submit-btn');

    if (fromNewMenu) {
      const sessions = Array.isArray(lastSnapshot.sessions) ? lastSnapshot.sessions : [];
      if (titleEl) titleEl.textContent = '新建员工（提交入职申请）';
      if (noteEl) {
        noteEl.textContent = '当前桌面端通过「基于会话提交入职申请」受理正式员工；提交后需管理员审批，原会话保留，不会立即创建正式员工。';
      }
      if (sessions.length === 0) {
        promoteDialogSessionId = '';
        if (emptyBox) emptyBox.hidden = false;
        if (fieldsWrap) fieldsWrap.hidden = true;
        if (submitBtn) submitBtn.hidden = true;
        el('promote-error').hidden = true;
        if (typeof promoteDialog.showModal === 'function') {
          if (!promoteDialog.open) promoteDialog.showModal();
        } else {
          promoteDialog.setAttribute('open', '');
        }
        const createSessBtn = el('promote-create-session-btn');
        if (createSessBtn) createSessBtn.focus();
        return;
      }

      if (emptyBox) emptyBox.hidden = true;
      if (fieldsWrap) fieldsWrap.hidden = false;
      if (submitBtn) submitBtn.hidden = false;

      if (promoteSessionSelect) {
        promoteSessionSelect.replaceChildren(
          ...sessions.map(s => new Option(
            (s.title || fmt.DEFAULT_SESSION_TITLE) + ' · ' + fmt.providerDisplayName(s.providerId, lastSnapshot.providers),
            s.id
          ))
        );
        const preferred = (sessionId && sessions.some(s => s.id === sessionId))
          ? sessionId
          : (lastSnapshot.activeSessionId && sessions.some(s => s.id === lastSnapshot.activeSessionId)
            ? lastSnapshot.activeSessionId
            : sessions[0].id);
        promoteSessionSelect.value = preferred;
        promoteDialogSessionId = preferred;
        if (sessionGroup) sessionGroup.hidden = false;
        const picked = sessions.find(s => s.id === preferred);
        const pickedTitle = picked && picked.title ? picked.title.trim() : '';
        promoteNameInput.value = pickedTitle && pickedTitle !== fmt.DEFAULT_SESSION_TITLE
          ? pickedTitle.slice(0, fmt.PROMOTE_NAME_MAX)
          : '';
      }
    } else {
      const targetSid = sessionId || lastSnapshot.activeSessionId;
      if (!targetSid) return;
      const promo = lastSnapshot.activeSessionPromotion || { state: 'none' };
      if (promo.state !== 'none') return;
      promoteDialogSessionId = targetSid;
      if (titleEl) titleEl.textContent = '申请转员工';
      if (noteEl) {
        noteEl.textContent = '将向管理员提交正式入职申请；原会话会保留，不会自动接管当前原生线程。';
      }
      if (emptyBox) emptyBox.hidden = true;
      if (fieldsWrap) fieldsWrap.hidden = false;
      if (sessionGroup) sessionGroup.hidden = true;
      if (submitBtn) submitBtn.hidden = false;
      const curTitle = lastSnapshot.activeSession && lastSnapshot.activeSession.title
        ? lastSnapshot.activeSession.title.trim()
        : '';
      promoteNameInput.value = curTitle && curTitle !== fmt.DEFAULT_SESSION_TITLE
        ? curTitle.slice(0, fmt.PROMOTE_NAME_MAX)
        : '';
    }

    promoteRoleSelect.value = 'programmer';
    el('promote-error').hidden = true;
    submitBtn.disabled = false;
    submitBtn.textContent = '提交入职申请';
    if (typeof promoteDialog.showModal === 'function') {
      if (!promoteDialog.open) promoteDialog.showModal();
    } else {
      promoteDialog.setAttribute('open', '');
    }
    promoteNameInput.focus();
  }

  function closePromoteDialog() {
    promoteDialogSessionId = '';
    promoteDialogFromNewMenu = false;
    if (promoteDialog.open && typeof promoteDialog.close === 'function') promoteDialog.close();
    else promoteDialog.removeAttribute('open');
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function setChatImageLightboxZoom(mode) {
    if (!imageLightboxStage || !imageLightboxZoomBtn) return;
    const next = mode === 'actual' ? 'actual' : 'fit';
    imageLightboxStage.setAttribute('data-zoom', next);
    imageLightboxZoomBtn.textContent = next === 'actual' ? '适应窗口' : '原寸 1:1';
  }

  function openChatImageLightbox(att) {
    if (!imageLightboxDialog || !imageLightboxImg) return;
    const safeUrl = fmt.safeChatImageUrl(att && att.url, window.location.origin);
    if (!safeUrl) return;
    hideBrowserImmediate();
    if (imageLightboxTitle) imageLightboxTitle.textContent = (att && att.name) || '图片预览';
    if (imageLightboxError) imageLightboxError.hidden = true;
    imageLightboxImg.hidden = false;
    imageLightboxImg.src = safeUrl;
    setChatImageLightboxZoom('fit');
    if (typeof imageLightboxDialog.showModal === 'function') {
      if (!imageLightboxDialog.open) imageLightboxDialog.showModal();
    } else {
      imageLightboxDialog.setAttribute('open', '');
    }
  }

  function closeChatImageLightbox() {
    if (!imageLightboxDialog) return;
    if (imageLightboxDialog.open && typeof imageLightboxDialog.close === 'function') imageLightboxDialog.close();
    else imageLightboxDialog.removeAttribute('open');
    if (imageLightboxImg) imageLightboxImg.removeAttribute('src');
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function openShortcutsDialog() {
    hideBrowserImmediate();
    if (typeof shortcutsDialog.showModal === 'function') {
      if (!shortcutsDialog.open) shortcutsDialog.showModal();
    } else {
      shortcutsDialog.setAttribute('open', '');
    }
  }

  function closeShortcutsDialog() {
    if (shortcutsDialog.open && typeof shortcutsDialog.close === 'function') shortcutsDialog.close();
    else shortcutsDialog.removeAttribute('open');
    window.requestAnimationFrame(syncBrowserVisibility);
  }

  function renderApprovalDialog(snap) {
    if (!approvalDialog) return;
    const req = snap && snap.activeApproval;
    if (!req || !req.requestId) {
      activeApprovalRequestId = '';
      if (approvalDialog.open) {
        if (typeof approvalDialog.close === 'function') approvalDialog.close();
        else approvalDialog.removeAttribute('open');
        window.requestAnimationFrame(syncBrowserVisibility);
      }
      return;
    }
    if (activeApprovalRequestId === req.requestId && approvalDialog.open) return;
    activeApprovalRequestId = req.requestId;
    hideBrowserImmediate();

    const titleEl = el('approval-dialog-title');
    if (titleEl) titleEl.textContent = req.label || '需要你的确认';

    const ruleTagEl = el('approval-dialog-rule-tag');
    if (ruleTagEl) {
      if (req.ruleLabel && req.ruleLabel !== req.label) {
        ruleTagEl.textContent = req.ruleLabel;
        ruleTagEl.hidden = false;
      } else {
        ruleTagEl.textContent = '';
        ruleTagEl.hidden = true;
      }
    }

    const capsEl = el('approval-dialog-caps');
    if (capsEl) {
      const caps = Array.isArray(req.capabilities) ? req.capabilities.filter(Boolean) : [];
      if (caps.length > 0) {
        const frag = document.createDocumentFragment();
        for (const c of caps) {
          frag.append(node('span', 'approval-cap-chip', String(c)));
        }
        capsEl.replaceChildren(frag);
        capsEl.hidden = false;
      } else {
        capsEl.replaceChildren();
        capsEl.hidden = true;
      }
    }

    const detailEl = el('approval-dialog-detail');
    if (detailEl) {
      detailEl.textContent = req.detail || req.name || '';
      detailEl.hidden = !detailEl.textContent;
    }

    if (approvalRememberCheck) {
      approvalRememberCheck.checked = false;
      const row = approvalRememberCheck.closest('label');
      if (row) row.hidden = req.name === 'browser.claimOnce';
    }
    const rememberTextEl = el('approval-remember-text');
    if (rememberTextEl) {
      rememberTextEl.textContent = req.ruleLabel
        ? ('下次自动通过（' + req.ruleLabel + '）')
        : '下次自动通过';
    }

    if (typeof approvalDialog.showModal === 'function') {
      if (!approvalDialog.open) approvalDialog.showModal();
    } else {
      approvalDialog.setAttribute('open', '');
    }
    const allowBtn = el('approval-allow-btn');
    if (allowBtn) allowBtn.focus();
  }

  const controller = createDeskController({
    bridge: window.oxDesktop,
    onStateChange: render
  });
  const onVisibilityChange = () => {
    controller.syncVisibleReceipts();
    if (document.hidden) hideBrowserImmediate();
    else window.requestAnimationFrame(syncBrowserVisibility);
  };
  document.addEventListener('visibilitychange', onVisibilityChange);

  createDialog.addEventListener('close', () => window.requestAnimationFrame(syncBrowserVisibility));
  promoteDialog.addEventListener('close', () => window.requestAnimationFrame(syncBrowserVisibility));
  if (imageLightboxDialog) {
    imageLightboxDialog.addEventListener('close', () => {
      if (imageLightboxImg) imageLightboxImg.removeAttribute('src');
      window.requestAnimationFrame(syncBrowserVisibility);
    });
    imageLightboxDialog.addEventListener('click', e => {
      if (e.target === imageLightboxDialog) closeChatImageLightbox();
    });
    el('chat-image-lightbox-close-btn').addEventListener('click', closeChatImageLightbox);
    if (imageLightboxZoomBtn) {
      imageLightboxZoomBtn.addEventListener('click', () => {
        const cur = imageLightboxStage && imageLightboxStage.getAttribute('data-zoom');
        setChatImageLightboxZoom(cur === 'actual' ? 'fit' : 'actual');
      });
    }
    if (imageLightboxImg) {
      imageLightboxImg.addEventListener('error', () => {
        if (!imageLightboxImg.getAttribute('src')) return;
        imageLightboxImg.hidden = true;
        if (imageLightboxError) imageLightboxError.hidden = false;
      });
    }
  }
  shortcutsDialog.addEventListener('close', () => window.requestAnimationFrame(syncBrowserVisibility));
  if (approvalDialog && approvalForm) {
    const denyCurrentApproval = () => {
      const reqId = activeApprovalRequestId;
      if (!reqId) return;
      activeApprovalRequestId = '';
      if (approvalDialog.open && typeof approvalDialog.close === 'function') approvalDialog.close();
      else approvalDialog.removeAttribute('open');
      void controller.replyApproval({ requestId: reqId, ok: false, remember: false });
      window.requestAnimationFrame(syncBrowserVisibility);
    };
    approvalForm.addEventListener('submit', e => {
      e.preventDefault();
      const reqId = activeApprovalRequestId;
      if (!reqId) return;
      const remember = Boolean(approvalRememberCheck && approvalRememberCheck.checked);
      activeApprovalRequestId = '';
      if (approvalDialog.open && typeof approvalDialog.close === 'function') approvalDialog.close();
      else approvalDialog.removeAttribute('open');
      void controller.replyApproval({ requestId: reqId, ok: true, remember });
      window.requestAnimationFrame(syncBrowserVisibility);
    });
    approvalDialog.addEventListener('cancel', e => {
      e.preventDefault();
      denyCurrentApproval();
    });
    approvalDialog.addEventListener('close', () => window.requestAnimationFrame(syncBrowserVisibility));
    const approvalCancelBtn = el('approval-cancel-btn');
    const approvalCloseBtn = el('approval-close-btn');
    if (approvalCancelBtn) approvalCancelBtn.addEventListener('click', denyCurrentApproval);
    if (approvalCloseBtn) approvalCloseBtn.addEventListener('click', denyCurrentApproval);
  }

  if (typeof ResizeObserver === 'function' && (browserStageEl || pluginWebStageEl)) {
    browserResizeObserver = new ResizeObserver(() => {
      syncBrowserVisibility();
    });
    if (browserStageEl) browserResizeObserver.observe(browserStageEl);
    if (pluginWebStageEl) browserResizeObserver.observe(pluginWebStageEl);
  }
  if (typeof ResizeObserver === 'function' && pdfStageEl) {
    pdfResizeObserver = new ResizeObserver(() => {
      syncPdfVisibility();
    });
    pdfResizeObserver.observe(pdfStageEl);
  }

  // Titlebar, Tab Overflow & Window Controls
  el('titlebar-brand-btn').addEventListener('click', () => {
    controller.openWorkbench();
    if (isNarrow()) setDrawer(false);
  });
  el('tab-scroll-left').addEventListener('click', () => {
    tabStripEl.scrollBy({ left: -180, behavior: 'smooth' });
  });
  el('tab-scroll-right').addEventListener('click', () => {
    tabStripEl.scrollBy({ left: 180, behavior: 'smooth' });
  });
  tabStripEl.addEventListener('scroll', syncTabOverflow, { passive: true });
  tabStripEl.addEventListener('wheel', e => {
    if (tabStripEl.scrollWidth > tabStripEl.clientWidth + 2 && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      tabStripEl.scrollLeft += e.deltaY;
    }
  }, { passive: false });
  tabOverviewBtn.addEventListener('click', e => {
    e.stopPropagation();
    setTabPicker(!tabPickerOpen);
  });
  tabPickerSearch.addEventListener('input', () => {
    if (lastSnapshot) renderTabPicker(lastSnapshot);
  });
  document.addEventListener('click', e => {
    if (sessionContextMenuOpen && sessionContextMenuEl && !sessionContextMenuEl.contains(e.target)) {
      closeSessionContextMenu();
    }
    if (sessionConfigOpen && sessionConfigWrap && !sessionConfigWrap.contains(e.target)) {
      closeSessionConfigPopover();
    }
    if (tabPickerOpen && !tabPickerEl.contains(e.target) && e.target !== tabOverviewBtn && !tabOverviewBtn.contains(e.target)) {
      setTabPicker(false);
    }
    if (tabLauncherOpen && !tabLauncherEl.contains(e.target) && e.target !== tabAddBtn && !tabAddBtn.contains(e.target)) {
      setTabLauncher(false);
    }
    if (
      lastSnapshot &&
      lastSnapshot.servicePanelOpen &&
      !servicePanelEl.contains(e.target) &&
      e.target !== serviceToggleBtn &&
      !serviceToggleBtn.contains(e.target)
    ) {
      controller.setServicePanelOpen(false);
    }
  });
  document.addEventListener('contextmenu', e => {
    if (sessionContextMenuOpen && sessionContextMenuEl && !sessionContextMenuEl.contains(e.target) && !e.target.closest('.session-item-btn, .employee-quick-card, .employee-row-menu-btn')) {
      closeSessionContextMenu();
    }
  });
  const sessionsScrollEl = el('sessions-scroll');
  if (sessionsScrollEl) {
    sessionsScrollEl.addEventListener('scroll', () => {
      if (sessionContextMenuOpen) closeSessionContextMenu();
    }, { passive: true });
  }
  const archivedToggleBtn = el('archived-toggle-btn');
  if (archivedToggleBtn) {
    archivedToggleBtn.addEventListener('click', () => {
      const next = !(lastSnapshot && lastSnapshot.archivedOpen);
      controller.setArchivedOpen(next);
    });
  }
  const archivedRetryBtn = el('archived-retry-btn');
  if (archivedRetryBtn) {
    archivedRetryBtn.addEventListener('click', () => {
      void controller.loadArchivedSessions({ append: false, silent: false });
    });
  }
  const archivedMoreBtn = el('archived-more-btn');
  if (archivedMoreBtn) {
    archivedMoreBtn.addEventListener('click', () => {
      void controller.loadArchivedSessions({ append: true, silent: false });
    });
  }
  const sessionUnarchiveBtn = el('session-unarchive-btn');
  if (sessionUnarchiveBtn) {
    sessionUnarchiveBtn.addEventListener('click', () => {
      if (!lastSnapshot || !lastSnapshot.activeSessionId) return;
      void controller.archiveSession(lastSnapshot.activeSessionId, false);
    });
  }
  tabAddBtn.addEventListener('click', e => {
    e.stopPropagation();
    setTabPicker(false);
    if (lastSnapshot && hasLauncherChoices(lastSnapshot)) {
      setTabLauncher(!tabLauncherOpen);
    } else if (lastSnapshot && lastSnapshot.hasChatProvider) {
      openCreateDialog();
    } else {
      controller.openProviders();
    }
  });
  el('win-min-btn').addEventListener('click', () => { void controller.minimizeWindow(); });
  el('win-max-btn').addEventListener('click', () => { void controller.toggleMaximizeWindow(); });
  el('win-close-btn').addEventListener('click', () => { void controller.closeWindow(); });

  // Sidebar Navigation (Global Icons: Plugins / Usage / Settings)
  el('sidebar-close').addEventListener('click', () => setDrawer(false));
  backdropEl.addEventListener('click', () => setDrawer(false));

  const flowsViewCtrl = (window.OxFlowsView && typeof window.OxFlowsView.createFlowsView === 'function')
    ? window.OxFlowsView.createFlowsView({
      controller,
      getSnapshot: () => lastSnapshot,
      onOpenConversation: conv => {
        if (!conv) return;
        if (conv.kind === 'employee' && conv.id) {
          void controller.selectLibrarySession(conv.id);
        } else if (conv.kind === 'session' && conv.id) {
          void controller.selectSession(conv.id);
        }
      }
    })
    : null;

  const projectsViewCtrl = (window.OxWorkspaceViews && typeof window.OxWorkspaceViews.createProjectsView === 'function')
    ? window.OxWorkspaceViews.createProjectsView({
      controller,
      getSnapshot: () => lastSnapshot
    })
    : null;

  const connectorsViewCtrl = (window.OxWorkspaceViews && typeof window.OxWorkspaceViews.createConnectorsView === 'function')
    ? window.OxWorkspaceViews.createConnectorsView({
      controller,
      getSnapshot: () => lastSnapshot
    })
    : null;

  const navProjectsBtn = el('nav-projects-btn');
  if (navProjectsBtn) {
    navProjectsBtn.addEventListener('click', () => {
      if (isNarrow()) setDrawer(false);
      controller.openProjectsTab();
    });
  }
  const navFlowsBtn = el('nav-flows-btn');
  if (navFlowsBtn) {
    navFlowsBtn.addEventListener('click', () => {
      if (isNarrow()) setDrawer(false);
      controller.openFlowsTab();
    });
  }
  const navConnectorsBtn = el('nav-connectors-btn');
  if (navConnectorsBtn) {
    navConnectorsBtn.addEventListener('click', () => {
      if (isNarrow()) setDrawer(false);
      controller.openConnectorsTab();
    });
  }
  el('nav-plugins-btn').addEventListener('click', () => {
    if (isNarrow()) setDrawer(false);
    controller.openPluginsTab();
  });
  el('nav-usage-btn').addEventListener('click', () => {
    if (isNarrow()) setDrawer(false);
    controller.openUsageTab();
  });
  el('nav-settings-btn').addEventListener('click', () => {
    if (isNarrow()) setDrawer(false);
    controller.openSettingsTab();
  });

  // Settings & Usage Events
  el('settings-refresh-btn').addEventListener('click', () => {
    settingsFormDrafts.clear();
    if (lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.tools) {
      void controller.loadSettingsModels({ silent: false });
    }
    if (lastSnapshot && lastSnapshot.hasOpeningSettingsFeature) {
      void controller.loadOpeningPrefs({ silent: false });
    }
    if (lastSnapshot && lastSnapshot.hasFileAccessFeature) {
      void controller.loadFileAccess({ silent: false });
    }
    if (lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.approvals) {
      void controller.loadApprovalRules();
    }
    if (lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.codexAccounts) {
      void controller.loadCodexProfiles({ silent: false });
    }
  });

  const codexProfilesRefreshBtn = el('settings-codex-profiles-refresh');
  if (codexProfilesRefreshBtn) {
    codexProfilesRefreshBtn.addEventListener('click', () => {
      void controller.loadCodexProfiles({ silent: false });
      if (lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.codexFactorySwitch) {
        void controller.loadCodexFactoryStatus({ silent: false });
      }
    });
  }

  const codexProfilesRetryBtn = el('settings-codex-profiles-retry');
  if (codexProfilesRetryBtn) {
    codexProfilesRetryBtn.addEventListener('click', () => {
      void controller.loadCodexProfiles({ silent: false });
    });
  }

  const codexDefaultSelect = el('settings-codex-default-select');
  if (codexDefaultSelect) {
    codexDefaultSelect.addEventListener('change', () => {
      if (codexDefaultSelect.value) {
        void controller.setDefaultCodexProfile(codexDefaultSelect.value);
      }
    });
  }

  el('settings-codex-factory-refresh')?.addEventListener('click', () => {
    void controller.loadCodexFactoryStatus({ silent: false });
  });
  el('settings-codex-factory-select')?.addEventListener('change', () => {
    codexFactoryDraftAccount = el('settings-codex-factory-select').value;
    codexFactoryConfirmOpen = false;
    codexFactoryConfirmTarget = '';
    if (lastSnapshot) renderSettingsCodexFactory(lastSnapshot);
  });
  el('settings-codex-factory-trigger-btn')?.addEventListener('click', () => {
    if (!lastSnapshot || !codexFactoryDraftAccount) return;
    const st = lastSnapshot.codexFactoryStatus;
    if (!st || !st.expected || lastSnapshot.codexFactorySwitching) return;
    codexFactoryConfirmOpen = true;
    codexFactoryConfirmTarget = codexFactoryDraftAccount;
    renderSettingsCodexFactory(lastSnapshot);
  });
  el('settings-codex-factory-cancel-btn')?.addEventListener('click', () => {
    codexFactoryConfirmOpen = false;
    codexFactoryConfirmTarget = '';
    if (lastSnapshot) renderSettingsCodexFactory(lastSnapshot);
  });
  el('settings-codex-factory-confirm-btn')?.addEventListener('click', async () => {
    if (!lastSnapshot || !codexFactoryConfirmTarget) return;
    const st = lastSnapshot.codexFactoryStatus;
    if (!st || !st.expected || lastSnapshot.codexFactorySwitching) return;
    const target = codexFactoryConfirmTarget;
    codexFactoryConfirmOpen = false;
    codexFactoryConfirmTarget = '';
    renderSettingsCodexFactory(lastSnapshot);
    await controller.switchCodexFactory({ accountId: target, expected: st.expected });
  });
  el('settings-codex-factory-retry-btn')?.addEventListener('click', async () => {
    if (!lastSnapshot) return;
    const st = lastSnapshot.codexFactoryStatus;
    if (!st || !st.accountId || !st.expected || lastSnapshot.codexFactorySwitching) return;
    codexFactoryConfirmOpen = false;
    codexFactoryConfirmTarget = '';
    await controller.switchCodexFactory({ accountId: st.accountId, expected: st.expected });
  });

  const codexAddBtn = el('settings-codex-add-btn');
  const codexAddLabelInput = el('settings-codex-add-label');
  const codexAddSubmitBtn = el('settings-codex-add-submit');
  const codexAddCancelBtn = el('settings-codex-add-cancel');
  const submitCodexAddLogin = async () => {
    if (!codexAddLabelInput) return;
    const res = await controller.loginCodexProfile({ label: codexAddLabelInput.value });
    if (res && res.ok) {
      codexAddLabelInput.value = '';
      codexAddPanelOpen = false;
      if (lastSnapshot) renderSettingsCodexProfiles(lastSnapshot);
    }
  };
  if (codexAddBtn) {
    codexAddBtn.addEventListener('click', () => {
      codexAddPanelOpen = !codexAddPanelOpen;
      if (lastSnapshot) renderSettingsCodexProfiles(lastSnapshot);
      if (codexAddPanelOpen && codexAddLabelInput) {
        window.requestAnimationFrame(() => codexAddLabelInput.focus());
      }
    });
  }
  if (codexAddCancelBtn) {
    codexAddCancelBtn.addEventListener('click', () => {
      codexAddPanelOpen = false;
      if (lastSnapshot) renderSettingsCodexProfiles(lastSnapshot);
    });
  }
  if (codexAddSubmitBtn) {
    codexAddSubmitBtn.addEventListener('click', () => {
      void submitCodexAddLogin();
    });
  }
  if (codexAddLabelInput) {
    codexAddLabelInput.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void submitCodexAddLogin();
      }
    });
  }

  const approvalsClearBtn = el('settings-approvals-clear-btn');
  if (approvalsClearBtn) {
    approvalsClearBtn.addEventListener('click', () => {
      void controller.revokeApprovalRule('*');
    });
  }

  const quotaRefresh=el('account-quota-refresh');
  quotaRefresh?.addEventListener('click',async()=>{
    if(quotaRefresh.disabled||typeof window.oxDesktop?.accounts?.quota!=='function')return;
    const status=el('account-quota-status'),list=el('account-quota-list');
    quotaRefresh.disabled=true;status.textContent='正在查询各后端…';
    const time=v=>{
      const d=new Date(v);return v&&Number.isFinite(d.valueOf())?new Intl.DateTimeFormat(undefined,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(d):'';
    };
    const unavailable={login:'未登录或登录已失效',unconfigured:'未发现本机配置',unavailable:'暂不可读',noUnifiedQuota:'无统一余额，按各供应商分别计量'};
    try{
      const reply=await window.oxDesktop.accounts.quota({refresh:true});
      if(!reply?.ok||!Array.isArray(reply.value?.accounts)){
        status.textContent=reply?.error?.code==='unsupported'?'当前核心还不支持额度查询，其他功能不受影响。':'暂时无法读取额度，历史结果未清除。';return;
      }
      const items=[];
      let codexGroup=null;
      for(const account of reply.value.accounts.slice(0,24)){
        if(account.provider==='codex'&&!codexGroup){
          codexGroup=node('section','settings-opening-list');
          const heading=node('h3','settings-opening-label','Codex · 各账号额度');
          codexGroup.append(heading);
          items.push(codexGroup);
        }
        const row=document.createElement('div');row.className='settings-opening-row';
        const copy=document.createElement('div');copy.className='settings-opening-copy';row.append(copy);
        const title=document.createElement('span');title.className='settings-opening-label';title.textContent=String(account.label||'').slice(0,80);copy.append(title);
        if(account.state==='available'&&Array.isArray(account.windows))for(const w of account.windows.slice(0,24)){
          if(!Number.isFinite(w.remainingPercent)||w.remainingPercent<0||w.remainingPercent>100)continue;
          const line=document.createElement('span');line.className='settings-opening-desc';
          line.textContent=[w.group,w.label,'剩余 '+w.remainingPercent+'%',time(w.resetAt)?'重置 '+time(w.resetAt):''].filter(Boolean).join(' · ');copy.append(line);
        }else{
          const msg=document.createElement('span');msg.className='settings-opening-desc';
          msg.textContent=Object.hasOwn(unavailable,account.state)?unavailable[account.state]:'暂不可读';copy.append(msg);
        }
        if(account.provider==='codex')codexGroup.append(row);else items.push(row);
      }
      list.replaceChildren(...items);status.textContent='上次查询：'+(time(reply.value.observedAt)||'未知')+' · 时间按本机时区显示';
      quotaRefresh.textContent='刷新额度';
    }catch{status.textContent='暂时无法读取额度，历史结果未清除。';}
    finally{quotaRefresh.disabled=false;}
  });
  const fileAccessAllowBtn = el('settings-file-access-allow-btn');
  if (fileAccessAllowBtn) {
    fileAccessAllowBtn.addEventListener('click', () => {
      void controller.configureFileAccess('request');
    });
  }
  const fileAccessRevokeBtn = el('settings-file-access-revoke-btn');
  if (fileAccessRevokeBtn) {
    fileAccessRevokeBtn.addEventListener('click', () => {
      void controller.configureFileAccess('revoke');
    });
  }

  function wireOpeningPrefGroup(groupId, kind) {
    const group = el(groupId);
    if (!group) return;
    const btns = Array.from(group.querySelectorAll('[data-opening-dest]'));
    for (const btn of btns) {
      btn.addEventListener('click', () => {
        const dest = btn.dataset.openingDest;
        if (dest === 'tab' || dest === 'system') {
          void controller.setOpeningPref({ [kind]: dest });
        }
      });
    }
    group.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const cur = lastSnapshot && lastSnapshot.openingPrefs ? lastSnapshot.openingPrefs[kind] : 'tab';
        const next = cur === 'tab' ? 'system' : 'tab';
        void controller.setOpeningPref({ [kind]: next });
        const target = group.querySelector('[data-opening-dest="' + next + '"]');
        if (target) target.focus();
      }
    });
  }
  wireOpeningPrefGroup('settings-opening-web-group', 'web');
  wireOpeningPrefGroup('settings-opening-files-group', 'files');

  el('usage-refresh-btn').addEventListener('click', () => {
    void controller.loadUsage({ date: usageDateInput.value || undefined });
  });
  el('usage-retry-btn').addEventListener('click', () => {
    void controller.loadUsage({ date: usageDateInput.value || undefined });
  });
  usageDateInput.addEventListener('change', () => {
    if (fmt.isValidIsoDate(usageDateInput.value)) {
      void controller.loadUsage({ date: usageDateInput.value });
    }
  });
  const usageDaysGroup = el('usage-days-group');
  if (usageDaysGroup) {
    usageDaysGroup.addEventListener('click', e => {
      const btn = e.target.closest('[data-usage-days]');
      if (!btn) return;
      const d = Number(btn.dataset.usageDays);
      if (Number.isInteger(d) && d > 0) controller.setUsageDays(d);
    });
  }

  // Session Promote Events
  el('session-promote-btn').addEventListener('click', () => {
    if (!lastSnapshot || !lastSnapshot.activeSessionId) return;
    const promo = lastSnapshot.activeSessionPromotion || { state: 'none' };
    if (promo.state === 'none') {
      openPromoteDialog();
    } else if (promo.state === 'unknown' || promo.state === 'requested') {
      void controller.loadSessionPromotion(lastSnapshot.activeSessionId, { silent: false });
    }
  });
  el('promote-close-btn').addEventListener('click', closePromoteDialog);
  el('promote-cancel-btn').addEventListener('click', closePromoteDialog);
  el('promote-create-session-btn').addEventListener('click', () => {
    closePromoteDialog();
    openCreateDialog();
  });
  if (promoteSessionSelect) {
    promoteSessionSelect.addEventListener('change', () => {
      promoteDialogSessionId = promoteSessionSelect.value || '';
      el('promote-error').hidden = true;
    });
  }
  promoteNameInput.addEventListener('input', () => { el('promote-error').hidden = true; });
  promoteRoleSelect.addEventListener('change', () => { el('promote-error').hidden = true; });
  el('promote-form').addEventListener('submit', async e => {
    e.preventDefault();
    const targetSid = promoteDialogSessionId || (lastSnapshot && lastSnapshot.activeSessionId) || '';
    if (!lastSnapshot || !targetSid) return;
    const valid = fmt.validatePromoteInput({
      name: promoteNameInput.value,
      role: promoteRoleSelect.value
    });
    if (!valid.ok) {
      el('promote-error').textContent = valid.error;
      el('promote-error').hidden = false;
      promoteNameInput.focus();
      return;
    }
    const btn = el('promote-submit-btn');
    btn.disabled = true;
    btn.textContent = '提交中…';
    const openedFromNewMenu = promoteDialogFromNewMenu;
    const res = await controller.promoteSession({
      sessionId: targetSid,
      name: valid.name,
      role: valid.role
    });
    if (res && res.ok) {
      closePromoteDialog();
      if (openedFromNewMenu && targetSid !== lastSnapshot.activeSessionId) {
        void controller.selectSession(targetSid);
      }
      const st = res.value && res.value.state;
      if (st === 'requested') {
        controller.setNotice('已向管理员提交正式入职申请，原会话将继续保留。', 'ok');
      } else if (st === 'unknown') {
        controller.setNotice('入职申请结果待确认，请点击「检查申请状态」，勿重复提交。', 'warn');
      } else if (st === 'blocked') {
        controller.setNotice('当前会话暂不可提交入职申请。', 'warn');
      }
    } else {
      el('promote-error').textContent = (res && res.error && res.error.message) || '提交入职申请失败。';
      el('promote-error').hidden = false;
      btn.disabled = false;
      btn.textContent = '提交入职申请';
    }
  });

  // Browser Tab Events
  el('browser-back-btn').addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeBrowser) {
      void controller.controlBrowser(lastSnapshot.activeBrowser.id, 'back');
    }
  });
  el('browser-forward-btn').addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeBrowser) {
      void controller.controlBrowser(lastSnapshot.activeBrowser.id, 'forward');
    }
  });
  el('browser-reload-btn').addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeBrowser) {
      void controller.controlBrowser(lastSnapshot.activeBrowser.id, 'reload');
    }
  });
  el('browser-login-btn').addEventListener('click', async e => {
    const b = lastSnapshot?.activeBrowser;
    const btn = e.currentTarget;
    if (!e.isTrusted || !b?.opened || btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await controller.controlBrowser(b.id, 'loginOptions');
      if (!res?.ok) controller.setNotice(res?.error?.message || '未能打开登录选项。', 'warn');
      else if (res.value?.opened === 'external') {
        controller.setNotice('已请求打开 ' + res.value.browser + '，请在该浏览器完成登录并继续使用。');
      } else if (res.value?.opened === 'settings') {
        controller.setNotice('检查 Windows Hello 后，回到此页重新发起登录。');
      }
    } finally { btn.disabled = false; }
  });
  el('browser-url-form').addEventListener('submit', e => {
    e.preventDefault();
    if (lastSnapshot && lastSnapshot.activeBrowser) {
      void controller.submitBrowserAddress(lastSnapshot.activeBrowser.id, browserUrlInput.value);
    }
  });
  el('browser-mirror-btn')?.addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeBrowser) {
      void controller.controlBrowser(lastSnapshot.activeBrowser.id, 'revokeMirror');
    }
  });
  el('browser-agent-btn').addEventListener('click', () => {
    if (lastSnapshot?.activeBrowser?.agentGranted) {
      void controller.controlBrowser(lastSnapshot.activeBrowser.id, 'revoke');
    }
  });
  el('browser-agent-notice-dismiss').addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeBrowser) {
      void controller.clearBrowserAgentNotice(lastSnapshot.activeBrowser.id);
    }
  });

  // Files Tab Events (Folder Picker, Open Location, Image Viewer, Floating Assistant, Filter, System Open, Keyboard Navigation)
  el('files-pick-btn').addEventListener('click', () => { void controller.pickFilesFolder(); });
  el('files-up-btn').addEventListener('click', () => { void controller.navigateFilesUp(); });
  el('files-open-folder-btn').addEventListener('click', () => { void controller.openFilesLocation('folder'); });
  el('files-open-terminal-btn').addEventListener('click', () => { void controller.openFilesLocation('terminal'); });
  el('files-open-system-btn').addEventListener('click', () => { void controller.openSelectedFileInSystem(); });
  el('files-preview-unsupported-open').addEventListener('click', () => { void controller.openSelectedFileInSystem(); });

  const filesPreviewImgEl = el('files-preview-img');
  if (filesPreviewImgEl) {
    filesPreviewImgEl.addEventListener('load', () => {
      if (!lastSnapshot || lastSnapshot.filesPreviewKind !== 'image') return;
      const safeUrl = fmt.safeFilePreviewUrl(lastSnapshot.filesPreviewUrl, window.location.origin);
      if (filesPreviewImgEl.dataset.expectedUrl !== safeUrl) return;
      controller.setFilesPreviewImgError(false);
      renderFilesView(lastSnapshot);
    });
    filesPreviewImgEl.addEventListener('error', () => {
      if (!lastSnapshot || lastSnapshot.filesPreviewKind !== 'image') return;
      const safeUrl = fmt.safeFilePreviewUrl(lastSnapshot.filesPreviewUrl, window.location.origin);
      if (!safeUrl || filesPreviewImgEl.dataset.expectedUrl !== safeUrl) return;
      controller.setFilesPreviewImgError(true);
    });
  }
  el('files-img-zoom-btn').addEventListener('click', () => {
    const next = (lastSnapshot && lastSnapshot.filesPreviewImgZoom === 'actual') ? 'fit' : 'actual';
    controller.setFilesPreviewImgZoom(next);
  });

  // Text pagination controls (files.textPage: Prev / Next / Read All / First / Reload)
  const scrollPreviewTop = () => {
    const pre = el('files-preview-text');
    const md = el('files-preview-md');
    if (pre) pre.scrollTop = 0;
    if (md) md.scrollTop = 0;
  };
  el('files-page-prev-btn').addEventListener('click', async () => {
    const res = await controller.loadFileTextPage('prev');
    if (res && res.ok) scrollPreviewTop();
  });
  el('files-page-next-btn').addEventListener('click', async () => {
    const res = await controller.loadFileTextPage('next');
    if (res && res.ok) scrollPreviewTop();
  });
  el('files-page-all-btn').addEventListener('click', () => {
    void controller.readAllFileTextPages();
  });
  el('files-page-first-btn').addEventListener('click', async () => {
    const res = await controller.loadFileTextPage('first');
    if (res && res.ok) scrollPreviewTop();
  });
  el('files-page-reload-btn').addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.filesSelectedPath) {
      void controller.readFilePreview(lastSnapshot.filesSelectedPath);
    }
  });

  // 1:1 Tiled Image Viewport Events (scroll, pointer X/Y drag, keyboard arrows, reset, resize)
  const filesTiledViewport = el('files-tiled-viewport');
  const filesTiledResetBtn = el('files-tiled-reset-btn');
  if (filesTiledResetBtn && filesTiledViewport) {
    filesTiledResetBtn.addEventListener('click', () => {
      filesTiledViewport.scrollLeft = 0;
      filesTiledViewport.scrollTop = 0;
      syncTiledViewport();
    });
  }
  if (filesTiledViewport) {
    filesTiledViewport.addEventListener('scroll', () => {
      scheduleTiledSync();
    }, { passive: true });
    filesTiledViewport.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !tiledActiveConfig) return;
      tiledDragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startScrollLeft: filesTiledViewport.scrollLeft,
        startScrollTop: filesTiledViewport.scrollTop
      };
      filesTiledViewport.dataset.dragging = 'true';
      try { filesTiledViewport.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    filesTiledViewport.addEventListener('pointermove', e => {
      if (!tiledDragState || e.pointerId !== tiledDragState.pointerId) return;
      const dx = e.clientX - tiledDragState.startX;
      const dy = e.clientY - tiledDragState.startY;
      filesTiledViewport.scrollLeft = Math.max(0, tiledDragState.startScrollLeft - dx);
      filesTiledViewport.scrollTop = Math.max(0, tiledDragState.startScrollTop - dy);
      scheduleTiledSync();
    });
    const endTiledDrag = e => {
      if (!tiledDragState || (e && e.pointerId !== undefined && e.pointerId !== tiledDragState.pointerId)) return;
      tiledDragState = null;
      filesTiledViewport.dataset.dragging = 'false';
    };
    filesTiledViewport.addEventListener('pointerup', endTiledDrag);
    filesTiledViewport.addEventListener('pointercancel', endTiledDrag);
    filesTiledViewport.addEventListener('keydown', e => {
      if (!tiledActiveConfig) return;
      const step = e.shiftKey ? 512 : 256;
      if (e.key === 'ArrowRight') { e.preventDefault(); filesTiledViewport.scrollLeft += step; scheduleTiledSync(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); filesTiledViewport.scrollLeft = Math.max(0, filesTiledViewport.scrollLeft - step); scheduleTiledSync(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); filesTiledViewport.scrollTop += step; scheduleTiledSync(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); filesTiledViewport.scrollTop = Math.max(0, filesTiledViewport.scrollTop - step); scheduleTiledSync(); }
      else if (e.key === 'Home') { e.preventDefault(); filesTiledViewport.scrollLeft = 0; filesTiledViewport.scrollTop = 0; syncTiledViewport(); }
    });
    if (typeof ResizeObserver === 'function') {
      tiledResizeObserver = new ResizeObserver(() => {
        if (tiledActiveConfig) scheduleTiledSync();
      });
      tiledResizeObserver.observe(filesTiledViewport);
    }
  }

  el('files-assistant-fab').addEventListener('click', () => {
    controller.setFileActionPanelOpen(!(lastSnapshot && lastSnapshot.fileActionPanelOpen));
  });
  el('files-assistant-close-btn').addEventListener('click', () => {
    controller.setFileActionPanelOpen(false);
  });
  el('files-assistant-cancel-btn').addEventListener('click', () => {
    controller.cancelPluginFileAction({ closePanel: false });
  });
  el('files-assistant-open-session-btn').addEventListener('click', () => {
    const run = lastSnapshot && lastSnapshot.fileActionRun;
    if (run && run.sessionId) {
      void controller.selectSession(run.sessionId);
    }
  });
  el('files-assistant-copy-btn').addEventListener('click', () => {
    const run = lastSnapshot && lastSnapshot.fileActionRun;
    if (run && typeof run.answer === 'string' && run.answer) {
      void copyText(run.answer, el('files-assistant-copy-btn'));
    }
  });
  el('files-assistant-retry-btn').addEventListener('click', () => {
    const run = lastSnapshot && lastSnapshot.fileActionRun;
    if (run && run.pluginId && run.actionId) {
      void controller.runPluginFileAction({ pluginId: run.pluginId, actionId: run.actionId });
    }
  });

  const filesFilterInput = el('files-filter-input');
  filesFilterInput.addEventListener('input', () => {
    controller.setFilesFilter(filesFilterInput.value);
  });
  filesFilterInput.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') {
      const firstBtn = el('files-entries-list').querySelector('.files-entry-btn');
      if (firstBtn) {
        e.preventDefault();
        firstBtn.focus();
      }
    } else if (e.key === 'Escape' && filesFilterInput.value) {
      e.preventDefault();
      filesFilterInput.value = '';
      controller.setFilesFilter('');
    }
  });

  el('files-entries-list').addEventListener('keydown', e => {
    const listEl = el('files-entries-list');
    const btns = Array.from(listEl.querySelectorAll('.files-entry-btn'));
    if (e.key === 'Backspace') {
      if (lastSnapshot && !lastSnapshot.filesSingleFile && (lastSnapshot.filesPath || lastSnapshot.hasFilesComputerFeature)) {
        e.preventDefault();
        void controller.navigateFilesUp();
      }
      return;
    }
    if (btns.length === 0) return;
    const curIdx = btns.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = curIdx < 0 ? 0 : Math.min(curIdx + 1, btns.length - 1);
      btns[next].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (curIdx <= 0) {
        if (!el('files-filter-wrap').hidden) filesFilterInput.focus();
        else btns[0].focus();
      } else {
        btns[curIdx - 1].focus();
      }
    } else if (e.key === 'Enter' && curIdx >= 0) {
      e.preventDefault();
      btns[curIdx].click();
    }
  });

  const filesComputerRefreshBtn = el('files-computer-refresh-btn');
  if (filesComputerRefreshBtn) {
    filesComputerRefreshBtn.addEventListener('click', () => { void controller.loadFilesComputer({ silent: false }); });
  }
  const filesComputerAllowBtn = el('files-computer-allow-btn');
  if (filesComputerAllowBtn) {
    filesComputerAllowBtn.addEventListener('click', () => { void controller.authorizeFilesComputer(); });
  }
  const filesComputerPickBtn = el('files-computer-pick-btn');
  if (filesComputerPickBtn) {
    filesComputerPickBtn.addEventListener('click', () => { void controller.pickFilesFolder({ openTabOnSuccess: true }); });
  }

  // Plugins Tab Events
  el('plugins-refresh-btn').addEventListener('click', () => { void controller.loadPlugins({ silent: false }); });
  el('plugin-page-manage-btn').addEventListener('click', () => controller.openPluginsTab());
  const pluginWebBackBtn = el('plugin-web-back-btn');
  const pluginWebForwardBtn = el('plugin-web-forward-btn');
  const pluginWebReloadBtn = el('plugin-web-reload-btn');
  const pluginWebRetryBtn = el('plugin-page-web-retry-btn');
  if (pluginWebBackBtn) {
    pluginWebBackBtn.addEventListener('click', () => {
      if (lastSnapshot && lastSnapshot.activePluginView) {
        void controller.controlPluginWeb(lastSnapshot.activePluginView.tabId, 'back');
      }
    });
  }
  if (pluginWebForwardBtn) {
    pluginWebForwardBtn.addEventListener('click', () => {
      if (lastSnapshot && lastSnapshot.activePluginView) {
        void controller.controlPluginWeb(lastSnapshot.activePluginView.tabId, 'forward');
      }
    });
  }
  if (pluginWebReloadBtn) {
    pluginWebReloadBtn.addEventListener('click', () => {
      if (lastSnapshot && lastSnapshot.activePluginView) {
        void controller.controlPluginWeb(lastSnapshot.activePluginView.tabId, 'reload');
      }
    });
  }
  if (pluginWebRetryBtn) {
    pluginWebRetryBtn.addEventListener('click', () => {
      if (lastSnapshot && lastSnapshot.activePluginView) {
        void controller.controlPluginWeb(lastSnapshot.activePluginView.tabId, 'retry');
      }
    });
  }

  for (const btn of document.querySelectorAll('[data-action="toggle-sidebar"]')) {
    btn.addEventListener('click', () => setDrawer(!drawerOpen));
  }
  for (const btn of document.querySelectorAll('[data-action="open-providers"]')) {
    btn.addEventListener('click', () => {
      controller.openProviders();
      if (isNarrow()) setDrawer(false);
    });
  }

  el('nav-tab-sessions').addEventListener('click', () => controller.setSidebarSection('sessions'));
  el('nav-tab-library').addEventListener('click', () => controller.setSidebarSection('library'));

  // Sidebar 「新建」 Hover + Click + Keyboard Menu (会话 / 员工)
  if (newMenuWrap && newMenuBtn && newMenuPopover) {
    newMenuWrap.addEventListener('pointerenter', e => {
      if (e.pointerType === 'touch' || newMenuBtn.disabled) return;
      clearNewMenuCloseTimer();
      if (!newMenuOpen) setNewMenu(true, { pinned: false, focusFirst: false });
    });
    newMenuWrap.addEventListener('pointerleave', e => {
      if (e.pointerType === 'touch' || newMenuPinned) return;
      clearNewMenuCloseTimer();
      newMenuCloseTimer = window.setTimeout(() => {
        newMenuCloseTimer = null;
        if (!newMenuPinned && !newMenuWrap.contains(document.activeElement)) {
          setNewMenu(false);
        }
      }, 130);
    });
    newMenuBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (newMenuBtn.disabled) return;
      if (newMenuOpen && newMenuPinned) {
        setNewMenu(false, { restoreFocus: true });
      } else {
        setNewMenu(true, { pinned: true, focusFirst: true });
      }
    });
    newMenuBtn.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setNewMenu(true, { pinned: true, focusFirst: true });
      }
    });
    newMenuPopover.addEventListener('keydown', e => {
      const items = [newMenuSessionBtn, newMenuEmployeeBtn].filter(b => b && !b.disabled);
      if (items.length === 0) return;
      const curIdx = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(curIdx + 1 + items.length) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        items[(curIdx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (e.key === '1' && newMenuSessionBtn && !newMenuSessionBtn.disabled) {
        e.preventDefault();
        newMenuSessionBtn.click();
      } else if (e.key === '2' && newMenuEmployeeBtn && !newMenuEmployeeBtn.disabled) {
        e.preventDefault();
        newMenuEmployeeBtn.click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        setNewMenu(false, { restoreFocus: true });
      }
    });
    document.addEventListener('pointerdown', e => {
      if (newMenuOpen && !newMenuWrap.contains(e.target)) {
        setNewMenu(false);
      }
    });
  }
  if (newMenuSessionBtn) {
    newMenuSessionBtn.addEventListener('click', () => {
      setNewMenu(false);
      if (isNarrow()) setDrawer(false);
      openCreateDialog();
    });
  }
  if (newMenuEmployeeBtn) {
    newMenuEmployeeBtn.addEventListener('click', () => {
      setNewMenu(false);
      if (isNarrow()) setDrawer(false);
      openNewEmployeeEntry();
    });
  }
  el('welcome-new-btn').addEventListener('click', () => openCreateDialog());
  el('welcome-refresh-btn').addEventListener('click', () => { void controller.loadProviders(); });
  el('welcome-library-choose').addEventListener('click', () => { void controller.chooseLibrarySource(); });
  el('welcome-library-all').addEventListener('click', () => {
    controller.setSidebarSection('library');
    if (isNarrow()) setDrawer(true);
  });

  el('providers-nav-btn').addEventListener('click', () => {
    controller.openProviders();
    if (isNarrow()) setDrawer(false);
  });
  el('providers-refresh-btn').addEventListener('click', () => {
    void controller.loadProviders();
    if (lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.codexAccounts) {
      void controller.loadCodexProfiles({ silent: false });
    }
  });
  el('providers-error-retry').addEventListener('click', () => { void controller.loadProviders(); });

  // Sessions List & Detail
  el('sessions-retry').addEventListener('click', () => { void controller.loadSessions(); });
  el('sessions-more-btn').addEventListener('click', () => { void controller.loadSessions({ append: true }); });

  el('older-turns-btn').addEventListener('click', () => {
    pendingAnchor = {
      scrollHeight: viewportEl.scrollHeight,
      scrollTop: viewportEl.scrollTop
    };
    void controller.loadTurns({ older: true });
  });
  el('turns-retry-btn').addEventListener('click', () => { void controller.loadTurns({ older: false }); });

  viewportEl.addEventListener('scroll', checkNearBottom, { passive: true });
  el('jump-latest-btn').addEventListener('click', scrollToBottom);

  // Library List, Search, Detail & Branch
  el('library-choose-btn').addEventListener('click', () => { void controller.chooseLibrarySource(); });
  el('library-empty-choose-btn').addEventListener('click', () => { void controller.chooseLibrarySource(); });
  el('library-empty-show-all-btn')?.addEventListener('click', () => { controller.setLibraryUnreadOnly(false); });
  el('library-unread-filter-btn')?.addEventListener('click', () => {
    controller.setLibraryUnreadOnly(!(lastSnapshot && lastSnapshot.libraryUnreadOnly));
  });
  el('library-retry').addEventListener('click', () => { void controller.loadLibrary({ append: false }); });
  el('library-more-btn').addEventListener('click', () => { void controller.loadLibrary({ append: true }); });

  const librarySearchInput = el('library-search-input');
  librarySearchInput.addEventListener('compositionstart', () => {
    librarySearchComposing = true;
  });
  librarySearchInput.addEventListener('compositionend', () => {
    librarySearchComposing = false;
    void controller.loadLibrary({ append: false, query: librarySearchInput.value });
  });
  librarySearchInput.addEventListener('input', () => {
    if (librarySearchComposing) return;
    void controller.loadLibrary({ append: false, query: librarySearchInput.value });
  });
  librarySearchInput.addEventListener('search', () => {
    if (librarySearchComposing) return;
    if (lastSnapshot && librarySearchInput.value === lastSnapshot.libraryQuery && !lastSnapshot.librarySearchPending) return;
    void controller.loadLibrary({ append: false, query: librarySearchInput.value });
  });
  librarySearchInput.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.isComposing && !librarySearchComposing) {
      void controller.loadLibrary({ append: false, query: librarySearchInput.value });
    }
  });

  el('library-older-btn').addEventListener('click', () => {
    pendingLibraryAnchor = {
      scrollHeight: libraryViewportEl.scrollHeight,
      scrollTop: libraryViewportEl.scrollTop
    };
    void controller.loadLibraryDetail({ older: true });
  });
  el('library-detail-retry').addEventListener('click', () => { void controller.loadLibraryDetail({ older: false }); });
  el('library-refresh-btn').addEventListener('click', () => { void controller.refreshActiveLibrary(); });
  el('library-assigned-drawer-refresh')?.addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeLibraryId && lastSnapshot.activeAssignedTaskId) {
      void controller.loadLibraryAssignedTaskDetail(lastSnapshot.activeLibraryId, lastSnapshot.activeAssignedTaskId, { silent: false });
    }
  });
  el('library-assigned-drawer-close')?.addEventListener('click', () => {
    controller.closeLibraryAssignedTask();
  });
  el('library-branch-btn').addEventListener('click', () => { void controller.branchLibrarySession(); });
  el('library-branch-footer-btn').addEventListener('click', () => { void controller.branchLibrarySession(); });

  function closeModelSwitchPopover() {
    modelSwitchState.open = false;
    modelSwitchState.employeeId = null;
    modelSwitchState.activeSwitchId = null;
    modelSwitchState.seq++;
    if (modelSwitchState.pollTimer) {
      clearTimeout(modelSwitchState.pollTimer);
      modelSwitchState.pollTimer = null;
    }
    const pop = el('library-model-switch-popover');
    const pill = el('library-model-pill');
    if (pop) pop.hidden = true;
    if (pill) pill.setAttribute('aria-expanded', 'false');
  }

  async function openModelSwitchPopover() {
    const snap = lastSnapshot;
    const empId = snap && snap.activeLibraryId;
    const bridge = window.oxDesktop;
    const pop = el('library-model-switch-popover');
    const body = el('library-model-switch-body');
    const pill = el('library-model-pill');
    if (!empId || !bridge?.library?.modelSwitchStatus || !bridge?.library?.modelSwitch || !pop || !body || !pill) return;

    const switchReply = async (request) => {
      const response = await request;
      if (!response?.ok) {
        return { ok: false, error: response?.error?.message || '切换入口暂不可用，请确认本机工厂服务在线。' };
      }
      return response.value || { ok: false, error: '模型切换服务没有返回结果。' };
    };

    const mySeq = ++modelSwitchState.seq;
    if (modelSwitchState.pollTimer) { clearTimeout(modelSwitchState.pollTimer); modelSwitchState.pollTimer = null; }
    modelSwitchState.open = true;
    modelSwitchState.employeeId = empId;
    if (libraryAccountOpen) closeLibraryAccountPopover();
    modelSwitchState.activeSwitchId = null;
    pop.hidden = false;
    pill.setAttribute('aria-expanded', 'true');

    const loadingEl = node('p', 'employee-model-switch-status', '正在读取模型设置…');
    body.replaceChildren(loadingEl);

    let data;
    try {
      data = await switchReply(bridge.library.modelSwitchStatus({ id: empId }));
    } catch (err) {
      if (modelSwitchState.seq !== mySeq) return;
      loadingEl.dataset.tone = 'error';
      loadingEl.textContent = (err && err.message) || '切换入口暂不可用，请确认本机工厂服务在线。';
      return;
    }
    if (modelSwitchState.seq !== mySeq || !modelSwitchState.open) return;
    if (data?.ok === false) {
      loadingEl.dataset.tone = 'error';
      loadingEl.textContent = data.error || '模型切换暂不可用。';
      return;
    }
    if (!data || !data.supported) {
      loadingEl.textContent = (data && data.reason) || '目前仅支持 Codex 和 AGY 员工切换模型。';
      return;
    }

    const d = {
      backend: data.backend || 'agy',
      model: data.model || '',
      thinking: data.thinking || 'medium',
      codexBound: Boolean(data.codexBound),
      pending: data.pending || null
    };

    const makeField = (labelText, controlEl) => {
      const wrap = node('label', 'employee-model-switch-field');
      wrap.append(node('span', 'employee-model-switch-label', labelText), controlEl);
      return wrap;
    };

    const backendSel = document.createElement('select');
    backendSel.className = 'employee-model-switch-input';
    backendSel.setAttribute('aria-label', '模型后端');
    if (d.codexBound || d.backend === 'codex') {
      const optCodex = document.createElement('option');
      optCodex.value = 'codex';
      optCodex.textContent = 'Codex';
      backendSel.append(optCodex);
    }
    const optAgy = document.createElement('option');
    optAgy.value = 'agy';
    optAgy.textContent = 'AGY';
    backendSel.append(optAgy);
    backendSel.value = d.backend;

    const codexDatalist = document.createElement('datalist');
    codexDatalist.id = 'library-codex-models-list';
    const modelInput = document.createElement('input');
    modelInput.type = 'text';
    modelInput.className = 'employee-model-switch-input';
    modelInput.setAttribute('aria-label', 'Codex 模型 ID');
    modelInput.setAttribute('list', codexDatalist.id);
    modelInput.placeholder = '例如 gpt-6.2-sol';
    modelInput.value = d.backend === 'codex' ? d.model : '';

    const familySel = document.createElement('select');
    familySel.className = 'employee-model-switch-input';
    familySel.setAttribute('aria-label', 'AGY 模型系列');
    for (const [val, txt] of [['neon', 'Gemini 4 Neon'], ['carbon', 'Gemini 4 Carbon']]) {
      const o = document.createElement('option');
      o.value = val;
      o.textContent = txt;
      familySel.append(o);
    }
    if (d.model && d.model.includes('-carbon-')) familySel.value = 'carbon';

    const effortSel = document.createElement('select');
    effortSel.className = 'employee-model-switch-input';
    effortSel.setAttribute('aria-label', '思考深度');

    const backendField = makeField('模型后端', backendSel);
    const modelField = makeField('Codex 模型 ID', modelInput);
    modelField.append(codexDatalist);
    const familyField = makeField('Gemini 模型', familySel);
    const effortField = makeField('思考深度', effortSel);

    const crossNote = node('p', 'employee-model-switch-note', '跨后端会等当前工作结束，让员工在原会话自行总结。总结成功才切换；旧会话保留。');
    const statusEl = node('p', 'employee-model-switch-status', `当前：${d.model || '—'} · ${d.thinking || '—'}`);
    statusEl.setAttribute('role', 'status');

    const saveBtn = node('button', 'primary-btn compact-btn', '确认切换');
    saveBtn.type = 'button';
    const cancelBtn = node('button', 'ghost-btn compact-btn', '取消切换');
    cancelBtn.type = 'button';
    cancelBtn.hidden = true;
    const actionsRow = node('div', 'employee-model-switch-actions');
    actionsRow.append(saveBtn, cancelBtn);

    function syncFields() {
      const isAgy = backendSel.value === 'agy';
      modelField.hidden = isAgy;
      familyField.hidden = !isAgy;
      crossNote.hidden = backendSel.value === d.backend;
      const levels = isAgy ? ['low', 'medium', 'high', 'xhigh', 'max'] : ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
      const prevEffort = effortSel.value;
      effortSel.replaceChildren(...levels.map(lvl => {
        const o = document.createElement('option');
        o.value = lvl;
        o.textContent = lvl;
        return o;
      }));
      if (levels.includes(prevEffort)) effortSel.value = prevEffort;
      else if (backendSel.value === d.backend && levels.includes(d.thinking)) effortSel.value = d.thinking;
      else effortSel.value = 'medium';
    }
    backendSel.addEventListener('change', syncFields);
    syncFields();

    // Populate Codex model suggestions best-effort from local provider catalog
    if (bridge.providers && typeof bridge.providers.models === 'function') {
      void Promise.resolve(bridge.providers.models({ id: 'codex' })).then(res => {
        if (modelSwitchState.seq !== mySeq || !Array.isArray(res?.items)) return;
        codexDatalist.replaceChildren(...res.items.map(item => {
          const o = document.createElement('option');
          o.value = item.id;
          if (item.label && item.label !== item.id) o.label = item.label;
          return o;
        }));
      }).catch(() => {});
    }

    function applyRecord(r) {
      if (!r) return;
      const pending = r.status === 'pending';
      modelSwitchState.activeSwitchId = pending ? r.id : null;
      cancelBtn.hidden = !pending;
      saveBtn.disabled = pending;
      statusEl.removeAttribute('data-tone');
      if (pending) {
        statusEl.textContent = r.summaryJobId ? '旧会话正在准备交接，仍可取消切换。' : '已排队：当前工作结束后才切换。';
      } else if (r.status === 'done') {
        statusEl.dataset.tone = 'success';
        statusEl.textContent = `已切换到 ${r.model}；下一轮生效。`;
        d.backend = r.backend || d.backend;
        d.model = r.model || d.model;
        d.thinking = r.thinking || d.thinking;
        backendSel.value = d.backend;
        modelInput.value = d.backend === 'codex' ? d.model : '';
        familySel.value = d.model.includes('-carbon-') ? 'carbon' : 'neon';
        syncFields();
        void controller.refreshActiveLibrary();
      } else if (r.status === 'cancelled') {
        statusEl.textContent = '已取消切换，仍使用原模型。';
      } else if (r.status === 'unchanged') {
        statusEl.textContent = '模型没有变化。';
      } else {
        statusEl.dataset.tone = 'error';
        statusEl.textContent = r.error || '切换失败';
      }
    }

    async function pollSwitch(switchId) {
      if (modelSwitchState.seq !== mySeq || modelSwitchState.activeSwitchId !== switchId) return;
      try {
        const res = await switchReply(bridge.library.modelSwitchStatus({ id: empId, switchId }));
        if (modelSwitchState.seq !== mySeq || modelSwitchState.activeSwitchId !== switchId) return;
        if (res && res.ok && res.record) applyRecord(res.record);
      } catch {}
      if (modelSwitchState.seq === mySeq && modelSwitchState.activeSwitchId === switchId) {
        modelSwitchState.pollTimer = setTimeout(() => { void pollSwitch(switchId); }, 2500);
      }
    }

    saveBtn.addEventListener('click', async () => {
      const targetBackend = backendSel.value;
      const targetEffort = effortSel.value;
      const targetModel = targetBackend === 'agy'
        ? `gemini-4-${familySel.value}-${targetEffort}`
        : modelInput.value.trim();
      if (!targetModel) {
        statusEl.dataset.tone = 'error';
        statusEl.textContent = '请输入有效的模型 ID。';
        return;
      }
      saveBtn.disabled = true;
      statusEl.removeAttribute('data-tone');
      statusEl.textContent = '正在提交模型切换…';
      try {
        const res = await switchReply(bridge.library.modelSwitch({
          id: empId,
          backend: targetBackend,
          model: targetModel,
          thinking: targetEffort
        }));
        if (modelSwitchState.seq !== mySeq) return;
        if (!res || !res.ok) {
          statusEl.dataset.tone = 'error';
          statusEl.textContent = (res && res.error) || '切换失败';
          saveBtn.disabled = false;
          return;
        }
        applyRecord(res.record);
        if (modelSwitchState.activeSwitchId) {
          modelSwitchState.pollTimer = setTimeout(() => { void pollSwitch(modelSwitchState.activeSwitchId); }, 2500);
        }
      } catch (err) {
        if (modelSwitchState.seq !== mySeq) return;
        statusEl.dataset.tone = 'error';
        statusEl.textContent = (err && err.message) || '切换失败';
        saveBtn.disabled = false;
      }
    });

    cancelBtn.addEventListener('click', async () => {
      const swId = modelSwitchState.activeSwitchId;
      if (!swId) return;
      cancelBtn.disabled = true;
      try {
        const res = await switchReply(bridge.library.modelSwitch({ id: empId, operation: 'cancel', switchId: swId }));
        if (modelSwitchState.seq !== mySeq) return;
        if (!res || !res.ok) {
          statusEl.dataset.tone = 'error';
          statusEl.textContent = (res && res.error) || '取消失败';
          return;
        }
        applyRecord(res.record);
      } catch (err) {
        if (modelSwitchState.seq !== mySeq) return;
        statusEl.dataset.tone = 'error';
        statusEl.textContent = (err && err.message) || '取消失败';
      } finally {
        cancelBtn.disabled = false;
      }
    });

    body.replaceChildren(backendField, modelField, familyField, effortField, crossNote, actionsRow, statusEl);
    if (d.pending) {
      applyRecord(d.pending);
      if (modelSwitchState.activeSwitchId) {
        modelSwitchState.pollTimer = setTimeout(() => { void pollSwitch(modelSwitchState.activeSwitchId); }, 2500);
      }
    }
  }

  const libraryModelPillBtn = el('library-model-pill');
  if (libraryModelPillBtn) {
    libraryModelPillBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (libraryModelPillBtn.disabled) return;
      if (modelSwitchState.open) closeModelSwitchPopover();
      else void openModelSwitchPopover();
    });
  }
  const libraryModelSwitchCloseBtn = el('library-model-switch-close');
  if (libraryModelSwitchCloseBtn) {
    libraryModelSwitchCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeModelSwitchPopover();
    });
  }
  document.addEventListener('click', (e) => {
    if (!modelSwitchState.open) return;
    const wrap = el('library-model-switch-wrap');
    if (wrap && !wrap.contains(e.target)) closeModelSwitchPopover();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modelSwitchState.open) {
      closeModelSwitchPopover();
      el('library-model-pill')?.focus();
    }
  });

  function closeLibraryAccountPopover({ restoreFocus = false } = {}) {
    libraryAccountOpen = false;
    libraryAccountEmployeeId = '';
    libraryAccountDraft = '';
    const pop = el('library-account-switch-popover');
    const pill = el('library-account-pill');
    if (pop) pop.hidden = true;
    if (pill) {
      pill.setAttribute('aria-expanded', 'false');
      if (restoreFocus) pill.focus();
    }
  }

  function renderLibraryAccountSwitchControl(snap) {
    const wrap = el('library-account-switch-wrap');
    const pillLabel = el('library-account-pill-label');
    const s = snap && snap.activeLibrarySession;
    const empId = snap && snap.activeLibraryId;
    const canShow = Boolean(
      snap &&
      snap.capabilities &&
      snap.capabilities.codexAccountSwitch &&
      empId &&
      s &&
      s.providerId === 'codex'
    );
    if (!wrap) return;
    if (!canShow) {
      wrap.hidden = true;
      if (libraryAccountOpen) closeLibraryAccountPopover();
      return;
    }
    wrap.hidden = false;
    if (libraryAccountOpen && libraryAccountEmployeeId !== empId) {
      closeLibraryAccountPopover();
    }
    const entry = snap.codexAccountBindings && snap.codexAccountBindings['employee:' + empId];
    const data = entry && entry.data;
    const curItem = data && data.items ? data.items.find(x => x.id === data.accountId) : null;
    if (pillLabel) {
      pillLabel.textContent = curItem ? ('账号 · ' + curItem.label) : (data && data.accountId ? ('账号 · ' + data.accountId) : '账号');
    }
    if (libraryAccountOpen) {
      renderCodexTransferPanel({
        snap,
        kind: 'employee',
        targetId: empId,
        draftValue: libraryAccountDraft,
        setDraftValue: v => { libraryAccountDraft = v; },
        els: {
          section: null,
          followRow: el('library-account-follow-row'),
          followOnBtn: el('library-account-follow-on'),
          followOffBtn: el('library-account-follow-off'),
          followMeta: el('library-account-follow-meta'),
          select: el('library-account-select'),
          status: el('library-account-status'),
          quotaBtn: el('library-account-quota-btn'),
          refreshBtn: el('library-account-refresh-btn'),
          quotaNote: el('library-account-quota-note'),
          reason: el('library-account-reason'),
          transferNote: el('library-account-transfer-note'),
          notice: el('library-account-notice'),
          error: el('library-account-error'),
          switchBtn: el('library-account-switch-btn')
        }
      });
    }
  }

  function openLibraryAccountPopover() {
    const snap = lastSnapshot;
    const empId = snap && snap.activeLibraryId;
    const s = snap && snap.activeLibrarySession;
    const pop = el('library-account-switch-popover');
    const pill = el('library-account-pill');
    if (!snap || !empId || !s || s.providerId !== 'codex' || !snap.capabilities.codexAccountSwitch || !pop || !pill) return;
    if (modelSwitchState.open) closeModelSwitchPopover();
    libraryAccountOpen = true;
    libraryAccountEmployeeId = empId;
    libraryAccountDraft = '';
    pop.hidden = false;
    pill.setAttribute('aria-expanded', 'true');
    renderLibraryAccountSwitchControl(snap);
    void controller.loadCodexAccountBinding('employee', empId, { silent: false });
  }

  el('library-account-pill')?.addEventListener('click', e => {
    e.stopPropagation();
    if (libraryAccountOpen) closeLibraryAccountPopover();
    else openLibraryAccountPopover();
  });
  el('library-account-switch-close')?.addEventListener('click', e => {
    e.stopPropagation();
    closeLibraryAccountPopover({ restoreFocus: true });
  });
  el('library-account-cancel-btn')?.addEventListener('click', e => {
    e.stopPropagation();
    closeLibraryAccountPopover({ restoreFocus: true });
  });
  el('library-account-select')?.addEventListener('change', () => {
    libraryAccountDraft = el('library-account-select').value;
    if (lastSnapshot) renderLibraryAccountSwitchControl(lastSnapshot);
  });
  el('library-account-refresh-btn')?.addEventListener('click', () => {
    if (libraryAccountEmployeeId) {
      void controller.loadCodexAccountBinding('employee', libraryAccountEmployeeId, { silent: false });
    }
  });
  el('library-account-quota-btn')?.addEventListener('click', () => {
    if (libraryAccountDraft) {
      void controller.loadCodexProfileQuota(libraryAccountDraft, { silent: false });
    }
  });
  el('library-account-switch-btn')?.addEventListener('click', async () => {
    if (!lastSnapshot || !libraryAccountEmployeeId || !libraryAccountDraft) return;
    const entry = lastSnapshot.codexAccountBindings && lastSnapshot.codexAccountBindings['employee:' + libraryAccountEmployeeId];
    const data = entry && entry.data;
    if (!data || !data.canSwitch || !data.expected || libraryAccountDraft === data.accountId) return;
    const res = await controller.switchCodexAccount({
      kind: 'employee',
      id: libraryAccountEmployeeId,
      accountId: libraryAccountDraft,
      expected: data.expected
    });
    if (res && res.ok && res.value) {
      libraryAccountDraft = res.value.accountId || '';
    }
  });
  const setLibraryFollowPolicy = async follow => {
    if (!lastSnapshot || !libraryAccountEmployeeId) return;
    const entry = lastSnapshot.codexAccountBindings && lastSnapshot.codexAccountBindings['employee:' + libraryAccountEmployeeId];
    const data = entry && entry.data;
    if (!data || !data.canSwitch || !data.expected || data.follow === follow) return;
    const res = await controller.setCodexAccountFollow({
      kind: 'employee',
      id: libraryAccountEmployeeId,
      expected: data.expected,
      follow
    });
    if (res && res.ok && res.value) {
      libraryAccountDraft = res.value.accountId || '';
    }
  };
  el('library-account-follow-on')?.addEventListener('click', () => {
    void setLibraryFollowPolicy(true);
  });
  el('library-account-follow-off')?.addEventListener('click', () => {
    void setLibraryFollowPolicy(false);
  });
  document.addEventListener('click', e => {
    if (!libraryAccountOpen) return;
    const wrap = el('library-account-switch-wrap');
    if (wrap && !wrap.contains(e.target)) closeLibraryAccountPopover();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && libraryAccountOpen) {
      closeLibraryAccountPopover({ restoreFocus: true });
    }
  });

  function syncLibraryDraftFromDom() {
    autoSizeTextarea(libraryTalkInput);
    if (lastSnapshot && lastSnapshot.activeLibraryId) {
      controller.setLibraryDraft(lastSnapshot.activeLibraryId, libraryTalkInput.value);
    }
  }

  libraryTalkInput.addEventListener('compositionstart', () => {
    libraryComposing = true;
  });
  libraryTalkInput.addEventListener('compositionend', () => {
    libraryComposing = false;
    syncLibraryDraftFromDom();
  });
  libraryTalkInput.addEventListener('input', syncLibraryDraftFromDom);
  libraryTalkInput.addEventListener('change', syncLibraryDraftFromDom);
  libraryTalkInput.addEventListener('paste', e => {
    const imgFiles = extractClipboardImageFiles(e.clipboardData);
    if (imgFiles.length === 0) return; // Plain text paste passes through untouched
    e.preventDefault();
    const targetLibraryId = lastSnapshot ? lastSnapshot.activeLibraryId : '';
    if (!targetLibraryId) return;
    void controller.stageLibraryImages(targetLibraryId, imgFiles);
  });

  libraryTalkInput.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || libraryComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      syncLibraryDraftFromDom();
      if (lastSnapshot && lastSnapshot.canTalkActiveLibrary) {
        void controller.talkToLibraryWorker(lastSnapshot.activeLibraryId);
      }
    }
  });

  function selectTalkModeButton(mode, { focus = false } = {}) {
    if (mode !== 'queue' && mode !== 'steer') return;
    if (lastSnapshot && lastSnapshot.activeLibraryTalking) return;
    controller.setLibraryTalkMode(lastSnapshot ? lastSnapshot.activeLibraryId : '', mode);
    if (focus) {
      const targetBtn = mode === 'steer' ? libraryModeSteerBtn : libraryModeQueueBtn;
      targetBtn.focus();
    }
  }

  libraryModeQueueBtn.addEventListener('click', () => selectTalkModeButton('queue'));
  libraryModeSteerBtn.addEventListener('click', () => selectTalkModeButton('steer'));
  libraryModeGroup.addEventListener('keydown', e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const cur = lastSnapshot ? lastSnapshot.activeLibraryMode : 'queue';
      const next = cur === 'queue' ? 'steer' : 'queue';
      selectTalkModeButton(next, { focus: true });
    }
  });

  el('library-talk-form').addEventListener('submit', e => {
    e.preventDefault();
    libraryComposing = false;
    syncLibraryDraftFromDom();
    if (lastSnapshot && lastSnapshot.canTalkActiveLibrary) {
      void controller.talkToLibraryWorker(lastSnapshot.activeLibraryId);
    }
  });

  // Composer
  function syncComposerDraftFromDom() {
    autoSizeComposer();
    if (lastSnapshot && lastSnapshot.activeSessionId) {
      controller.setDraft(lastSnapshot.activeSessionId, composerInput.value);
    }
  }

  composerInput.addEventListener('compositionstart', () => {
    composerComposing = true;
  });
  composerInput.addEventListener('compositionend', () => {
    composerComposing = false;
    syncComposerDraftFromDom();
  });
  composerInput.addEventListener('input', syncComposerDraftFromDom);
  composerInput.addEventListener('change', syncComposerDraftFromDom);
  composerInput.addEventListener('paste', e => {
    const imgFiles = extractClipboardImageFiles(e.clipboardData);
    if (imgFiles.length === 0) return; // Plain text paste passes through untouched
    e.preventDefault();
    const targetSessionId = lastSnapshot ? lastSnapshot.activeSessionId : '';
    if (!targetSessionId) return;
    void controller.stageSessionImages(targetSessionId, imgFiles);
  });

  composerInput.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || composerComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      syncComposerDraftFromDom();
      if (lastSnapshot && lastSnapshot.canSendActive) {
        void controller.sendMessage(lastSnapshot.activeSessionId);
      }
    }
  });

  el('composer-form').addEventListener('submit', e => {
    e.preventDefault();
    composerComposing = false;
    syncComposerDraftFromDom();
    if (lastSnapshot && lastSnapshot.canSendActive) {
      void controller.sendMessage(lastSnapshot.activeSessionId);
    }
  });

  el('retry-same-op-btn').addEventListener('click', () => {
    if (lastSnapshot && lastSnapshot.activeSessionId) {
      void controller.sendMessage(lastSnapshot.activeSessionId);
    }
  });
  el('retry-dismiss-btn').addEventListener('click', () => controller.discardPendingRetry());
  if (sessionConfigBtn && sessionConfigForm) {
    sessionConfigBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (sessionConfigOpen) closeSessionConfigPopover({ restoreFocus: true });
      else openSessionConfigPopover({ focusTarget: 'model' });
    });
    if (sessionConfigCloseBtn) {
      sessionConfigCloseBtn.addEventListener('click', () => closeSessionConfigPopover({ restoreFocus: true }));
    }
    if (sessionConfigCancelBtn) {
      sessionConfigCancelBtn.addEventListener('click', () => closeSessionConfigPopover({ restoreFocus: true }));
    }
    sessionConfigModelSelect.addEventListener('change', () => {
      sessionConfigDraftModel = sessionConfigModelSelect.value;
      if (sessionConfigError) sessionConfigError.hidden = true;
      if (lastSnapshot) renderSessionConfigPopoverFields(lastSnapshot);
      if (sessionConfigDraftModel === CUSTOM_MODEL_SENTINEL && sessionConfigCustomInput) {
        sessionConfigCustomInput.focus();
      }
    });
    if (sessionConfigCustomInput) {
      sessionConfigCustomInput.addEventListener('input', () => {
        sessionConfigDraftCustom = sessionConfigCustomInput.value;
        if (sessionConfigError) sessionConfigError.hidden = true;
        if (lastSnapshot) renderSessionConfigPopoverFields(lastSnapshot);
      });
    }
    sessionConfigEffortSelect.addEventListener('change', () => {
      sessionConfigDraftEffort = sessionConfigEffortSelect.value;
      if (sessionConfigError) sessionConfigError.hidden = true;
      if (lastSnapshot) renderSessionConfigPopoverFields(lastSnapshot);
    });
    const submitSessionConfig = async () => {
      const snap = lastSnapshot;
      const session = snap && snap.activeSession;
      if (!snap || !session) return;
      if (sessionConfigError) sessionConfigError.hidden = true;

      const canEditModel = Boolean(snap.capabilities.sessionConfigure);
      if (!canEditModel) {
        const res = await controller.setSessionEffort(session.id, sessionConfigDraftEffort || null);
        if (res && res.ok) {
          closeSessionConfigPopover({ restoreFocus: true });
        } else if (sessionConfigError) {
          sessionConfigError.textContent = (res && res.error && res.error.message) || '更新思考深度失败。';
          sessionConfigError.hidden = false;
        }
        return;
      }

      let modelToSend = null;
      const isCustom = sessionConfigDraftModel === CUSTOM_MODEL_SENTINEL;
      if (isCustom) {
        const customCheck = fmt.validateCustomModel(sessionConfigDraftCustom);
        if (!customCheck.ok) {
          if (sessionConfigError) {
            sessionConfigError.textContent = customCheck.error;
            sessionConfigError.hidden = false;
          }
          if (sessionConfigCustomInput) sessionConfigCustomInput.focus();
          return;
        }
        modelToSend = customCheck.trimmed;
      } else if (sessionConfigDraftModel) {
        modelToSend = sessionConfigDraftModel;
      }

      let effortToSend = null;
      if (sessionConfigEffortField && !sessionConfigEffortField.hidden && sessionConfigDraftEffort) {
        const entry = snap.modelsByProvider ? snap.modelsByProvider.codex : null;
        const cfg = fmt.resolveModelEffortConfig(entry, modelToSend || '', { isCustom });
        const storedModel = (typeof session.model === 'string' && session.model.trim()) ? session.model.trim() : '';
        const storedEffort = (typeof session.effort === 'string' && session.effort.trim()) ? session.effort.trim() : '';
        const unchangedStored = (!isCustom && (modelToSend || '') === storedModel && sessionConfigDraftEffort === storedEffort);
        if (cfg.levels.includes(sessionConfigDraftEffort) || unchangedStored) {
          effortToSend = sessionConfigDraftEffort;
        }
      }

      const res = await controller.configureSession(session.id, {
        model: modelToSend,
        effort: effortToSend,
        silentNotice: true
      });
      if (res && res.ok) {
        closeSessionConfigPopover({ restoreFocus: true });
      } else if (sessionConfigError) {
        sessionConfigError.textContent = (res && res.error && res.error.message) || '更新会话设置失败。';
        sessionConfigError.hidden = false;
      }
    };
    if (sessionConfigSaveBtn) {
      sessionConfigSaveBtn.addEventListener('click', () => { void submitSessionConfig(); });
    }
    if (sessionConfigCustomInput) {
      sessionConfigCustomInput.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          void submitSessionConfig();
        }
      });
    }
    if (sessionConfigAccountSelect) {
      sessionConfigAccountSelect.addEventListener('change', () => {
        sessionConfigDraftAccount = sessionConfigAccountSelect.value;
        if (lastSnapshot) renderSessionConfigPopoverFields(lastSnapshot);
      });
    }
    if (sessionConfigAccountRefreshBtn) {
      sessionConfigAccountRefreshBtn.addEventListener('click', () => {
        if (sessionConfigSessionId) {
          void controller.loadCodexAccountBinding('session', sessionConfigSessionId, { silent: false });
        }
      });
    }
    if (sessionConfigAccountQuotaBtn) {
      sessionConfigAccountQuotaBtn.addEventListener('click', () => {
        if (sessionConfigDraftAccount) {
          void controller.loadCodexProfileQuota(sessionConfigDraftAccount, { silent: false });
        }
      });
    }
    if (sessionConfigAccountSwitchBtn) {
      sessionConfigAccountSwitchBtn.addEventListener('click', async () => {
        if (!lastSnapshot || !sessionConfigSessionId || !sessionConfigDraftAccount) return;
        const entry = lastSnapshot.codexAccountBindings && lastSnapshot.codexAccountBindings['session:' + sessionConfigSessionId];
        const data = entry && entry.data;
        if (!data || !data.canSwitch || !data.expected || sessionConfigDraftAccount === data.accountId) return;
        const res = await controller.switchCodexAccount({
          kind: 'session',
          id: sessionConfigSessionId,
          accountId: sessionConfigDraftAccount,
          expected: data.expected
        });
        if (res && res.ok && res.value) {
          sessionConfigDraftAccount = res.value.accountId || '';
        }
      });
    }
    const setSessionFollowPolicy = async follow => {
      if (!lastSnapshot || !sessionConfigSessionId) return;
      const entry = lastSnapshot.codexAccountBindings && lastSnapshot.codexAccountBindings['session:' + sessionConfigSessionId];
      const data = entry && entry.data;
      if (!data || !data.canSwitch || !data.expected || data.follow === follow) return;
      const res = await controller.setCodexAccountFollow({
        kind: 'session',
        id: sessionConfigSessionId,
        expected: data.expected,
        follow
      });
      if (res && res.ok && res.value) {
        sessionConfigDraftAccount = res.value.accountId || '';
      }
    };
    if (sessionConfigAccountFollowOn) {
      sessionConfigAccountFollowOn.addEventListener('click', () => {
        void setSessionFollowPolicy(true);
      });
    }
    if (sessionConfigAccountFollowOff) {
      sessionConfigAccountFollowOff.addEventListener('click', () => {
        void setSessionFollowPolicy(false);
      });
    }
  }

  // Create Dialog Events
  createProviderSelect.addEventListener('change', () => {
    pendingCreatePrefillModel = null;
    createModelExplicitDefault = false;
    createModelSelect.value = '';
    createCustomModelInput.value = '';
    createCustomModelWrap.hidden = true;
    if (createEffortSelect) createEffortSelect.value = '';
    if (createCodexAccountSelect) createCodexAccountSelect.value = '';
    el('create-error').hidden = true;
    if (lastSnapshot) renderCreateModelOptions(lastSnapshot);
    void controller.loadProviderModels(createProviderSelect.value);
    if (createProviderSelect.value === 'codex' && lastSnapshot && lastSnapshot.capabilities && lastSnapshot.capabilities.codexAccounts) {
      void controller.loadCodexProfiles({ silent: lastSnapshot.codexProfilesLoaded });
    }
  });

  if (createCodexAccountSelect) {
    createCodexAccountSelect.addEventListener('change', () => {
      el('create-error').hidden = true;
      if (lastSnapshot) renderCreateCodexAccountOptions(lastSnapshot);
    });
  }

  if (createCodexAccountQuotaBtn) {
    createCodexAccountQuotaBtn.addEventListener('click', () => {
      if (!lastSnapshot) return;
      const defaultId = (lastSnapshot.codexProfiles && lastSnapshot.codexProfiles.defaultId) || '';
      const targetId = (createCodexAccountSelect && createCodexAccountSelect.value) || defaultId;
      if (targetId) void controller.loadCodexProfileQuota(targetId, { silent: false });
    });
  }

  createModelSelect.addEventListener('change', () => {
    pendingCreatePrefillModel = null;
    createModelExplicitDefault = createModelSelect.value === '';
    const isCustom = createModelSelect.value === CUSTOM_MODEL_SENTINEL;
    createCustomModelWrap.hidden = !isCustom;
    el('create-error').hidden = true;
    if (lastSnapshot) renderCreateEffortOptions(lastSnapshot);
    if (isCustom) createCustomModelInput.focus();
  });

  createCustomModelInput.addEventListener('input', () => {
    el('create-error').hidden = true;
    if (lastSnapshot) renderCreateEffortOptions(lastSnapshot);
  });

  if (createEffortSelect) {
    createEffortSelect.addEventListener('change', () => {
      el('create-error').hidden = true;
      if (lastSnapshot) renderCreateEffortOptions(lastSnapshot);
    });
  }

  createInput.addEventListener('input', () => {
    const trimmedLen = createInput.value.trim().length;
    el('create-title-count').textContent = trimmedLen + ' / ' + fmt.TITLE_MAX;
    el('create-error').hidden = true;
  });

  el('create-form').addEventListener('submit', async e => {
    e.preventDefault();
    const valid = fmt.validateTitle(createInput.value);
    if (!valid.ok) {
      el('create-error').textContent = valid.error;
      el('create-error').hidden = false;
      createInput.focus();
      return;
    }

    let modelToSend;
    const selectedModel = createModelSelect.value;
    if (selectedModel === CUSTOM_MODEL_SENTINEL) {
      const customCheck = fmt.validateCustomModel(createCustomModelInput.value);
      if (!customCheck.ok) {
        el('create-error').textContent = customCheck.error;
        el('create-error').hidden = false;
        createCustomModelInput.focus();
        return;
      }
      modelToSend = customCheck.trimmed;
    } else if (selectedModel) {
      modelToSend = selectedModel;
    } else {
      const hasSessionDefault = Boolean(lastSnapshot && lastSnapshot.settingsModels && lastSnapshot.settingsModels.session);
      if (createModelExplicitDefault || hasSessionDefault) {
        modelToSend = null;
      }
    }

    const submitBtn = el('create-submit-btn');
    submitBtn.disabled = true;
    submitBtn.textContent = '创建中…';

    const payload = {
      providerId: createProviderSelect.value,
      title: valid.trimmed
    };
    if (modelToSend !== undefined) payload.model = modelToSend;
    if (createProviderSelect.value === 'codex' && createEffortGroup && !createEffortGroup.hidden && createEffortSelect) {
      const chosenEffort = createEffortSelect.value;
      if (chosenEffort) {
        const codexEntry = lastSnapshot && lastSnapshot.modelsByProvider ? lastSnapshot.modelsByProvider.codex : null;
        const isCustom = selectedModel === CUSTOM_MODEL_SENTINEL;
        const effModel = isCustom ? (typeof modelToSend === 'string' ? modelToSend : '') : (selectedModel || '');
        const cfg = fmt.resolveModelEffortConfig(codexEntry, effModel, { isCustom });
        if (cfg.levels.includes(chosenEffort)) {
          payload.effort = chosenEffort;
        }
      }
    }
    if (
      createProviderSelect.value === 'codex' &&
      createCodexAccountGroup &&
      !createCodexAccountGroup.hidden &&
      createCodexAccountSelect &&
      createCodexAccountSelect.value
    ) {
      payload.codexAccount = createCodexAccountSelect.value;
    }

    const res = await controller.createSession(payload);
    if (res.ok) {
      closeCreateDialog();
      window.requestAnimationFrame(() => composerInput.focus());
    } else {
      el('create-error').textContent = res.error ? res.error.message : '创建对话失败。';
      el('create-error').hidden = false;
      submitBtn.disabled = false;
      submitBtn.textContent = '创建';
      createInput.focus();
    }
  });

  el('create-close-btn').addEventListener('click', closeCreateDialog);
  el('create-cancel-btn').addEventListener('click', closeCreateDialog);

  el('shortcuts-btn').addEventListener('click', openShortcutsDialog);
  el('shortcuts-close-btn').addEventListener('click', closeShortcutsDialog);
  el('shortcuts-ok-btn').addEventListener('click', closeShortcutsDialog);

  el('theme-toggle').addEventListener('click', () => {
    const idx = (THEME_MODES.indexOf(themeMode) + 1) % THEME_MODES.length;
    applyTheme(THEME_MODES[idx]);
  });

  el('toast-close').addEventListener('click', () => controller.clearNotice());

  // Local Factory Service Entry & Panel Events
  serviceToggleBtn.addEventListener('click', e => {
    e.stopPropagation();
    const next = !(lastSnapshot && lastSnapshot.servicePanelOpen);
    if (next) {
      hideBrowserImmediate();
      if (isNarrow()) setDrawer(false);
    }
    controller.setServicePanelOpen(next);
  });
  el('service-close-btn').addEventListener('click', () => controller.setServicePanelOpen(false));
  el('service-refresh-btn').addEventListener('click', () => { void controller.loadServiceStatus({ silent: false }); });
  el('service-start-btn').addEventListener('click', () => { void controller.startService(); });
  const serviceRestartModal = el('service-restart-dialog');
  el('service-restart-btn').addEventListener('click', () => {
    if (serviceRestartModal.open) return;
    serviceRestartModal.returnValue = '';
    serviceRestartModal.showModal();
  });
  serviceRestartModal.addEventListener('close', () => {
    if (serviceRestartModal.returnValue === 'restart') void controller.restartService();
  });
  const recoveryDialog=el('service-recover-dialog'),recoveryConfirm=el('service-recover-confirm');
  el('service-recover-btn').addEventListener('click',()=>{
    if(!recoveryDialog.open)recoveryDialog.showModal();
  });
  el('service-recover-close').addEventListener('click',()=>recoveryDialog.close());
  recoveryConfirm.addEventListener('click',async()=>{
    if(recoveryConfirm.disabled||typeof window.oxDesktop?.service?.recover!=='function')return;
    const info=el('service-recover-status'),results=el('service-recover-results');
    recoveryConfirm.disabled=true;results.replaceChildren();info.textContent='正在检查并恢复，可能需要几十秒…';
    const labels={core:'桌面核心',web:'工厂 Web',pi:'Pi 调度',codex:'工厂 Codex',supervisor:'工厂守护',netlify:'旧 Netlify 中转'};
    const statuses={online:'已在线',started:'已拉起',offline:'离线',failed:'恢复失败',unresponsive:'进程仍在，但未通过探测','port-conflict':'端口被其他进程占用，未强停',duplicate:'检测到多个实例，未强停',disabled:'已停用，不启动',external:'独立管理，未改动'};
    try{
      const r=await window.oxDesktop.service.recover();
      if(!r?.ok){info.textContent=r?.error?.message||'恢复失败，请刷新状态。';return;}
      for(const [k,s] of Object.entries(r.value?.components||{})){
        if(!Object.hasOwn(labels,k)||!Object.hasOwn(statuses,s))continue;
        const li=document.createElement('li');li.textContent=labels[k]+'：'+statuses[s];results.append(li);
      }
      info.textContent=r.value?.busy?'已有恢复或维护操作，请稍后再试。':'检查完成，各组件结果如下。';
    }catch{info.textContent='恢复程序未能返回，请刷新查看当前状态。';}
    finally{recoveryConfirm.disabled=false;void controller.loadServiceStatus({silent:true});}
  });
  el('service-pair-toggle-btn').addEventListener('click', () => { void controller.toggleServicePair(); });
  el('service-pair-retry-btn').addEventListener('click', () => { void controller.loadServicePair({ force: true }); });
  el('service-pair-copy-btn').addEventListener('click', () => {
    const origin = lastSnapshot && lastSnapshot.servicePair ? lastSnapshot.servicePair.origin : '';
    if (origin) void copyText(origin, el('service-pair-copy-btn'));
  });

  // Global Keyboard Shortcuts (Browser-Tab Ergonomics)
  window.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;

    if (mod && !e.altKey && e.key === 'Tab') {
      e.preventDefault();
      void controller.cycleTab(e.shiftKey ? -1 : 1);
      return;
    }

    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'w') {
      if (createDialog.open || promoteDialog.open || (imageLightboxDialog && imageLightboxDialog.open) || (approvalDialog && approvalDialog.open) || shortcutsDialog.open) return;
      e.preventDefault();
      if (lastSnapshot && lastSnapshot.activeTabId) {
        void controller.closeTab(lastSnapshot.activeTabId);
      }
      return;
    }

    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
      if (createDialog.open || promoteDialog.open || (imageLightboxDialog && imageLightboxDialog.open) || (approvalDialog && approvalDialog.open) || shortcutsDialog.open) return;
      e.preventDefault();
      if (newMenuOpen) {
        // Double-tap Ctrl+N immediately starts a new session for fast keyboard muscle memory
        setNewMenu(false);
        if (isNarrow()) setDrawer(false);
        openCreateDialog();
        return;
      }
      if (lastSnapshot && lastSnapshot.hasPromoteFeature) {
        if (isNarrow() && !drawerOpen) setDrawer(true);
        setNewMenu(true, { pinned: true, focusFirst: true });
      } else {
        openCreateDialog();
      }
      return;
    }

    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      if (lastSnapshot && hasLauncherChoices(lastSnapshot)) setTabLauncher(!tabLauncherOpen);
      else openCreateDialog();
      return;
    }

    if (mod && !e.shiftKey && !e.altKey && e.key >= '1' && e.key <= '9') {
      e.preventDefault();
      void controller.activateTabByIndex(Number(e.key));
      return;
    }

    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
      e.preventDefault();
      if (isNarrow()) setDrawer(!drawerOpen);
      return;
    }

    if (mod && e.key === '/') {
      e.preventDefault();
      openShortcutsDialog();
      return;
    }

    if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      if (!lastSnapshot || lastSnapshot.sessions.length === 0) return;
      e.preventDefault();
      const ids = lastSnapshot.sessions.map(s => s.id);
      const curIdx = ids.indexOf(lastSnapshot.activeSessionId);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = curIdx === -1
        ? (step > 0 ? 0 : ids.length - 1)
        : (curIdx + step + ids.length) % ids.length;
      void controller.selectSession(ids[nextIdx]);
      return;
    }

    if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setTabPicker(!tabPickerOpen);
      return;
    }

    if (e.key === 'Escape') {
      if (sessionContextMenuOpen) {
        closeSessionContextMenu({ restoreFocus: true });
        return;
      }
      if (sessionConfigOpen) {
        closeSessionConfigPopover({ restoreFocus: true });
        return;
      }
      if (newMenuOpen) {
        setNewMenu(false, { restoreFocus: true });
        return;
      }
      if (tabLauncherOpen) {
        setTabLauncher(false);
        return;
      }
      if (lastSnapshot && lastSnapshot.servicePanelOpen) {
        controller.setServicePanelOpen(false);
        return;
      }
      if (lastSnapshot && lastSnapshot.fileActionPanelOpen) {
        controller.setFileActionPanelOpen(false);
        return;
      }
      if (tabPickerOpen) {
        setTabPicker(false);
        return;
      }
      if (lastSnapshot && lastSnapshot.activeAssignedTaskId && lastSnapshot.activeTab && lastSnapshot.activeTab.kind === 'library') {
        controller.closeLibraryAssignedTask();
        return;
      }
      if (drawerOpen) {
        setDrawer(false);
        return;
      }
    }

    // Enabled plugin keyboard shortcuts (never run disabled plugins)
    if (lastSnapshot && Array.isArray(lastSnapshot.pluginShortcuts) && lastSnapshot.pluginShortcuts.length > 0) {
      const target = e.target;
      const inEditable = Boolean(target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable));
      const hasModifier = Boolean(e.ctrlKey || e.metaKey || e.altKey);
      if (!inEditable || hasModifier) {
        for (const sc of lastSnapshot.pluginShortcuts) {
          if (fmt.matchesShortcutChord(e, sc.key)) {
            e.preventDefault();
            void controller.runPluginAction(sc.pluginId, sc.action);
            return;
          }
        }
      }
    }
  });

  window.addEventListener('hashchange', () => {
    if (hashSyncSuppressed) return;
    if (lastSnapshot && lastSnapshot.activeTab && fmt.buildHashRoute(lastSnapshot.activeTab) === window.location.hash) return;
    void controller.applyRoute(fmt.parseHashRoute(window.location.hash));
  });

  window.addEventListener('resize', () => {
    if (sessionContextMenuOpen) closeSessionContextMenu();
    if (!isNarrow() && drawerOpen) setDrawer(false);
    syncTabOverflow();
    syncBrowserVisibility();
    const activeEl = tabStripEl.querySelector('[aria-selected="true"]');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  });
  window.addEventListener('blur', () => {
    if (sessionContextMenuOpen) closeSessionContextMenu();
  });

  const cleanup = () => {
    closeSessionContextMenu();
    hideBrowserImmediate();
    clearTiledViewport();
    if (browserResizeObserver) {
      try { browserResizeObserver.disconnect(); } catch { /* ignore */ }
      browserResizeObserver = null;
    }
    if (pdfResizeObserver) {
      try { pdfResizeObserver.disconnect(); } catch { /* ignore */ }
      pdfResizeObserver = null;
    }
    if (tiledResizeObserver) {
      try { tiledResizeObserver.disconnect(); } catch { /* ignore */ }
      tiledResizeObserver = null;
    }
    document.removeEventListener('visibilitychange', onVisibilityChange);
    controller.flushLayout();
    controller.destroy();
  };
  window.addEventListener('pagehide', cleanup, { once: true });
  window.addEventListener('beforeunload', cleanup, { once: true });

  applyTheme(themeMode);
  void controller.init(fmt.parseHashRoute(window.location.hash));
})();
