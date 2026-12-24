'use strict';
(function initState(root) {
  const fmt = typeof module !== 'undefined' && module.exports
    ? require('./format.js')
    : root.OxFormat;
  const flowsModel = typeof module !== 'undefined' && module.exports
    ? require('./flows-model.js')
    : root.OxFlowsModel;

  function isValidBridge(bridge) {
    return Boolean(
      bridge &&
      bridge.version === 1 &&
      bridge.providers &&
      typeof bridge.providers.list === 'function' &&
      typeof bridge.providers.check === 'function' &&
      bridge.sessions &&
      typeof bridge.sessions.list === 'function' &&
      typeof bridge.sessions.get === 'function' &&
      typeof bridge.sessions.create === 'function' &&
      typeof bridge.sessions.send === 'function' &&
      typeof bridge.sessions.onChange === 'function'
    );
  }

  function detectCapabilities(bridge) {
    if (!isValidBridge(bridge)) {
      return {
        windowControls: false,
        providerModels: false,
        providerConfigure: false,
        library: false,
        libraryChooseSource: false,
        libraryBranch: false,
        libraryStatus: false,
        libraryTalk: false,
        libraryReceipt: false,
        libraryModelSwitch: false,
        libraryMarkRead: false,
        libraryRefreshUnread: false,
        libraryAssignedTasks: false,
        service: false,
        serviceStart: false,
        serviceRestart: false,
        servicePair: false,
        workspaceBrowser: false,
        workspaceBrowserEvents: false,
        sessionConfigure: false,
        sessionEffort: false,
        workspacePickFolder: false,
        workspaceFileAccess: false,
        workspacePublish: false,
        workspaceReply: false,
        workspaceRestoreLayout: false,
        workspaceRememberLayout: false,
        workspaceFlushLayout: false,
        tools: false,
        toolsEvents: false,
        approvals: false,
        codexAccounts: false,
        codexAccountLogin: false,
        codexAccountSwitch: false,
        codexAccountFollow: false,
        codexFactorySwitch: false
      };
    }
    const win = bridge.window;
    const lib = bridge.library;
    const svc = bridge.service;
    const ws = bridge.workspace;
    const tools = bridge.tools;
    const ci = bridge.chatImages;
    const ph = bridge.projectHome;
    const ap = bridge.approvals;
    const acct = bridge.accounts;
    return {
      windowControls: Boolean(
        win &&
        typeof win.minimize === 'function' &&
        typeof win.toggleMaximize === 'function' &&
        typeof win.close === 'function' &&
        typeof win.getState === 'function'
      ),
      providerModels: Boolean(typeof bridge.providers.models === 'function'),
      providerConfigure: Boolean(typeof bridge.providers.configure === 'function'),
      library: Boolean(
        lib &&
        typeof lib.list === 'function' &&
        typeof lib.get === 'function'
      ),
      libraryChooseSource: Boolean(lib && typeof lib.chooseSource === 'function'),
      libraryBranch: Boolean(lib && typeof lib.branch === 'function'),
      libraryStatus: Boolean(lib && typeof lib.status === 'function'),
      libraryTalk: Boolean(lib && typeof lib.talk === 'function'),
      libraryReceipt: Boolean(lib && typeof lib.receipt === 'function'),
      libraryModelSwitch: Boolean(lib && typeof lib.modelSwitchStatus === 'function' && typeof lib.modelSwitch === 'function'),
      libraryMarkRead: Boolean(lib && typeof lib.markRead === 'function'),
      libraryRefreshUnread: Boolean(lib && typeof lib.refreshUnread === 'function'),
      libraryAssignedTasks: Boolean(lib && typeof lib.assignedTasks === 'function' && typeof lib.assignedTaskDetail === 'function'),
      service: Boolean(svc && typeof svc.status === 'function'),
      serviceStart: Boolean(svc && typeof svc.start === 'function'),
      serviceRestart: Boolean(svc && typeof svc.restart === 'function'),
      servicePair: Boolean(svc && typeof svc.pair === 'function'),
      workspaceBrowser: Boolean(ws && typeof ws.browser === 'function'),
      workspaceBrowserEvents: Boolean(ws && typeof ws.onBrowser === 'function'),
      workspacePdf: Boolean(ws && typeof ws.pdf === 'function'),
      sessionArchive: Boolean(bridge.sessions && typeof bridge.sessions.archive === 'function'),
      sessionConfigure: Boolean(bridge.sessions && typeof bridge.sessions.configure === 'function'),
      sessionEffort: Boolean(bridge.sessions && typeof bridge.sessions.setEffort === 'function'),
      workspacePickFolder: Boolean(ws && typeof ws.pickFolder === 'function'),
      workspaceFileAccess: Boolean(ws && typeof ws.fileAccess === 'function' && typeof ws.configureFileAccess === 'function'),
      workspacePublish: Boolean(ws && typeof ws.publish === 'function'),
      workspaceReply: Boolean(ws && typeof ws.reply === 'function'),
      workspaceRestoreLayout: Boolean(ws && typeof ws.restoreLayout === 'function'),
      workspaceRememberLayout: Boolean(ws && typeof ws.rememberLayout === 'function'),
      workspaceFlushLayout: Boolean(ws && typeof ws.flushLayout === 'function'),
      tools: Boolean(tools && typeof tools.list === 'function' && typeof tools.call === 'function'),
      toolsEvents: Boolean(tools && typeof tools.onEvent === 'function'),
      chatImages: Boolean(ci && typeof ci.stage === 'function' && typeof ci.discard === 'function'),
      projectHomeAdd: Boolean(ph && typeof ph.add === 'function'),
      approvals: Boolean(ap && typeof ap.onRequest === 'function' && typeof ap.reply === 'function'),
      codexAccounts: Boolean(
        acct &&
        typeof acct.profiles === 'function' &&
        typeof acct.setDefault === 'function' &&
        typeof acct.profileQuota === 'function'
      ),
      codexAccountLogin: Boolean(
        acct &&
        typeof acct.profiles === 'function' &&
        typeof acct.setDefault === 'function' &&
        typeof acct.profileQuota === 'function' &&
        typeof acct.login === 'function'
      ),
      codexAccountSwitch: Boolean(
        acct &&
        typeof acct.binding === 'function' &&
        typeof acct.switch === 'function'
      ),
      codexAccountFollow: Boolean(
        acct &&
        typeof acct.binding === 'function' &&
        typeof acct.switch === 'function' &&
        typeof acct.setFollow === 'function'
      ),
      codexFactorySwitch: Boolean(
        acct &&
        typeof acct.factoryStatus === 'function' &&
        typeof acct.switchFactory === 'function'
      )
    };
  }

  function sortSummaries(map) {
    return Array.from(map.values()).sort(
      (a, b) => (b.updatedAt - a.updatedAt) || b.id.localeCompare(a.id)
    );
  }

  function sortTurns(map) {
    return Array.from(map.values()).sort((a, b) => a.seq - b.seq);
  }

  function defaultUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    throw new Error('缺少安全的随机 UUID 生成能力');
  }

  function makeTabKey(kind, id, extra) {
    if (kind === 'workbench') return 'workbench';
    if (kind === 'providers') return 'providers';
    if (kind === 'files') return 'files';
    if (kind === 'flows') return 'flows';
    if (kind === 'projects') return 'projects';
    if (kind === 'connectors') return 'connectors';
    if (kind === 'plugins') return 'plugins';
    if (kind === 'settings') return 'settings';
    if (kind === 'usage') return 'usage';
    if (kind === 'session') return 'session:' + id;
    if (kind === 'library') return 'library:' + id;
    if (kind === 'browser') return fmt.isBrowserTabId(id) ? id : 'browser:' + id;
    if (kind === 'plugin') return 'plugin:' + id + ':' + (extra || 'main');
    return 'workbench';
  }

  // Follow only visible, confirmed, outstanding submissions. No idle directory polling or write calls.
  function makeReceiptFollower({ targets, read, now=Date.now, later=setTimeout, cancel=clearTimeout, firstMs=1500, maxChecks=22, delay=n=>Math.min(30000,1500*2**n) }) {
    const plans=new Map();let timer=null,at=null,reading=false,stopped=false;
    function clear(){if(timer!==null)cancel(timer);timer=null;at=null;}
    function sync(){
      if(stopped)return;
      const rows=targets(),ids=new Set(rows.map(r=>r.op));
      for(const k of plans.keys())if(!ids.has(k))plans.delete(k);
      for(const {op} of rows)if(!plans.has(op))plans.set(op,{count:0,at:now()+firstMs});
      if(reading)return;
      let next;for(const r of rows){const p=plans.get(r.op);if(p.count<maxChecks&&(!next||p.at<next.p.at))next={r,p};}
      if(!next){clear();return;}if(timer!==null&&at===next.p.at)return;clear();at=next.p.at;
      timer=later(async()=>{timer=null;at=null;
        if(stopped||!targets().some(r=>r.op===next.r.op)){sync();return;}
        reading=true;next.p.count++;next.p.at=now()+delay(next.p.count);
        try{await read(next.r);}catch{/* Manual refresh remains available. */}finally{reading=false;sync();}
      },Math.max(0,at-now()));
      timer?.unref?.();
    }
    return {sync,dispose(){stopped=true;clear();plans.clear();}};
  }
  function mergeSpeech(history,groups){
    const rows=new Map(history.map(m=>[m.id,m]));let changed=false;
    for(const g of groups){
      if(g.final)for(const [key,m] of rows)if(m.kind==='progress'&&m.streamId===g.id){rows.delete(key);changed=true;}
      for(const m of g.messages||[]){
        if(m.kind==='progress'&&rows.has(g.id+':a'))continue;
        const old=rows.get(m.id);
        if(old?.kind==='steer'&&m.role==='user'&&(!m.kind||(old.streamId&&!m.streamId))){
          if(m.receiptOutcome&&!old.receiptOutcome){rows.set(m.id,{...old,receiptOutcome:m.receiptOutcome});changed=true;}
          continue;
        }
        if(!old||old.text!==m.text||old.kind!==m.kind||old.noticeStatus!==m.noticeStatus||(m.receiptOutcome&&old.receiptOutcome!==m.receiptOutcome)||old.time!==m.time||old.authorLabel!==m.authorLabel||old.streamId!==m.streamId||old.seq!==m.seq||fmt.chatAttachmentsSignature(old.attachments)!==fmt.chatAttachmentsSignature(m.attachments)){
          // Keep the child job's explicit proof when a later parent echo wins display order.
          rows.set(m.id,old?.receiptOutcome&&!m.receiptOutcome?{...m,receiptOutcome:old.receiptOutcome}:m);changed=true;
        }
      }
    }
    return changed?[...rows.values()].sort((a,b)=>a.time-b.time||(a.streamId&&a.streamId===b.streamId?a.seq-b.seq:0)||Number(a.role!=='user')-Number(b.role!=='user')):history;
  }
  function defaultStorage() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
      return null;
    }
  }

  function createDeskController({
    bridge,
    randomUUID = defaultUuid,
    onStateChange = () => {},
    isVisible = () => typeof document !== 'undefined' && !document.hidden,
    storage = defaultStorage(),
    statusRecovery = null,
    fileActionPoll = null,
    assignedTasksPoll = null,
    factoryAccountPoll = null,
    layoutDebounceMs = 150,
    toolsRetryDelaysMs = null
  } = {}) {
    const capabilities = detectCapabilities(bridge);
    const sessionMap = new Map();
    let codexProfilesTicket = 0;
    const codexProfileQuotas = new Map(); // id -> { loading, data, error, observedAt }
    const codexProfileQuotaTickets = new Map();
    const codexAccountBindings = new Map(); // `${kind}:${id}` -> { loading, switching, followSaving, data, error, notice }
    const codexAccountBindingTickets = new Map();
    let codexFactoryTicket = 0;
    const archivedSessionMap = new Map();
    const archivingSessionIds = new Set();
    const turnMap = new Map();
    const drafts = new Map();
    const sessionAttachmentsMap = new Map(); // sessionId -> Array<{ id, name, mimeType, size, url }>
    const pendingOps = new Map();
    const optimisticSessionTurns = new Map(); // sessionId -> { seq, operationId, state: 'sending', prompt, attachments?, createdAt }
    const sendingSessionIds = new Set();
    const runningSessionIds = new Set();
    const bindingBlockedIds = new Set();

    const libraryItemMap = new Map();
    const libraryDirectoryCache = new Map(); // source-scoped known employee directory summaries for instant local search
    let libraryBaseList = []; // source-scoped unfiltered page(s)
    let libraryBaseNext = null;
    let libraryBaseLoaded = false;
    let librarySourceEpoch = 0;
    let librarySourceKey = '';
    let librarySilentSyncInFlight = false;
    let librarySilentSyncQueued = false;
    let libraryRefreshUnreadPromise = null;
    let libraryViewEpoch = 0;
    let libraryDetailShownId = '';
    let libraryDetailShownGen = 0;
    const libraryMarkedReadWatermark = new Map(); // `${sourceId}\0${id}` -> last acknowledged lastUnreadAt
    const libraryMarkReadAttempted = new Map(); // `${sourceId}\0${id}` -> { lastUnreadAt, viewEpoch }
    const libraryMarkReadInFlight = new Set(); // `${sourceId}\0${id}\0${lastUnreadAt}`
    let lastKnownVisible = Boolean(isVisible());
    const libraryMessageCache = new Map(); // libraryId -> { session, messages, nextBefore }
    const watchByWorker=new Map();let liveEpoch=0;
    const assignedTasksByWorker = new Map(); // libraryId -> { items, hasActive, loaded, loading, error }
    const assignedTaskDetailByKey = new Map(); // `${libraryId}\0${jobId}` -> { loading, task, error }
    const assignedTasksInFlight = new Set(); // libraryId
    const assignedDetailInFlight = new Set(); // `${libraryId}\0${jobId}`
    const libraryStatusMap = new Map(); // libraryId -> { loading, online, canSend, reason, error }
    const libraryDrafts = new Map(); // libraryId -> string
    const libraryAttachmentsMap = new Map(); // libraryId -> Array<{ id, name, mimeType, size, url }>
    const stagingCountByScope = new Map(); // scope -> in-flight stage count
    function readInitialTalkMode() {
      if (!storage || typeof storage.getItem !== 'function') return 'queue';
      try {
        const raw = storage.getItem(fmt.TALK_MODE_STORAGE_KEY);
        const normalized = fmt.normalizeTalkMode(raw);
        if (raw && raw !== 'queue' && raw !== 'steer' && typeof storage.setItem === 'function') {
          try { storage.setItem(fmt.TALK_MODE_STORAGE_KEY, normalized); } catch { /* ignore */ }
        }
        return normalized;
      } catch {
        return 'queue';
      }
    }
    function persistTalkMode(mode) {
      if (!storage || typeof storage.setItem !== 'function') return;
      try { storage.setItem(fmt.TALK_MODE_STORAGE_KEY, mode); } catch { /* ignore */ }
    }
    let preferredTalkMode = readInitialTalkMode(); // 'queue' | 'steer'
    const manualUnreadBySource = new Map(); // sourceKey -> Set<employeeId>
    function loadPersistedManualUnread() {
      if (!storage || typeof storage.getItem !== 'function') return;
      try {
        const raw = storage.getItem(fmt.MANUAL_UNREAD_STORAGE_KEY);
        if (!raw) return;
        const parsed = fmt.normalizeManualUnreadMap(JSON.parse(raw));
        for (const [sourceKey, ids] of Object.entries(parsed)) {
          if (ids.length > 0) manualUnreadBySource.set(sourceKey, new Set(ids));
        }
      } catch { /* ignore corrupt storage */ }
    }
    function persistManualUnread() {
      if (!storage || typeof storage.setItem !== 'function') return;
      const bySource = {};
      for (const [sourceKey, set] of manualUnreadBySource.entries()) {
        if (set && set.size > 0) bySource[sourceKey] = Array.from(set);
      }
      try {
        storage.setItem(fmt.MANUAL_UNREAD_STORAGE_KEY, JSON.stringify({ v: 1, bySource }));
      } catch { /* ignore */ }
    }
    loadPersistedManualUnread();
    function readInitialUsageUnitMode() {
      return 'compact';
    }
    function persistUsageUnitMode() {}
    const usageCache = new Map(); // `${date}:${days}` -> { data, fetchedAt, stale }
    const libraryTalkingIds = new Set();
    const libraryReceiptsMap = new Map(); // libraryId -> Array<{ operationId, requestId, status, text, createdAt, checking }>
    const modelCache = new Map(); // providerId -> { status, items, allowCustom, error }
    const configuringProviders = new Set();
    const browserTabsMap = new Map(); // browserId -> { id, url, title, canBack, canForward, error, opened }
    const pluginWebTabsMap = new Map(); // tabId -> { browserId, pluginId, pageId, url, title, canBack, canForward, error, opened }
    const pluginBusyIds = new Set(); // pluginId currently toggling or running
    const pluginActionResults = new Map(); // pluginId -> { action, ok, text, error }
    const pluginSettingsMap = new Map(); // pluginId -> { values, loaded, loading, savingKey, error }
    const pluginSettingsTicketById = new Map(); // pluginId -> monotonic ticket
    const fileActionPendingOps = new Map(); // `${contextId}\0${pluginId}\0${actionId}` -> operationId
    const sessionPromotions = new Map(); // sessionId -> { loading, submitting, state, requestId, error }

    let listTicket = 0;
    let archivedListTicket = 0;
    let hasPaginatedSessions = false;
    let hasPaginatedArchivedSessions = false;
    let sessionGeneration = 0;
    const turnsTicketBySession = new Map(); // sessionId -> monotonic ticket

    let libraryListTicket = 0;
    let libraryGeneration = 0;
    const libraryStatusGenById = new Map(); // libraryId -> monotonic generation
    const libraryStatusRecoveryEpoch = new Map(); // libraryId -> recovery budget epoch
    let serviceStatusTicket = 0;
    let servicePairTicket = 0;
    let serviceLastFetchedAt = 0;
    let filesListTicket = 0;
    let filesReadTicket = 0;
    let fileActionTicket = 0;
    let lastFilesRevealSeq = 0;
    let lastBrowserOpenSeq = 0;
    let pluginsTicket = 0;
    let flowsListTicket = 0;
    let flowsDetailTicket = 0;
    let flowsRunsTicket = 0;
    let flowsMoreTicket = 0;
    let flowsRunsTemplateId = '';
    let flowsRunDetailTicket = 0;
    let projectsListTicket = 0;
    let projectsDetailTicket = 0;
    let projectsSourceEpoch = 0;
    const projectsDetailCache = new Map();
    let connectorsListTicket = 0;
    let settingsModelsTicket = 0;
    let openingPrefsTicket = 0;
    let fileAccessTicket = 0;
    let usageTicket = 0;
    let usageWorkersTicket = 0;
    let usageInFlightKey = '';
    let usageQueuedRefresh = false;
    let lastPublishedTabSig = '';
    let layoutReady = false;
    let lastRememberedLayoutSig = '';
    let lastFlushedLayoutSig = '';
    let layoutRememberTimer = null;
    let toolsLoaded = false;
    let toolsInFlight = null;
    let toolsRetryTimer = null;
    let toolsRetryAttempt = 0;
    const toolsRetrySchedule = Array.isArray(toolsRetryDelaysMs)
      ? toolsRetryDelaysMs.filter(n => typeof n === 'number' && n >= 0)
      : [1500, 3000, 5000, 8000, 12000];

    let unsubscribeSessions = null;
    let unsubscribeWindow = null;
    let unsubscribeBrowser = null;
    let unsubscribeTools = null;
    let unsubscribeApprovals = null;
    let destroyed = false;
    const projectAppsStatusMap = new Map(); // projectId -> { [appId]: { id, status, managed, pid, exitCode, logs, url } }
    const projectAppsBusySet = new Set(); // `${projectId}:${appId}`
    const effortSavingSessionIds = new Set();
    const effortErrorBySession = new Map(); // sessionId -> { code, message }

    const initialTab = { id: 'workbench', kind: 'workbench', title: '工作台' };
    let recentTabVisits = [initialTab.id]; // bounded MRU return stack (oldest -> newest), open tabs only

    const state = {
      bridgeReady: isValidBridge(bridge),
      bridgeError: isValidBridge(bridge)
        ? ''
        : '未检测到受信任的 window.oxDesktop v1 桌面宿主接口。',
      capabilities,

      windowMaximized: false,

      tabs: [initialTab],
      activeTabId: initialTab.id,
      sidebarSection: 'sessions', // 'sessions' | 'library'

      providers: [],
      providersLoading: false,
      providersError: null,
      providerChecks: {},

      sessions: [],
      sessionsNext: null,
      sessionsLoading: false,
      sessionsLoadingMore: false,
      sessionsError: null,

      archivedOpen: false,
      archivedSessions: [],
      archivedSessionsNext: null,
      archivedSessionsLoading: false,
      archivedSessionsLoadingMore: false,
      archivedSessionsLoaded: false,
      archivedSessionsError: null,

      activeSessionId: '',
      activeSession: null,
      turns: [],
      nextBeforeSeq: null,
      turnsLoading: false,
      turnsLoadingOlder: false,
      turnsError: null,

      librarySource: { connected: false, label: '' },
      libraryQuery: '',
      libraryUnreadOnly: false,
      libraryItems: [],
      libraryNext: null,
      libraryLoading: false,
      librarySearchPending: false,
      libraryLoadingMore: false,
      libraryError: null,
      libraryChoosingSource: false,

      activeLibraryId: '',
      activeLibrarySession: null,
      activeAssignedTaskId: '',
      libraryMessages: [],
      libraryNextBefore: null,
      libraryDetailLoading: false,
      libraryDetailLoadingOlder: false,
      libraryDetailError: null,
      branchingLibraryId: '',

      servicePanelOpen: false,
      serviceStatus: null,
      serviceLoading: false,
      serviceError: null,
      serviceActionBusy: '', // '' | 'start' | 'restart'
      servicePairOpen: false,
      servicePair: null, // { origin, modules }
      servicePairLoading: false,
      servicePairError: null,

      toolsList: [],
      plugins: [],
      pluginsLoading: false,
      pluginsError: null,

      settingsModels: fmt.normalizeSettingsModels(null),
      settingsLoaded: false,
      settingsLoading: false,
      settingsError: null,
      settingsSavingPurpose: '',

      openingPrefs: fmt.normalizeOpeningPrefs(null),
      openingPrefsLoaded: false,
      openingPrefsLoading: false,
      openingPrefsSaving: '',
      openingPrefsError: null,

      fileAccessMode: 'ask',
      fileAccessLoaded: false,
      fileAccessLoading: false,
      fileAccessSaving: '',
      fileAccessError: null,

      codexProfiles: fmt.normalizeCodexProfiles(null),
      codexProfilesLoaded: false,
      codexProfilesLoading: false,
      codexProfilesSavingId: '',
      codexProfilesError: null,
      codexLoginPending: null, // null | { mode: 'create' | 'existing', id, label }
      codexFactoryStatus: null,
      codexFactoryLoaded: false,
      codexFactoryLoading: false,
      codexFactorySwitching: false,
      codexFactoryError: null,
      codexFactoryNotice: '',
      codexLoginError: null,
      codexLoginNotice: '',

      usageDate: fmt.formatUsageDateToday(),
      usageDays: 7,
      usageUnitMode: readInitialUsageUnitMode(),
      usageData: null,
      usageLoading: false,
      usageRefreshing: false,
      usageError: null,
      usageWorkersPageSize: fmt.USAGE_WORKERS_PAGE_SIZE,
      usageWorkersLimit: fmt.USAGE_WORKERS_PAGE_SIZE,
      usageTrendPageSize: fmt.USAGE_TREND_PAGE_SIZE,
      usageTrendLimit: fmt.USAGE_TREND_PAGE_SIZE,
      usageSelectedTrendDate: '',
      usageWorkersItems: null,
      usageWorkersNext: null,
      usageWorkersCount: null,
      usageWorkersSnapshotKey: '',
      usageWorkersState: '',
      usageWorkersUnit: 'tokens',
      usageWorkersLoading: false,
      usageWorkersLoadingMore: false,
      usageWorkersError: null,

      filesRoot: null, // { rootId, label }
      filesPath: '',
      filesSingleFile: false,
      filesComputerMode: 'ask', // 'allowed' | 'ask' | 'declined'
      filesComputerDrives: [], // [{ id, label }]
      filesComputerLoaded: false,
      filesComputerLoading: false,
      filesComputerError: null,
      filesOpeningDriveId: '',
      filesFilter: '',
      filesEntries: [],
      filesTruncated: false,
      filesLoading: false,
      filesError: null,
      filesSelectedPath: '',
      filesPreviewKind: '', // '' | 'text' | 'markdown' | 'image' | 'pdf' | 'unsupported'
      filesPreviewPdfId: '',
      filesPreviewName: '',
      filesPreviewSize: null,
      filesPreviewText: '',
      filesPreviewUrl: '',
      filesPreviewImageMode: '', // '' | 'single' | 'tiled'
      filesPreviewImageWidth: null,
      filesPreviewImageHeight: null,
      filesPreviewTileSize: null,
      filesPreviewTileBase: '',
      filesPreviewContextId: '',
      filesPreviewTruncated: false,
      filesPreviewCanOpenSystem: false,
      filesPreviewLoading: false,
      filesPreviewError: null,
      filesPreviewImgError: false,
      filesPreviewImgZoom: 'fit', // 'fit' | 'actual'
      filesTextPageOffset: 0,
      filesTextPageNextOffset: null,
      filesTextPageSize: null,
      filesTextPageVersion: '',
      filesTextPageHistory: [],
      filesTextPageIndex: 0,
      filesTextPageLoading: '', // '' | 'prev' | 'next' | 'first' | 'all'
      filesTextPageError: null,
      filesTextPageAllLoaded: false,
      filesTextPageLoadedBytes: 0,
      filesRevealLine: null,
      filesOpenLocationBusy: '', // '' | 'folder' | 'terminal'
      fileActionPanelOpen: false,
      fileActionRun: null, // { pluginId, pluginName, actionId, actionTitle, contextId, operationId, sessionId, state, answer, error, truncated, providerId, model, checking }

      flowsTemplates: [],
      flowsTemplatesLoading: false,
      flowsTemplatesError: null,
      flowsActiveTemplateId: '',
      flowsActiveTemplate: null,
      flowsDraftGraph: null,
      flowsDraftDirty: false,
      flowsDraftRevision: 0,
      flowsMode: 'edit', // 'edit' | 'run'
      flowsSaving: false,
      flowsPublishing: false,
      flowsConflict: false,
      flowsError: null,
      flowsRuns: [],
      flowsRunsLoading: false,
      flowsRunsCursor: null,
      flowsMoreLoading: false,
      flowsRunsError: null,
      flowsActiveRunId: '',
      flowsActiveRun: null,
      flowsStarting: false,
      flowsIntervening: false,
      flowsStopping: false,

      projects: [],
      projectsLoading: false,
      projectsLoaded: false,
      projectsError: null,
      projectsSearch: '',
      projectsActiveId: '',
      projectsDetail: null,
      projectsDetailLoading: false,
      projectsDetailError: null,
      projectsHomeBusy: false,
      projectsHomeBusyLabel: '',
      approvalQueue: [],
      approvalRules: [],

      connectorsDeviceId: '',
      connectors: [],
      connectorsLoading: false,
      connectorsLoaded: false,
      connectorsError: null,

      notice: null // { text, tone: 'info'|'ok'|'warn'|'error' }
    };

    function chatProviders() {
      return state.providers.filter(fmt.isChatCapableProvider);
    }

    function isProviderChatReady(providerId) {
      return state.providers.some(p => p.id === providerId && fmt.isChatCapableProvider(p));
    }

    function activeTab() {
      return state.tabs.find(t => t.id === state.activeTabId) || state.tabs[0] || initialTab;
    }

    function syncRecentTabVisits({ activeId = state.activeTabId, openTabs = state.tabs } = {}) {
      const openIds = new Set();
      for (const t of openTabs) {
        if (t && typeof t.id === 'string' && t.id) openIds.add(t.id);
      }
      const visits = new Set();
      for (const id of recentTabVisits.slice(-512)) {
        if (typeof id === 'string' && openIds.has(id)) {
          visits.delete(id);
          visits.add(id);
        }
      }
      const cur = typeof activeId === 'string' && openIds.has(activeId)
        ? activeId
        : (openTabs[0] && openTabs[0].id) || '';
      if (cur) {
        visits.delete(cur);
        visits.add(cur);
      }
      recentTabVisits = [...visits].slice(-512);
      return recentTabVisits;
    }

    function syncTabMeta() {
      let changed = false;
      const nextTabs = state.tabs.map(t => {
        if (t.kind === 'session') {
          const s = sessionMap.get(t.sessionId) || archivedSessionMap.get(t.sessionId);
          if (s && (t.title !== s.title || t.providerId !== s.providerId || t.model !== s.model)) {
            changed = true;
            return { ...t, title: s.title, providerId: s.providerId, model: s.model };
          }
        }
        if (t.kind === 'library' && libraryItemMap.has(t.libraryId)) {
          const item = libraryItemMap.get(t.libraryId);
          const nextAvatar = item.avatarUrl || item.avatar || '';
          if (
            t.title !== item.title ||
            t.providerId !== item.providerId ||
            t.sourceLabel !== item.sourceLabel ||
            (t.avatarUrl || '') !== nextAvatar
          ) {
            changed = true;
            return {
              ...t,
              title: item.title,
              providerId: item.providerId,
              sourceLabel: item.sourceLabel,
              avatarUrl: nextAvatar
            };
          }
        }
        if (t.kind === 'browser' && browserTabsMap.has(t.browserId)) {
          const b = browserTabsMap.get(t.browserId);
          const nextTitle = (b.title && b.title.trim()) || (b.url && b.url.trim()) || '新网页';
          if (t.title !== nextTitle) {
            changed = true;
            return { ...t, title: nextTitle };
          }
        }
        if (t.kind === 'plugin') {
          const p = state.plugins.find(x => x.id === t.pluginId);
          const page = p && p.contributes && Array.isArray(p.contributes.pages)
            ? p.contributes.pages.find(pg => pg.id === t.pageId)
            : null;
          const nextTitle = (page && page.title) || (p && p.name) || t.title;
          if (t.title !== nextTitle) {
            changed = true;
            return { ...t, title: nextTitle };
          }
        }
        return t;
      });
      if (changed) state.tabs = nextTabs;
    }

    function publishTabsIfChanged() {
      if (destroyed || !state.bridgeReady || !capabilities.workspacePublish) return;
      syncTabMeta();
      const payload = {
        activeTabId: state.activeTabId,
        tabs: state.tabs.map(t => ({ id: t.id, kind: t.kind, title: t.title }))
      };
      const sig = JSON.stringify(payload);
      if (sig === lastPublishedTabSig) return;
      lastPublishedTabSig = sig;
      try {
        void Promise.resolve(bridge.workspace.publish(payload)).catch(() => {});
      } catch { /* ignore */ }
    }

    function buildLayoutPayload() {
      syncTabMeta();
      const tabs = [];
      const openTabIds = new Set();
      for (const t of state.tabs) {
        if (!t || !t.id || !t.kind || openTabIds.has(t.id)) continue;
        openTabIds.add(t.id);
        const item = { id: t.id, kind: t.kind };
        if (typeof t.title === 'string' && t.title.trim()) {
          item.title = t.title.trim().slice(0, 200);
        }
        if (t.kind === 'browser') {
          const b = browserTabsMap.get(t.browserId || t.id);
          if (b && typeof b.url === 'string' && b.url.trim()) {
            const check = fmt.normalizeBrowserUrl(b.url);
            if (check.ok) item.url = check.url;
          }
        } else if (t.kind === 'files') {
          if (state.filesRoot && typeof state.filesRoot.rootId === 'string' && state.filesRoot.rootId && !state.filesSingleFile) {
            item.rootId = state.filesRoot.rootId;
            if (typeof state.filesPath === 'string' && state.filesPath) {
              item.path = state.filesPath;
            }
          }
        } else if (t.kind === 'plugin') {
          if (typeof t.pluginId === 'string' && t.pluginId) item.pluginId = t.pluginId;
          if (typeof t.pageId === 'string' && t.pageId) item.pageId = t.pageId;
        }
        tabs.push(item);
      }
      if (tabs.length === 0) {
        tabs.push({ id: 'workbench', kind: 'workbench', title: '工作台' });
        openTabIds.add('workbench');
      }
      const activeTabId = tabs.some(t => t.id === state.activeTabId) ? state.activeTabId : tabs[0].id;
      const recentTabIds = syncRecentTabVisits({ activeId: activeTabId, openTabs: tabs }).slice();
      const draftsOut = {};
      for (const [sid, val] of drafts.entries()) {
        const key = makeTabKey('session', sid);
        if (openTabIds.has(key) && typeof val === 'string' && val.length > 0) {
          draftsOut[key] = val;
        }
      }
      for (const [lid, val] of libraryDrafts.entries()) {
        const key = makeTabKey('library', lid);
        if (openTabIds.has(key) && typeof val === 'string' && val.length > 0) {
          draftsOut[key] = val;
        }
      }
      const payload = {
        v: fmt.LAYOUT_VERSION,
        tabs,
        activeTabId,
        recentTabIds,
        sidebarSection: state.sidebarSection === 'library' ? 'library' : 'sessions'
      };
      if (Object.keys(draftsOut).length > 0) {
        payload.drafts = draftsOut;
      }
      return payload;
    }

    function clearLayoutRememberTimer() {
      if (layoutRememberTimer !== null) {
        clearTimeout(layoutRememberTimer);
        layoutRememberTimer = null;
      }
    }

    function sendRememberLayoutNow() {
      clearLayoutRememberTimer();
      if (destroyed || !layoutReady || !state.bridgeReady || !capabilities.workspaceRememberLayout) return;
      const payload = buildLayoutPayload();
      const sig = JSON.stringify(payload);
      if (sig === lastRememberedLayoutSig) return;
      lastRememberedLayoutSig = sig;
      try {
        void Promise.resolve(bridge.workspace.rememberLayout(payload)).catch(() => {});
      } catch { /* ignore */ }
    }

    function scheduleRememberLayout(meta = {}) {
      if (destroyed || !layoutReady || !state.bridgeReady || !capabilities.workspaceRememberLayout) return;
      const isTypingDraft = Boolean(meta && (meta.type === 'draft' || meta.type === 'library-draft'));
      if (isTypingDraft && layoutDebounceMs > 0) {
        clearLayoutRememberTimer();
        layoutRememberTimer = setTimeout(() => {
          layoutRememberTimer = null;
          sendRememberLayoutNow();
        }, layoutDebounceMs);
        layoutRememberTimer?.unref?.();
        return;
      }
      sendRememberLayoutNow();
    }

    function flushLayout() {
      clearLayoutRememberTimer();
      if (destroyed || !layoutReady || !state.bridgeReady || !capabilities.workspaceFlushLayout) return false;
      const payload = buildLayoutPayload();
      const sig = JSON.stringify(payload);
      if (sig === lastFlushedLayoutSig) return false;
      lastFlushedLayoutSig = sig;
      lastRememberedLayoutSig = sig;
      try {
        bridge.workspace.flushLayout(payload);
        return true;
      } catch {
        return false;
      }
    }

    function getSnapshot(meta = {}) {
      syncTabMeta();
      const tab = activeTab();
      const view = tab.kind;
      const activeId = state.activeSessionId;
      const activeDraft = activeId ? (drafts.get(activeId) || '') : '';
      const activeAttachments = activeId ? [...(sessionAttachmentsMap.get(activeId) || [])] : [];
      const activeStagingImages = Boolean(activeId && (stagingCountByScope.get('session:' + activeId) || 0) > 0);
      const activePending = activeId ? (pendingOps.get(activeId) || null) : null;
      const activeRunning = Boolean(
        activeId && (
          runningSessionIds.has(activeId) ||
          state.turns.some(t => t.state === 'running')
        )
      );
      const activeSending = Boolean(activeId && sendingSessionIds.has(activeId));
      const activeBindingBlocked = Boolean(
        activeId && (
          bindingBlockedIds.has(activeId) ||
          state.turns.some(t => t.error && t.error.code === 'binding')
        )
      );

      const availableChatProviders = chatProviders();
      const hasChatProvider = availableChatProviders.length > 0;
      const activeProviderId = state.activeSession ? state.activeSession.providerId : '';
      const activeProviderReady = activeProviderId
        ? isProviderChatReady(activeProviderId)
        : hasChatProvider;

      const draftIds = new Set();
      for (const [sid, val] of drafts.entries()) {
        if (val && val.trim().length > 0) draftIds.add(sid);
      }
      for (const [sid, list] of sessionAttachmentsMap.entries()) {
        if (Array.isArray(list) && list.length > 0) draftIds.add(sid);
      }

      const libDraftIds = new Set();
      for (const [lid, val] of libraryDrafts.entries()) {
        if (val && val.trim().length > 0) libDraftIds.add(lid);
      }
      for (const [lid, list] of libraryAttachmentsMap.entries()) {
        if (Array.isArray(list) && list.length > 0) libDraftIds.add(lid);
      }

      const activeLibId = state.activeLibraryId;
      const activeLibraryDraft = activeLibId ? (libraryDrafts.get(activeLibId) || '') : '';
      const activeLibraryAttachments = activeLibId ? [...(libraryAttachmentsMap.get(activeLibId) || [])] : [];
      const activeLibraryStagingImages = Boolean(activeLibId && (stagingCountByScope.get('library:' + activeLibId) || 0) > 0);
      const activeLibraryMode = fmt.normalizeTalkMode(preferredTalkMode);
      const activeLibraryStatus = activeLibId
        ? (libraryStatusMap.get(activeLibId) || { checked: false, loading: false, online: false, canSend: false, reason: '', error: null, transientError: false })
        : { checked: false, loading: false, online: false, canSend: false, reason: '', error: null, transientError: false };
      const activeLibraryTalking = Boolean(activeLibId && libraryTalkingIds.has(activeLibId));
      const activeLibraryWatching = Boolean(activeLibId && watchByWorker.get(activeLibId)?.size > 0);
      const activeLibraryReceipts = activeLibId ? [...(libraryReceiptsMap.get(activeLibId) || [])] : [];
      const activeAssignedEntry = activeLibId
        ? (assignedTasksByWorker.get(activeLibId) || { items: [], hasActive: false, loaded: false, loading: false, error: null })
        : { items: [], hasActive: false, loaded: false, loading: false, error: null };
      const activeLibraryAssignedTasks = {
        items: [...activeAssignedEntry.items],
        hasActive: Boolean(activeAssignedEntry.hasActive),
        loaded: Boolean(activeAssignedEntry.loaded),
        loading: Boolean(activeAssignedEntry.loading),
        error: activeAssignedEntry.error || null
      };
      const activeAssignedTaskId = activeLibId ? state.activeAssignedTaskId : '';
      const activeAssignedTaskDetail = (activeLibId && activeAssignedTaskId)
        ? (assignedTaskDetailByKey.get(activeLibId + '\0' + activeAssignedTaskId) || { loading: false, task: null, error: null })
        : null;
      const canTalkActiveLibrary = Boolean(
        state.bridgeReady &&
        capabilities.libraryTalk &&
        activeLibId &&
        activeLibraryStatus.checked &&
        activeLibraryStatus.online &&
        activeLibraryStatus.canSend &&
        !activeLibraryStagingImages &&
        fmt.validateMessage(activeLibraryDraft, { attachmentCount: activeLibraryAttachments.length }).ok
      );

      const modelsByProvider = {};
      for (const [pid, entry] of modelCache.entries()) {
        modelsByProvider[pid] = entry;
      }

      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      const hasFilesComputerFeature = Boolean(
        capabilities.tools &&
        toolNames.has('files.computer') &&
        toolNames.has('files.openDrive')
      );
      const hasFilesFeature = Boolean(
        capabilities.tools &&
        (hasFilesComputerFeature || capabilities.workspacePickFolder) &&
        (toolNames.size === 0 || hasFilesComputerFeature || (toolNames.has('files.list') && (toolNames.has('files.read') || toolNames.has('files.preview'))))
      );
      const hasFilesPreviewFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('files.preview'))
      );
      const hasFilesTextPageFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('files.textPage'))
      );
      const hasLinksOpenFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('links.open'))
      );
      const hasOpeningSettingsFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('settings.opening.get') || toolNames.has('settings.opening.set'))
      );
      const hasFileAccessFeature = Boolean(capabilities.workspaceFileAccess);
      const hasPluginsFeature = Boolean(
        capabilities.tools &&
        (toolNames.has('plugins.list') || state.plugins.length > 0)
      );
      const hasFlowsFeature = Boolean(
        capabilities.tools &&
        toolNames.has('flows.list') &&
        toolNames.has('flows.save')
      );
      const hasProjectsFeature = Boolean(
        capabilities.tools &&
        toolNames.has('projects.list') &&
        toolNames.has('projects.get')
      );
      const hasProjectPhotosEditFeature = Boolean(
        capabilities.tools &&
        toolNames.has('projects.photos.edit')
      );
      const hasProjectAppsFeature = Boolean(
        capabilities.tools &&
        toolNames.has('projects.apps.start') &&
        toolNames.has('projects.apps.stop')
      );
      const hasConnectorsFeature = Boolean(
        capabilities.tools &&
        toolNames.has('connectors.list')
      );
      const hasSettingsFeature = Boolean(
        capabilities.codexAccounts ||
        capabilities.codexFactorySwitch ||
        hasFileAccessFeature ||
        (capabilities.tools &&
          (toolNames.size === 0 || toolNames.has('settings.models.get') || toolNames.has('settings.models.set') || toolNames.has('settings.opening.get') || toolNames.has('settings.opening.set')))
      );
      const hasUsageFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('usage.read'))
      );
      const hasUsageWorkersFeature = Boolean(
        capabilities.tools &&
        toolNames.has('usage.workers')
      );
      const hasFilesScopeFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('files.scope'))
      );
      const hasFilesOpenLocationFeature = Boolean(
        capabilities.tools &&
        toolNames.has('files.openLocation')
      );
      const hasPluginSettingsFeature = Boolean(
        capabilities.tools &&
        (toolNames.has('plugins.settings.get') || toolNames.has('plugins.settings.set'))
      );
      const hasPluginFileActionFeature = Boolean(
        capabilities.tools &&
        toolNames.has('plugins.runFileAction')
      );
      const hasPluginFileResultFeature = Boolean(
        capabilities.tools &&
        toolNames.has('plugins.fileResult')
      );
      const hasPromoteFeature = Boolean(
        capabilities.tools &&
        (toolNames.size === 0 || toolNames.has('sessions.promote'))
      );
      const activeSessionPromotion = activeId
        ? (sessionPromotions.get(activeId) || { loading: false, submitting: false, state: 'none', requestId: '', error: null })
        : null;

      const enabledPlugins = state.plugins.filter(p => Boolean(p && p.enabled));
      const pluginSidebarItems = [];
      const pluginPages = [];
      const pluginMessageDecorators = [];
      const pluginShortcuts = [];
      const pluginFileActions = [];
      for (const p of enabledPlugins) {
        const c = p.contributes || {};
        if (Array.isArray(c.sidebar)) {
          for (const item of c.sidebar) {
            if (item && item.id && item.title && item.page) {
              pluginSidebarItems.push({ pluginId: p.id, pluginName: p.name, id: item.id, title: item.title, page: item.page });
            }
          }
        }
        if (Array.isArray(c.pages)) {
          for (const pg of c.pages) {
            if (pg && pg.id && pg.title) {
              pluginPages.push({ pluginId: p.id, pluginName: p.name, page: pg });
            }
          }
        }
        if (c.message && (typeof c.message.prefix === 'string' || typeof c.message.suffix === 'string')) {
          pluginMessageDecorators.push({
            pluginId: p.id,
            prefix: typeof c.message.prefix === 'string' ? c.message.prefix : '',
            suffix: typeof c.message.suffix === 'string' ? c.message.suffix : ''
          });
        }
        if (Array.isArray(c.shortcuts)) {
          for (const sc of c.shortcuts) {
            if (sc && typeof sc.key === 'string' && typeof sc.action === 'string') {
              pluginShortcuts.push({ pluginId: p.id, key: sc.key, action: sc.action });
            }
          }
        }
        if (Array.isArray(c.fileActions)) {
          for (const fa of c.fileActions) {
            if (fa && typeof fa.id === 'string' && fa.id && typeof fa.title === 'string' && fa.title && fa.for === 'text') {
              pluginFileActions.push({
                pluginId: p.id,
                pluginName: p.name || p.id,
                id: fa.id,
                title: fa.title,
                for: 'text'
              });
            }
          }
        }
      }

      const canSummarizeCurrentFile = Boolean(
        hasPluginFileActionFeature &&
        state.filesSelectedPath &&
        !state.filesPreviewLoading &&
        !state.filesPreviewError &&
        (state.filesPreviewKind === 'text' || state.filesPreviewKind === 'markdown') &&
        typeof state.filesPreviewContextId === 'string' &&
        state.filesPreviewContextId.length > 0 &&
        pluginFileActions.length > 0
      );
      const activeFilesAssistantActions = canSummarizeCurrentFile ? pluginFileActions : [];
      const pluginSettingsByPlugin = {};
      for (const [pid, entry] of pluginSettingsMap.entries()) {
        pluginSettingsByPlugin[pid] = entry;
      }

      const activeBrowser = tab.kind === 'browser' && tab.browserId
        ? (browserTabsMap.get(tab.browserId) || { id: tab.browserId, url: '', title: tab.title, canBack: false, canForward: false, error: '', opened: false })
        : null;

      let activePluginView = null;
      if (tab.kind === 'plugin') {
        const plugin = state.plugins.find(p => p.id === tab.pluginId) || null;
        const page = plugin && plugin.contributes && Array.isArray(plugin.contributes.pages)
          ? (plugin.contributes.pages.find(pg => pg.id === tab.pageId) || null)
          : null;
        const webUrl = (plugin && plugin.enabled && page) ? fmt.pluginPageWebUrl(tab.pluginId, page) : '';
        const webBadge = (plugin && plugin.enabled && page && webUrl) ? fmt.pluginPageWebBadge(page) : '';
        const webView = webUrl ? (pluginWebTabsMap.get(tab.id) || null) : null;
        activePluginView = {
          tabId: tab.id,
          pluginId: tab.pluginId,
          pageId: tab.pageId,
          plugin,
          page,
          enabled: Boolean(plugin && plugin.enabled),
          busy: pluginBusyIds.has(tab.pluginId),
          lastResult: pluginActionResults.get(tab.pluginId) || null,
          webUrl,
          webBadge,
          webView
        };
      }

      const resultsByPlugin = {};
      for (const [pid, res] of pluginActionResults.entries()) resultsByPlugin[pid] = res;

      const rawFactory = state.usageData && state.usageData.factory ? state.usageData.factory : null;
      const factoryHasTotals = Boolean(
        rawFactory &&
        rawFactory.totals &&
        (fmt.isMeasuredTokenCount(rawFactory.totals.total) ||
          fmt.isMeasuredTokenCount(rawFactory.totals.input) ||
          fmt.isMeasuredTokenCount(rawFactory.totals.output) ||
          fmt.isMeasuredTokenCount(rawFactory.totals.cached))
      );
      const factoryBaseAvail = Boolean(rawFactory && (rawFactory.available || factoryHasTotals));
      const reportState = fmt.normalizeUsageSectionState(
        rawFactory && rawFactory.reportState,
        factoryBaseAvail,
        state.usageLoading && !state.usageData
      );
      const trendState = fmt.normalizeUsageSectionState(
        rawFactory && rawFactory.trendState,
        factoryBaseAvail,
        state.usageLoading && !state.usageData
      );
      const factoryUpdatingFlag = Boolean(rawFactory && rawFactory.updating);
      const usageReportMeta = fmt.usageSectionStateMeta(reportState, factoryUpdatingFlag);
      const usageTrendMeta = fmt.usageSectionStateMeta(trendState, factoryUpdatingFlag);
      const usageFactoryUpdating = Boolean(
        factoryUpdatingFlag ||
        state.usageRefreshing ||
        reportState === 'loading' ||
        trendState === 'loading'
      );
      const canShowWorkers = Boolean(
        Array.isArray(state.usageWorkersItems) || (
          rawFactory &&
          Array.isArray(rawFactory.workers) &&
          reportState !== 'unavailable' &&
          (usageReportMeta.isAvailable || rawFactory.available || rawFactory.workers.length > 0)
        )
      );
      const canShowTrend = Boolean(
        rawFactory &&
        Array.isArray(rawFactory.trend) &&
        trendState !== 'unavailable' &&
        (usageTrendMeta.isAvailable || rawFactory.available || rawFactory.trend.length > 0)
      );
      const rawWorkers = Array.isArray(state.usageWorkersItems)
        ? state.usageWorkersItems
        : (canShowWorkers && rawFactory && Array.isArray(rawFactory.workers) ? rawFactory.workers : []);
      const rawTrend = canShowTrend ? rawFactory.trend : [];
      const usageWorkersTotal = (typeof state.usageWorkersCount === 'number' && state.usageWorkersCount >= rawWorkers.length)
        ? state.usageWorkersCount
        : rawWorkers.length;
      const usageWorkersVisible = rawWorkers.slice(0, state.usageWorkersLimit);
      const usageWorkersHasMore = Boolean(
        rawWorkers.length > state.usageWorkersLimit ||
        (state.usageWorkersNext && hasUsageWorkersFeature)
      );
      const usageWorkersRemaining = Math.max(0, usageWorkersTotal - usageWorkersVisible.length);
      const usageTrendTotal = rawTrend.length;
      const usageTrendVisible = rawTrend.slice(0, state.usageTrendLimit);
      const usageTrendHasMore = usageTrendTotal > state.usageTrendLimit;
      const usageTrendRemaining = Math.max(0, usageTrendTotal - state.usageTrendLimit);

      const optTurn = activeId ? optimisticSessionTurns.get(activeId) : null;
      const visibleTurns = (optTurn && !state.turns.some(t => t && t.operationId === optTurn.operationId))
        ? [...state.turns, optTurn]
        : state.turns;

      const activeManualSourceKey = resolveManualUnreadSourceKey();
      const manualUnreadSet = activeManualSourceKey
        ? (manualUnreadBySource.get(activeManualSourceKey) || new Set())
        : new Set();
      const decorateLibraryItem = item => {
        if (!item || typeof item !== 'object') return item;
        const manualUnread = Boolean(item.id && manualUnreadSet.has(item.id));
        const effectiveUnreadCount = fmt.computeEffectiveUnreadCount(item.humanUnreadCount, manualUnread);
        return { ...item, manualUnread, effectiveUnreadCount };
      };
      const decoratedLibraryItems = state.libraryItems.map(decorateLibraryItem);
      const libraryVisibleItems = state.libraryUnreadOnly
        ? decoratedLibraryItems.filter(item => item && item.effectiveUnreadCount > 0)
        : decoratedLibraryItems;
      const allKnownLibraryById = new Map();
      for (const item of libraryDirectoryCache.values()) if (item && item.id) allKnownLibraryById.set(item.id, item);
      for (const item of libraryBaseList) if (item && item.id) allKnownLibraryById.set(item.id, item);
      for (const item of libraryItemMap.values()) if (item && item.id) allKnownLibraryById.set(item.id, item);
      for (const item of state.libraryItems) if (item && item.id) allKnownLibraryById.set(item.id, item);
      let libraryTotalUnreadCount = 0;
      let libraryUnreadEmployeeCount = 0;
      for (const [empId, item] of allKnownLibraryById.entries()) {
        const eff = fmt.computeEffectiveUnreadCount(item.humanUnreadCount, manualUnreadSet.has(empId));
        if (eff > 0) {
          libraryTotalUnreadCount += eff;
          libraryUnreadEmployeeCount++;
        }
      }
      if (state.libraryNext) {
        for (const empId of manualUnreadSet) {
          if (!allKnownLibraryById.has(empId)) {
            libraryTotalUnreadCount += 1;
            libraryUnreadEmployeeCount++;
          }
        }
      }

      return {
        ...state,
        libraryItems: decoratedLibraryItems,
        libraryVisibleItems,
        libraryManualUnreadIds: new Set(manualUnreadSet),
        libraryTotalUnreadCount,
        libraryUnreadEmployeeCount,
        activeLibrarySession: state.activeLibrarySession ? decorateLibraryItem(state.activeLibrarySession) : null,
        turns: visibleTurns,
        view,
        activeTab: tab,
        chatProviders: availableChatProviders,
        hasChatProvider,
        codexReady: isProviderChatReady('codex'),
        activeProviderReady,
        activeDraft,
        activeAttachments,
        activeStagingImages,
        activePending,
        activeRunning,
        activeSending,
        activeBindingBlocked,
        draftSessionIds: draftIds,
        libraryDraftIds: libDraftIds,
        runningSessionIds: new Set(runningSessionIds),
        archivingSessionIds: new Set(archivingSessionIds),
        effortSavingSessionIds: new Set(effortSavingSessionIds),
        activeEffortSaving: Boolean(activeId && effortSavingSessionIds.has(activeId)),
        activeEffortError: activeId ? (effortErrorBySession.get(activeId) || null) : null,
        activeSessionConfigSaving: Boolean(activeId && effortSavingSessionIds.has(activeId)),
        activeSessionConfigError: activeId ? (effortErrorBySession.get(activeId) || null) : null,
        configuringProviderIds: new Set(configuringProviders),
        modelsByProvider,
        canSendActive: Boolean(
          state.bridgeReady &&
          activeId &&
          activeProviderReady &&
          !activeRunning &&
          !activeSending &&
          !activeStagingImages &&
          !activeBindingBlocked &&
          fmt.validateMessage(activeDraft, { attachmentCount: activeAttachments.length }).ok
        ),
        activeLibraryDraft,
        activeLibraryAttachments,
        activeLibraryStagingImages,
        activeLibraryMode,
        activeLibraryStatus,
        activeLibraryTalking,
        activeLibraryWatching,
        activeLibraryReceipts,
        activeLibraryAssignedTasks,
        activeAssignedTaskId,
        activeAssignedTaskDetail,
        canTalkActiveLibrary,
        hasFilesFeature,
        hasFilesComputerFeature,
        filesInComputerView: Boolean(hasFilesComputerFeature && !state.filesRoot),
        filesComputerMeta: fmt.fileAccessMeta(state.filesComputerMode),
        hasFilesPreviewFeature,
        hasFilesTextPageFeature,
        filesTextHasPagination: Boolean(
          (state.filesPreviewKind === 'text' || state.filesPreviewKind === 'markdown') &&
          (state.filesTextPageNextOffset !== null || state.filesTextPageOffset > 0 || state.filesTextPageAllLoaded)
        ),
        filesTextCanPrev: Boolean(
          hasFilesTextPageFeature &&
          !state.filesTextPageLoading &&
          !state.filesTextPageAllLoaded &&
          state.filesTextPageIndex > 0
        ),
        filesTextCanNext: Boolean(
          hasFilesTextPageFeature &&
          !state.filesTextPageLoading &&
          !state.filesTextPageAllLoaded &&
          state.filesTextPageNextOffset !== null
        ),
        filesTextCanReadAll: Boolean(
          hasFilesTextPageFeature &&
          !state.filesTextPageLoading &&
          !state.filesTextPageAllLoaded &&
          (state.filesTextPageNextOffset !== null || state.filesTextPageOffset > 0)
        ),
        hasFilesScopeFeature,
        hasFilesOpenLocationFeature,
        hasLinksOpenFeature,
        hasOpeningSettingsFeature,
        hasFileAccessFeature,
        fileAccessMeta: fmt.fileAccessMeta(state.fileAccessMode),
        hasPluginsFeature,
        hasFlowsFeature,
        hasProjectsFeature,
        hasProjectPhotosEditFeature,
        hasProjectAppsFeature,
        hasConnectorsFeature,
        projectsSourceEpoch,
        projectsActiveSummary: state.projects.find(p => p && p.id === state.projectsActiveId) || null,
        activeProjectAppsStatus: state.projectsActiveId ? (projectAppsStatusMap.get(state.projectsActiveId) || {}) : {},
        projectAppsBusyIds: new Set(projectAppsBusySet),
        activeApproval: state.approvalQueue.length > 0 ? state.approvalQueue[0] : null,
        approvalRules: state.approvalRules.slice(),
        hasPluginSettingsFeature,
        hasPluginFileActionFeature,
        hasPluginFileResultFeature,
        hasSettingsFeature,
        codexProfileQuotas: Object.fromEntries(codexProfileQuotas.entries()),
        codexAccountBindings: Object.fromEntries(codexAccountBindings.entries()),
        hasUsageFeature,
        hasUsageWorkersFeature,
        hasPromoteFeature,
        activeSessionPromotion,
        usageReportMeta,
        usageTrendMeta,
        usageFactoryUpdating,
        usageWorkersTotal,
        usageWorkersVisible,
        usageWorkersHasMore,
        usageWorkersRemaining,
        usageTrendTotal,
        usageTrendVisible,
        usageTrendHasMore,
        usageTrendRemaining,
        enabledPlugins,
        pluginSidebarItems,
        pluginPages,
        pluginMessageDecorators,
        pluginShortcuts,
        pluginFileActions,
        activeFilesAssistantActions,
        pluginSettingsByPlugin,
        pluginBusyIds: new Set(pluginBusyIds),
        pluginActionResults: resultsByPlugin,
        activeBrowser,
        activePluginView,
        meta
      };
    }

    const follow=makeReceiptFollower({targets:()=>{
      const id=state.activeLibraryId;
      if(destroyed||!isVisible()||!capabilities.libraryReceipt||activeTab().kind!=='library'||!libraryStatusMap.get(id)?.online)return [];
      return (libraryReceiptsMap.get(id)||[]).filter(r=>!r.checking&&['accepted','pending','processing'].includes(r.status)).map(r=>({id,op:r.operationId}));
    },read:({id,op})=>checkLibraryReceipt(id,op,{quiet:true})});
    const liveFollow=makeReceiptFollower({firstMs:100,maxChecks:Infinity,delay:()=>1600,targets:()=>{
      const id=state.activeLibraryId;
      return !destroyed&&isVisible()&&activeTab().kind==='library'&&bridge?.library?.live&&libraryStatusMap.get(id)?.online&&watchByWorker.get(id)?.size
        ?[{id,op:id}]:[];
    },read:async({id})=>{
      const epoch=liveEpoch,gen=libraryGeneration,watch=watchByWorker.get(id);
      if(!watch?.size)return;
      const res=await bridge.library.live({id,jobs:[...watch].slice(0,8)});
      if(!res?.ok||destroyed||epoch!==liveEpoch||gen!==libraryGeneration||id!==state.activeLibraryId||activeTab().kind!=='library'||!isVisible())return;
      const groups=res.value?.groups||[],next=mergeSpeech(state.libraryMessages,groups);
      let ended=false;for(const g of groups)if(!g.active&&watch.delete(g.id))ended=true;
      if(next!==state.libraryMessages){
        state.libraryMessages=next;libraryMessageCache.set(id,{session:state.activeLibrarySession,messages:next,nextBefore:state.libraryNextBefore});
        emit({type:'library-loaded',initial:false,patchLatest:true});
      }
      if(ended)await loadLibraryDetail({silent:true,patchLatest:true});
    }});
    const serviceFollow = makeReceiptFollower({
      firstMs: 15000,
      maxChecks: 40,
      delay: () => (state.serviceStatus && state.serviceStatus.core === 'starting' ? 3000 : 15000),
      targets: () => {
        if (destroyed || !capabilities.service || !isVisible() || !state.servicePanelOpen || state.serviceActionBusy) return [];
        return [{ id: 'service', op: 'service-status' }];
      },
      read: () => loadServiceStatus({ silent: true })
    });
    const recoveryCfg = statusRecovery && typeof statusRecovery === 'object' ? statusRecovery : {};
    const libraryStatusFollow = makeReceiptFollower({
      firstMs: typeof recoveryCfg.firstMs === 'number' ? recoveryCfg.firstMs : 1500,
      maxChecks: typeof recoveryCfg.maxChecks === 'number' ? recoveryCfg.maxChecks : 8,
      delay: typeof recoveryCfg.delay === 'function' ? recoveryCfg.delay : (n => Math.min(30000, 1500 * 2 ** n)),
      targets: () => {
        const id = state.activeLibraryId;
        if (destroyed || !capabilities.libraryStatus || !isVisible() || activeTab().kind !== 'library' || !id) return [];
        const st = libraryStatusMap.get(id);
        if (!st || !st.checked || st.loading) return [];
        if (st.online && st.canSend) return [];
        // Recover only when offline or transient failure; avoid spinning on permanent host denials when online
        if (st.online && !st.canSend && !st.transientError) return [];
        return [{ id, op: 'status-recover:' + id + ':' + (libraryStatusRecoveryEpoch.get(id) || 0) }];
      },
      read: ({ id }) => loadLibraryStatus(id, { silent: true })
    });
    const fileActionPollCfg = fileActionPoll && typeof fileActionPoll === 'object' ? fileActionPoll : {};
    const fileActionFollow = makeReceiptFollower({
      firstMs: typeof fileActionPollCfg.firstMs === 'number' ? fileActionPollCfg.firstMs : 1200,
      maxChecks: typeof fileActionPollCfg.maxChecks === 'number' ? fileActionPollCfg.maxChecks : 30,
      delay: typeof fileActionPollCfg.delay === 'function' ? fileActionPollCfg.delay : (n => Math.min(5000, 1200 + n * 400)),
      targets: () => {
        const run = state.fileActionRun;
        if (
          destroyed ||
          !capabilities.tools ||
          !isVisible() ||
          activeTab().kind !== 'files' ||
          !run ||
          run.checking ||
          !run.operationId ||
          run.contextId !== state.filesPreviewContextId ||
          !['running', 'pending'].includes(run.state)
        ) {
          return [];
        }
        const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
        if (!toolNames.has('plugins.fileResult')) return [];
        return [{ id: run.pluginId, op: run.operationId }];
      },
      read: () => pollPluginFileResult({ quiet: true })
    });
    const assignedPollCfg = assignedTasksPoll && typeof assignedTasksPoll === 'object' ? assignedTasksPoll : {};
    const assignedListFollow = makeReceiptFollower({
      firstMs: typeof assignedPollCfg.listFirstMs === 'number' ? assignedPollCfg.listFirstMs : 2800,
      maxChecks: Infinity,
      delay: () => {
        const entry = state.activeLibraryId ? assignedTasksByWorker.get(state.activeLibraryId) : null;
        if (entry && entry.hasActive) {
          return typeof assignedPollCfg.listActiveDelayMs === 'number' ? assignedPollCfg.listActiveDelayMs : 2200;
        }
        return typeof assignedPollCfg.listIdleDelayMs === 'number' ? assignedPollCfg.listIdleDelayMs : 4500;
      },
      targets: () => {
        const id = state.activeLibraryId;
        if (destroyed || !capabilities.libraryAssignedTasks || !isVisible() || activeTab().kind !== 'library' || !id) return [];
        return [{ id, op: 'assigned-list:' + id }];
      },
      read: ({ id }) => loadLibraryAssignedTasks(id, { silent: true })
    });
    const assignedDetailFollow = makeReceiptFollower({
      firstMs: typeof assignedPollCfg.detailFirstMs === 'number' ? assignedPollCfg.detailFirstMs : 1400,
      maxChecks: Infinity,
      delay: () => (typeof assignedPollCfg.detailDelayMs === 'number' ? assignedPollCfg.detailDelayMs : 1600),
      targets: () => {
        const id = state.activeLibraryId;
        const jobId = state.activeAssignedTaskId;
        if (destroyed || !capabilities.libraryAssignedTasks || !isVisible() || activeTab().kind !== 'library' || !id || !jobId) return [];
        const detail = assignedTaskDetailByKey.get(id + '\0' + jobId);
        if (detail && detail.task && !detail.task.active) return [];
        if (!detail || !detail.task) {
          const listEntry = assignedTasksByWorker.get(id);
          const item = listEntry && listEntry.items.find(x => x && x.id === jobId);
          if (item && !item.active) return [];
        }
        return [{ id, jobId, op: 'assigned-detail:' + id + ':' + jobId }];
      },
      read: ({ id, jobId }) => loadLibraryAssignedTaskDetail(id, jobId, { silent: true })
    });
    const factoryPollCfg = factoryAccountPoll && typeof factoryAccountPoll === 'object' ? factoryAccountPoll : {};
    const codexFactoryFollow = makeReceiptFollower({
      firstMs: typeof factoryPollCfg.firstMs === 'number' ? factoryPollCfg.firstMs : 2500,
      maxChecks: Infinity,
      delay: () => (typeof factoryPollCfg.delayMs === 'number' ? factoryPollCfg.delayMs : 3000),
      targets: () => {
        if (
          destroyed ||
          !capabilities.codexFactorySwitch ||
          !isVisible() ||
          activeTab().kind !== 'settings' ||
          state.codexFactorySwitching ||
          state.codexFactoryLoading ||
          !state.codexFactoryStatus ||
          !state.codexFactoryStatus.running
        ) {
          return [];
        }
        return [{ id: 'codex-factory', op: 'factory-status:' + (state.codexFactoryStatus.expected || 'active') }];
      },
      read: () => loadCodexFactoryStatus({ silent: true })
    });
    function syncFollowers(){follow.sync();liveFollow.sync();serviceFollow.sync();libraryStatusFollow.sync();fileActionFollow.sync();assignedListFollow.sync();assignedDetailFollow.sync();codexFactoryFollow.sync();}
    function emit(meta = {}) {
      if (destroyed) return;
      syncRecentTabVisits();
      onStateChange(getSnapshot(meta));
      publishTabsIfChanged();
      scheduleRememberLayout(meta);
      syncFollowers();
    }

    function setNotice(text, tone = 'info') {
      state.notice = text ? { text, tone } : null;
      emit({ type: 'notice' });
    }

    function clearNotice() {
      if (!state.notice) return;
      state.notice = null;
      emit({ type: 'notice' });
    }

    function setSidebarSection(section) {
      if (section !== 'sessions' && section !== 'library') return;
      if (state.sidebarSection === section) return;
      state.sidebarSection = section;
      emit({ type: 'sidebar-section' });
      if (section === 'library') {
        if (capabilities.library && state.libraryItems.length === 0 && !state.libraryLoading) {
          void loadLibrary({ append: false });
        }
        if (capabilities.libraryRefreshUnread && isVisible()) {
          void refreshLibraryUnread();
        }
      }
    }

    // ---- Tabs Management ----
    function ensureTab(spec) {
      const existing = state.tabs.find(t => t.id === spec.id);
      if (existing) return existing;
      state.tabs = [...state.tabs, spec];
      return spec;
    }

    async function activateTab(tabId, { userInitiated = true } = {}) {
      const target = state.tabs.find(t => t.id === tabId);
      if (!target) return;
      state.activeTabId = target.id;
      if (target.kind === 'session') {
        await selectSession(target.sessionId);
        return;
      }
      if (target.kind === 'library') {
        await selectLibrarySession(target.libraryId, { clearManualUnread: userInitiated });
        return;
      }
      if (target.kind === 'browser') {
        emit({ type: 'route' });
        const b = browserTabsMap.get(target.browserId || target.id);
        // Never auto-request loopback/private LAN URLs when restoring/activating an unopened tab
        if (b && !b.opened && b.url && capabilities.workspaceBrowser && !fmt.isLocalOrPrivateWebUrl(b.url)) {
          await navigateBrowser(b.id, b.url);
        }
        return;
      }
      emit({ type: 'route' });
      if (target.kind === 'files' && !state.filesRoot && hasFilesComputerTool()) {
        void loadFilesComputer({ silent: state.filesComputerLoaded });
      } else if (target.kind === 'flows' && capabilities.tools) {
        void loadFlowsTemplates({ silent: state.flowsTemplates.length > 0 });
        void loadFlowRuns({ silent: state.flowsRuns.length > 0 });
      } else if (target.kind === 'projects' && capabilities.tools) {
        if (!state.projectsLoaded && !state.projectsLoading) {
          void loadProjects({ silent: false });
        } else if (state.projectsActiveId && !state.projectsDetail && !state.projectsDetailLoading) {
          void selectProject(state.projectsActiveId, { force: false });
        }
      } else if (target.kind === 'connectors' && capabilities.tools) {
        if (!state.connectorsLoaded && !state.connectorsLoading) {
          void loadConnectors({ silent: false });
        }
      } else if (target.kind === 'plugin') {
        void openPluginWebViewForTab(target);
      } else if (target.kind === 'usage' && capabilities.tools) {
        void loadUsage({ date: state.usageDate, days: state.usageDays });
      } else if (target.kind === 'providers') {
        if (capabilities.codexAccounts && !state.codexProfilesLoading) {
          void loadCodexProfiles({ silent: state.codexProfilesLoaded });
        }
      } else if (target.kind === 'settings') {
        if (capabilities.tools) {
          if (!state.settingsLoaded && !state.settingsLoading) void loadSettingsModels();
          if (!state.openingPrefsLoaded && !state.openingPrefsLoading) void loadOpeningPrefs();
        }
        if (capabilities.workspaceFileAccess && !state.fileAccessLoading) {
          void loadFileAccess({ silent: state.fileAccessLoaded });
        }
        if (capabilities.codexAccounts && !state.codexProfilesLoading) {
          void loadCodexProfiles({ silent: state.codexProfilesLoaded });
        }
        if (capabilities.approvals) {
          void loadApprovalRules();
        }
      }
    }

    async function closeTab(tabId) {
      const idx = state.tabs.findIndex(t => t.id === tabId);
      if (idx === -1) return false;
      if (state.tabs.length === 1 && state.tabs[0].kind === 'workbench') {
        return false;
      }

      const closingTab = state.tabs[idx];
      if (closingTab.kind === 'browser' && closingTab.browserId) {
        const bEntry = browserTabsMap.get(closingTab.browserId);
        browserTabsMap.delete(closingTab.browserId);
        if (capabilities.workspaceBrowser && bEntry && bEntry.opened) {
          try {
            void Promise.resolve(bridge.workspace.browser({ id: closingTab.browserId, action: 'close' })).catch(() => {});
          } catch { /* ignore */ }
        }
      }
      if (closingTab.kind === 'plugin') {
        closePluginWebView(closingTab.id);
      }
      if (closingTab.kind === 'files' && state.filesPreviewPdfId) {
        clearFilesPreviewState();
      }

      const closingActive = state.activeTabId === tabId;
      const remaining = state.tabs.filter(t => t.id !== tabId);
      recentTabVisits = recentTabVisits.filter(id => id !== tabId);
      if (remaining.length === 0) {
        state.tabs = [{ id: 'workbench', kind: 'workbench', title: '工作台' }];
        state.activeTabId = 'workbench';
        recentTabVisits = ['workbench'];
        emit({ type: 'route' });
        return true;
      }

      state.tabs = remaining;
      if (closingActive) {
        const remainingIds = new Set(remaining.map(t => t.id));
        let nextTabId = '';
        for (let i = recentTabVisits.length - 1; i >= 0; i--) {
          if (remainingIds.has(recentTabVisits[i])) {
            nextTabId = recentTabVisits[i];
            break;
          }
        }
        if (!nextTabId) {
          const nextIdx = Math.min(idx, remaining.length - 1);
          nextTabId = remaining[nextIdx].id;
        }
        await activateTab(nextTabId);
      } else {
        emit({ type: 'tabs' });
      }
      return true;
    }

    function reorderTab(tabId, toIndex) {
      if (typeof tabId !== 'string' || !tabId || !Number.isInteger(toIndex)) return false;
      const fromIndex = state.tabs.findIndex(t => t.id === tabId);
      if (fromIndex === -1 || state.tabs.length <= 1) return false;
      const targetIndex = Math.max(0, Math.min(state.tabs.length - 1, toIndex));
      if (fromIndex === targetIndex) return false;
      const nextTabs = state.tabs.slice();
      const [moved] = nextTabs.splice(fromIndex, 1);
      nextTabs.splice(targetIndex, 0, moved);
      state.tabs = nextTabs;
      emit({ type: 'tabs-reorder' });
      return true;
    }

    async function cycleTab(delta) {
      if (state.tabs.length <= 1) return;
      const idx = state.tabs.findIndex(t => t.id === state.activeTabId);
      const nextIdx = (idx + delta + state.tabs.length) % state.tabs.length;
      await activateTab(state.tabs[nextIdx].id);
    }

    async function activateTabByIndex(oneBasedIndex) {
      if (state.tabs.length === 0) return;
      const idx = oneBasedIndex === 9
        ? state.tabs.length - 1
        : Math.min(Math.max(oneBasedIndex - 1, 0), state.tabs.length - 1);
      await activateTab(state.tabs[idx].id);
    }

    function openWorkbench() {
      ensureTab({ id: 'workbench', kind: 'workbench', title: '工作台' });
      state.activeTabId = 'workbench';
      emit({ type: 'route' });
    }

    function openProviders() {
      ensureTab({ id: 'providers', kind: 'providers', title: '本机 AI 环境' });
      state.activeTabId = 'providers';
      emit({ type: 'route' });
      if (capabilities.codexAccounts && !state.codexProfilesLoading) {
        void loadCodexProfiles({ silent: state.codexProfilesLoaded });
      }
      if (capabilities.codexFactorySwitch && !state.codexFactoryLoading) {
        void loadCodexFactoryStatus({ silent: state.codexFactoryLoaded });
      }
    }

    function returnToActiveSession() {
      if (state.activeSessionId) {
        void selectSession(state.activeSessionId);
      } else {
        openWorkbench();
      }
    }

    // ---- Window Controls ----
    async function syncWindowState() {
      if (!capabilities.windowControls) return;
      try {
        const res = await bridge.window.getState();
        if (!destroyed && res && res.ok && res.value) {
          state.windowMaximized = Boolean(res.value.maximized);
          emit({ type: 'window-state' });
        }
      } catch { /* ignore */ }
    }

    async function minimizeWindow() {
      if (!capabilities.windowControls) return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持窗口控制。' } };
      try { return await bridge.window.minimize(); }
      catch { return { ok: false, error: { code: 'internal', message: '最小化窗口失败。' } }; }
    }

    async function toggleMaximizeWindow() {
      if (!capabilities.windowControls) return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持窗口控制。' } };
      try {
        const res = await bridge.window.toggleMaximize();
        if (!destroyed && res && res.ok && res.value) {
          state.windowMaximized = Boolean(res.value.maximized);
          emit({ type: 'window-state' });
        }
        return res;
      } catch {
        return { ok: false, error: { code: 'internal', message: '切换最大化状态失败。' } };
      }
    }

    async function closeWindow() {
      flushLayout();
      if (!capabilities.windowControls) return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持窗口控制。' } };
      try { return await bridge.window.close(); }
      catch { return { ok: false, error: { code: 'internal', message: '关闭窗口失败。' } }; }
    }

    // ---- Providers, Models & Explicit Configure ----
    async function loadProviders() {
      if (!state.bridgeReady) return;
      state.providersLoading = true;
      state.providersError = null;
      emit({ type: 'providers' });
      try {
        const res = await bridge.providers.list();
        if (destroyed) return;
        if (!res || !res.ok) {
          state.providersError = (res && res.error) || { code: 'internal', message: '无法检测本机 AI 客户端。' };
        } else {
          state.providers = Array.isArray(res.value) ? res.value : [];
          const nextChecks = { ...state.providerChecks };
          for (const pid of Object.keys(nextChecks)) {
            if (!isProviderChatReady(pid)) {
              delete nextChecks[pid];
            }
          }
          modelCache.clear();
          state.providerChecks = nextChecks;
        }
      } catch {
        if (destroyed) return;
        state.providersError = { code: 'internal', message: '检测本机 AI 客户端时与桌面宿主通信失败。' };
      } finally {
        if (!destroyed) {
          state.providersLoading = false;
          emit({ type: 'providers' });
        }
      }
    }

    async function checkProvider(id) {
      if (!state.bridgeReady) return null;
      const target = state.providers.find(p => p.id === id);
      if (!fmt.isChatCapableProvider(target)) return null;
      if (state.providerChecks[id] && state.providerChecks[id].status === 'checking') return null;

      state.providerChecks = { ...state.providerChecks, [id]: { status: 'checking' } };
      emit({ type: 'provider-check' });
      try {
        const res = await bridge.providers.check({ id });
        if (destroyed) return null;
        if (res && res.ok) {
          const auth = res.value.auth;
          state.providerChecks = {
            ...state.providerChecks,
            [id]: { status: 'ready', version: res.value.version, ...(auth ? { auth } : {}) }
          };
          const note = auth === 'unverified'
            ? target.name + ' ' + res.value.version + ' CLI 可调用（未验证本机账号登录）。'
            : target.name + ' ' + res.value.version + ' 可用，已完成兼容性与登录检查。';
          state.notice = { text: note, tone: auth === 'unverified' ? 'info' : 'ok' };
        } else {
          const error = (res && res.error) || { code: 'internal', message: '可用性检查未通过。' };
          state.providerChecks = { ...state.providerChecks, [id]: { status: 'error', error } };
          state.notice = { text: error.message, tone: error.code === 'login' ? 'warn' : 'error' };
        }
        emit({ type: 'provider-check' });
        return res;
      } catch {
        if (destroyed) return null;
        const error = { code: 'internal', message: '检查客户端时与桌面宿主通信失败。' };
        state.providerChecks = { ...state.providerChecks, [id]: { status: 'error', error } };
        state.notice = { text: error.message, tone: 'error' };
        emit({ type: 'provider-check' });
        return { ok: false, error };
      }
    }

    async function configureProvider(id) {
      if (!state.bridgeReady || !capabilities.providerConfigure || !id || configuringProviders.has(id)) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持显式关联客户端安装。' } };
      }
      configuringProviders.add(id);
      emit({ type: 'provider-configure', id });
      try {
        const res = await bridge.providers.configure({ id });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '关联客户端安装失败。' };
          setNotice(err.message, 'error');
          return { ok: false, error: err };
        }
        if (res.value && res.value.configured) {
          modelCache.delete(id);
          await loadProviders();
          const name = fmt.providerDisplayName(id, state.providers);
          setNotice('已显式关联 ' + name + ' 安装位置，并刷新检测状态。', 'ok');
        }
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '选择安装位置时与桌面宿主通信失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        configuringProviders.delete(id);
        if (!destroyed) emit({ type: 'provider-configure', id });
      }
    }

    async function loadProviderModels(providerId, { force = false } = {}) {
      if (!state.bridgeReady || !providerId) return null;
      if (!capabilities.providerModels) {
        const fallback = { status: 'ready', items: [], allowCustom: false, defaultModel: '', effortLevels: [], error: null, unsupported: true };
        modelCache.set(providerId, fallback);
        emit({ type: 'provider-models', providerId });
        return fallback;
      }
      const existing = modelCache.get(providerId);
      if (!force && existing && (existing.status === 'ready' || existing.status === 'loading')) {
        return existing;
      }
      modelCache.set(providerId, { status: 'loading', items: [], allowCustom: false, defaultModel: '', effortLevels: [], error: null });
      emit({ type: 'provider-models', providerId });
      try {
        const res = await bridge.providers.models({ id: providerId });
        if (destroyed) return null;
        if (res && res.ok && res.value) {
          const entry = {
            status: 'ready',
            items: Array.isArray(res.value.items) ? res.value.items : [],
            allowCustom: Boolean(res.value.allowCustom),
            defaultModel: typeof res.value.defaultModel === 'string' && res.value.defaultModel.trim()
              ? res.value.defaultModel.trim()
              : '',
            effortLevels: fmt.normalizeEffortLevels(res.value.effortLevels),
            error: null
          };
          modelCache.set(providerId, entry);
          emit({ type: 'provider-models', providerId });
          return entry;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法读取可选模型列表，仍可使用默认模型。' };
        const entry = { status: 'error', items: [], allowCustom: false, defaultModel: '', effortLevels: [], error: err };
        modelCache.set(providerId, entry);
        emit({ type: 'provider-models', providerId });
        return entry;
      } catch {
        if (destroyed) return null;
        const entry = {
          status: 'error',
          items: [],
          allowCustom: false,
          defaultModel: '',
          effortLevels: [],
          error: { code: 'internal', message: '读取模型列表失败，仍可使用默认模型。' }
        };
        modelCache.set(providerId, entry);
        emit({ type: 'provider-models', providerId });
        return entry;
      }
    }

    // ---- Desktop Ordinary Sessions ----
    async function loadSessions({ append = false, silent = false } = {}) {
      if (!state.bridgeReady) return;
      if (append && (!state.sessionsNext || state.sessionsLoadingMore)) return;

      const ticket = ++listTicket;
      if (append) state.sessionsLoadingMore = true;
      else if (!silent) state.sessionsLoading = true;
      if (!silent) state.sessionsError = null;
      emit({ type: 'sessions' });

      try {
        const input = append && state.sessionsNext ? { before: state.sessionsNext } : {};
        const res = await bridge.sessions.list(input);
        if (destroyed || ticket !== listTicket) return;
        if (!res || !res.ok) {
          if (!silent) {
            state.sessionsError = (res && res.error) || { code: 'internal', message: '无法读取会话列表。' };
          }
          return;
        }
        if (!append && !(silent && hasPaginatedSessions)) {
          const keepActive = state.activeSessionId ? sessionMap.get(state.activeSessionId) : null;
          sessionMap.clear();
          if (keepActive && !keepActive.archived) sessionMap.set(keepActive.id, keepActive);
        }
        for (const item of res.value.items) {
          if (!item || !item.id) continue;
          if (item.archived) {
            archivedSessionMap.set(item.id, item);
            sessionMap.delete(item.id);
          } else {
            sessionMap.set(item.id, item);
            archivedSessionMap.delete(item.id);
          }
        }
        state.sessions = sortSummaries(sessionMap);
        state.archivedSessions = sortSummaries(archivedSessionMap);
        if (append) {
          hasPaginatedSessions = true;
          state.sessionsNext = res.value.next;
        } else if (!silent || !hasPaginatedSessions) {
          hasPaginatedSessions = false;
          state.sessionsNext = res.value.next;
        }
        if (state.activeSessionId) {
          if (sessionMap.has(state.activeSessionId)) {
            state.activeSession = sessionMap.get(state.activeSessionId);
          } else if (archivedSessionMap.has(state.activeSessionId)) {
            state.activeSession = archivedSessionMap.get(state.activeSessionId);
          }
        }
      } catch {
        if (destroyed || ticket !== listTicket) return;
        if (!silent) {
          state.sessionsError = { code: 'internal', message: '读取会话列表时与桌面宿主通信失败。' };
        }
      } finally {
        if (!destroyed && ticket === listTicket) {
          state.sessionsLoading = false;
          state.sessionsLoadingMore = false;
          emit({ type: 'sessions' });
        }
      }
    }

    async function loadArchivedSessions({ append = false, silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.sessionArchive) return;
      if (append && (!state.archivedSessionsNext || state.archivedSessionsLoadingMore)) return;

      const ticket = ++archivedListTicket;
      if (append) state.archivedSessionsLoadingMore = true;
      else if (!silent) state.archivedSessionsLoading = true;
      if (!silent) state.archivedSessionsError = null;
      emit({ type: 'archived-sessions' });

      try {
        const input = append && state.archivedSessionsNext
          ? { archived: true, before: state.archivedSessionsNext }
          : { archived: true };
        const res = await bridge.sessions.list(input);
        if (destroyed || ticket !== archivedListTicket) return;
        if (!res || !res.ok || !res.value) {
          if (!silent) {
            state.archivedSessionsError = (res && res.error) || { code: 'internal', message: '无法读取已归档会话。' };
          }
          return;
        }
        if (!append && !(silent && hasPaginatedArchivedSessions)) {
          const keepActive = state.activeSessionId ? archivedSessionMap.get(state.activeSessionId) : null;
          archivedSessionMap.clear();
          if (keepActive && keepActive.archived) archivedSessionMap.set(keepActive.id, keepActive);
        }
        const items = Array.isArray(res.value.items) ? res.value.items : [];
        for (const item of items) {
          if (!item || !item.id) continue;
          const archivedItem = item.archived === false ? item : { ...item, archived: true };
          if (archivedItem.archived) {
            archivedSessionMap.set(archivedItem.id, archivedItem);
            sessionMap.delete(archivedItem.id);
          }
        }
        state.archivedSessions = sortSummaries(archivedSessionMap);
        state.sessions = sortSummaries(sessionMap);
        state.archivedSessionsLoaded = true;
        if (append) {
          hasPaginatedArchivedSessions = true;
          state.archivedSessionsNext = res.value.next || null;
        } else if (!silent || !hasPaginatedArchivedSessions) {
          hasPaginatedArchivedSessions = false;
          state.archivedSessionsNext = res.value.next || null;
        }
        if (state.activeSessionId && archivedSessionMap.has(state.activeSessionId)) {
          state.activeSession = archivedSessionMap.get(state.activeSessionId);
        }
      } catch {
        if (destroyed || ticket !== archivedListTicket) return;
        if (!silent) {
          state.archivedSessionsError = { code: 'internal', message: '读取已归档会话时与桌面宿主通信失败。' };
        }
      } finally {
        if (!destroyed && ticket === archivedListTicket) {
          state.archivedSessionsLoading = false;
          state.archivedSessionsLoadingMore = false;
          emit({ type: 'archived-sessions' });
        }
      }
    }

    function setArchivedOpen(open) {
      if (!capabilities.sessionArchive) {
        state.archivedOpen = false;
        emit({ type: 'archived-sessions' });
        return;
      }
      const next = Boolean(open);
      state.archivedOpen = next;
      emit({ type: 'archived-sessions' });
      if (next) {
        void loadArchivedSessions({ append: false, silent: state.archivedSessionsLoaded });
      }
    }

    async function archiveSession(id, archived = true) {
      if (!state.bridgeReady || !capabilities.sessionArchive || !id) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持归档会话。' } };
      }
      if (archivingSessionIds.has(id)) {
        return { ok: false, error: { code: 'busy', message: '正在处理会话归档状态，请稍候。' } };
      }
      const nextArchived = Boolean(archived);
      archivingSessionIds.add(id);
      emit({ type: 'session-archive', sessionId: id });
      try {
        const res = await bridge.sessions.archive({ id, archived: nextArchived });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: nextArchived ? '归档会话失败。' : '还原会话失败。' };
          setNotice(err.message, 'error');
          return { ok: false, error: err };
        }
        const prev = sessionMap.get(id) || archivedSessionMap.get(id) || (state.activeSessionId === id ? state.activeSession : null);
        const val = res.value && typeof res.value === 'object' ? res.value : null;
        const summary = val && val.id
          ? { ...(prev || {}), ...val, archived: nextArchived }
          : (prev ? { ...prev, archived: nextArchived } : null);

        if (nextArchived) {
          sessionMap.delete(id);
          if (summary) archivedSessionMap.set(id, summary);
          state.sessions = sortSummaries(sessionMap);
          state.archivedSessions = sortSummaries(archivedSessionMap);
          if (state.activeSessionId === id && summary) {
            state.activeSession = summary;
          }
          // Close the open session tab without deleting drafts, staged images, pendingOps, or running state.
          const tabKey = makeTabKey('session', id);
          if (state.tabs.some(t => t.id === tabKey)) {
            await closeTab(tabKey);
          }
          setNotice('已归档会话，可在底部「已归档」找回并还原。', 'info');
        } else {
          archivedSessionMap.delete(id);
          if (summary) sessionMap.set(id, summary);
          state.sessions = sortSummaries(sessionMap);
          state.archivedSessions = sortSummaries(archivedSessionMap);
          if (state.activeSessionId === id && summary) {
            state.activeSession = summary;
          }
          setNotice('已还原会话。', 'ok');
          void loadSessions({ append: false, silent: true });
        }
        emit({ type: 'session-archive', sessionId: id, archived: nextArchived });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: nextArchived ? '归档会话时通信失败。' : '还原会话时通信失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        archivingSessionIds.delete(id);
        if (!destroyed) emit({ type: 'session-archive', sessionId: id });
      }
    }

    async function configureSession(id, { model, effort, silentNotice = false } = {}) {
      if (!state.bridgeReady || !capabilities.sessionConfigure || !id) {
        const err = { code: 'unsupported', message: '当前宿主不支持修改会话设置。' };
        if (id) effortErrorBySession.set(id, err);
        if (!silentNotice) setNotice(err.message, 'warn');
        emit({ type: 'session-configure', sessionId: id });
        return { ok: false, error: err };
      }
      if (model === undefined && effort === undefined) {
        const err = { code: 'invalid', message: '请指定模型或思考深度。' };
        effortErrorBySession.set(id, err);
        emit({ type: 'session-configure', sessionId: id });
        return { ok: false, error: err };
      }
      if (effortSavingSessionIds.has(id)) {
        return { ok: false, error: { code: 'busy', message: '正在更新会话设置，请稍候。' } };
      }
      const payload = { id };
      if (model !== undefined) {
        payload.model = (typeof model === 'string' && model.trim().length > 0) ? model.trim() : null;
      }
      if (effort !== undefined) {
        payload.effort = (typeof effort === 'string' && effort.trim().length > 0) ? effort.trim() : null;
      }
      effortSavingSessionIds.add(id);
      effortErrorBySession.delete(id);
      emit({ type: 'session-configure', sessionId: id });
      try {
        const res = await bridge.sessions.configure(payload);
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '更新会话设置失败。' };
          effortErrorBySession.set(id, err);
          if (!silentNotice) setNotice(err.message, 'error');
          emit({ type: 'session-configure', sessionId: id });
          return { ok: false, error: err };
        }
        const prev = sessionMap.get(id) || archivedSessionMap.get(id) || (state.activeSessionId === id ? state.activeSession : null);
        const val = res.value && typeof res.value === 'object' ? res.value : null;
        const returnedSummary = (val && val.session && typeof val.session === 'object' && val.session.id)
          ? val.session
          : (val && val.id ? val : null);
        const fallbackPatch = {};
        if (Object.prototype.hasOwnProperty.call(payload, 'model')) fallbackPatch.model = payload.model;
        if (Object.prototype.hasOwnProperty.call(payload, 'effort')) fallbackPatch.effort = payload.effort;
        const summary = returnedSummary
          ? { ...(prev || {}), ...returnedSummary }
          : (prev ? { ...prev, ...fallbackPatch } : null);
        if (summary) {
          if (summary.archived) {
            archivedSessionMap.set(id, summary);
            state.archivedSessions = sortSummaries(archivedSessionMap);
          } else {
            sessionMap.set(id, summary);
            state.sessions = sortSummaries(sessionMap);
          }
          if (state.activeSessionId === id) {
            state.activeSession = summary;
          }
        }
        effortErrorBySession.delete(id);
        emit({ type: 'session-configure', sessionId: id });
        return { ok: true, value: summary || res.value };
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '更新会话设置时通信失败。' };
        effortErrorBySession.set(id, err);
        if (!silentNotice) setNotice(err.message, 'error');
        emit({ type: 'session-configure', sessionId: id });
        return { ok: false, error: err };
      } finally {
        effortSavingSessionIds.delete(id);
        if (!destroyed) emit({ type: 'session-configure', sessionId: id });
      }
    }

    async function setSessionEffort(id, effort) {
      if (!state.bridgeReady || !capabilities.sessionEffort || !id) {
        const err = { code: 'unsupported', message: '当前宿主不支持修改思考深度。' };
        if (id) effortErrorBySession.set(id, err);
        setNotice(err.message, 'warn');
        return { ok: false, error: err };
      }
      if (effortSavingSessionIds.has(id)) {
        return { ok: false, error: { code: 'busy', message: '正在更新思考深度，请稍候。' } };
      }
      const nextEffort = (typeof effort === 'string' && effort.trim().length > 0) ? effort.trim() : null;
      effortSavingSessionIds.add(id);
      effortErrorBySession.delete(id);
      emit({ type: 'session-effort', sessionId: id });
      try {
        const res = await bridge.sessions.setEffort({ id, effort: nextEffort });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '修改思考深度失败。' };
          effortErrorBySession.set(id, err);
          setNotice(err.message, 'error');
          emit({ type: 'session-effort', sessionId: id });
          return { ok: false, error: err };
        }
        const prev = sessionMap.get(id) || archivedSessionMap.get(id) || (state.activeSessionId === id ? state.activeSession : null);
        const val = res.value && typeof res.value === 'object' ? res.value : null;
        const returnedSummary = (val && val.session && typeof val.session === 'object' && val.session.id)
          ? val.session
          : (val && val.id ? val : null);
        const summary = returnedSummary
          ? { ...(prev || {}), ...returnedSummary }
          : (prev ? { ...prev, effort: nextEffort } : null);
        if (summary) {
          if (summary.archived) {
            archivedSessionMap.set(id, summary);
            state.archivedSessions = sortSummaries(archivedSessionMap);
          } else {
            sessionMap.set(id, summary);
            state.sessions = sortSummaries(sessionMap);
          }
          if (state.activeSessionId === id) {
            state.activeSession = summary;
          }
        }
        effortErrorBySession.delete(id);
        emit({ type: 'session-effort', sessionId: id });
        return { ok: true, value: summary || res.value };
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '修改思考深度时通信失败。' };
        effortErrorBySession.set(id, err);
        setNotice(err.message, 'error');
        emit({ type: 'session-effort', sessionId: id });
        return { ok: false, error: err };
      } finally {
        effortSavingSessionIds.delete(id);
        if (!destroyed) emit({ type: 'session-effort', sessionId: id });
      }
    }

    async function loadTurns({ older = false, silent = false, source = 'manual' } = {}) {
      if (!state.bridgeReady || !state.activeSessionId) return;
      if (older && (!state.nextBeforeSeq || state.turnsLoadingOlder)) return;

      const id = state.activeSessionId;
      const gen = sessionGeneration;
      const ticket = (turnsTicketBySession.get(id) || 0) + 1;
      turnsTicketBySession.set(id, ticket);

      if (older) state.turnsLoadingOlder = true;
      else if (!silent && turnMap.size === 0) state.turnsLoading = true;
      if (!silent) state.turnsError = null;
      emit({ type: 'turns-loading', older });

      try {
        const input = older && state.nextBeforeSeq ? { id, beforeSeq: state.nextBeforeSeq } : { id };
        const res = await bridge.sessions.get(input);
        if (destroyed || gen !== sessionGeneration || id !== state.activeSessionId) return;
        const isLatestTicket = ticket === turnsTicketBySession.get(id);
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取该会话记录。' };
          if (isLatestTicket && err.code === 'notFound' && turnMap.size === 0 && !sessionMap.has(id)) {
            drafts.delete(id);
            state.activeSessionId = '';
            state.activeSession = null;
            state.turnsLoading = false;
            state.turnsLoadingOlder = false;
            state.turnsError = null;
            await closeTab(makeTabKey('session', id));
            setNotice('原会话已不存在，已为你切换到可用标签页。', 'info');
            return;
          }
          if (isLatestTicket) {
            state.turnsError = err;
          }
          return;
        }

        const had = turnMap.size;
        const sObj = res.value.session;
        state.activeSession = sObj;
        if (sObj && sObj.archived) {
          sessionMap.delete(id);
          archivedSessionMap.set(id, sObj);
          state.archivedSessions = sortSummaries(archivedSessionMap);
        } else if (sObj) {
          archivedSessionMap.delete(id);
          sessionMap.set(id, sObj);
          state.archivedSessions = sortSummaries(archivedSessionMap);
        }
        state.sessions = sortSummaries(sessionMap);
        if (sObj && sObj.providerId === 'codex' && capabilities.providerModels && (capabilities.sessionConfigure || capabilities.sessionEffort) && !modelCache.has('codex')) {
          void loadProviderModels('codex');
        }

        let addedCount = 0;
        let updatedTerminal = false;
        for (const t of res.value.turns) {
          const prev = turnMap.get(t.seq);
          if (prev && prev.state !== 'running' && t.state === 'running') continue;
          if (!prev) addedCount++;
          else if (prev.state === 'running' && t.state !== 'running') updatedTerminal = true;
          turnMap.set(t.seq, t);
        }

        if (isLatestTicket && (older || had === 0)) state.nextBeforeSeq = res.value.nextBeforeSeq;
        state.turns = sortTurns(turnMap);

        if (state.turns.some(t => t.state === 'running')) runningSessionIds.add(id);
        else runningSessionIds.delete(id);

        if (state.turns.some(t => t.error && t.error.code === 'binding')) bindingBlockedIds.add(id);

        emit({
          type: older ? 'turns-older' : 'turns-loaded',
          source,
          addedCount,
          updatedTerminal,
          initial: had === 0
        });
      } catch {
        if (destroyed || gen !== sessionGeneration || id !== state.activeSessionId) return;
        if (ticket === turnsTicketBySession.get(id)) {
          state.turnsError = { code: 'internal', message: '读取会话记录时与桌面宿主通信失败。' };
        }
      } finally {
        if (!destroyed && gen === sessionGeneration && id === state.activeSessionId && ticket === turnsTicketBySession.get(id)) {
          state.turnsLoading = false;
          state.turnsLoadingOlder = false;
          emit({ type: 'turns-settled', older });
        }
      }
    }

    async function selectSession(id) {
      if (!id) {
        openWorkbench();
        return;
      }

      const known = sessionMap.get(id) || archivedSessionMap.get(id);
      const tabKey = makeTabKey('session', id);
      ensureTab({
        id: tabKey,
        kind: 'session',
        sessionId: id,
        title: known ? known.title : '加载对话中…',
        providerId: known ? known.providerId : '',
        model: known ? known.model : undefined
      });
      state.activeTabId = tabKey;

      const same = state.activeSessionId === id;
      state.activeSessionId = id;
      state.activeSession = known || (same ? state.activeSession : null);

      if (!same) {
        sessionGeneration++;
        turnMap.clear();
        state.turns = [];
        state.nextBeforeSeq = null;
        state.turnsError = null;
        effortErrorBySession.delete(id);
      }

      emit({ type: 'route', sessionChanged: !same });
      const jobs = [loadTurns({ older: false, silent: same && turnMap.size > 0, source: 'select' })];
      if (known && known.providerId === 'codex' && capabilities.providerModels && (capabilities.sessionConfigure || capabilities.sessionEffort) && !modelCache.has('codex')) {
        jobs.push(loadProviderModels('codex'));
      }
      if (capabilities.tools) {
        const names = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
        if (names.size === 0 || names.has('sessions.promotion')) {
          jobs.push(loadSessionPromotion(id, { silent: true }));
        }
      }
      await Promise.all(jobs);
    }

    async function createSession(inputOrTitle) {
      if (!state.bridgeReady) {
        return { ok: false, error: { code: 'denied', message: state.bridgeError } };
      }
      const opts = typeof inputOrTitle === 'string'
        ? { title: inputOrTitle }
        : (inputOrTitle || {});

      const readyList = chatProviders();
      const chosenProvider = opts.providerId || (readyList[0] ? readyList[0].id : 'codex');
      if (!isProviderChatReady(chosenProvider)) {
        return { ok: false, error: { code: 'unsupported', message: '所选客户端当前不可用于对话。' } };
      }

      const check = fmt.validateTitle(opts.title);
      if (!check.ok) {
        return { ok: false, error: { code: 'invalid', message: check.error } };
      }

      const payload = { providerId: chosenProvider, title: check.trimmed };
      if (opts.model === null) {
        payload.model = null;
      } else if (typeof opts.model === 'string' && opts.model.trim().length > 0) {
        payload.model = opts.model.trim();
      }
      if (opts.effort === null) {
        payload.effort = null;
      } else if (typeof opts.effort === 'string' && opts.effort.trim().length > 0) {
        payload.effort = opts.effort.trim();
      }
      if (chosenProvider === 'codex' && typeof opts.codexAccount === 'string' && opts.codexAccount.trim().length > 0) {
        payload.codexAccount = opts.codexAccount.trim();
      }

      try {
        const res = await bridge.sessions.create(payload);
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          return { ok: false, error: (res && res.error) || { code: 'internal', message: '创建对话失败。' } };
        }
        const created = res.value;
        sessionMap.set(created.id, created);
        state.sessions = sortSummaries(sessionMap);
        state.sidebarSection = 'sessions';
        await selectSession(created.id);
        void loadSessions({ append: false, silent: true });
        return { ok: true, value: created };
      } catch {
        return { ok: false, error: { code: 'internal', message: '创建对话时与桌面宿主通信失败。' } };
      }
    }

    function sameAttachmentIdList(a, b) {
      const listA = Array.isArray(a) ? a : [];
      const listB = Array.isArray(b) ? b : [];
      if (listA.length !== listB.length) return false;
      for (let i = 0; i < listA.length; i++) {
        if (listA[i] !== listB[i]) return false;
      }
      return true;
    }

    function currentOriginForImages() {
      try {
        return (typeof window !== 'undefined' && window.location && typeof window.location.origin === 'string')
          ? window.location.origin
          : '';
      } catch {
        return '';
      }
    }

    async function stageChatImages({ kind, targetId, items } = {}) {
      if (kind !== 'session' && kind !== 'library') {
        return { ok: false, added: [], error: { code: 'invalid', message: '无效的目标会话。' } };
      }
      if (!targetId || typeof targetId !== 'string') {
        return { ok: false, added: [], error: { code: 'invalid', message: '请先选择目标会话。' } };
      }
      const list = Array.isArray(items) ? items : [];
      if (list.length === 0) return { ok: true, added: [] };
      if (!state.bridgeReady || !capabilities.chatImages) {
        const err = { code: 'unsupported', message: '当前桌面宿主暂不支持发送图片。' };
        setNotice(err.message, 'warn');
        return { ok: false, added: [], error: err };
      }

      const scope = (kind === 'session' ? 'session:' : 'library:') + targetId;
      const map = kind === 'session' ? sessionAttachmentsMap : libraryAttachmentsMap;
      const added = [];
      let lastError = null;

      for (const rawItem of list) {
        if (destroyed) break;
        const curCount = (map.get(targetId) || []).length;
        const inFlight = stagingCountByScope.get(scope) || 0;
        if (curCount + inFlight >= fmt.CHAT_IMAGE_MAX_COUNT) {
          lastError = { code: 'limit', message: '单条消息最多附带 ' + fmt.CHAT_IMAGE_MAX_COUNT + ' 张图片。' };
          setNotice(lastError.message, 'warn');
          break;
        }

        const rawMime = (rawItem && typeof rawItem.mimeType === 'string' && rawItem.mimeType)
          || (rawItem && typeof rawItem.type === 'string' && rawItem.type)
          || '';
        const preSize = (rawItem && rawItem.bytes instanceof Uint8Array)
          ? rawItem.bytes.byteLength
          : (rawItem && typeof rawItem.size === 'number' ? rawItem.size : -1);
        const check = fmt.validateChatImageCandidate({ mimeType: rawMime, size: preSize });
        if (!check.ok) {
          lastError = { code: 'invalid', message: check.error };
          setNotice(check.error, 'warn');
          continue;
        }

        const rawName = (rawItem && typeof rawItem.name === 'string' && rawItem.name.trim())
          ? rawItem.name.trim()
          : ('image.' + (check.mimeType === 'image/jpeg' ? 'jpg' : check.mimeType.slice('image/'.length)));

        stagingCountByScope.set(scope, (stagingCountByScope.get(scope) || 0) + 1);
        emit({ type: 'chat-images-staging', kind, targetId, scope });

        try {
          let bytes = null;
          if (rawItem && rawItem.bytes instanceof Uint8Array) {
            bytes = rawItem.bytes;
          } else if (rawItem && typeof rawItem.arrayBuffer === 'function') {
            bytes = new Uint8Array(await rawItem.arrayBuffer());
          }
          if (destroyed) break;
          const byteCheck = fmt.validateChatImageCandidate({
            mimeType: check.mimeType,
            size: bytes instanceof Uint8Array ? bytes.byteLength : 0
          });
          if (!byteCheck.ok) {
            lastError = { code: 'invalid', message: byteCheck.error };
            setNotice(byteCheck.error, 'warn');
            continue;
          }

          const res = await bridge.chatImages.stage({
            scope,
            name: rawName,
            mimeType: byteCheck.mimeType,
            bytes
          });
          if (destroyed) {
            if (res && res.ok && res.value && typeof res.value.id === 'string') {
              try { void Promise.resolve(bridge.chatImages.discard({ scope, id: res.value.id })).catch(() => {}); } catch { /* ignore */ }
            }
            break;
          }
          if (!res || !res.ok || !res.value) {
            lastError = (res && res.error) || { code: 'internal', message: '添加图片失败。' };
            setNotice(lastError.message, 'error');
            continue;
          }
          const norm = fmt.normalizeChatAttachment(res.value, currentOriginForImages());
          if (!norm) {
            if (typeof res.value.id === 'string' && res.value.id) {
              try { void Promise.resolve(bridge.chatImages.discard({ scope, id: res.value.id })).catch(() => {}); } catch { /* ignore */ }
            }
            lastError = { code: 'invalid', message: '图片预览地址无效，未能添加到草稿。' };
            setNotice(lastError.message, 'error');
            continue;
          }

          const latestList = map.get(targetId) || [];
          if (latestList.length >= fmt.CHAT_IMAGE_MAX_COUNT) {
            try { void Promise.resolve(bridge.chatImages.discard({ scope, id: norm.id })).catch(() => {}); } catch { /* ignore */ }
            lastError = { code: 'limit', message: '单条消息最多附带 ' + fmt.CHAT_IMAGE_MAX_COUNT + ' 张图片。' };
            setNotice(lastError.message, 'warn');
            break;
          }
          if (latestList.some(a => a.id === norm.id)) continue;

          map.set(targetId, [...latestList, norm]);
          if (kind === 'session') pendingOps.delete(targetId);
          added.push(norm);
          emit({ type: 'chat-images', kind, targetId, scope });
        } catch {
          if (destroyed) break;
          lastError = { code: 'internal', message: '读取或暂存图片失败。' };
          setNotice(lastError.message, 'error');
        } finally {
          const left = Math.max(0, (stagingCountByScope.get(scope) || 1) - 1);
          if (left === 0) stagingCountByScope.delete(scope);
          else stagingCountByScope.set(scope, left);
          if (!destroyed) emit({ type: 'chat-images-staging', kind, targetId, scope });
        }
      }

      return added.length > 0
        ? { ok: true, added, ...(lastError ? { error: lastError } : {}) }
        : { ok: false, added: [], error: lastError || { code: 'invalid', message: '未添加任何图片。' } };
    }

    async function removeChatImage({ kind, targetId, attachmentId } = {}) {
      if ((kind !== 'session' && kind !== 'library') || !targetId || !attachmentId) return false;
      if (kind === 'session' && sendingSessionIds.has(targetId)) return false;
      if (kind === 'library' && libraryTalkingIds.has(targetId)) return false;

      const map = kind === 'session' ? sessionAttachmentsMap : libraryAttachmentsMap;
      const cur = map.get(targetId) || [];
      if (!cur.some(a => a.id === attachmentId)) return false;
      const next = cur.filter(a => a.id !== attachmentId);
      if (next.length === 0) map.delete(targetId);
      else map.set(targetId, next);
      if (kind === 'session') pendingOps.delete(targetId);

      const scope = (kind === 'session' ? 'session:' : 'library:') + targetId;
      emit({ type: 'chat-images', kind, targetId, scope });

      if (state.bridgeReady && capabilities.chatImages) {
        try {
          await bridge.chatImages.discard({ scope, id: attachmentId });
        } catch { /* best-effort discard */ }
      }
      return true;
    }

    function stageSessionImages(sessionId, items) {
      return stageChatImages({ kind: 'session', targetId: sessionId || state.activeSessionId, items });
    }

    function removeSessionImage(sessionId, attachmentId) {
      return removeChatImage({ kind: 'session', targetId: sessionId || state.activeSessionId, attachmentId });
    }

    function stageLibraryImages(libraryId, items) {
      return stageChatImages({ kind: 'library', targetId: libraryId || state.activeLibraryId, items });
    }

    function removeLibraryImage(libraryId, attachmentId) {
      return removeChatImage({ kind: 'library', targetId: libraryId || state.activeLibraryId, attachmentId });
    }

    function setDraft(sessionId, text) {
      if (!sessionId) return;
      const val = typeof text === 'string' ? text : '';
      if (val.length === 0) drafts.delete(sessionId);
      else drafts.set(sessionId, val);

      const pending = pendingOps.get(sessionId);
      if (pending && pending.text !== val) pendingOps.delete(sessionId);
      emit({ type: 'draft', sessionId });
    }

    function restorePromptToDraft(sessionId, promptText) {
      if (!sessionId || typeof promptText !== 'string') return;
      pendingOps.delete(sessionId);
      drafts.set(sessionId, promptText);
      emit({ type: 'restore-draft', sessionId });
    }

    function discardPendingRetry(sessionId = state.activeSessionId) {
      if (!sessionId) return;
      pendingOps.delete(sessionId);
      emit({ type: 'retry-cleared', sessionId });
    }

    async function sendMessage(sessionId = state.activeSessionId) {
      if (!state.bridgeReady || !sessionId) return { ok: false, error: { code: 'invalid', message: '请先选择一个会话。' } };
      const targetSession = sessionMap.get(sessionId) || archivedSessionMap.get(sessionId) || (sessionId === state.activeSessionId ? state.activeSession : null);
      const targetProviderId = targetSession ? targetSession.providerId : '';
      if (targetProviderId && !isProviderChatReady(targetProviderId)) {
        const pname = fmt.providerDisplayName(targetProviderId, state.providers);
        const err = { code: 'missing', message: '未检测到可用的本机 ' + pname + '，无法发送消息。' };
        setNotice(err.message, 'warn');
        return { ok: false, error: err };
      }
      if (!targetProviderId && chatProviders().length === 0) {
        const err = { code: 'missing', message: '未检测到可用的本机对话客户端，无法发送消息。' };
        setNotice(err.message, 'warn');
        return { ok: false, error: err };
      }
      if (sendingSessionIds.has(sessionId)) {
        return { ok: false, error: { code: 'busy', message: '正在提交请求，请稍候。' } };
      }
      if (bindingBlockedIds.has(sessionId)) {
        const err = { code: 'binding', message: '无法确认原生会话编号。历史已保留，请新建对话继续。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      }

      if ((stagingCountByScope.get('session:' + sessionId) || 0) > 0) {
        return { ok: false, error: { code: 'busy', message: '正在添加图片，请稍候。' } };
      }

      const text = drafts.get(sessionId) || '';
      const attachments = [...(sessionAttachmentsMap.get(sessionId) || [])];
      const attachmentIds = attachments.map(a => a.id);
      const valid = fmt.validateMessage(text, { attachmentCount: attachmentIds.length });
      if (!valid.ok) {
        setNotice(valid.error, 'warn');
        return { ok: false, error: { code: 'invalid', message: valid.error } };
      }

      const existingOp = pendingOps.get(sessionId);
      const matchesExistingOp = Boolean(
        existingOp &&
        existingOp.text === text &&
        sameAttachmentIdList(existingOp.attachmentIds, attachmentIds)
      );
      const isSameOpRetry = Boolean(matchesExistingOp && existingOp.retryable);
      if (!isSameOpRetry && (runningSessionIds.has(sessionId) || (sessionId === state.activeSessionId && state.turns.some(t => t.state === 'running')))) {
        const err = { code: 'busy', message: '当前对话仍有请求等待回复，请等待完成后再发。' };
        setNotice(err.message, 'warn');
        return { ok: false, error: err };
      }

      const operationId = matchesExistingOp
        ? existingOp.operationId
        : randomUUID();

      pendingOps.set(sessionId, { operationId, text, attachmentIds, retryable: false, errorMessage: '' });
      sendingSessionIds.add(sessionId);

      // Clear composer immediately and show an in-bubble 'sending' state instead of holding text in the input box
      if (drafts.get(sessionId) === text) drafts.delete(sessionId);
      if (attachmentIds.length > 0) {
        const sentIdSet = new Set(attachmentIds);
        const remaining = (sessionAttachmentsMap.get(sessionId) || []).filter(a => !sentIdSet.has(a.id));
        if (remaining.length === 0) sessionAttachmentsMap.delete(sessionId);
        else sessionAttachmentsMap.set(sessionId, remaining);
      }
      optimisticSessionTurns.set(sessionId, {
        seq: Number.MAX_SAFE_INTEGER,
        operationId,
        state: 'sending',
        prompt: text,
        ...(attachments.length > 0 ? { attachments } : {}),
        answer: null,
        error: null,
        createdAt: Date.now(),
        finishedAt: null
      });
      emit({ type: 'sending', sessionId, operationId });

      const sendPayload = {
        sessionId,
        operationId,
        text,
        ...(attachmentIds.length > 0 ? { attachmentIds } : {})
      };

      const restoreUnsentDraft = () => {
        if (!drafts.get(sessionId) && text) drafts.set(sessionId, text);
        if (attachments.length > 0) {
          const cur = sessionAttachmentsMap.get(sessionId) || [];
          const existingIds = new Set(cur.map(a => a.id));
          const merged = [...attachments.filter(a => !existingIds.has(a.id)), ...cur];
          if (merged.length > 0) sessionAttachmentsMap.set(sessionId, merged);
        }
      };

      try {
        const res = await bridge.sessions.send(sendPayload);
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };

        if (res && res.ok) {
          pendingOps.delete(sessionId);
          runningSessionIds.add(sessionId);
          state.notice = res.value && res.value.duplicate
            ? { text: '已确认该请求先前已受理，不会重复提交。', tone: 'info' }
            : null;
          emit({ type: 'sent', sessionId, operationId });
          await Promise.all([
            loadSessions({ append: false, silent: true }),
            sessionId === state.activeSessionId
              ? loadTurns({ older: false, silent: true, source: 'send' })
              : refreshBackgroundRunning(sessionId)
          ]);
          if (optimisticSessionTurns.get(sessionId)?.operationId === operationId) {
            optimisticSessionTurns.delete(sessionId);
            if (!destroyed) emit({ type: 'send-settled', sessionId });
          }
          return res;
        }

        if (optimisticSessionTurns.get(sessionId)?.operationId === operationId) {
          optimisticSessionTurns.delete(sessionId);
        }
        restoreUnsentDraft();

        const error = (res && res.error) || { code: 'internal', message: '发送请求失败。' };
        if (error.code === 'internal') {
          pendingOps.set(sessionId, { operationId, text, attachmentIds, retryable: true, errorMessage: error.message });
        } else {
          pendingOps.delete(sessionId);
          if (error.code === 'binding') bindingBlockedIds.add(sessionId);
        }
        state.notice = { text: error.message, tone: error.code === 'busy' ? 'warn' : 'error' };
        emit({ type: 'send-error', sessionId, error });
        return { ok: false, error };
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (optimisticSessionTurns.get(sessionId)?.operationId === operationId) {
          optimisticSessionTurns.delete(sessionId);
        }
        restoreUnsentDraft();
        const error = {
          code: 'internal',
          message: '与桌面宿主通信中断，未能确认回执。可点击“同编号重试”安全重发，不会产生重复回合。'
        };
        pendingOps.set(sessionId, { operationId, text, attachmentIds, retryable: true, errorMessage: error.message });
        state.notice = { text: error.message, tone: 'warn' };
        emit({ type: 'send-error', sessionId, error });
        return { ok: false, error };
      } finally {
        sendingSessionIds.delete(sessionId);
        if (!destroyed) emit({ type: 'send-settled', sessionId });
      }
    }

    async function refreshBackgroundRunning(sessionId) {
      if (!state.bridgeReady || destroyed) return;
      try {
        const res = await bridge.sessions.get({ id: sessionId, limit: 1 });
        if (destroyed || !res || !res.ok) return;
        const latest = res.value.turns[res.value.turns.length - 1];
        if (!latest || latest.state !== 'running') {
          runningSessionIds.delete(sessionId);
          if (latest && latest.error && latest.error.code === 'binding') bindingBlockedIds.add(sessionId);
          const title = (res.value.session && res.value.session.title) || '后台对话';
          const pname = fmt.providerDisplayName(res.value.session && res.value.session.providerId, state.providers);
          if (latest && latest.state === 'completed') {
            state.notice = { text: '「' + title + '」已收到 ' + pname + ' 回复。', tone: 'ok' };
          } else if (latest && (latest.state === 'failed' || latest.state === 'interrupted')) {
            state.notice = { text: '「' + title + '」本轮未完成，可切回查看原因。', tone: 'warn' };
          }
          emit({ type: 'background-settled', sessionId });
        }
      } catch { /* ignore transient background error */ }
    }

    function extractLibrarySourceId(src) {
      if (!src || typeof src !== 'object') return '';
      if (typeof src.sourceId === 'string' && src.sourceId.trim()) return src.sourceId.trim();
      if (typeof src.id === 'string' && src.id.trim()) return src.id.trim();
      return '';
    }

    function currentLibrarySourceId() {
      return extractLibrarySourceId(state.librarySource);
    }

    function resolveManualUnreadSourceKey(item = null) {
      const sid = currentLibrarySourceId() || extractLibrarySourceId(item) || extractLibrarySourceId(state.activeLibrarySession);
      if (sid) return sid;
      if (state.librarySource && state.librarySource.connected && typeof state.librarySource.label === 'string' && state.librarySource.label.trim()) {
        return 'label:' + state.librarySource.label.trim();
      }
      return '';
    }

    function isLibraryManuallyUnread(sourceKey, id) {
      return Boolean(sourceKey && id && manualUnreadBySource.get(sourceKey)?.has(id));
    }

    function setManualUnreadState(sourceKey, id, unread) {
      if (!sourceKey || !id) return false;
      const existing = manualUnreadBySource.get(sourceKey);
      if (unread) {
        if (existing && existing.has(id)) return false;
        const next = existing || new Set();
        next.add(id);
        manualUnreadBySource.set(sourceKey, next);
        persistManualUnread();
        return true;
      }
      if (!existing || !existing.has(id)) return false;
      existing.delete(id);
      if (existing.size === 0) manualUnreadBySource.delete(sourceKey);
      persistManualUnread();
      return true;
    }

    function librarySourceSignature(src) {
      if (!src || typeof src !== 'object') return '0::';
      return (src.connected ? '1' : '0') + ':' + extractLibrarySourceId(src) + ':' + String(src.label || '');
    }

    function applyMarkedWatermarkToLibraryItem(item, sourceId) {
      if (!item || typeof item !== 'object' || !item.id || !sourceId) return item;
      const wm = libraryMarkedReadWatermark.get(sourceId + '\0' + item.id) || 0;
      if (wm <= 0) return item;
      const ts = fmt.normalizeTimestampMs(item.lastUnreadAt);
      if (ts !== null && ts <= wm && fmt.normalizeUnreadCount(item.humanUnreadCount) > 0) {
        return { ...item, humanUnreadCount: 0, lastUnreadAt: null };
      }
      return item;
    }

    function mergeLibrarySessionMeta(prev, incoming) {
      if (!incoming || typeof incoming !== 'object') return prev || null;
      if (!prev || typeof prev !== 'object') return { ...incoming };
      const merged = { ...prev, ...incoming };
      if (incoming.lastMessagePreview === undefined && prev.lastMessagePreview !== undefined) {
        merged.lastMessagePreview = prev.lastMessagePreview;
      }
      if (!('lastUnreadAt' in incoming) && 'lastUnreadAt' in prev) {
        merged.lastUnreadAt = prev.lastUnreadAt;
      }
      if (typeof incoming.humanUnreadCount !== 'number' && typeof prev.humanUnreadCount === 'number') {
        merged.humanUnreadCount = prev.humanUnreadCount;
      }
      if (incoming.model === undefined && prev.model !== undefined) {
        merged.model = prev.model;
      }
      if (incoming.modelSource === undefined && prev.modelSource !== undefined) {
        merged.modelSource = prev.modelSource;
      }
      return merged;
    }

    function syncLibraryTabMeta(item) {
      if (!item || !item.id) return;
      const tabKey = makeTabKey('library', item.id);
      const avatar = item.avatarUrl || item.avatar || '';
      let changed = false;
      const nextTabs = state.tabs.map(t => {
        if (t.id !== tabKey) return t;
        const nextTitle = item.title || t.title;
        const nextSource = item.sourceLabel !== undefined ? item.sourceLabel : t.sourceLabel;
        const nextAvatar = avatar || t.avatarUrl || '';
        if (t.title === nextTitle && t.sourceLabel === nextSource && (t.avatarUrl || '') === nextAvatar) return t;
        changed = true;
        return { ...t, title: nextTitle, sourceLabel: nextSource, avatarUrl: nextAvatar };
      });
      if (changed) state.tabs = nextTabs;
    }

    function updateCachedLibrarySummary(item) {
      if (!item || !item.id) return;
      const merged = mergeLibrarySessionMeta(libraryItemMap.get(item.id), item);
      libraryItemMap.set(item.id, merged);
      if (libraryDirectoryCache.has(item.id)) {
        libraryDirectoryCache.set(item.id, mergeLibrarySessionMeta(libraryDirectoryCache.get(item.id), merged));
      }
      if (libraryBaseList.some(x => x && x.id === item.id)) {
        libraryBaseList = libraryBaseList.map(x => (x && x.id === item.id ? mergeLibrarySessionMeta(x, merged) : x));
      }
      if (state.libraryItems.some(x => x && x.id === item.id)) {
        state.libraryItems = state.libraryItems.map(x => (x && x.id === item.id ? mergeLibrarySessionMeta(x, merged) : x));
      }
      if (state.activeLibraryId === item.id && state.activeLibrarySession) {
        state.activeLibrarySession = mergeLibrarySessionMeta(state.activeLibrarySession, merged);
      }
      const cached = libraryMessageCache.get(item.id);
      if (cached && cached.session) {
        libraryMessageCache.set(item.id, {
          ...cached,
          session: mergeLibrarySessionMeta(cached.session, merged)
        });
      }
      syncLibraryTabMeta(merged);
    }

    function applyLibraryUnreadCleared(sourceId, id, markedAt) {
      const clearOne = entry => {
        if (!entry || entry.id !== id) return entry;
        const curTs = fmt.normalizeTimestampMs(entry.lastUnreadAt);
        if (curTs !== null && curTs > markedAt) return entry;
        return {
          ...entry,
          humanUnreadCount: 0,
          lastUnreadAt: null
        };
      };
      if (libraryItemMap.has(id)) libraryItemMap.set(id, clearOne(libraryItemMap.get(id)));
      if (libraryDirectoryCache.has(id)) libraryDirectoryCache.set(id, clearOne(libraryDirectoryCache.get(id)));
      if (libraryBaseList.some(x => x && x.id === id)) {
        libraryBaseList = libraryBaseList.map(clearOne);
      }
      if (state.libraryItems.some(x => x && x.id === id)) {
        state.libraryItems = state.libraryItems.map(clearOne);
      }
      if (state.activeLibraryId === id && state.activeLibrarySession) {
        state.activeLibrarySession = clearOne(state.activeLibrarySession);
      }
      const cached = libraryMessageCache.get(id);
      if (cached && cached.session) {
        libraryMessageCache.set(id, { ...cached, session: clearOne(cached.session) });
      }
    }

    function resetLibraryDirectoryCache(nextSource = null) {
      librarySourceEpoch++;
      librarySourceKey = nextSource ? librarySourceSignature(nextSource) : '';
      libraryDirectoryCache.clear();
      libraryBaseList = [];
      libraryBaseNext = null;
      libraryBaseLoaded = false;
      librarySilentSyncQueued = false;
      libraryMarkedReadWatermark.clear();
      libraryMarkReadAttempted.clear();
      libraryMarkReadInFlight.clear();
      libraryDetailShownId = '';
      libraryDetailShownGen = 0;
      assignedTasksByWorker.clear();
      assignedTaskDetailByKey.clear();
      state.activeAssignedTaskId = '';
      for (const key of codexAccountBindings.keys()) {
        if (key.startsWith('employee:')) codexAccountBindings.delete(key);
      }
      codexFactoryTicket++;
      state.codexFactoryStatus = null;
      state.codexFactoryLoaded = false;
      state.codexFactoryLoading = false;
      state.codexFactorySwitching = false;
      state.codexFactoryError = null;
      state.codexFactoryNotice = '';
      const keep = state.activeLibraryId ? libraryItemMap.get(state.activeLibraryId) : null;
      libraryItemMap.clear();
      if (keep) libraryItemMap.set(keep.id, keep);
      state.libraryItems = [];
      state.libraryNext = null;
      state.librarySearchPending = false;
      state.libraryUnreadOnly = false;
    }

    async function maybeMarkActiveLibraryRead() {
      if (destroyed || !state.bridgeReady || !capabilities.libraryMarkRead || !isVisible()) return null;
      if (activeTab().kind !== 'library') return null;
      const id = state.activeLibraryId;
      if (!id) return null;
      if (state.libraryDetailLoading || state.libraryDetailError) return null;
      if (libraryDetailShownId !== id || libraryDetailShownGen !== libraryGeneration) return null;

      const sess = state.activeLibrarySession && state.activeLibrarySession.id === id
        ? state.activeLibrarySession
        : null;
      const item = libraryItemMap.get(id) || null;
      const manualSourceKey = resolveManualUnreadSourceKey(sess || item);
      if (isLibraryManuallyUnread(manualSourceKey, id)) return null;
      const sourceId = currentLibrarySourceId() || extractLibrarySourceId(sess) || extractLibrarySourceId(item);
      if (!sourceId) return null;

      const rawLastUnread = (sess && 'lastUnreadAt' in sess)
        ? sess.lastUnreadAt
        : (item && 'lastUnreadAt' in item ? item.lastUnreadAt : null);
      const lastUnreadAt = fmt.normalizeTimestampMs(rawLastUnread);
      if (lastUnreadAt === null) return null;

      const knownUnread = (sess && typeof sess.humanUnreadCount === 'number')
        ? fmt.normalizeUnreadCount(sess.humanUnreadCount)
        : (item && typeof item.humanUnreadCount === 'number'
          ? fmt.normalizeUnreadCount(item.humanUnreadCount)
          : null);
      if (knownUnread === 0) return null;

      const wmKey = sourceId + '\0' + id;
      if ((libraryMarkedReadWatermark.get(wmKey) || 0) >= lastUnreadAt) return null;
      const attempted = libraryMarkReadAttempted.get(wmKey);
      if (attempted && attempted.lastUnreadAt >= lastUnreadAt && attempted.viewEpoch === libraryViewEpoch) {
        return null;
      }
      const inflightKey = wmKey + '\0' + lastUnreadAt;
      if (libraryMarkReadInFlight.has(inflightKey)) return null;

      const epoch = librarySourceEpoch;
      libraryMarkReadInFlight.add(inflightKey);
      libraryMarkReadAttempted.set(wmKey, { lastUnreadAt, viewEpoch: libraryViewEpoch });
      try {
        const res = await bridge.library.markRead({ sourceId, id, lastUnreadAt });
        if (destroyed || epoch !== librarySourceEpoch) return null;
        if (res && res.ok) {
          libraryMarkedReadWatermark.set(wmKey, Math.max(libraryMarkedReadWatermark.get(wmKey) || 0, lastUnreadAt));
          applyLibraryUnreadCleared(sourceId, id, lastUnreadAt);
          emit({ type: 'library-read', id });
        }
        return res;
      } catch {
        return null;
      } finally {
        libraryMarkReadInFlight.delete(inflightKey);
      }
    }

    async function refreshLibraryUnread() {
      if (destroyed || !state.bridgeReady || !capabilities.libraryRefreshUnread || !isVisible()) return null;
      if (libraryRefreshUnreadPromise) return libraryRefreshUnreadPromise;
      const epoch = librarySourceEpoch;
      const run = (async () => {
        try {
          const res = await bridge.library.refreshUnread({});
          if (destroyed || epoch !== librarySourceEpoch) return null;
          if (res && res.ok && res.value && Array.isArray(res.value.items) && res.value.items.length > 0) {
            const sourceId = currentLibrarySourceId();
            for (const rawItem of res.value.items) {
              if (!rawItem || !rawItem.id) continue;
              const normalized = applyMarkedWatermarkToLibraryItem(rawItem, sourceId);
              updateCachedLibrarySummary(normalized);
            }
            emit({ type: 'library-list', silent: true });
            void maybeMarkActiveLibraryRead();
          }
          return res;
        } catch {
          return null;
        } finally {
          libraryRefreshUnreadPromise = null;
        }
      })();
      libraryRefreshUnreadPromise = run;
      return run;
    }

    // ---- Original Factory Workers (Library + Direct Talk + Receipt + Secondary Branch) ----
    async function loadLibrary({ append = false, query, silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.library) return;
      if (append && (!state.libraryNext || state.libraryLoadingMore)) return;

      const isSilent = Boolean(silent && !append && query === undefined);
      const nextQuery = query !== undefined ? String(query) : state.libraryQuery;
      const trimmedQuery = nextQuery.trim();
      const queryChanged = nextQuery !== state.libraryQuery;
      if (!isSilent) {
        state.libraryQuery = nextQuery;
      }

      const startTicket = isSilent ? libraryListTicket : ++libraryListTicket;
      const epoch = librarySourceEpoch;
      const expectedSourceId = isSilent ? currentLibrarySourceId() : '';
      const isFreshSearch = !append || queryChanged;

      // Instant local directory fast-path: show known matches immediately without blocking on IPC,
      // while clearly tracking background full-directory reconciliation (never pretending a partial page is complete).
      if (!isSilent) {
        if (isFreshSearch) {
          if (trimmedQuery) {
            const cachedItems = Array.from(libraryDirectoryCache.values());
            if (cachedItems.length > 0) {
              state.libraryItems = fmt.filterEmployeeDirectory(cachedItems, trimmedQuery, state.providers);
              state.libraryNext = null;
            }
            state.librarySearchPending = true;
            state.libraryLoading = !libraryBaseLoaded && state.libraryItems.length === 0;
          } else {
            if (libraryBaseLoaded) {
              state.libraryItems = libraryBaseList.slice();
              state.libraryNext = libraryBaseNext;
              state.libraryLoading = false;
              state.librarySearchPending = false;
            } else {
              state.libraryLoading = true;
              state.librarySearchPending = false;
            }
          }
        } else {
          state.libraryLoadingMore = true;
        }
        state.libraryError = null;
        emit({ type: 'library-list' });
      }

      try {
        const input = {};
        if (trimmedQuery) input.query = trimmedQuery;
        if (!isSilent && append && !queryChanged && state.libraryNext) input.cursor = state.libraryNext;

        const res = await bridge.library.list(input);
        if (destroyed || startTicket !== libraryListTicket || epoch !== librarySourceEpoch) return;
        if (isSilent && state.libraryQuery !== nextQuery) return;
        if (!res || !res.ok) {
          if (!isSilent) {
            state.libraryError = (res && res.error) || { code: 'internal', message: '无法读取员工列表。' };
          }
          return;
        }

        const nextSource = res.value.source || { connected: false, label: '' };
        const nextSourceId = extractLibrarySourceId(nextSource);
        if (isSilent && expectedSourceId && nextSourceId && nextSourceId !== expectedSourceId) {
          return;
        }
        const nextSourceKey = librarySourceSignature(nextSource);
        if (librarySourceKey && nextSourceKey !== librarySourceKey) {
          libraryDirectoryCache.clear();
          libraryBaseList = [];
          libraryBaseNext = null;
          libraryBaseLoaded = false;
          libraryMarkedReadWatermark.clear();
          libraryMarkReadAttempted.clear();
          libraryMarkReadInFlight.clear();
        }
        librarySourceKey = nextSourceKey;
        state.librarySource = nextSource;

        const effectiveSourceId = nextSourceId || currentLibrarySourceId();
        const rawItems = Array.isArray(res.value.items) ? res.value.items : [];
        const items = rawItems.map(item => applyMarkedWatermarkToLibraryItem(item, effectiveSourceId));
        const nextCursor = res.value.next || null;

        if (isSilent) {
          for (const item of items) {
            const merged = mergeLibrarySessionMeta(libraryItemMap.get(item.id), item);
            libraryItemMap.set(item.id, merged);
            libraryDirectoryCache.set(item.id, merged);
            syncLibraryTabMeta(merged);
            if (state.activeLibraryId === item.id && state.activeLibrarySession) {
              state.activeLibrarySession = mergeLibrarySessionMeta(state.activeLibrarySession, merged);
              const cached = libraryMessageCache.get(item.id);
              if (cached && cached.session) {
                libraryMessageCache.set(item.id, {
                  ...cached,
                  session: mergeLibrarySessionMeta(cached.session, merged)
                });
              }
            }
          }
          const mergedItems = items.map(item => libraryItemMap.get(item.id) || item);
          if (!trimmedQuery) {
            if (!nextCursor) {
              libraryBaseList = mergedItems.slice();
              libraryBaseNext = null;
              libraryDirectoryCache.clear();
              for (const item of libraryBaseList) libraryDirectoryCache.set(item.id, item);
            } else if (libraryBaseList.length > mergedItems.length) {
              const topIds = new Set(mergedItems.map(x => x.id));
              const tail = libraryBaseList.filter(x => x && !topIds.has(x.id));
              libraryBaseList = [...mergedItems, ...tail];
            } else {
              libraryBaseList = mergedItems.slice();
              libraryBaseNext = nextCursor;
            }
            libraryBaseLoaded = true;
            state.libraryItems = libraryBaseList.slice();
            state.libraryNext = libraryBaseNext;
          } else {
            state.libraryItems = mergedItems;
            state.libraryNext = nextCursor;
          }
          emit({ type: 'library-list', silent: true });
          void maybeMarkActiveLibraryRead();
          return;
        }

        if (isFreshSearch && !trimmedQuery) {
          const keep = state.activeLibraryId ? libraryItemMap.get(state.activeLibraryId) : null;
          libraryItemMap.clear();
          if (keep) libraryItemMap.set(keep.id, keep);
          libraryBaseList = items.slice();
          libraryBaseNext = nextCursor;
          libraryBaseLoaded = true;
          if (!libraryBaseNext) {
            // Host returned the complete unfiltered directory for this source: sync cache cleanly
            libraryDirectoryCache.clear();
          }
        } else if (append && !queryChanged && !trimmedQuery) {
          const seenBase = new Set(libraryBaseList.map(x => x.id));
          const mergedBase = [...libraryBaseList];
          for (const item of items) if (!seenBase.has(item.id)) mergedBase.push(item);
          libraryBaseList = mergedBase;
          libraryBaseNext = nextCursor;
          libraryBaseLoaded = true;
        }

        for (const item of items) {
          const merged = mergeLibrarySessionMeta(libraryItemMap.get(item.id), item);
          libraryItemMap.set(item.id, merged);
          libraryDirectoryCache.set(item.id, merged);
          syncLibraryTabMeta(merged);
          if (state.activeLibraryId === item.id && state.activeLibrarySession) {
            state.activeLibrarySession = mergeLibrarySessionMeta(state.activeLibrarySession, merged);
          }
        }

        const resolvedItems = items.map(item => libraryItemMap.get(item.id) || item);
        if (append && !queryChanged) {
          const seen = new Set(state.libraryItems.map(x => x.id));
          const merged = [...state.libraryItems];
          for (const item of resolvedItems) if (!seen.has(item.id)) merged.push(item);
          state.libraryItems = merged;
        } else {
          state.libraryItems = resolvedItems;
        }
        state.libraryNext = nextCursor;
      } catch {
        if (destroyed || startTicket !== libraryListTicket || epoch !== librarySourceEpoch) return;
        if (!isSilent) {
          state.libraryError = { code: 'internal', message: '读取员工列表时与桌面宿主通信失败。' };
        }
      } finally {
        if (!isSilent && !destroyed && startTicket === libraryListTicket && epoch === librarySourceEpoch) {
          state.libraryLoading = false;
          state.librarySearchPending = false;
          state.libraryLoadingMore = false;
          emit({ type: 'library-list' });
          void maybeMarkActiveLibraryRead();
        }
      }
    }

    function scheduleSilentLibraryMerge() {
      if (destroyed || !state.bridgeReady || !capabilities.library) return;
      if (librarySilentSyncInFlight) {
        librarySilentSyncQueued = true;
        return;
      }
      librarySilentSyncInFlight = true;
      void (async () => {
        try {
          await loadLibrary({ append: false, silent: true });
        } finally {
          librarySilentSyncInFlight = false;
          if (!destroyed && librarySilentSyncQueued) {
            librarySilentSyncQueued = false;
            scheduleSilentLibraryMerge();
          }
        }
      })();
    }

    function handleLibraryDirectoryChangedEvent(ev) {
      if (destroyed || !state.bridgeReady || !capabilities.library || !ev || typeof ev !== 'object') return;
      const payload = (ev.input && typeof ev.input === 'object')
        ? ev.input
        : ((ev.value && typeof ev.value === 'object') ? ev.value : ev);
      const rawSourceId = typeof ev.sourceId === 'string'
        ? ev.sourceId
        : (typeof payload.sourceId === 'string' ? payload.sourceId : '');
      const eventSourceId = rawSourceId.trim();
      const activeSourceId = currentLibrarySourceId();
      if (!eventSourceId || !activeSourceId || eventSourceId !== activeSourceId) return;
      scheduleSilentLibraryMerge();
    }

    async function chooseLibrarySource() {
      if (!state.bridgeReady || !capabilities.libraryChooseSource || state.libraryChoosingSource) return null;
      const prevSource = state.librarySource || { connected: false, label: '' };
      state.libraryChoosingSource = true;
      emit({ type: 'library-source' });
      try {
        const res = await bridge.library.chooseSource();
        if (destroyed) return null;
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '选择来源目录失败。' };
          setNotice(err.message, 'error');
          return res;
        }
        const nextSource = res.value;
        const cancelled = !nextSource || Boolean(nextSource.cancelled);
        if (!cancelled) {
          const sourceChanged = Boolean(
            nextSource.changed ||
            extractLibrarySourceId(nextSource) !== extractLibrarySourceId(prevSource) ||
            Boolean(nextSource.connected) !== Boolean(prevSource.connected) ||
            String(nextSource.label || '') !== String(prevSource.label || '')
          );
          state.librarySource = nextSource;
          if (sourceChanged) {
            resetLibraryDirectoryCache(nextSource);
            clearUsageForSourceChange();
            clearCatalogsForSourceChange();
          }
        }
        await loadLibrary({ append: false, query: state.libraryQuery });
        return res;
      } catch {
        if (destroyed) return null;
        setNotice('选择来源目录时与桌面宿主通信失败。', 'error');
        return { ok: false, error: { code: 'internal', message: '选择来源目录失败。' } };
      } finally {
        if (!destroyed) {
          state.libraryChoosingSource = false;
          emit({ type: 'library-source' });
        }
      }
    }

    async function loadLibraryStatus(id = state.activeLibraryId, { silent = false, resetRecovery = false } = {}) {
      if (!state.bridgeReady || !capabilities.libraryStatus || !id) return null;
      const gen = (libraryStatusGenById.get(id) || 0) + 1;
      libraryStatusGenById.set(id, gen);
      if (resetRecovery) {
        libraryStatusRecoveryEpoch.set(id, (libraryStatusRecoveryEpoch.get(id) || 0) + 1);
      }
      const prev = libraryStatusMap.get(id) || {
        checked: false,
        loading: false,
        online: false,
        canSend: false,
        reason: '',
        error: null,
        transientError: false
      };
      if (!silent || !prev.checked) {
        libraryStatusMap.set(id, { ...prev, loading: true, error: null });
        emit({ type: 'library-status', id });
      }

      try {
        const res = await bridge.library.status({ id });
        if (destroyed || gen !== libraryStatusGenById.get(id)) return null;
        if (res && res.ok && res.value) {
          const next = {
            checked: true,
            loading: false,
            online: Boolean(res.value.online),
            canSend: Boolean(res.value.canSend),
            reason: typeof res.value.reason === 'string' ? res.value.reason : '',
            error: null,
            transientError: false
          };
          libraryStatusMap.set(id, next);
          // Reopening the desktop must restore the original receipt, not offer to send the text again.
          const knownOps=new Set((libraryReceiptsMap.get(id)||[]).map(r=>r.operationId));
          for(const r of (Array.isArray(res.value.receipts)?res.value.receipts:[]).slice(-10)){
            if(typeof r?.operationId==='string'&&!knownOps.has(r.operationId))upsertLibraryReceipt(id,{...r,checking:false});
          }
          emit({ type: 'library-status', id });
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法获取员工在线状态。' };
        const isTransient = err.code === 'internal' || err.code === 'timedOut';
        libraryStatusMap.set(id, {
          checked: true,
          loading: false,
          online: false,
          canSend: false,
          reason: err.message,
          error: err,
          transientError: isTransient
        });
        emit({ type: 'library-status', id });
        return { ok: false, error: err };
      } catch {
        if (destroyed || gen !== libraryStatusGenById.get(id)) return null;
        const err = { code: 'internal', message: '查询员工在线状态时通信失败，历史记录仍可正常浏览。' };
        libraryStatusMap.set(id, {
          checked: true,
          loading: false,
          online: false,
          canSend: false,
          reason: err.message,
          error: err,
          transientError: true
        });
        emit({ type: 'library-status', id });
        return { ok: false, error: err };
      }
    }

    async function loadLibraryDetail({ older = false, silent = false, patchLatest=false } = {}) {
      if (!state.bridgeReady || !capabilities.library || !state.activeLibraryId) return;
      if (older && (!state.libraryNextBefore || state.libraryDetailLoadingOlder)) return;

      const id = state.activeLibraryId;
      const gen = libraryGeneration;

      if (older) state.libraryDetailLoadingOlder = true;
      else if (!silent) state.libraryDetailLoading = true;
      if (!silent) state.libraryDetailError = null;
      emit({ type: 'library-loading', older });

      try {
        const input = older && state.libraryNextBefore ? { id, before: state.libraryNextBefore } : { id };
        const res = await bridge.library.get(input);
        if (destroyed || gen !== libraryGeneration || id !== state.activeLibraryId) return;
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取该员工历史记录。' };
          if (err.code === 'notFound' && state.libraryMessages.length === 0 && !libraryItemMap.has(id)) {
            libraryDrafts.delete(id);
            state.activeLibraryId = '';
            state.activeLibrarySession = null;
            state.libraryDetailLoading = false;
            state.libraryDetailLoadingOlder = false;
            state.libraryDetailError = null;
            await closeTab(makeTabKey('library', id));
            setNotice('原员工记录已不可用，已为你切换到可用标签页。', 'info');
            return;
          }
          state.libraryDetailError = err;
          return;
        }

        const session = res.value.session;
        const incoming = Array.isArray(res.value.messages) ? res.value.messages : [];
        if (session) {
          const effectiveSourceId = currentLibrarySourceId() || extractLibrarySourceId(session);
          const mergedSession = applyMarkedWatermarkToLibraryItem(
            mergeLibrarySessionMeta(libraryItemMap.get(session.id) || state.activeLibrarySession, session),
            effectiveSourceId
          );
          state.activeLibrarySession = mergedSession;
          updateCachedLibrarySummary(mergedSession);
        }
        libraryDetailShownId = id;
        libraryDetailShownGen = gen;

        const previousSpeech=state.libraryMessages.filter(m=>m.kind==='progress'||m.kind==='steer');
        if(!older){liveEpoch++;watchByWorker.set(id,new Set(res.value.watchJobs||[]));}
        let nextBefore=res.value.nextBefore||null;
        if (older) {
          const seen = new Set(state.libraryMessages.map(m => m.id));
          const prepend = incoming.filter(m => !seen.has(m.id));
          state.libraryMessages = [...prepend, ...state.libraryMessages];
        } else if(patchLatest&&incoming.length&&state.libraryMessages.length){
          const old=state.libraryMessages,byId=new Map(old.map(m=>[m.id,m]));
          if(incoming.some(m=>byId.has(m.id))){
            const preserving=old.some(m=>m.time<=incoming[0].time&&!incoming.some(n=>n.id===m.id));
            for(const m of incoming)byId.set(m.id,m);
            state.libraryMessages=[...byId.values()].sort((a,b)=>a.time-b.time||Number(a.role!=='user')-Number(b.role!=='user'));
            if(preserving)nextBefore=state.libraryNextBefore;
          }else state.libraryMessages=incoming;
        } else {
          state.libraryMessages = incoming;
        }
        // A history refresh cannot erase in-flight public speech, or resurrect it over a real final.
        const finals=new Set(state.libraryMessages.filter(m=>m.kind==='final').map(m=>m.jobId));
        state.libraryMessages=mergeSpeech(state.libraryMessages.filter(m=>m.kind!=='progress'||!finals.has(m.streamId)),previousSpeech.map(m=>({id:m.streamId,messages:[m]})));
        state.libraryNextBefore = nextBefore;
        libraryMessageCache.set(id, {
          session: state.activeLibrarySession,
          messages: state.libraryMessages,
          nextBefore: state.libraryNextBefore
        });

        emit({
          type: older ? 'library-older' : 'library-loaded',
          initial: !older&&!patchLatest,patchLatest
        });
      } catch {
        if (destroyed || gen !== libraryGeneration || id !== state.activeLibraryId) return;
        state.libraryDetailError = { code: 'internal', message: '读取员工历史记录时与桌面宿主通信失败。' };
      } finally {
        if (!destroyed && gen === libraryGeneration && id === state.activeLibraryId) {
          state.libraryDetailLoading = false;
          state.libraryDetailLoadingOlder = false;
          emit({ type: 'library-settled', older });
          if (!state.libraryDetailError && libraryDetailShownId === id && libraryDetailShownGen === gen) {
            void maybeMarkActiveLibraryRead();
          }
        }
      }
    }

    function assignedTasksSignature(items) {
      if (!Array.isArray(items) || items.length === 0) return '';
      return items.map(x => `${x.id}|${x.status}|${x.active ? 1 : 0}|${x.updatedAt || 0}|${x.hasOutput ? 1 : 0}|${x.title || ''}`).join('\n');
    }

    async function loadLibraryAssignedTasks(id = state.activeLibraryId, { silent = true } = {}) {
      if (!state.bridgeReady || !capabilities.libraryAssignedTasks || !id) return null;
      if (assignedTasksInFlight.has(id)) return null;
      const srcEpoch = librarySourceEpoch;
      const prev = assignedTasksByWorker.get(id) || { items: [], hasActive: false, loaded: false, loading: false, error: null };
      assignedTasksInFlight.add(id);
      if (!silent) {
        assignedTasksByWorker.set(id, { ...prev, loading: true, error: null });
        if (state.activeLibraryId === id) emit({ type: 'library-assigned-loading', id });
      }
      try {
        const res = await bridge.library.assignedTasks({ id, limit: 12 });
        if (destroyed || srcEpoch !== librarySourceEpoch) return null;
        if (res && res.ok && res.value) {
          const items = Array.isArray(res.value.items) ? res.value.items : [];
          const hasActive = Boolean(res.value.hasActive || items.some(x => x && x.active));
          const changed = !prev.loaded || prev.error !== null || prev.loading || assignedTasksSignature(prev.items) !== assignedTasksSignature(items);
          assignedTasksByWorker.set(id, { items, hasActive, loaded: true, loading: false, error: null });
          if (state.activeLibraryId === id && state.activeAssignedTaskId) {
            const match = items.find(x => x && x.id === state.activeAssignedTaskId);
            const openKey = id + '\0' + state.activeAssignedTaskId;
            const openDetail = assignedTaskDetailByKey.get(openKey);
            if (match && openDetail && openDetail.task && openDetail.task.active && !match.active) {
              void loadLibraryAssignedTaskDetail(id, state.activeAssignedTaskId, { silent: true });
            }
          }
          if (changed && state.activeLibraryId === id) {
            emit({ type: 'library-assigned-loaded', id });
          } else {
            syncFollowers();
          }
          return items;
        }
        const err = (res && res.error) || { code: 'internal', message: '读取派活入口失败' };
        if (!silent || !prev.loaded) {
          assignedTasksByWorker.set(id, { ...prev, loading: false, error: err });
          if (state.activeLibraryId === id) emit({ type: 'library-assigned-error', id });
        }
        return null;
      } catch (e) {
        if (destroyed || srcEpoch !== librarySourceEpoch) return null;
        const err = { code: 'internal', message: (e && e.message) || '读取派活入口失败' };
        if (!silent || !prev.loaded) {
          assignedTasksByWorker.set(id, { ...prev, loading: false, error: err });
          if (state.activeLibraryId === id) emit({ type: 'library-assigned-error', id });
        }
        return null;
      } finally {
        assignedTasksInFlight.delete(id);
      }
    }

    async function loadLibraryAssignedTaskDetail(id = state.activeLibraryId, jobId = state.activeAssignedTaskId, { silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.libraryAssignedTasks || !id || !jobId) return null;
      const key = id + '\0' + jobId;
      if (assignedDetailInFlight.has(key)) return null;
      const srcEpoch = librarySourceEpoch;
      const prev = assignedTaskDetailByKey.get(key) || { loading: false, task: null, error: null };
      assignedDetailInFlight.add(key);
      if (!silent || !prev.task) {
        assignedTaskDetailByKey.set(key, { loading: true, task: prev.task, error: null });
        if (state.activeLibraryId === id && state.activeAssignedTaskId === jobId) {
          emit({ type: 'library-assigned-detail-loading', id, jobId });
        }
      }
      try {
        const res = await bridge.library.assignedTaskDetail({ id, jobId });
        if (destroyed || srcEpoch !== librarySourceEpoch) return null;
        if (res && res.ok && res.value && res.value.task) {
          const task = res.value.task;
          assignedTaskDetailByKey.set(key, { loading: false, task, error: null });
          const listEntry = assignedTasksByWorker.get(id);
          if (listEntry && Array.isArray(listEntry.items)) {
            const idx = listEntry.items.findIndex(x => x && x.id === jobId);
            if (idx >= 0) {
              const cur = listEntry.items[idx];
              if (cur.status !== task.status || cur.active !== task.active || cur.updatedAt !== task.updatedAt || cur.hasOutput !== task.hasOutput) {
                const nextItems = listEntry.items.map((x, i) => i === idx ? {
                  ...x,
                  status: task.status,
                  active: task.active,
                  updatedAt: task.updatedAt,
                  hasOutput: task.hasOutput
                } : x);
                assignedTasksByWorker.set(id, {
                  ...listEntry,
                  items: nextItems,
                  hasActive: nextItems.some(x => x && x.active)
                });
              }
            }
          }
          if (state.activeLibraryId === id && state.activeAssignedTaskId === jobId) {
            emit({ type: 'library-assigned-detail-loaded', id, jobId });
          } else {
            syncFollowers();
          }
          return task;
        }
        const err = (res && res.error) || { code: 'internal', message: '读取派活详情失败' };
        if (!silent || !prev.task) {
          assignedTaskDetailByKey.set(key, { loading: false, task: prev.task, error: err });
          if (state.activeLibraryId === id && state.activeAssignedTaskId === jobId) {
            emit({ type: 'library-assigned-detail-error', id, jobId });
          }
        }
        return null;
      } catch (e) {
        if (destroyed || srcEpoch !== librarySourceEpoch) return null;
        const err = { code: 'internal', message: (e && e.message) || '读取派活详情失败' };
        if (!silent || !prev.task) {
          assignedTaskDetailByKey.set(key, { loading: false, task: prev.task, error: err });
          if (state.activeLibraryId === id && state.activeAssignedTaskId === jobId) {
            emit({ type: 'library-assigned-detail-error', id, jobId });
          }
        }
        return null;
      } finally {
        assignedDetailInFlight.delete(key);
      }
    }

    async function openLibraryAssignedTask(jobId, { toggle = true } = {}) {
      const id = state.activeLibraryId;
      if (!id || !capabilities.libraryAssignedTasks) return null;
      if (!jobId || (toggle && state.activeAssignedTaskId === jobId)) {
        closeLibraryAssignedTask();
        return null;
      }
      state.activeAssignedTaskId = jobId;
      emit({ type: 'library-assigned-open', id, jobId });
      return loadLibraryAssignedTaskDetail(id, jobId, { silent: false });
    }

    function closeLibraryAssignedTask() {
      if (!state.activeAssignedTaskId) return;
      state.activeAssignedTaskId = '';
      emit({ type: 'library-assigned-close', id: state.activeLibraryId });
    }

    async function refreshActiveLibrary() {
      if (!state.activeLibraryId) return;
      const id = state.activeLibraryId;
      const tasks = [loadLibraryDetail({ older: false, silent: false })];
      if (capabilities.libraryStatus) tasks.push(loadLibraryStatus(id, { resetRecovery: true }));
      if (capabilities.libraryAssignedTasks) {
        tasks.push(loadLibraryAssignedTasks(id, { silent: false }));
        if (state.activeAssignedTaskId) {
          tasks.push(loadLibraryAssignedTaskDetail(id, state.activeAssignedTaskId, { silent: false }));
        }
      }
      const receipts = libraryReceiptsMap.get(id) || [];
      if (capabilities.libraryReceipt) {
        const openOnes = receipts.filter(r => !['completed','delivered','cancelled','failed'].includes(r.status));
        for (const rec of openOnes) {
          tasks.push(checkLibraryReceipt(id, rec.operationId, { skipDetailRefresh: true }));
        }
      }
      await Promise.all(tasks);
    }

    async function selectLibrarySession(id, { clearManualUnread = true } = {}) {
      if (!id || !capabilities.library) return;
      const known = libraryItemMap.get(id);
      if (clearManualUnread !== false) {
        const manualSourceKey = resolveManualUnreadSourceKey(known);
        setManualUnreadState(manualSourceKey, id, false);
      }
      const tabKey = makeTabKey('library', id);
      ensureTab({
        id: tabKey,
        kind: 'library',
        libraryId: id,
        title: known ? known.title : '读取员工记录…',
        providerId: known ? known.providerId : '',
        sourceLabel: known ? known.sourceLabel : '',
        avatarUrl: known ? (known.avatarUrl || known.avatar || '') : ''
      });
      state.activeTabId = tabKey;

      const same = state.activeLibraryId === id;
      state.activeLibraryId = id;
      libraryViewEpoch++;
      const cached = libraryMessageCache.get(id);
      state.activeLibrarySession = (cached && cached.session) || known || (same ? state.activeLibrarySession : null);

      if (!same) {
        libraryGeneration++;
        libraryDetailShownId = '';
        libraryDetailShownGen = 0;
        state.activeAssignedTaskId = '';
        state.libraryMessages = cached ? cached.messages : [];
        state.libraryNextBefore = cached ? cached.nextBefore : null;
        state.libraryDetailError = null;
      }

      emit({ type: 'route' });
      const existingStatus = libraryStatusMap.get(id);
      const statusSilent = Boolean(existingStatus && existingStatus.checked && existingStatus.online && existingStatus.canSend);
      const jobs = [loadLibraryDetail({ older: false, silent: Boolean(cached && cached.messages.length > 0) })];
      if (capabilities.libraryStatus) {
        jobs.push(loadLibraryStatus(id, { silent: statusSilent, resetRecovery: !statusSilent }));
      }
      if (capabilities.libraryAssignedTasks) {
        jobs.push(loadLibraryAssignedTasks(id, { silent: true }));
      }
      await Promise.all(jobs);
    }

    function markLibraryUnread(id) {
      if (!state.bridgeReady || !capabilities.library || typeof id !== 'string' || !id.trim()) {
        return { ok: false, error: { code: 'invalid', message: '无法标为未读。' } };
      }
      const empId = id.trim();
      const item = libraryItemMap.get(empId) || libraryDirectoryCache.get(empId) || state.libraryItems.find(x => x && x.id === empId) || null;
      const sourceKey = resolveManualUnreadSourceKey(item);
      if (!sourceKey) {
        return { ok: false, error: { code: 'invalid', message: '当前未连接工厂目录。' } };
      }
      setManualUnreadState(sourceKey, empId, true);
      emit({ type: 'library-manual-unread', id: empId, unread: true });
      return { ok: true, value: { id: empId, sourceId: sourceKey, manualUnread: true } };
    }

    async function markLibraryRead(id) {
      if (!state.bridgeReady || !capabilities.library || typeof id !== 'string' || !id.trim()) {
        return { ok: false, error: { code: 'invalid', message: '无法标为已读。' } };
      }
      const empId = id.trim();
      const item = libraryItemMap.get(empId) || libraryDirectoryCache.get(empId) || state.libraryItems.find(x => x && x.id === empId) || null;
      const sess = (state.activeLibrarySession && state.activeLibrarySession.id === empId) ? state.activeLibrarySession : null;
      const sourceKey = resolveManualUnreadSourceKey(sess || item);
      setManualUnreadState(sourceKey, empId, false);
      emit({ type: 'library-manual-unread', id: empId, unread: false });

      if (capabilities.libraryMarkRead) {
        const sourceId = currentLibrarySourceId() || extractLibrarySourceId(sess) || extractLibrarySourceId(item);
        const rawLastUnread = (sess && 'lastUnreadAt' in sess)
          ? sess.lastUnreadAt
          : (item && 'lastUnreadAt' in item ? item.lastUnreadAt : null);
        const lastUnreadAt = fmt.normalizeTimestampMs(rawLastUnread);
        const realUnread = fmt.normalizeUnreadCount((sess && typeof sess.humanUnreadCount === 'number') ? sess.humanUnreadCount : (item && item.humanUnreadCount));
        if (sourceId && lastUnreadAt !== null && realUnread > 0) {
          const wmKey = sourceId + '\0' + empId;
          const epoch = librarySourceEpoch;
          try {
            const res = await bridge.library.markRead({ sourceId, id: empId, lastUnreadAt });
            if (!destroyed && epoch === librarySourceEpoch && res && res.ok) {
              libraryMarkedReadWatermark.set(wmKey, Math.max(libraryMarkedReadWatermark.get(wmKey) || 0, lastUnreadAt));
              applyLibraryUnreadCleared(sourceId, empId, lastUnreadAt);
              emit({ type: 'library-read', id: empId });
            }
          } catch { /* keep local manual unread cleared */ }
        }
      }
      return { ok: true, value: { id: empId, sourceId: sourceKey, manualUnread: false } };
    }

    function setLibraryUnreadOnly(unreadOnly) {
      const next = Boolean(unreadOnly);
      if (state.libraryUnreadOnly === next) return;
      state.libraryUnreadOnly = next;
      emit({ type: 'library-filter' });
    }

    function setLibraryDraft(id, text) {
      if (!id) return;
      const val = typeof text === 'string' ? text : '';
      if (val.length === 0) libraryDrafts.delete(id);
      else libraryDrafts.set(id, val);
      emit({ type: 'library-draft', id });
    }

    function setLibraryTalkMode(id, mode) {
      if (mode !== 'queue' && mode !== 'steer') return;
      preferredTalkMode = mode;
      persistTalkMode(mode);
      emit({ type: 'library-mode', id: id || state.activeLibraryId || '' });
    }

    function upsertLibraryReceipt(id, entry) {
      const list = libraryReceiptsMap.get(id) || [];
      const idx = list.findIndex(r => r.operationId === entry.operationId);
      let next;
      if (idx >= 0) {
        next = list.map((r, i) => i === idx ? { ...r, ...entry } : r);
      } else {
        next = [...list.slice(-9), entry];
      }
      libraryReceiptsMap.set(id, next);
    }

    function removeLibraryReceipt(id, operationId) {
      const list = libraryReceiptsMap.get(id);
      if (!list || !list.length) return;
      const next = list.filter(r => r.operationId !== operationId);
      if (next.length === 0) libraryReceiptsMap.delete(id);
      else libraryReceiptsMap.set(id, next);
    }

    async function talkToLibraryWorker(id = state.activeLibraryId) {
      if (!state.bridgeReady || !capabilities.libraryTalk || !id) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持直接向员工发送消息。' } };
      }
      const st = libraryStatusMap.get(id);
      if (!st || !st.checked) {
        const msg = '正在检查员工在线状态，请稍候。';
        setNotice(msg, 'info');
        return { ok: false, error: { code: 'busy', message: msg } };
      }
      if (!st.online || !st.canSend) {
        const msg = st.reason || '员工当前离线或暂不可投递，历史记录仍可浏览。';
        setNotice(msg, 'warn');
        return { ok: false, error: { code: 'busy', message: msg } };
      }

      if ((stagingCountByScope.get('library:' + id) || 0) > 0) {
        return { ok: false, error: { code: 'busy', message: '正在添加图片，请稍候。' } };
      }

      const text = libraryDrafts.get(id) || '';
      const attachments = [...(libraryAttachmentsMap.get(id) || [])];
      const attachmentIds = attachments.map(a => a.id);
      const valid = fmt.validateMessage(text, { attachmentCount: attachmentIds.length });
      if (!valid.ok) {
        setNotice(valid.error, 'warn');
        return { ok: false, error: { code: 'invalid', message: valid.error } };
      }

      // Strictly ONE fresh UUID per click; never auto-resend!
      const operationId = randomUUID();
      const mode = fmt.normalizeTalkMode(preferredTalkMode);
      const payload = {
        id,
        text,
        operationId,
        mode,
        ...(attachmentIds.length > 0 ? { attachmentIds } : {})
      };

      // Immediately clear composer and show an in-bubble 'sending' state so user never waits in the input box
      if (libraryDrafts.get(id) === text) libraryDrafts.delete(id);
      if (attachmentIds.length > 0) {
        const sentIdSet = new Set(attachmentIds);
        const remaining = (libraryAttachmentsMap.get(id) || []).filter(a => !sentIdSet.has(a.id));
        if (remaining.length === 0) libraryAttachmentsMap.delete(id);
        else libraryAttachmentsMap.set(id, remaining);
      }
      const createdAt = Date.now();
      upsertLibraryReceipt(id, {
        operationId,
        requestId: '',
        status: 'sending',
        mode,
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
        createdAt,
        checking: false
      });

      libraryTalkingIds.add(id);
      emit({ type: 'library-talking', id, operationId });

      const restoreRejectedDraft = () => {
        if (!libraryDrafts.get(id) && text) libraryDrafts.set(id, text);
        if (attachments.length > 0) {
          const cur = libraryAttachmentsMap.get(id) || [];
          const existingIds = new Set(cur.map(a => a.id));
          const merged = [...attachments.filter(a => !existingIds.has(a.id)), ...cur];
          if (merged.length > 0) libraryAttachmentsMap.set(id, merged);
        }
      };

      try {
        const res = await bridge.library.talk(payload);
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };

        if (res && res.ok && res.value) {
          const status = res.value.status || 'pending';
          upsertLibraryReceipt(id, {
            operationId: res.value.operationId || operationId,
            requestId: res.value.requestId || '',
            status,
            ...(res.value.jobId ? {jobId:res.value.jobId} : {}),
            mode,
            text,
            ...(attachments.length > 0 ? { attachments } : {}),
            createdAt,
            checking: false,
            ...(typeof res.value.error === 'string' && res.value.error.trim() ? { error: res.value.error.trim() } : {})
          });
          emit({ type: 'library-talked', id, operationId });
          if (['completed','delivered','failed','cancelled'].includes(status) && id === state.activeLibraryId && activeTab().kind==='library') {
            await loadLibraryDetail({ older: false, silent: true,patchLatest:true });
          }
          return res;
        }

        const error = (res && res.error) || { code: 'internal', message: '暂时无法确认是否送达。' };
        if (error.code === 'internal') {
          upsertLibraryReceipt(id, {
            operationId,
            requestId: '',
            status: 'unknown',
            mode,
            text,
            ...(attachments.length > 0 ? { attachments } : {}),
            createdAt,
            checking: false
          });
        } else {
          // Explicit rejection (e.g. chatTextUpstreamLimit / unsupported): remove sending bubble & restore draft if empty
          removeLibraryReceipt(id, operationId);
          restoreRejectedDraft();
        }
        setNotice(error.message, 'error');
        emit({ type: 'library-talk-error', id, error });
        return { ok: false, error };
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const error = {
          code: 'internal',
          message: '连接中断，暂未确认是否送达。'
        };
        upsertLibraryReceipt(id, {
          operationId,
          requestId: '',
          status: 'unknown',
          mode,
          text,
          ...(attachments.length > 0 ? { attachments } : {}),
          createdAt,
          checking: false
        });
        setNotice(error.message, 'warn');
        emit({ type: 'library-talk-error', id, error });
        return { ok: false, error };
      } finally {
        const stillSending = (libraryReceiptsMap.get(id) || []).some(r => r && r.status === 'sending');
        if (!stillSending) libraryTalkingIds.delete(id);
        if (!destroyed) emit({ type: 'library-talk-settled', id });
      }
    }

    async function checkLibraryReceipt(id, operationId, { skipDetailRefresh = false, quiet=false } = {}) {
      if (!state.bridgeReady || !capabilities.libraryReceipt || !id || !operationId) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持查询员工发送回执。' } };
      }
      const prev=(libraryReceiptsMap.get(id)||[]).find(r=>r.operationId===operationId);
      if(!quiet){upsertLibraryReceipt(id, { operationId, checking: true });emit({ type: 'library-receipt', id, operationId });}

      try {
        const res = await bridge.library.receipt({ id, operationId });
        if (destroyed) return null;
        if (res && res.ok && res.value) {
          const status = res.value.status || 'unknown';
          if(res.value.jobId&&['accepted','processing'].includes(status)){
            if(!watchByWorker.has(id))watchByWorker.set(id,new Set());
            watchByWorker.get(id).add(res.value.jobId);
          }
          upsertLibraryReceipt(id, {
            operationId: res.value.operationId || operationId,
            requestId: res.value.requestId || '',
            status,
            checking: false,
            ...(res.value.jobId ? {jobId:res.value.jobId} : {}),
            ...(typeof res.value.error === 'string' && res.value.error.trim() ? { error: res.value.error.trim() } : {})
          });
          if(!quiet||status!==prev?.status||res.value.requestId!==prev?.requestId||res.value.jobId&&res.value.jobId!==prev?.jobId)emit({ type: 'library-receipt', id, operationId });
          if (['completed','delivered','failed','cancelled'].includes(status) && !skipDetailRefresh && id === state.activeLibraryId && activeTab().kind==='library') {
            await loadLibraryDetail({ older: false, silent: true,patchLatest:true });
            if(!quiet&&['completed','delivered'].includes(status))setNotice(status==='delivered'?'插话已送达。':'本轮已完成。', 'ok');
          }
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '查询回执失败。' };
        if(quiet)return {ok:false,error:err};
        upsertLibraryReceipt(id, { operationId, checking: false });
        setNotice(err.message, 'error');
        emit({ type: 'library-receipt', id, operationId });
        return { ok: false, error: err };
      } catch {
        if (destroyed||quiet) return null;
        upsertLibraryReceipt(id, { operationId, checking: false });
        setNotice('查询回执时与桌面宿主通信失败。', 'error');
        emit({ type: 'library-receipt', id, operationId });
        return { ok: false, error: { code: 'internal', message: '查询回执失败。' } };
      }
    }

    async function branchLibrarySession(id = state.activeLibraryId) {
      if (!state.bridgeReady || !capabilities.libraryBranch || !id || state.branchingLibraryId) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持独立提问。' } };
      }
      state.branchingLibraryId = id;
      emit({ type: 'library-branching' });
      try {
        const res = await bridge.library.branch({ id });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '发起独立提问失败。' };
          setNotice(err.message, 'error');
          return { ok: false, error: err };
        }
        const created = res.value;
        sessionMap.set(created.id, created);
        state.sessions = sortSummaries(sessionMap);
        state.sidebarSection = 'sessions';
        await selectSession(created.id);
        void loadSessions({ append: false, silent: true });
        setNotice('已开启独立提问「' + created.title + '」，不影响员工本人。', 'ok');
        return { ok: true, value: created };
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '发起独立提问时与桌面宿主通信失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.branchingLibraryId = '';
          emit({ type: 'library-branch-settled' });
        }
      }
    }

    // ---- Local Factory Service Status, Safe Restart & Mobile Pair QR ----
    function setServicePanelOpen(open) {
      if (!capabilities.service) return;
      const next = Boolean(open);
      if (state.servicePanelOpen === next) return;
      state.servicePanelOpen = next;
      if (!next) {
        state.servicePairOpen = false;
      }
      emit({ type: 'service-panel' });
      if (next && (!state.serviceStatus || Date.now() - serviceLastFetchedAt > 3000) && !state.serviceLoading) {
        void loadServiceStatus({ silent: Boolean(state.serviceStatus) });
      }
    }

    async function loadServiceStatus({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.service) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持工厂服务管理。' } };
      }
      const ticket = ++serviceStatusTicket;
      if (!silent) state.serviceLoading = true;
      if (!silent) state.serviceError = null;
      emit({ type: 'service-status' });
      try {
        const res = await bridge.service.status();
        if (destroyed || ticket !== serviceStatusTicket) return null;
        if (res && res.ok && res.value) {
          const v = res.value;
          state.serviceStatus = {
            core: typeof v.core === 'string' ? v.core : 'unknown',
            nativeRunning: typeof v.nativeRunning === 'number' && Number.isInteger(v.nativeRunning) && v.nativeRunning >= 0 ? v.nativeRunning : null,
            employeesRunning: typeof v.employeesRunning === 'number' && Number.isInteger(v.employeesRunning) && v.employeesRunning >= 0 ? v.employeesRunning : null,
            employeesQueued: typeof v.employeesQueued === 'number' && Number.isInteger(v.employeesQueued) && v.employeesQueued >= 0 ? v.employeesQueued : null,
            employeeService: typeof v.employeeService === 'string' ? v.employeeService : 'unknown',
            lanOrigin: typeof v.lanOrigin === 'string' && v.lanOrigin.trim() ? v.lanOrigin.trim() : null
          };
          state.serviceError = null;
          serviceLastFetchedAt = Date.now();
          if (state.serviceStatus.core === 'online') {
            ensureToolsLoaded();
          }
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法读取工厂服务状态。' };
        if (!silent || !state.serviceStatus) state.serviceError = err;
        return { ok: false, error: err };
      } catch {
        if (destroyed || ticket !== serviceStatusTicket) return null;
        const err = { code: 'internal', message: '读取工厂服务状态时与桌面宿主通信失败。' };
        if (!silent || !state.serviceStatus) state.serviceError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === serviceStatusTicket) {
          state.serviceLoading = false;
          emit({ type: 'service-status' });
        }
      }
    }

    async function startService() {
      if (!state.bridgeReady || !capabilities.serviceStart) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持启动工厂服务。' } };
      }
      if (state.serviceActionBusy) {
        return { ok: false, error: { code: 'busy', message: '正在执行服务操作，请稍候。' } };
      }
      state.serviceActionBusy = 'start';
      state.serviceError = null;
      emit({ type: 'service-action' });
      try {
        const res = await bridge.service.start();
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '启动工厂服务失败。' };
          state.serviceError = err;
          return { ok: false, error: err };
        }
        await loadServiceStatus({ silent: true });
        ensureToolsLoaded();
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '启动工厂服务时与桌面宿主通信失败。' };
        state.serviceError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.serviceActionBusy = '';
          emit({ type: 'service-action' });
        }
      }
    }

    async function restartService() {
      if (!state.bridgeReady || !capabilities.serviceRestart) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持重启工厂服务。' } };
      }
      if (state.serviceActionBusy) {
        return { ok: false, error: { code: 'busy', message: '正在执行服务操作，请稍候。' } };
      }
      const meta = fmt.serviceStatusMeta(state.serviceStatus);
      if (!meta.canRestart) {
        const err = { code: 'busy', message: meta.restartGuard || '当前状态不允许重启核心服务。' };
        state.serviceError = err;
        emit({ type: 'service-action' });
        return { ok: false, error: err };
      }
      // Shell calls this only after confirmation in the in-app dialog.
      state.serviceActionBusy = 'restart';
      state.serviceError = null;
      emit({ type: 'service-action' });
      try {
        const res = await bridge.service.restart();
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '重启工厂服务失败。' };
          state.serviceError = err;
          return { ok: false, error: err };
        }
        await loadServiceStatus({ silent: true });
        ensureToolsLoaded();
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '重启工厂服务时与桌面宿主通信失败。' };
        state.serviceError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.serviceActionBusy = '';
          emit({ type: 'service-action' });
        }
      }
    }

    async function loadServicePair({ force = false } = {}) {
      if (!state.bridgeReady || !capabilities.servicePair) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持生成手机扫码连接信息。' } };
      }
      if (state.servicePairLoading && !force) return null;
      const ticket = ++servicePairTicket;
      state.servicePairLoading = true;
      state.servicePairError = null;
      emit({ type: 'service-pair' });
      try {
        const res = await bridge.service.pair();
        if (destroyed || ticket !== servicePairTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法获取局域网扫码信息。' };
          state.servicePair = null;
          state.servicePairError = err;
          return { ok: false, error: err };
        }
        const origin = typeof res.value.origin === 'string' ? res.value.origin.trim() : '';
        const check = fmt.validateQrMatrix(res.value.modules);
        if (!origin || !check.ok) {
          const err = { code: 'invalid', message: !origin ? '局域网地址未就绪。' : check.error };
          state.servicePair = null;
          state.servicePairError = err;
          return { ok: false, error: err };
        }
        state.servicePair = { origin, modules: res.value.modules };
        state.servicePairError = null;
        return res;
      } catch {
        if (destroyed || ticket !== servicePairTicket) return null;
        const err = { code: 'internal', message: '获取扫码信息时与桌面宿主通信失败。' };
        state.servicePair = null;
        state.servicePairError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === servicePairTicket) {
          state.servicePairLoading = false;
          emit({ type: 'service-pair' });
        }
      }
    }

    async function toggleServicePair(open) {
      if (!capabilities.servicePair) return;
      const next = open === undefined ? !state.servicePairOpen : Boolean(open);
      state.servicePairOpen = next;
      emit({ type: 'service-pair' });
      if (next) {
        await loadServicePair({ force: false });
      }
    }

    // ---- Isolated Host Browser Tabs ----
    async function openBrowserTab({ id, url } = {}) {
      if (!state.bridgeReady || !capabilities.workspaceBrowser) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主未开放内嵌浏览器。' } };
      }
      lastBrowserOpenSeq++;
      const browserId = fmt.isBrowserTabId(id) ? id : ('browser:' + randomUUID());
      const hasUrl = typeof url === 'string' && url.trim().length > 0;
      const isNewTab = !browserTabsMap.has(browserId) && !state.tabs.some(t => t.id === browserId);

      if (isNewTab && hasUrl) {
        const check = fmt.normalizeBrowserUrl(url);
        if (!check.ok) {
          return { ok: false, error: { code: 'invalid', message: check.error } };
        }
        try {
          const res = await bridge.workspace.browser({ id: browserId, action: 'open', url: check.url });
          if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
          if (!res || !res.ok) {
            browserTabsMap.delete(browserId);
            const err = (res && res.error) || { code: 'internal', message: '打开网页失败。' };
            return { ok: false, error: err };
          }
          const early = browserTabsMap.get(browserId);
          const nextEntry = {
            id: browserId,
            url: (early && early.url) || check.url,
            title: (early && early.title) || '浏览器',
            canBack: Boolean(early && early.canBack),
            canForward: Boolean(early && early.canForward),
            error: (early && early.error) || '',
            opened: true,
            ...(early && early.agentGranted !== undefined ? { agentGranted: early.agentGranted } : {}),
            ...(early && early.agentOrigin !== undefined ? { agentOrigin: early.agentOrigin } : {}),
            ...(early && early.agentHandoffReason !== undefined ? { agentHandoffReason: early.agentHandoffReason } : {}),
            ...(early && early.mirrorActive !== undefined ? { mirrorActive: early.mirrorActive } : {}),
            ...(early && early.mirrorPrincipal !== undefined ? { mirrorPrincipal: early.mirrorPrincipal } : {}),
            ...(early && early.mirrorMode !== undefined ? { mirrorMode: early.mirrorMode } : {}),
            ...(early && early.mirrorEmulated !== undefined ? { mirrorEmulated: early.mirrorEmulated } : {})
          };
          browserTabsMap.set(browserId, nextEntry);
          ensureTab({
            id: browserId,
            kind: 'browser',
            browserId,
            title: nextEntry.title || '浏览器'
          });
          state.activeTabId = browserId;
          emit({ type: 'route' });
          return res;
        } catch {
          if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
          browserTabsMap.delete(browserId);
          return { ok: false, error: { code: 'internal', message: '打开网页时与桌面宿主通信失败。' } };
        }
      }

      if (!browserTabsMap.has(browserId)) {
        browserTabsMap.set(browserId, {
          id: browserId,
          url: '',
          title: '浏览器',
          canBack: false,
          canForward: false,
          error: '',
          opened: false
        });
      }
      ensureTab({
        id: browserId,
        kind: 'browser',
        browserId,
        title: browserTabsMap.get(browserId).title || '浏览器'
      });
      state.activeTabId = browserId;
      emit({ type: 'route' });

      if (hasUrl) {
        return navigateBrowser(browserId, url);
      }
      return { ok: true, value: { id: browserId } };
    }

    async function submitBrowserAddress(browserId, rawInput) {
      if (!state.bridgeReady || !fmt.isBrowserTabId(browserId)) {
        return { ok: false, error: { code: 'unsupported', message: '无法打开该地址。' } };
      }
      const parsed = fmt.classifyBrowserAddressInput(rawInput);
      const entry = browserTabsMap.get(browserId) || {
        id: browserId, url: '', title: '浏览器', canBack: false, canForward: false, error: '', opened: false
      };
      if (!parsed.ok) {
        browserTabsMap.set(browserId, { ...entry, error: parsed.error });
        emit({ type: 'browser-update', browserId });
        return { ok: false, error: { code: 'invalid', message: parsed.error } };
      }
      if (parsed.kind === 'file') {
        browserTabsMap.set(browserId, { ...entry, error: '' });
        emit({ type: 'browser-update', browserId });
        const res = await openLink({ target: parsed.target, kind: 'file', destination: 'tab' });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '无法打开该本地文件。' };
          if (err.code !== 'cancelled') {
            const cur = browserTabsMap.get(browserId) || entry;
            browserTabsMap.set(browserId, { ...cur, error: err.message });
            emit({ type: 'browser-update', browserId });
          }
          return { ok: false, error: err };
        }
        return res;
      }
      return navigateBrowser(browserId, parsed.url);
    }

    async function navigateBrowser(browserId, rawUrl) {
      if (!state.bridgeReady || !capabilities.workspaceBrowser || !fmt.isBrowserTabId(browserId)) {
        return { ok: false, error: { code: 'unsupported', message: '无法导航该浏览器标签。' } };
      }
      const check = fmt.normalizeBrowserUrl(rawUrl);
      const entry = browserTabsMap.get(browserId) || {
        id: browserId, url: '', title: '浏览器', canBack: false, canForward: false, error: '', opened: false
      };
      if (!check.ok) {
        browserTabsMap.set(browserId, { ...entry, error: check.error });
        emit({ type: 'browser-update', browserId });
        return { ok: false, error: { code: 'invalid', message: check.error } };
      }
      const wasOpened = Boolean(entry.opened);
      const action = wasOpened ? 'navigate' : 'open';
      browserTabsMap.set(browserId, { ...entry, url: check.url, error: '', opened: wasOpened });
      emit({ type: 'browser-update', browserId });
      try {
        const res = await bridge.workspace.browser({ id: browserId, action, url: check.url });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '打开网页失败。' };
          const cur = browserTabsMap.get(browserId) || entry;
          browserTabsMap.set(browserId, { ...cur, opened: wasOpened, error: err.message });
          emit({ type: 'browser-update', browserId });
          return { ok: false, error: err };
        }
        const cur = browserTabsMap.get(browserId) || entry;
        browserTabsMap.set(browserId, { ...cur, url: cur.url || check.url, opened: true, error: '' });
        emit({ type: 'browser-update', browserId });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '打开网页时与桌面宿主通信失败。' };
        const cur = browserTabsMap.get(browserId) || entry;
        browserTabsMap.set(browserId, { ...cur, opened: wasOpened, error: err.message });
        emit({ type: 'browser-update', browserId });
        return { ok: false, error: err };
      }
    }

    async function controlBrowser(browserId, action) {
      if (!state.bridgeReady || !capabilities.workspaceBrowser || !fmt.isBrowserTabId(browserId)) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持浏览器控制。' } };
      }
      if (!['back', 'forward', 'reload', 'hide', 'close', 'grant', 'revoke', 'revokeMirror', 'clearNotice', 'loginOptions'].includes(action)) {
        return { ok: false, error: { code: 'invalid', message: '不支持的浏览器操作。' } };
      }
      try {
        const request = { id: browserId, action };
        if (action === 'loginOptions') {
          const entry = browserTabsMap.get(browserId);
          const stale = { ok: false, error: { code: 'loginPageChanged', message: '请先打开要登录的 HTTPS 网页。' } };
          if (!entry?.opened || state.activeTabId !== browserId || !/^https:\/\//i.test(entry.url)) return stale;
          request.expectedOrigin = new URL(entry.url).origin;
          // Availability only, in the trusted shell. No challenge, credential or guest script.
          try {
            const supported = await Promise.race([
              globalThis.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable?.(),
              new Promise(resolve => setTimeout(resolve, 900))
            ]);
            if (typeof supported === 'boolean') request.platformAvailable = supported;
          } catch { /* Some platforms do not expose a capability check. */ }
          if (destroyed || state.activeTabId !== browserId || browserTabsMap.get(browserId)?.url !== entry.url) return stale;
        }
        const res = await bridge.workspace.browser(request);
        if (res && res.ok && (action === 'grant' || action === 'revoke' || action === 'revokeMirror' || action === 'clearNotice')) {
          const prev = browserTabsMap.get(browserId);
          if (prev) {
            browserTabsMap.set(browserId, {
              ...prev,
              agentGranted: action === 'grant' ? true : action === 'revoke' ? false : Boolean(prev.agentGranted),
              agentOrigin: action === 'grant' ? (res.value && res.value.origin) || prev.agentOrigin || null : action === 'revoke' ? null : (prev.agentOrigin || null),
              agentHandoffReason: action === 'clearNotice' || action === 'grant' ? '' : (prev.agentHandoffReason || ''),
              ...(action === 'revokeMirror' ? { mirrorActive: false, mirrorPrincipal: null, mirrorMode: null, mirrorEmulated: false } : {})
            });
            emit({ type: 'browser-update', browserId });
          }
        }
        return res;
      } catch {
        return { ok: false, error: { code: 'internal', message: '浏览器控制请求失败。' } };
      }
    }

    async function toggleBrowserAgent(browserId) {
      const cur = browserTabsMap.get(browserId);
      if (!cur || !cur.opened || !cur.url) {
        return { ok: false, error: { code: 'invalid', message: '请先打开一个网页再交给员工。' } };
      }
      return controlBrowser(browserId, cur.agentGranted ? 'revoke' : 'grant');
    }

    async function clearBrowserAgentNotice(browserId) {
      return controlBrowser(browserId, 'clearNotice');
    }

    async function syncBrowserBounds(browserId, bounds) {
      if (!state.bridgeReady || !capabilities.workspaceBrowser || !fmt.isBrowserTabId(browserId)) return null;
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
      const entry = browserTabsMap.get(browserId);
      if (!entry || !entry.opened) return null;
      try {
        return await bridge.workspace.browser({
          id: browserId,
          action: 'show',
          bounds: {
            x: Math.round(bounds.x),
            y: Math.round(bounds.y),
            width: Math.round(bounds.width),
            height: Math.round(bounds.height)
          }
        });
      } catch {
        return null;
      }
    }

    async function controlPdf(pdfId, action) {
      if (!state.bridgeReady || !capabilities.workspacePdf || !fmt.isStandardUuid(pdfId)) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持 PDF 阅读区控制。' } };
      }
      if (action !== 'hide' && action !== 'close') {
        return { ok: false, error: { code: 'invalid', message: '不支持的 PDF 操作。' } };
      }
      try {
        return await bridge.workspace.pdf({ action, id: pdfId });
      } catch {
        return { ok: false, error: { code: 'internal', message: 'PDF 阅读区控制失败。' } };
      }
    }

    async function syncPdfBounds(pdfId, bounds) {
      if (!state.bridgeReady || !capabilities.workspacePdf || !fmt.isStandardUuid(pdfId)) return null;
      if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
      if (state.filesPreviewKind !== 'pdf' || state.filesPreviewPdfId !== pdfId) return null;
      try {
        const res = await bridge.workspace.pdf({
          action: 'show',
          id: pdfId,
          bounds: {
            x: Math.max(0, Math.round(bounds.x)),
            y: Math.max(0, Math.round(bounds.y)),
            width: Math.max(1, Math.round(bounds.width)),
            height: Math.max(1, Math.round(bounds.height))
          }
        });
        if (!destroyed && res && !res.ok && state.filesPreviewKind === 'pdf' && state.filesPreviewPdfId === pdfId) {
          state.filesPreviewError = res.error || { code: 'internal', message: '无法加载 PDF 预览。' };
          emit({ type: 'files-preview' });
        }
        return res;
      } catch {
        return null;
      }
    }

    function closeActivePdfPreview() {
      const prevId = state.filesPreviewPdfId;
      if (!prevId) return;
      state.filesPreviewPdfId = '';
      if (capabilities.workspacePdf && fmt.isStandardUuid(prevId)) {
        try {
          void Promise.resolve(bridge.workspace.pdf({ action: 'close', id: prevId })).catch(() => {});
        } catch { /* ignore */ }
      }
    }

    // ---- Read-Only Local Files Explorer (pickFolder + tools files.list / files.preview / files.read / files.openLocation) ----
    function resetFileActionState({ closePanel = true } = {}) {
      fileActionTicket++;
      state.fileActionRun = null;
      if (closePanel) state.fileActionPanelOpen = false;
    }

    function clearFilesTextPageState() {
      state.filesTextPageOffset = 0;
      state.filesTextPageNextOffset = null;
      state.filesTextPageSize = null;
      state.filesTextPageVersion = '';
      state.filesTextPageHistory = [];
      state.filesTextPageIndex = 0;
      state.filesTextPageLoading = '';
      state.filesTextPageError = null;
      state.filesTextPageAllLoaded = false;
      state.filesTextPageLoadedBytes = 0;
    }

    function clearFilesPreviewState() {
      closeActivePdfPreview();
      resetFileActionState({ closePanel: true });
      state.filesSelectedPath = '';
      state.filesPreviewKind = '';
      state.filesPreviewPdfId = '';
      state.filesPreviewName = '';
      state.filesPreviewSize = null;
      state.filesPreviewText = '';
      state.filesPreviewUrl = '';
      state.filesPreviewImageMode = '';
      state.filesPreviewImageWidth = null;
      state.filesPreviewImageHeight = null;
      state.filesPreviewTileSize = null;
      state.filesPreviewTileBase = '';
      state.filesPreviewContextId = '';
      state.filesPreviewTruncated = false;
      state.filesPreviewCanOpenSystem = false;
      state.filesPreviewLoading = false;
      state.filesPreviewError = null;
      state.filesPreviewImgError = false;
      state.filesPreviewImgZoom = 'fit';
      clearFilesTextPageState();
      state.filesRevealLine = null;
    }

    function openFilesTab() {
      ensureTab({ id: 'files', kind: 'files', title: '文件' });
      state.activeTabId = 'files';
      emit({ type: 'route' });
    }

    function invalidateFilesRoot() {
      state.filesRoot = null;
      state.filesSingleFile = false;
      state.filesPath = '';
      state.filesFilter = '';
      state.filesEntries = [];
      state.filesTruncated = false;
      state.filesError = null;
      clearFilesPreviewState();
      emit({ type: 'files' });
    }

    // Called ONLY on explicit user action (+ Local Files) or ui.tab.open{kind:'files'}; never during render.
    async function verifyFilesRootScope(rootId) {
      if (!state.bridgeReady || !capabilities.tools || !rootId) {
        return { valid: false, checked: false };
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      const canCallScope = toolNames.size === 0 || toolNames.has('files.scope');
      if (!canCallScope) {
        return { valid: true, checked: false };
      }
      try {
        const res = await bridge.tools.call({
          name: 'files.scope',
          input: { rootId }
        });
        if (destroyed) return { valid: false, checked: true };
        if (res && res.ok && res.value) {
          return { valid: Boolean(res.value.valid), checked: true };
        }
        if (res && res.error && (res.error.code === 'unsupported' || res.error.code === 'not_found')) {
          return { valid: true, checked: false };
        }
        return { valid: false, checked: true };
      } catch {
        return { valid: false, checked: true };
      }
    }

    function hasFilesComputerTool() {
      if (!capabilities.tools) return false;
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      return toolNames.has('files.computer') && toolNames.has('files.openDrive');
    }

    let filesComputerTicket = 0;

    async function loadFilesComputer({ silent = false } = {}) {
      if (!state.bridgeReady || !hasFilesComputerTool()) return null;
      const ticket = ++filesComputerTicket;
      if (!silent) state.filesComputerLoading = true;
      if (!silent) state.filesComputerError = null;
      emit({ type: 'files-computer' });
      try {
        const res = await bridge.tools.call({
          name: 'files.computer',
          input: {}
        });
        if (destroyed || ticket !== filesComputerTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取「此电脑」磁盘列表。' };
          if (!silent) state.filesComputerError = err;
          return { ok: false, error: err };
        }
        const mode = fmt.normalizeFileAccessMode(res.value.mode);
        const rawDrives = Array.isArray(res.value.drives) ? res.value.drives : [];
        const drives = [];
        for (const d of rawDrives) {
          if (!d || typeof d !== 'object') continue;
          const id = typeof d.id === 'string' ? d.id.trim() : '';
          if (!id) continue;
          const label = typeof d.label === 'string' && d.label.trim() ? d.label.trim() : id;
          drives.push({ id, label });
        }
        state.filesComputerMode = mode;
        state.fileAccessMode = mode;
        state.fileAccessLoaded = true;
        state.filesComputerDrives = drives;
        state.filesComputerLoaded = true;
        state.filesComputerError = null;
        return res;
      } catch {
        if (destroyed || ticket !== filesComputerTicket) return null;
        const err = { code: 'internal', message: '读取「此电脑」磁盘列表时与桌面宿主通信失败。' };
        if (!silent) state.filesComputerError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === filesComputerTicket) {
          state.filesComputerLoading = false;
          emit({ type: 'files-computer' });
        }
      }
    }

    async function openFilesComputer() {
      if (!state.bridgeReady || !hasFilesComputerTool()) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持「此电脑」默认视图。' } };
      }
      ensureTab({ id: 'files', kind: 'files', title: '文件' });
      state.activeTabId = 'files';
      state.filesRoot = null;
      state.filesSingleFile = false;
      state.filesPath = '';
      state.filesFilter = '';
      state.filesEntries = [];
      state.filesTruncated = false;
      state.filesError = null;
      clearFilesPreviewState();
      emit({ type: 'route' });
      const res = await loadFilesComputer({ silent: false });
      return res || { ok: true, value: { mode: state.filesComputerMode, drives: state.filesComputerDrives } };
    }

    async function openFilesDrive(driveId) {
      if (!state.bridgeReady || !hasFilesComputerTool()) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持打开本机磁盘。' } };
      }
      const cleanId = typeof driveId === 'string' ? driveId.trim() : '';
      if (!cleanId) {
        return { ok: false, error: { code: 'invalid', message: '请选择有效的磁盘。' } };
      }
      if (state.filesOpeningDriveId) {
        return { ok: false, error: { code: 'busy', message: '正在打开磁盘，请稍候。' } };
      }
      state.filesOpeningDriveId = cleanId;
      state.filesComputerError = null;
      emit({ type: 'files-computer' });
      try {
        const res = await bridge.tools.call({
          name: 'files.openDrive',
          input: { id: cleanId }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value || typeof res.value.rootId !== 'string' || !res.value.rootId) {
          const err = (res && res.error) || { code: 'internal', message: '无法打开磁盘 ' + cleanId + '。' };
          state.filesComputerError = err;
          if (err.code === 'denied') {
            void loadFilesComputer({ silent: true });
          }
          emit({ type: 'files-computer' });
          return { ok: false, error: err };
        }
        state.filesRoot = {
          rootId: res.value.rootId,
          label: (typeof res.value.label === 'string' && res.value.label.trim()) ? res.value.label.trim() : cleanId
        };
        state.filesSingleFile = false;
        state.filesPath = '';
        state.filesFilter = '';
        state.filesError = null;
        clearFilesPreviewState();
        ensureTab({ id: 'files', kind: 'files', title: '文件' });
        state.activeTabId = 'files';
        emit({ type: 'route' });
        await loadFilesList('');
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '打开磁盘时与桌面宿主通信失败。' };
        state.filesComputerError = err;
        emit({ type: 'files-computer' });
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.filesOpeningDriveId = '';
          emit({ type: 'files-computer' });
        }
      }
    }

    async function authorizeFilesComputer() {
      const res = await configureFileAccess('request');
      if (destroyed) return res;
      if (hasFilesComputerTool()) {
        await loadFilesComputer({ silent: false });
      }
      return res;
    }

    async function openFilesFromLauncher() {
      if (!state.bridgeReady || !capabilities.tools) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持本地文件浏览。' } };
      }
      const useComputer = hasFilesComputerTool();
      if (!useComputer && !capabilities.workspacePickFolder) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持本地文件浏览。' } };
      }
      if (state.filesRoot && !state.filesSingleFile) {
        const scope = await verifyFilesRootScope(state.filesRoot.rootId);
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (scope.valid) {
          openFilesTab();
          if (state.filesEntries.length === 0 && !state.filesLoading) {
            await loadFilesList(state.filesPath);
          }
          return { ok: true, value: state.filesRoot };
        }
        // Existing root expired or directory moved/removed -> clear stale root
        invalidateFilesRoot();
        if (useComputer) {
          await openFilesComputer();
          return { ok: true, value: { computer: true } };
        }
      }
      if (useComputer) {
        await openFilesComputer();
        return { ok: true, value: { computer: true } };
      }
      const pickRes = await pickFilesFolder({ openTabOnSuccess: true });
      if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
      if (!pickRes || !pickRes.ok || !pickRes.value) {
        return {
          ok: false,
          cancelled: Boolean(pickRes && pickRes.ok && !pickRes.value),
          error: (pickRes && pickRes.error) || { code: 'cancelled', message: '未选择本地目录。' }
        };
      }
      return pickRes;
    }

    async function pickFilesFolder({ openTabOnSuccess = false } = {}) {
      if (!state.bridgeReady || !capabilities.workspacePickFolder) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持选择本地文件夹。' } };
      }
      state.filesError = null;
      try {
        const res = await bridge.workspace.pickFolder();
        if (destroyed) return null;
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '选择文件夹失败。' };
          if (openTabOnSuccess) {
            setNotice(err.message, 'error');
          } else {
            state.filesError = err;
            emit({ type: 'files' });
          }
          return { ok: false, error: err };
        }
        // User cancelled: stay on the current tab and never create an empty shell Files tab.
        if (!res.value) return res;
        state.filesRoot = { rootId: res.value.rootId, label: res.value.label || '已选目录' };
        state.filesSingleFile = false;
        state.filesPath = '';
        state.filesFilter = '';
        clearFilesPreviewState();
        if (openTabOnSuccess) {
          ensureTab({ id: 'files', kind: 'files', title: '文件' });
          state.activeTabId = 'files';
          emit({ type: 'route' });
        } else {
          emit({ type: 'files' });
        }
        await loadFilesList('');
        return res;
      } catch {
        if (destroyed) return null;
        const err = { code: 'internal', message: '选择文件夹时与桌面宿主通信失败。' };
        if (openTabOnSuccess) {
          setNotice(err.message, 'error');
        } else {
          state.filesError = err;
          emit({ type: 'files' });
        }
        return { ok: false, error: err };
      }
    }

    function setFilesFilter(query) {
      const next = typeof query === 'string' ? query : '';
      if (state.filesFilter === next) return;
      state.filesFilter = next;
      emit({ type: 'files-filter' });
    }

    async function loadFilesList(relPath = state.filesPath) {
      if (!state.bridgeReady || !capabilities.tools || !state.filesRoot) return null;
      const ticket = ++filesListTicket;
      const nextPath = typeof relPath === 'string' ? relPath : '';
      state.filesPath = nextPath;
      state.filesLoading = true;
      state.filesError = null;
      emit({ type: 'files' });
      try {
        const res = await bridge.tools.call({
          name: 'files.list',
          input: { rootId: state.filesRoot.rootId, path: nextPath }
        });
        if (destroyed || ticket !== filesListTicket) return null;
        if (!res || !res.ok || !res.value) {
          state.filesError = (res && res.error) || { code: 'internal', message: '无法读取目录列表。' };
          state.filesEntries = [];
          state.filesTruncated = false;
          return { ok: false, error: state.filesError };
        }
        const entries = Array.isArray(res.value.entries) ? res.value.entries : [];
        state.filesEntries = entries.slice().sort((a, b) => {
          if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
          return String(a.name || '').localeCompare(String(b.name || ''));
        });
        state.filesTruncated = Boolean(res.value.truncated);
        return res;
      } catch {
        if (destroyed || ticket !== filesListTicket) return null;
        state.filesError = { code: 'internal', message: '读取目录列表时通信失败。' };
        return { ok: false, error: state.filesError };
      } finally {
        if (!destroyed && ticket === filesListTicket) {
          state.filesLoading = false;
          emit({ type: 'files' });
        }
      }
    }

    async function navigateFilesUp() {
      if (!state.filesRoot || state.filesSingleFile) return;
      state.filesFilter = '';
      if (!state.filesPath) {
        if (hasFilesComputerTool()) {
          await openFilesComputer();
        }
        return;
      }
      await loadFilesList(fmt.parentRelPath(state.filesPath));
    }

    async function readFilePreview(relPath, { line = null } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !state.filesRoot || !relPath) return null;
      const ticket = ++filesReadTicket;
      const rootId = state.filesRoot.rootId;
      closeActivePdfPreview();
      resetFileActionState({ closePanel: true });
      state.filesSelectedPath = relPath;
      state.filesRevealLine = (typeof line === 'number' && Number.isInteger(line) && line > 0) ? line : null;
      state.filesPreviewContextId = '';
      state.filesPreviewPdfId = '';
      state.filesPreviewImageMode = '';
      state.filesPreviewImageWidth = null;
      state.filesPreviewImageHeight = null;
      state.filesPreviewTileSize = null;
      state.filesPreviewTileBase = '';
      state.filesPreviewImgError = false;
      state.filesPreviewImgZoom = 'fit';
      clearFilesTextPageState();
      state.filesPreviewLoading = true;
      state.filesPreviewError = null;
      emit({ type: 'files-preview' });
      try {
        const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
        const tryPreview = toolNames.size === 0 || toolNames.has('files.preview');
        let res = null;
        let usedPreview = false;

        if (tryPreview) {
          res = await bridge.tools.call({
            name: 'files.preview',
            input: { rootId, path: relPath }
          });
          if (destroyed || ticket !== filesReadTicket) {
            if (res && res.ok && res.value && res.value.kind === 'pdf' && fmt.isStandardUuid(res.value.pdfId) && capabilities.workspacePdf) {
              try {
                void Promise.resolve(bridge.workspace.pdf({ action: 'close', id: res.value.pdfId })).catch(() => {});
              } catch { /* ignore */ }
            }
            return null;
          }
          if (res && res.ok && res.value) {
            usedPreview = true;
          } else if (res && res.error && (res.error.code === 'unsupported' || res.error.code === 'not_found')) {
            res = null; // transparently fall back to legacy files.read
          }
        }

        if (!usedPreview && !res) {
          res = await bridge.tools.call({
            name: 'files.read',
            input: { rootId, path: relPath }
          });
          if (destroyed || ticket !== filesReadTicket) return null;
        }

        if (!res || !res.ok || !res.value) {
          state.filesPreviewError = (res && res.error) || { code: 'internal', message: '无法读取文件内容。' };
          state.filesPreviewKind = '';
          state.filesPreviewName = relPath.split('/').pop() || relPath;
          state.filesPreviewSize = null;
          state.filesPreviewText = '';
          state.filesPreviewUrl = '';
          state.filesPreviewImageMode = '';
          state.filesPreviewImageWidth = null;
          state.filesPreviewImageHeight = null;
          state.filesPreviewTileSize = null;
          state.filesPreviewTileBase = '';
          state.filesPreviewContextId = '';
          state.filesPreviewTruncated = false;
          state.filesPreviewCanOpenSystem = false;
          clearFilesTextPageState();
          return { ok: false, error: state.filesPreviewError };
        }

        const v = res.value;
        const applyTextPageMeta = pageObj => {
          if (pageObj && typeof pageObj === 'object') {
            const off = Number.isSafeInteger(pageObj.offset) && pageObj.offset >= 0 ? pageObj.offset : 0;
            const nextOff = (typeof pageObj.nextOffset === 'number' && Number.isSafeInteger(pageObj.nextOffset) && pageObj.nextOffset > off)
              ? pageObj.nextOffset
              : null;
            const totalSize = (typeof pageObj.size === 'number' && Number.isFinite(pageObj.size) && pageObj.size >= 0)
              ? pageObj.size
              : state.filesPreviewSize;
            const ver = typeof pageObj.version === 'string' ? pageObj.version : '';
            state.filesTextPageOffset = off;
            state.filesTextPageNextOffset = nextOff;
            state.filesTextPageSize = totalSize;
            state.filesTextPageVersion = ver;
            state.filesTextPageHistory = [off];
            state.filesTextPageIndex = 0;
            state.filesTextPageAllLoaded = false;
            state.filesTextPageLoadedBytes = nextOff !== null ? nextOff : (totalSize || 0);
            state.filesTextPageError = null;
            if (nextOff !== null) state.filesPreviewTruncated = true;
          } else {
            clearFilesTextPageState();
          }
        };

        if (usedPreview) {
          const validPdf = (
            v.kind === 'pdf' &&
            capabilities.workspacePdf &&
            typeof v.pdfId === 'string' &&
            fmt.isStandardUuid(v.pdfId)
          );
          const k = v.kind === 'pdf'
            ? (validPdf ? 'pdf' : 'unsupported')
            : (['text', 'markdown', 'image', 'unsupported'].includes(v.kind) ? v.kind : 'text');
          state.filesPreviewKind = k;
          state.filesPreviewPdfId = validPdf ? v.pdfId : '';
          state.filesPreviewName = typeof v.name === 'string' && v.name ? v.name : (relPath.split('/').pop() || relPath);
          state.filesPreviewSize = typeof v.size === 'number' && Number.isFinite(v.size) ? v.size : null;
          state.filesPreviewText = typeof v.text === 'string' ? v.text : '';
          state.filesPreviewUrl = typeof v.url === 'string' ? v.url : '';
          if (k === 'image') {
            const isTiled = (
              v.imageMode === 'tiled' &&
              Number.isSafeInteger(v.imageWidth) && v.imageWidth > 0 &&
              Number.isSafeInteger(v.imageHeight) && v.imageHeight > 0 &&
              Number.isSafeInteger(v.tileSize) && v.tileSize > 0 &&
              typeof v.tileBase === 'string' && v.tileBase.length > 0
            );
            state.filesPreviewImageMode = isTiled ? 'tiled' : 'single';
            state.filesPreviewImageWidth = isTiled ? v.imageWidth : null;
            state.filesPreviewImageHeight = isTiled ? v.imageHeight : null;
            state.filesPreviewTileSize = isTiled ? v.tileSize : null;
            state.filesPreviewTileBase = isTiled ? v.tileBase : '';
          }
          state.filesPreviewContextId = (
            (k === 'text' || k === 'markdown') &&
            typeof v.contextId === 'string' &&
            v.contextId.trim()
          ) ? v.contextId.trim() : '';
          state.filesPreviewTruncated = Boolean(v.truncated);
          state.filesPreviewCanOpenSystem = k === 'pdf' ? false : Boolean(v.canOpenSystem);
          if (k === 'text' || k === 'markdown') applyTextPageMeta(v.page);
        } else {
          state.filesPreviewKind = 'text';
          state.filesPreviewPdfId = '';
          state.filesPreviewName = relPath.split('/').pop() || relPath;
          state.filesPreviewSize = null;
          state.filesPreviewText = typeof v.text === 'string' ? v.text : '';
          state.filesPreviewUrl = '';
          state.filesPreviewContextId = '';
          state.filesPreviewTruncated = Boolean(v.truncated);
          state.filesPreviewCanOpenSystem = false;
          applyTextPageMeta(v.page);
        }
        return res;
      } catch {
        if (destroyed || ticket !== filesReadTicket) return null;
        state.filesPreviewError = { code: 'internal', message: '读取文件内容时通信失败。' };
        return { ok: false, error: state.filesPreviewError };
      } finally {
        if (!destroyed && ticket === filesReadTicket) {
          state.filesPreviewLoading = false;
          emit({ type: 'files-preview' });
        }
      }
    }

    async function loadFileTextPage(direction = 'next') {
      if (!state.bridgeReady || !capabilities.tools || !state.filesRoot || !state.filesSelectedPath) {
        return { ok: false, error: { code: 'unsupported', message: '当前没有正在预览的文本文件。' } };
      }
      if (state.filesPreviewKind !== 'text' && state.filesPreviewKind !== 'markdown') {
        return { ok: false, error: { code: 'unsupported', message: '当前预览不是文本文件。' } };
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (toolNames.size > 0 && !toolNames.has('files.textPage')) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持分页读取文本。' } };
      }
      if (state.filesTextPageLoading) {
        return { ok: false, error: { code: 'busy', message: '正在读取分页，请稍候。' } };
      }

      let targetOffset = 0;
      let targetIndex = 0;
      if (direction === 'next') {
        if (state.filesTextPageNextOffset === null) {
          return { ok: false, error: { code: 'invalid', message: '已经是最后一页。' } };
        }
        targetOffset = state.filesTextPageNextOffset;
        targetIndex = state.filesTextPageIndex + 1;
      } else if (direction === 'prev') {
        if (state.filesTextPageIndex <= 0 || state.filesTextPageHistory.length === 0) {
          return { ok: false, error: { code: 'invalid', message: '已经是第一页。' } };
        }
        targetIndex = state.filesTextPageIndex - 1;
        targetOffset = state.filesTextPageHistory[targetIndex] || 0;
      } else if (direction === 'first') {
        targetOffset = 0;
        targetIndex = 0;
      } else {
        return { ok: false, error: { code: 'invalid', message: '不支持的翻页方向。' } };
      }

      const ticket = filesReadTicket;
      const rootId = state.filesRoot.rootId;
      const relPath = state.filesSelectedPath;
      const version = state.filesTextPageVersion || '';

      state.filesTextPageLoading = direction;
      state.filesTextPageError = null;
      emit({ type: 'files-text-page' });

      try {
        const input = { rootId, path: relPath, offset: targetOffset };
        if (version) input.version = version;
        const res = await bridge.tools.call({ name: 'files.textPage', input });
        if (destroyed || ticket !== filesReadTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '分页读取失败。' };
          state.filesTextPageError = err;
          return { ok: false, error: err };
        }
        const v = res.value;
        const off = Number.isSafeInteger(v.offset) && v.offset >= 0 ? v.offset : targetOffset;
        const nextOff = (typeof v.nextOffset === 'number' && Number.isSafeInteger(v.nextOffset) && v.nextOffset > off)
          ? v.nextOffset
          : null;
        const totalSize = (typeof v.size === 'number' && Number.isFinite(v.size) && v.size >= 0)
          ? v.size
          : state.filesTextPageSize;

        state.filesPreviewText = typeof v.text === 'string' ? v.text : '';
        state.filesTextPageOffset = off;
        state.filesTextPageNextOffset = nextOff;
        state.filesTextPageSize = totalSize;
        if (typeof v.version === 'string' && v.version) state.filesTextPageVersion = v.version;
        state.filesTextPageAllLoaded = false;
        state.filesTextPageLoadedBytes = nextOff !== null ? nextOff : (totalSize || off);
        state.filesPreviewTruncated = nextOff !== null;

        if (direction === 'first') {
          state.filesTextPageHistory = [off];
          state.filesTextPageIndex = 0;
        } else if (direction === 'next') {
          const hist = state.filesTextPageHistory.slice(0, state.filesTextPageIndex + 1);
          hist.push(off);
          state.filesTextPageHistory = hist;
          state.filesTextPageIndex = hist.length - 1;
        } else {
          state.filesTextPageIndex = targetIndex;
        }
        state.filesTextPageError = null;
        return res;
      } catch {
        if (destroyed || ticket !== filesReadTicket) return null;
        const err = { code: 'internal', message: '分页读取时与桌面宿主通信失败。' };
        state.filesTextPageError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === filesReadTicket) {
          state.filesTextPageLoading = '';
          emit({ type: 'files-text-page' });
        }
      }
    }

    async function readAllFileTextPages({ maxBytes = 16 * 1024 * 1024 } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !state.filesRoot || !state.filesSelectedPath) {
        return { ok: false, error: { code: 'unsupported', message: '当前没有正在预览的文本文件。' } };
      }
      if (state.filesPreviewKind !== 'text' && state.filesPreviewKind !== 'markdown') {
        return { ok: false, error: { code: 'unsupported', message: '当前预览不是文本文件。' } };
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (toolNames.size > 0 && !toolNames.has('files.textPage')) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持分页读取文本。' } };
      }
      if (state.filesTextPageLoading) {
        return { ok: false, error: { code: 'busy', message: '正在读取分页，请稍候。' } };
      }
      if (state.filesTextPageAllLoaded) {
        return { ok: true, value: { complete: true } };
      }

      const ticket = filesReadTicket;
      const rootId = state.filesRoot.rootId;
      const relPath = state.filesSelectedPath;

      state.filesTextPageLoading = 'all';
      state.filesTextPageError = null;
      emit({ type: 'files-text-page' });

      try {
        const chunks = [];
        let version = state.filesTextPageVersion || '';
        let cursor = 0;
        let totalSize = state.filesTextPageSize;

        // If already on page 1 (offset 0), keep page 1 chunk and resume from nextOffset
        if (state.filesTextPageOffset === 0 && state.filesTextPageIndex === 0) {
          chunks.push(state.filesPreviewText || '');
          cursor = state.filesTextPageNextOffset;
        } else {
          cursor = 0;
        }

        let guard = 0;
        while (cursor !== null && guard < 512) {
          guard++;
          if (cursor >= maxBytes) {
            state.filesPreviewText = chunks.join('');
            state.filesTextPageOffset = 0;
            state.filesTextPageNextOffset = cursor;
            state.filesTextPageLoadedBytes = cursor;
            state.filesTextPageAllLoaded = false;
            state.filesPreviewTruncated = true;
            const err = { code: 'limit', message: '全文超过 ' + fmt.formatFileSize(maxBytes) + ' 预览上限，已停止加载；请使用分页或系统打开。' };
            state.filesTextPageError = err;
            return { ok: false, error: err };
          }
          const input = { rootId, path: relPath, offset: cursor };
          if (version) input.version = version;
          const res = await bridge.tools.call({ name: 'files.textPage', input });
          if (destroyed || ticket !== filesReadTicket) return null;
          if (!res || !res.ok || !res.value) {
            const err = (res && res.error) || { code: 'internal', message: '读取全文失败。' };
            state.filesTextPageError = err;
            return { ok: false, error: err };
          }
          const v = res.value;
          chunks.push(typeof v.text === 'string' ? v.text : '');
          if (typeof v.version === 'string' && v.version) version = v.version;
          if (typeof v.size === 'number' && Number.isFinite(v.size)) totalSize = v.size;
          const nextOff = (typeof v.nextOffset === 'number' && Number.isSafeInteger(v.nextOffset) && v.nextOffset > cursor)
            ? v.nextOffset
            : null;
          cursor = nextOff;
          state.filesTextPageLoadedBytes = nextOff !== null ? nextOff : (totalSize || 0);
        }

        state.filesPreviewText = chunks.join('');
        state.filesTextPageOffset = 0;
        state.filesTextPageNextOffset = null;
        state.filesTextPageSize = totalSize;
        state.filesTextPageVersion = version;
        state.filesTextPageHistory = [0];
        state.filesTextPageIndex = 0;
        state.filesTextPageAllLoaded = true;
        state.filesTextPageLoadedBytes = totalSize || state.filesPreviewText.length;
        state.filesPreviewTruncated = false;
        state.filesTextPageError = null;
        return { ok: true, value: { complete: true, size: state.filesTextPageSize } };
      } catch {
        if (destroyed || ticket !== filesReadTicket) return null;
        const err = { code: 'internal', message: '读取全文时与桌面宿主通信失败。' };
        state.filesTextPageError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === filesReadTicket) {
          state.filesTextPageLoading = '';
          emit({ type: 'files-text-page' });
        }
      }
    }

    function setFilesPreviewImgZoom(mode) {
      const next = mode === 'actual' ? 'actual' : 'fit';
      if (state.filesPreviewImgZoom === next) return;
      state.filesPreviewImgZoom = next;
      emit({ type: 'files-preview-zoom' });
    }

    function setFilesPreviewImgError(isErr) {
      const next = Boolean(isErr);
      if (state.filesPreviewImgError === next) return;
      state.filesPreviewImgError = next;
      emit({ type: 'files-preview-img-error' });
    }

    async function openFilesLocation(where, explicitPath) {
      if (!state.bridgeReady || !capabilities.tools || !state.filesRoot) {
        return { ok: false, error: { code: 'unsupported', message: '请先选择本地目录。' } };
      }
      if (where !== 'folder' && where !== 'terminal') {
        return { ok: false, error: { code: 'invalid', message: '不支持的打开位置。' } };
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (!toolNames.has('files.openLocation')) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持打开所在位置。' } };
      }
      if (state.filesOpenLocationBusy) {
        return { ok: false, error: { code: 'busy', message: '正在打开目标位置，请稍候。' } };
      }
      // Pass the actual selected file path so the host can highlight it in Explorer
      // and take dirname for terminal; fall back to current directory when no file is selected.
      const targetPath = typeof explicitPath === 'string'
        ? explicitPath
        : (state.filesSelectedPath || state.filesPath || '');

      state.filesOpenLocationBusy = where;
      emit({ type: 'files-location' });
      try {
        const res = await bridge.tools.call({
          name: 'files.openLocation',
          input: { rootId: state.filesRoot.rootId, path: targetPath, where }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: where === 'terminal' ? '无法在终端打开该目录。' : '无法在文件夹打开该目录。' };
          if (err.code !== 'cancelled') setNotice(err.message, 'warn');
          return { ok: false, error: err };
        }
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '打开目录位置时与桌面宿主通信失败。' };
        setNotice(err.message, 'warn');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.filesOpenLocationBusy = '';
          emit({ type: 'files-location' });
        }
      }
    }

    async function openFilesEntry(entry) {
      if (!entry || !state.filesRoot) return null;
      const fullRel = fmt.joinRelPath(state.filesPath, entry.name);
      if (entry.type === 'folder') {
        state.filesFilter = '';
        return loadFilesList(fullRel);
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      const canUseLinksOpen = Boolean(capabilities.tools && (toolNames.size === 0 || toolNames.has('links.open')));
      if (canUseLinksOpen) {
        return openLink({
          target: entry.name,
          kind: 'file',
          rootId: state.filesRoot.rootId,
          basePath: state.filesPath,
          destination: state.openingPrefs.files
        });
      }
      return readFilePreview(fullRel);
    }

    async function openSelectedFileInSystem() {
      if (!state.filesRoot || !state.filesSelectedPath) return null;
      const basePath = fmt.parentRelPath(state.filesSelectedPath);
      const name = state.filesSelectedPath.split('/').filter(Boolean).pop() || state.filesSelectedPath;
      return openLink({
        target: name,
        kind: 'file',
        rootId: state.filesRoot.rootId,
        basePath,
        destination: 'system'
      });
    }

    // ---- Unified Link Opening (links.open) & Opening Preferences (settings.opening.*) ----
    async function loadOpeningPrefs({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const ticket = ++openingPrefsTicket;
      if (!silent) state.openingPrefsLoading = true;
      if (!silent) state.openingPrefsError = null;
      emit({ type: 'opening-prefs' });
      try {
        const res = await bridge.tools.call({ name: 'settings.opening.get', input: {} });
        if (destroyed || ticket !== openingPrefsTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取链接打开方式设置。' };
          if (!silent && err.code !== 'unsupported' && err.code !== 'not_found') {
            state.openingPrefsError = err;
          }
          return { ok: false, error: err };
        }
        state.openingPrefs = fmt.normalizeOpeningPrefs(res.value);
        state.openingPrefsLoaded = true;
        state.openingPrefsError = null;
        return res;
      } catch {
        if (destroyed || ticket !== openingPrefsTicket) return null;
        const err = { code: 'internal', message: '读取链接打开方式设置时通信失败。' };
        if (!silent) state.openingPrefsError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === openingPrefsTicket) {
          state.openingPrefsLoading = false;
          emit({ type: 'opening-prefs' });
        }
      }
    }

    async function setOpeningPref({ web, files } = {}) {
      if (!state.bridgeReady || !capabilities.tools) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持修改链接打开方式。' } };
      }
      const input = {};
      if (web === 'tab' || web === 'system') input.web = web;
      if (files === 'tab' || files === 'system') input.files = files;
      if (!input.web && !input.files) {
        return { ok: false, error: { code: 'invalid', message: '无效的打开方式选项。' } };
      }
      if (state.openingPrefsSaving) {
        return { ok: false, error: { code: 'busy', message: '正在保存打开方式设置，请稍候。' } };
      }
      state.openingPrefsSaving = input.web ? 'web' : 'files';
      state.openingPrefsError = null;
      emit({ type: 'opening-prefs' });
      try {
        const res = await bridge.tools.call({ name: 'settings.opening.set', input });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '保存链接打开方式失败。' };
          state.openingPrefsError = err;
          return { ok: false, error: err };
        }
        state.openingPrefs = fmt.normalizeOpeningPrefs(res.value);
        state.openingPrefsLoaded = true;
        state.openingPrefsError = null;
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '保存链接打开方式时与桌面宿主通信失败。' };
        state.openingPrefsError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.openingPrefsSaving = '';
          emit({ type: 'opening-prefs' });
        }
      }
    }

    async function openLink({ target, kind = 'web', rootId, basePath, destination } = {}) {
      if (!state.bridgeReady || typeof target !== 'string' || !target.trim()) {
        return { ok: false, error: { code: 'invalid', message: '无效的链接目标。' } };
      }
      const cleanTarget = target.trim();
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      const canUseLinksOpen = Boolean(capabilities.tools && (toolNames.size === 0 || toolNames.has('links.open')));

      // Legacy host fallback without links.open: route public HTTPS to built-in browser tab
      if (!canUseLinksOpen) {
        if (kind === 'web') {
          const safeHref = fmt.safeMarkdownHref(cleanTarget);
          if (safeHref && capabilities.workspaceBrowser) {
            const br = await openBrowserTab({ url: safeHref });
            if (!destroyed && br && !br.ok && br.error && br.error.message) {
              setNotice(br.error.message, 'warn');
            }
            return br;
          }
        }
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持打开该类型链接。' } };
      }

      const input = { target: cleanTarget };
      if (typeof rootId === 'string' && rootId) {
        input.rootId = rootId;
        if (typeof basePath === 'string') input.basePath = basePath;
      }
      const resolvedDest = (destination === 'tab' || destination === 'system')
        ? destination
        : (kind === 'file' ? state.openingPrefs.files : state.openingPrefs.web);
      if (resolvedDest === 'tab' || resolvedDest === 'system') {
        input.destination = resolvedDest;
      }

      const revealSeqBefore = lastFilesRevealSeq;
      const browserSeqBefore = lastBrowserOpenSeq;

      try {
        const res = await bridge.tools.call({ name: 'links.open', input });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '无法打开该链接。' };
          if (err.code === 'cancelled') return res;
          // Legacy host whose tools.list was empty and doesn't actually implement links.open
          if ((err.code === 'unsupported' || err.code === 'not_found') && kind === 'web') {
            const safeHref = fmt.safeMarkdownHref(cleanTarget);
            if (safeHref && capabilities.workspaceBrowser) {
              const br = await openBrowserTab({ url: safeHref });
              if (!destroyed && br && !br.ok && br.error && br.error.message) {
                setNotice(br.error.message, 'warn');
              }
              return br;
            }
          }
          setNotice(err.message, 'warn');
          return { ok: false, error: err };
        }
        const val = res.value || {};
        if (val.cancelled) return res;
        if (val.opened === 'browser' && lastBrowserOpenSeq === browserSeqBefore && kind === 'web') {
          const safeHref = fmt.safeMarkdownHref(cleanTarget);
          if (safeHref && capabilities.workspaceBrowser) {
            const br = await openBrowserTab({ url: safeHref });
            if (!destroyed && br && !br.ok && br.error && br.error.message) {
              setNotice(br.error.message, 'warn');
            }
            if (!br || !br.ok) return br;
          }
        } else if (val.opened === 'files' && lastFilesRevealSeq === revealSeqBefore && rootId && state.filesRoot && state.filesRoot.rootId === rootId) {
          // Host confirmed in-app files open without firing files.reveal; preview directly (never re-enter links.open)
          const rel = fmt.joinRelPath(typeof basePath === 'string' ? basePath : '', cleanTarget);
          if (rel) await readFilePreview(rel);
        }
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '打开链接时与桌面宿主通信失败。' };
        setNotice(err.message, 'warn');
        return { ok: false, error: err };
      }
    }

    // ---- Tools & Controlled Local Plugins (No Marketplace, Enabled-Only Contributions) ----
    function clearToolsRetryTimer() {
      if (toolsRetryTimer) {
        clearTimeout(toolsRetryTimer);
        toolsRetryTimer = null;
      }
    }

    function scheduleToolsRetry() {
      if (destroyed || toolsLoaded || !state.bridgeReady || !capabilities.tools) return;
      if (toolsRetryTimer) return;
      if (toolsRetryAttempt >= toolsRetrySchedule.length) return;
      const delay = toolsRetrySchedule[toolsRetryAttempt++];
      toolsRetryTimer = setTimeout(() => {
        toolsRetryTimer = null;
        if (!destroyed && !toolsLoaded) {
          void loadTools();
        }
      }, delay);
      if (toolsRetryTimer && typeof toolsRetryTimer.unref === 'function') {
        toolsRetryTimer.unref();
      }
    }

    function ensureToolsLoaded() {
      if (destroyed || toolsLoaded || !state.bridgeReady || !capabilities.tools) return;
      if (toolsInFlight) return;
      clearToolsRetryTimer();
      void loadTools();
    }

    async function loadTools() {
      if (!state.bridgeReady || !capabilities.tools) return null;
      if (toolsInFlight) return toolsInFlight;
      const run = (async () => {
        try {
          const res = await bridge.tools.list();
          if (destroyed) return null;
          if (res && res.ok && res.value && Array.isArray(res.value.tools)) {
            toolsLoaded = true;
            toolsRetryAttempt = 0;
            clearToolsRetryTimer();
            state.toolsList = res.value.tools;
            emit({ type: 'tools' });
            const followUps = [];
            if (state.toolsList.some(t => t && t.name === 'plugins.list')) {
              followUps.push(loadPlugins({ silent: true }));
            }
            if (state.toolsList.some(t => t && t.name === 'settings.models.get')) {
              followUps.push(loadSettingsModels({ silent: true }));
            }
            if (state.toolsList.some(t => t && t.name === 'settings.opening.get')) {
              followUps.push(loadOpeningPrefs({ silent: true }));
            }
            if (followUps.length > 0) await Promise.all(followUps);
            return res;
          }
          if (!toolsLoaded) scheduleToolsRetry();
          return res;
        } catch {
          if (!toolsLoaded) scheduleToolsRetry();
          return null;
        } finally {
          toolsInFlight = null;
        }
      })();
      toolsInFlight = run;
      return run;
    }

    async function loadPlugins({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const ticket = ++pluginsTicket;
      if (!silent) state.pluginsLoading = true;
      if (!silent) state.pluginsError = null;
      emit({ type: 'plugins' });
      try {
        const res = await bridge.tools.call({ name: 'plugins.list', input: {} });
        if (destroyed || ticket !== pluginsTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取插件列表。' };
          if (!silent) state.pluginsError = err;
          return { ok: false, error: err };
        }
        state.plugins = Array.isArray(res.value.plugins) ? res.value.plugins : [];
        state.pluginsError = null;
        if (state.fileActionRun && !state.plugins.some(p => p && p.id === state.fileActionRun.pluginId && p.enabled)) {
          resetFileActionState({ closePanel: true });
        }
        reconcilePluginWebViews();
        const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
        if (toolNames.has('plugins.settings.get')) {
          const settingsLoads = [];
          for (const p of state.plugins) {
            if (p && p.id && Array.isArray(p.settings) && p.settings.length > 0) {
              settingsLoads.push(loadPluginSettings(p.id, { silent: true }));
            }
          }
          if (settingsLoads.length > 0) void Promise.all(settingsLoads);
        }
        return res;
      } catch {
        if (destroyed || ticket !== pluginsTicket) return null;
        const err = { code: 'internal', message: '读取插件列表时与桌面宿主通信失败。' };
        if (!silent) state.pluginsError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === pluginsTicket) {
          state.pluginsLoading = false;
          emit({ type: 'plugins' });
        }
      }
    }

    function openPluginsTab() {
      ensureTab({ id: 'plugins', kind: 'plugins', title: '插件' });
      state.activeTabId = 'plugins';
      emit({ type: 'route' });
      if (capabilities.tools && state.plugins.length === 0 && !state.pluginsLoading) {
        void loadPlugins({ silent: false });
      }
    }

    // ---- Projects Workbench (项目工作台, read-only, no polling) ----
    function normalizeProjectSummary(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id) return null;
      return {
        id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
        summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
        status: typeof raw.status === 'string' ? raw.status.trim() : '',
        priority: typeof raw.priority === 'string' ? raw.priority.trim() : '',
        updatedAt: raw.updatedAt ?? null,
        memberCount: Number.isFinite(Number(raw.memberCount)) ? Math.max(0, Math.floor(Number(raw.memberCount))) : 0,
        openTodoCount: Number.isFinite(Number(raw.openTodoCount)) ? Math.max(0, Math.floor(Number(raw.openTodoCount))) : 0,
        documentCount: Number.isFinite(Number(raw.documentCount)) ? Math.max(0, Math.floor(Number(raw.documentCount))) : 0
      };
    }

    function currentRendererOrigin() {
      try {
        return typeof window !== 'undefined' && window.location && typeof window.location.origin === 'string'
          ? window.location.origin
          : '';
      } catch {
        return '';
      }
    }

    function normalizeProjectHome(raw, fallbackId) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const id = (typeof raw.id === 'string' && raw.id.trim()) || fallbackId || '';
      const sourceId = typeof raw.sourceId === 'string' ? raw.sourceId.trim() : '';
      const revision = (typeof raw.revision === 'number' && Number.isFinite(raw.revision))
        ? raw.revision
        : (typeof raw.revision === 'string' && raw.revision.trim() ? raw.revision.trim() : 0);
      const origin = currentRendererOrigin();
      const photos = Array.isArray(raw.photos)
        ? raw.photos
          .filter(p => p && typeof p === 'object')
          .map(p => {
            const pid = typeof p.id === 'string' ? p.id.trim() : '';
            const url = fmt.safeProjectPhotoUrl(p.url, origin);
            if (!pid || !url) return null;
            const rawName = typeof p.name === 'string' ? p.name.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
            const width = Number.isFinite(Number(p.width)) && Number(p.width) > 0 ? Math.round(Number(p.width)) : 0;
            const height = Number.isFinite(Number(p.height)) && Number(p.height) > 0 ? Math.round(Number(p.height)) : 0;
            const thumbUrl = fmt.safeProjectPhotoUrl(p.thumbUrl, origin) || url;
            return {
              id: pid,
              name: rawName || pid,
              url,
              thumbUrl,
              width,
              height,
              x: fmt.clampUnitCoord(p.x, 0.5),
              y: fmt.clampUnitCoord(p.y, 0.5)
            };
          })
          .filter(Boolean)
        : [];
      const rawCoverId = typeof raw.coverId === 'string' && raw.coverId.trim() ? raw.coverId.trim() : null;
      const coverId = rawCoverId && photos.some(p => p.id === rawCoverId) ? rawCoverId : null;
      return {
        id,
        sourceId,
        revision,
        coverId,
        photos
      };
    }

    function normalizeProjectDetail(raw, fallbackId) {
      if (!raw || typeof raw !== 'object') return null;
      const id = (typeof raw.id === 'string' && raw.id.trim()) || fallbackId || '';
      if (!id) return null;
      const links = Array.isArray(raw.links)
        ? raw.links
          .filter(x => x && typeof x === 'object')
          .map(x => ({
            label: typeof x.label === 'string' && x.label.trim() ? x.label.trim() : (typeof x.ref === 'string' ? x.ref.trim() : ''),
            type: typeof x.type === 'string' ? x.type.trim() : '',
            primary: x.primary === true,
            ref: typeof x.ref === 'string' ? x.ref.trim() : '',
            target: typeof x.target === 'string' && x.target.trim() ? x.target.trim() : null
          }))
          .filter(x => x.label || x.ref)
        : [];
      const members = Array.isArray(raw.members)
        ? raw.members
          .filter(x => x && typeof x === 'object' && typeof x.worker === 'string' && x.worker.trim())
          .map(x => ({
            worker: x.worker.trim(),
            relation: typeof x.relation === 'string' ? x.relation.trim() : '',
            note: typeof x.note === 'string' ? x.note.trim() : ''
          }))
        : [];
      const responsibilities = Array.isArray(raw.responsibilities)
        ? raw.responsibilities
          .filter(x => x && typeof x === 'object' && (typeof x.worker === 'string' || typeof x.scope === 'string'))
          .map(x => ({
            worker: typeof x.worker === 'string' ? x.worker.trim() : '',
            relation: typeof x.relation === 'string' ? x.relation.trim() : '',
            scope: typeof x.scope === 'string' ? x.scope.trim() : ''
          }))
          .filter(x => x.worker || x.scope)
        : [];
      const todos = Array.isArray(raw.todos)
        ? raw.todos
          .filter(x => x && typeof x === 'object' && typeof x.title === 'string' && x.title.trim())
          .map((x, idx) => ({
            id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : String(idx),
            title: x.title.trim(),
            status: typeof x.status === 'string' ? x.status.trim() : '',
            owner: typeof x.owner === 'string' ? x.owner.trim() : ''
          }))
        : [];
      const progress = Array.isArray(raw.progress)
        ? raw.progress
          .filter(x => x && typeof x === 'object' && typeof x.summary === 'string' && x.summary.trim())
          .map((x, idx) => ({
            id: typeof x.id === 'string' && x.id.trim() ? x.id.trim() : String(idx),
            summary: x.summary.trim(),
            worker: typeof x.worker === 'string' ? x.worker.trim() : '',
            updatedAt: x.updatedAt ?? null
          }))
        : [];
      const home = raw.home ? normalizeProjectHome(raw.home, id) : null;
      const apps = Array.isArray(raw.apps)
        ? raw.apps
          .filter(a => a && typeof a === 'object' && typeof a.script === 'string' && a.script.trim())
          .map(a => ({
            id: typeof a.id === 'string' && a.id.trim() ? a.id.trim() : 'app',
            label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : '本地体验',
            script: a.script.trim(),
            resolvedScript: typeof a.resolvedScript === 'string' ? a.resolvedScript.trim() : '',
            url: typeof a.url === 'string' ? a.url.trim() : '',
            cwd: typeof a.cwd === 'string' ? a.cwd.trim() : '',
            note: typeof a.note === 'string' ? a.note.trim() : ''
          }))
        : [];
      return {
        id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
        summary: typeof raw.summary === 'string' ? raw.summary.trim() : '',
        status: typeof raw.status === 'string' ? raw.status.trim() : '',
        priority: typeof raw.priority === 'string' ? raw.priority.trim() : '',
        updatedAt: raw.updatedAt ?? null,
        links,
        apps,
        members,
        responsibilities,
        todos,
        progress,
        home
      };
    }

    async function loadProjectAppsStatus(projectId = state.projectsActiveId) {
      if (!state.bridgeReady || !capabilities.tools || !projectId) return null;
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (!toolNames.has('projects.apps.status')) return null;
      const epochAtCall = projectsSourceEpoch;
      try {
        const res = await bridge.tools.call({ name: 'projects.apps.status', input: { projectId } });
        if (destroyed || epochAtCall !== projectsSourceEpoch) return null;
        if (res && res.ok && res.value && Array.isArray(res.value.apps)) {
          const map = {};
          for (const item of res.value.apps) {
            if (item && item.id) map[item.id] = item;
          }
          projectAppsStatusMap.set(projectId, map);
          emit({ type: 'projects-apps', projectId });
          return res;
        }
      } catch { /* ignore */ }
      return null;
    }

    async function startProjectApp(projectId, appId) {
      if (!state.bridgeReady || !capabilities.tools || !projectId || !appId) return null;
      const busyKey = projectId + ':' + appId;
      if (projectAppsBusySet.has(busyKey)) return null;
      projectAppsBusySet.add(busyKey);
      emit({ type: 'projects-apps', projectId });
      try {
        const res = await bridge.tools.call({ name: 'projects.apps.start', input: { projectId, appId } });
        if (destroyed) return null;
        if (res && res.ok && res.value && res.value.app) {
          const prev = projectAppsStatusMap.get(projectId) || {};
          projectAppsStatusMap.set(projectId, { ...prev, [appId]: res.value.app });
          emit({ type: 'projects-apps', projectId });
          if (res.value.app.status === 'running' && res.value.app.url) {
            void openBrowserTab({ url: res.value.app.url }).then(br => {
              if (!destroyed && br && !br.ok && br.error && br.error.message) {
                setNotice(br.error.message, 'warn');
              }
            });
          }
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '启动本地脚本失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } catch {
        if (!destroyed) setNotice('启动本地脚本时与桌面宿主通信失败。', 'error');
        return { ok: false, error: { code: 'internal', message: '启动本地脚本失败。' } };
      } finally {
        projectAppsBusySet.delete(busyKey);
        if (!destroyed) emit({ type: 'projects-apps', projectId });
      }
    }

    async function stopProjectApp(projectId, appId) {
      if (!state.bridgeReady || !capabilities.tools || !projectId || !appId) return null;
      const busyKey = projectId + ':' + appId;
      if (projectAppsBusySet.has(busyKey)) return null;
      projectAppsBusySet.add(busyKey);
      emit({ type: 'projects-apps', projectId });
      try {
        const res = await bridge.tools.call({ name: 'projects.apps.stop', input: { projectId, appId } });
        if (destroyed) return null;
        if (res && res.ok && res.value && res.value.app) {
          const prev = projectAppsStatusMap.get(projectId) || {};
          projectAppsStatusMap.set(projectId, { ...prev, [appId]: res.value.app });
          emit({ type: 'projects-apps', projectId });
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '停止服务失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } catch {
        if (!destroyed) setNotice('停止服务时与桌面宿主通信失败。', 'error');
        return { ok: false, error: { code: 'internal', message: '停止服务失败。' } };
      } finally {
        projectAppsBusySet.delete(busyKey);
        if (!destroyed) emit({ type: 'projects-apps', projectId });
      }
    }

    async function openProjectAppUrl(url) {
      if (typeof url !== 'string' || !url.trim()) return null;
      const br = await openBrowserTab({ url: url.trim() });
      if (!destroyed && br && !br.ok && br.error && br.error.message) {
        setNotice(br.error.message, 'warn');
      }
      return br;
    }

    async function loadApprovalRules() {
      if (!state.bridgeReady || !capabilities.approvals || typeof bridge.approvals.rules !== 'function') return null;
      try {
        const res = await bridge.approvals.rules();
        if (destroyed) return null;
        if (res && res.ok && res.value && Array.isArray(res.value.rules)) {
          state.approvalRules = res.value.rules;
          emit({ type: 'approval-rules' });
          return res;
        }
      } catch { /* ignore */ }
      return null;
    }

    async function replyApproval({ requestId, ok, remember = false } = {}) {
      if (!requestId) return null;
      state.approvalQueue = state.approvalQueue.filter(item => item.requestId !== requestId);
      emit({ type: 'approval-request' });
      if (!state.bridgeReady || !capabilities.approvals) return null;
      try {
        const res = await bridge.approvals.reply({ requestId, ok: Boolean(ok), remember: Boolean(ok && remember) });
        if (!destroyed && res && res.ok && res.value && Array.isArray(res.value.rules)) {
          state.approvalRules = res.value.rules;
          emit({ type: 'approval-rules' });
        }
        return res;
      } catch {
        return null;
      }
    }

    async function revokeApprovalRule(key) {
      if (!state.bridgeReady || !capabilities.approvals || typeof bridge.approvals.revoke !== 'function' || !key) return null;
      try {
        const res = await bridge.approvals.revoke({ key });
        if (!destroyed && res && res.ok && res.value && Array.isArray(res.value.rules)) {
          state.approvalRules = res.value.rules;
          emit({ type: 'approval-rules' });
          setNotice(key === '*' ? '已清除全部自动通过规则。' : '已取消该项自动通过。', 'info');
        }
        return res;
      } catch {
        return null;
      }
    }

    function applyUpdatedProjectHome(projectId, nextRawHome) {
      const normalized = normalizeProjectHome(nextRawHome, projectId);
      if (!normalized) return null;
      const cached = projectsDetailCache.get(projectId);
      if (cached) {
        const updatedCached = { ...cached, home: normalized };
        projectsDetailCache.set(projectId, updatedCached);
      }
      if (state.projectsDetail && state.projectsDetail.id === projectId) {
        state.projectsDetail = { ...state.projectsDetail, home: normalized };
        projectsDetailCache.set(projectId, state.projectsDetail);
      }
      emit({ type: 'projects-home', id: projectId });
      return normalized;
    }

    function setProjectsHomeBusy(busy, label = '') {
      const nextBusy = Boolean(busy);
      const nextLabel = nextBusy && typeof label === 'string' ? label : '';
      if (state.projectsHomeBusy === nextBusy && state.projectsHomeBusyLabel === nextLabel) return;
      state.projectsHomeBusy = nextBusy;
      state.projectsHomeBusyLabel = nextLabel;
      emit({ type: 'projects-home-busy' });
    }

    async function addProjectPhoto({ projectId, sourceId, revision, name, bytes, thumbBytes, expectedSourceEpoch } = {}) {
      if (!state.bridgeReady || !capabilities.projectHomeAdd) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持项目主页照片。' } };
      }
      const targetId = typeof projectId === 'string' ? projectId.trim() : '';
      const targetSourceId = typeof sourceId === 'string' ? sourceId.trim() : '';
      if (!targetId || !(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        return { ok: false, error: { code: 'invalid', message: '无效的照片数据。' } };
      }
      if (bytes.byteLength > fmt.PROJECT_PHOTO_MAX_BYTES) {
        setNotice('照片体积超过 3 MiB 上限。', 'warn');
        return { ok: false, error: { code: 'invalid', message: '照片体积超过 3 MiB 上限。' } };
      }

      const epochAtCall = typeof expectedSourceEpoch === 'number' ? expectedSourceEpoch : projectsSourceEpoch;
      const curDetail = state.projectsDetail && state.projectsDetail.id === targetId ? state.projectsDetail : null;
      const curHome = curDetail && curDetail.home ? curDetail.home : null;
      if (
        !curHome ||
        state.projectsActiveId !== targetId ||
        projectsSourceEpoch !== epochAtCall ||
        (targetSourceId && curHome.sourceId && curHome.sourceId !== targetSourceId)
      ) {
        return { ok: false, error: { code: 'stale', message: '项目或工厂已切换，已取消本次添加。' } };
      }

      const useSourceId = curHome.sourceId || targetSourceId;
      const useRevision = revision !== undefined ? revision : curHome.revision;
      const cleanName = fmt.sanitizeProjectPhotoName(name);
      const payload = {
        id: targetId,
        sourceId: useSourceId,
        revision: useRevision,
        name: cleanName,
        bytes
      };
      if (
        thumbBytes instanceof Uint8Array &&
        thumbBytes.byteLength > 0 &&
        thumbBytes.byteLength <= fmt.PROJECT_PHOTO_THUMB_MAX_BYTES
      ) {
        payload.thumbBytes = thumbBytes;
      }

      try {
        const res = await bridge.projectHome.add(payload);
        if (
          destroyed ||
          projectsSourceEpoch !== epochAtCall ||
          state.projectsActiveId !== targetId
        ) {
          return { ok: false, error: { code: 'stale', message: '项目或工厂已切换。' } };
        }
        if (res && res.ok && res.value) {
          const rawHome = (res.value.home && typeof res.value.home === 'object') ? res.value.home : res.value;
          const applied = applyUpdatedProjectHome(targetId, rawHome);
          return { ok: true, value: applied };
        }
        const err = (res && res.error) || { code: 'internal', message: '添加照片失败。' };
        if (err.code === 'projectHomeConflict') {
          setNotice('项目主页已在别处更新，已重新加载。', 'warn');
          void selectProject(targetId, { force: true });
          return { ok: false, error: err };
        }
        setNotice(err.message || '添加照片失败。', 'error');
        return { ok: false, error: err };
      } catch {
        if (destroyed || projectsSourceEpoch !== epochAtCall || state.projectsActiveId !== targetId) {
          return { ok: false, error: { code: 'stale', message: '项目或工厂已切换。' } };
        }
        const err = { code: 'internal', message: '添加照片时与桌面宿主通信失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      }
    }

    async function editProjectPhoto({ projectId = state.projectsActiveId, photoId, action, x, y } = {}) {
      if (!state.bridgeReady || !capabilities.tools) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持编辑项目照片。' } };
      }
      const targetId = typeof projectId === 'string' ? projectId.trim() : '';
      const targetPhotoId = typeof photoId === 'string' ? photoId.trim() : '';
      if (!targetId || !targetPhotoId || !['move', 'cover', 'uncover', 'remove'].includes(action)) {
        return { ok: false, error: { code: 'invalid', message: '无效的照片操作。' } };
      }
      const epochAtCall = projectsSourceEpoch;
      const curDetail = state.projectsDetail && state.projectsDetail.id === targetId ? state.projectsDetail : null;
      const curHome = curDetail && curDetail.home ? curDetail.home : null;
      if (!curHome || state.projectsActiveId !== targetId) {
        return { ok: false, error: { code: 'stale', message: '项目已切换。' } };
      }

      const input = {
        id: targetId,
        sourceId: curHome.sourceId,
        revision: curHome.revision,
        photoId: targetPhotoId,
        action
      };
      if (action === 'move') {
        input.x = fmt.clampUnitCoord(x, 0.5);
        input.y = fmt.clampUnitCoord(y, 0.5);
      }

      try {
        const res = await bridge.tools.call({ name: 'projects.photos.edit', input });
        if (
          destroyed ||
          projectsSourceEpoch !== epochAtCall ||
          state.projectsActiveId !== targetId
        ) {
          return { ok: false, error: { code: 'stale', message: '项目或工厂已切换。' } };
        }
        if (res && res.ok && res.value) {
          const rawHome = (res.value.home && typeof res.value.home === 'object') ? res.value.home : res.value;
          const applied = applyUpdatedProjectHome(targetId, rawHome);
          return { ok: true, value: applied };
        }
        const err = (res && res.error) || { code: 'internal', message: '更新照片失败。' };
        if (err.code === 'projectHomeConflict') {
          setNotice('项目主页已在别处更新，已重新加载。', 'warn');
          void selectProject(targetId, { force: true });
          return { ok: false, error: err };
        }
        setNotice(err.message || '更新照片失败。', 'error');
        emit({ type: 'projects-home', id: targetId });
        return { ok: false, error: err };
      } catch {
        if (destroyed || projectsSourceEpoch !== epochAtCall || state.projectsActiveId !== targetId) {
          return { ok: false, error: { code: 'stale', message: '项目或工厂已切换。' } };
        }
        const err = { code: 'internal', message: '更新照片时与桌面宿主通信失败。' };
        setNotice(err.message, 'error');
        emit({ type: 'projects-home', id: targetId });
        return { ok: false, error: err };
      }
    }

    function openProjectsTab({ projectId } = {}) {
      ensureTab({ id: 'projects', kind: 'projects', title: '项目工作台' });
      state.activeTabId = 'projects';
      emit({ type: 'route' });
      const targetId = typeof projectId === 'string' ? projectId.trim() : '';
      if (targetId) {
        void selectProject(targetId, { force: false });
      }
      if (capabilities.tools && !state.projectsLoaded && !state.projectsLoading) {
        void loadProjects({ silent: false, preserveSelection: true });
      } else if (!targetId && state.projectsActiveId && !state.projectsDetail && !state.projectsDetailLoading) {
        void selectProject(state.projectsActiveId, { force: false });
      }
    }

    function setProjectsSearch(query) {
      const next = typeof query === 'string' ? query : '';
      if (state.projectsSearch === next) return;
      state.projectsSearch = next;
      emit({ type: 'projects-search' });
    }

    async function selectProject(id, { force = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const targetId = typeof id === 'string' ? id.trim() : '';
      const ticket = ++projectsDetailTicket;
      if (!targetId) {
        state.projectsActiveId = '';
        state.projectsDetail = null;
        state.projectsDetailLoading = false;
        state.projectsDetailError = null;
        emit({ type: 'projects-detail', id: '' });
        return { ok: true, value: null };
      }

      const cached = !force ? (projectsDetailCache.get(targetId) || null) : null;
      state.projectsActiveId = targetId;
      state.projectsDetail = cached;
      state.projectsDetailError = null;
      state.projectsDetailLoading = true;
      state.projectsHomeBusy = false;
      state.projectsHomeBusyLabel = '';
      emit({ type: 'projects-detail', id: targetId });

      try {
        const res = await bridge.tools.call({ name: 'projects.get', input: { id: targetId } });
        if (destroyed || ticket !== projectsDetailTicket || state.projectsActiveId !== targetId) {
          return null;
        }
        if (res && res.ok && res.value && res.value.project) {
          const detail = normalizeProjectDetail(res.value.project, targetId);
          if (detail) {
            projectsDetailCache.set(targetId, detail);
            state.projectsDetail = detail;
            state.projectsDetailError = null;
            if (Array.isArray(detail.apps) && detail.apps.length > 0) {
              void loadProjectAppsStatus(targetId);
            }
          } else {
            state.projectsDetail = null;
            state.projectsDetailError = { code: 'not_found', message: '未找到该项目详情。' };
          }
          state.projectsDetailLoading = false;
          emit({ type: 'projects-detail', id: targetId });
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法读取项目详情。' };
        state.projectsDetailLoading = false;
        state.projectsDetailError = err;
        emit({ type: 'projects-detail', id: targetId });
        return { ok: false, error: err };
      } catch {
        if (destroyed || ticket !== projectsDetailTicket || state.projectsActiveId !== targetId) {
          return null;
        }
        const err = { code: 'internal', message: '读取项目详情时与桌面宿主通信失败。' };
        state.projectsDetailLoading = false;
        state.projectsDetailError = err;
        emit({ type: 'projects-detail', id: targetId });
        return { ok: false, error: err };
      }
    }

    async function loadProjects({ silent = false, preserveSelection = true } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const ticket = ++projectsListTicket;
      if (!silent) {
        state.projectsLoading = true;
        state.projectsError = null;
        emit({ type: 'projects-list' });
      }
      try {
        const res = await bridge.tools.call({ name: 'projects.list', input: {} });
        if (destroyed || ticket !== projectsListTicket) return null;
        if (res && res.ok && res.value) {
          const rawList = Array.isArray(res.value.projects) ? res.value.projects : [];
          state.projects = rawList.map(normalizeProjectSummary).filter(Boolean);
          state.projectsLoaded = true;
          state.projectsLoading = false;
          state.projectsError = null;

          const activeStillExists = Boolean(
            preserveSelection &&
            state.projectsActiveId &&
            state.projects.some(p => p.id === state.projectsActiveId)
          );
          if (activeStillExists) {
            emit({ type: 'projects-list' });
            if (!silent || (!state.projectsDetail && !state.projectsDetailLoading)) {
              void selectProject(state.projectsActiveId, { force: !silent });
            }
          } else if (state.projects.length > 0) {
            const firstId = state.projects[0].id;
            emit({ type: 'projects-list' });
            void selectProject(firstId, { force: !silent });
          } else {
            projectsDetailTicket++;
            state.projectsActiveId = '';
            state.projectsDetail = null;
            state.projectsDetailLoading = false;
            state.projectsDetailError = null;
            emit({ type: 'projects-list' });
          }
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法读取项目列表。' };
        state.projectsLoading = false;
        state.projectsError = err;
        emit({ type: 'projects-list' });
        return { ok: false, error: err };
      } catch {
        if (destroyed || ticket !== projectsListTicket) return null;
        const err = { code: 'internal', message: '读取项目列表时与桌面宿主通信失败。' };
        state.projectsLoading = false;
        state.projectsError = err;
        emit({ type: 'projects-list' });
        return { ok: false, error: err };
      }
    }

    function findLibraryItemByWorkerName(workerName) {
      const clean = typeof workerName === 'string' ? workerName.trim() : '';
      if (!clean) return null;
      const lower = clean.toLowerCase();
      const pools = [
        ...libraryItemMap.values(),
        ...libraryDirectoryCache.values(),
        ...libraryBaseList
      ];
      let ciMatch = null;
      for (const item of pools) {
        if (!item || !item.id) continue;
        const candidates = [item.title, item.name, item.worker, item.id]
          .filter(v => typeof v === 'string' && v.trim())
          .map(v => v.trim());
        if (candidates.some(c => c === clean)) return item;
        if (!ciMatch && candidates.some(c => c.toLowerCase() === lower)) ciMatch = item;
      }
      return ciMatch;
    }

    async function openProjectMember(workerName) {
      const clean = typeof workerName === 'string' ? workerName.trim() : '';
      if (!clean) return { ok: false, error: { code: 'invalid', message: '员工名称无效。' } };
      if (!capabilities.library) {
        setNotice('当前宿主不支持打开员工目录。', 'info');
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持打开员工目录。' } };
      }
      let match = findLibraryItemByWorkerName(clean);
      if (!match && !libraryBaseLoaded && !state.libraryLoading) {
        await loadLibrary({ append: false, query: '' });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        match = findLibraryItemByWorkerName(clean);
      }
      if (match) {
        state.sidebarSection = 'library';
        await selectLibrarySession(match.id);
        return { ok: true, id: match.id };
      }
      setNotice('员工目录中未找到「' + clean + '」。', 'info');
      return { ok: false, error: { code: 'not_found', message: '员工目录中未找到该员工。' } };
    }

    // ---- Connectors View (连接器, read-only, no polling) ----
    function normalizeConnectorItem(raw) {
      if (!raw || typeof raw !== 'object') return null;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
      if (!id && !name) return null;
      const actions = Array.isArray(raw.actions)
        ? raw.actions
          .filter(a => a && typeof a === 'object')
          .map(a => ({
            id: typeof a.id === 'string' ? a.id.trim() : '',
            label: typeof a.label === 'string' && a.label.trim() ? a.label.trim() : (typeof a.id === 'string' ? a.id.trim() : ''),
            description: typeof a.description === 'string' ? a.description.trim() : ''
          }))
          .filter(a => a.id || a.label)
        : [];
      return {
        id: id || name,
        name,
        description: typeof raw.description === 'string' ? raw.description.trim() : '',
        state: typeof raw.state === 'string' ? raw.state.trim() : '',
        setup: raw.setup !== undefined ? raw.setup : null,
        actions
      };
    }

    function openConnectorsTab() {
      ensureTab({ id: 'connectors', kind: 'connectors', title: '连接器' });
      state.activeTabId = 'connectors';
      emit({ type: 'route' });
      if (capabilities.tools && !state.connectorsLoaded && !state.connectorsLoading) {
        void loadConnectors({ silent: false });
      }
    }

    async function loadConnectors({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const ticket = ++connectorsListTicket;
      if (!silent) {
        state.connectorsLoading = true;
        state.connectorsError = null;
        emit({ type: 'connectors' });
      }
      try {
        const res = await bridge.tools.call({ name: 'connectors.list', input: {} });
        if (destroyed || ticket !== connectorsListTicket) return null;
        if (res && res.ok && res.value) {
          state.connectorsDeviceId = typeof res.value.deviceId === 'string' ? res.value.deviceId.trim() : '';
          const rawList = Array.isArray(res.value.connectors) ? res.value.connectors : [];
          state.connectors = rawList.map(normalizeConnectorItem).filter(Boolean);
          state.connectorsLoaded = true;
          state.connectorsLoading = false;
          state.connectorsError = null;
          emit({ type: 'connectors' });
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法读取本设备连接器状态。' };
        state.connectorsLoading = false;
        state.connectorsError = err;
        emit({ type: 'connectors' });
        return { ok: false, error: err };
      } catch {
        if (destroyed || ticket !== connectorsListTicket) return null;
        const err = { code: 'internal', message: '读取连接器状态时与桌面宿主通信失败。' };
        state.connectorsLoading = false;
        state.connectorsError = err;
        emit({ type: 'connectors' });
        return { ok: false, error: err };
      }
    }

    function clearCatalogsForSourceChange() {
      const hadProjectsTab = state.tabs.some(t => t && t.kind === 'projects');
      const hadConnectorsTab = state.tabs.some(t => t && t.kind === 'connectors');
      const shouldRefreshProjects = Boolean(hadProjectsTab || state.projectsLoaded || state.projectsLoading);
      const shouldRefreshConnectors = Boolean(hadConnectorsTab || state.connectorsLoaded || state.connectorsLoading);

      projectsSourceEpoch++;
      projectsListTicket++;
      projectsDetailTicket++;
      projectsDetailCache.clear();
      projectAppsStatusMap.clear();
      projectAppsBusySet.clear();
      state.projects = [];
      state.projectsLoading = false;
      state.projectsLoaded = false;
      state.projectsError = null;
      state.projectsActiveId = '';
      state.projectsDetail = null;
      state.projectsDetailLoading = false;
      state.projectsDetailError = null;
      state.projectsHomeBusy = false;
      state.projectsHomeBusyLabel = '';

      connectorsListTicket++;
      state.connectorsDeviceId = '';
      state.connectors = [];
      state.connectorsLoading = false;
      state.connectorsLoaded = false;
      state.connectorsError = null;

      emit({ type: 'catalogs-source-reset' });

      if (!capabilities.tools) return;
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (shouldRefreshProjects && toolNames.has('projects.list') && toolNames.has('projects.get')) {
        void loadProjects({ silent: false, preserveSelection: false });
      }
      if (shouldRefreshConnectors && toolNames.has('connectors.list')) {
        void loadConnectors({ silent: false });
      }
    }

    // ---- Collaboration Flows (协作流程) ----
    function openFlowsTab({ mode } = {}) {
      ensureTab({ id: 'flows', kind: 'flows', title: '协作流程' });
      state.activeTabId = 'flows';
      if (mode === 'edit' || mode === 'run') {
        state.flowsMode = mode;
      }
      if (!state.flowsDraftGraph && !state.flowsActiveTemplateId) {
        state.flowsDraftGraph = flowsModel.createEmptyGraph({ withStart: true });
        state.flowsDraftDirty = false;
        state.flowsDraftRevision = 0;
      }
      emit({ type: 'route' });
      if (capabilities.tools) {
        void loadFlowsTemplates({ silent: state.flowsTemplates.length > 0 });
        void loadFlowRuns({ silent: state.flowsRuns.length > 0 });
      }
      if (capabilities.library && state.libraryItems.length === 0 && !state.libraryLoading) {
        void loadLibrary({ append: false });
      }
    }

    function setFlowsMode(mode) {
      if (mode !== 'edit' && mode !== 'run') return;
      if (state.flowsMode === mode) return;
      state.flowsMode = mode;
      emit({ type: 'flows' });
      if (mode === 'run' && capabilities.tools) {
        void loadFlowRuns({ templateId: state.flowsActiveTemplateId || undefined, silent: true });
        if (state.flowsActiveRunId) {
          void selectFlowRun(state.flowsActiveRunId, { silent: true });
        }
      }
    }

    async function loadFlowsTemplates({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const ticket = ++flowsListTicket;
      if (!silent) {
        state.flowsTemplatesLoading = true;
        state.flowsTemplatesError = null;
        emit({ type: 'flows' });
      }
      try {
        const res = await bridge.tools.call({ name: 'flows.list', input: {} });
        if (destroyed || ticket !== flowsListTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取协作流程列表。' };
          state.flowsTemplatesError = err;
          return { ok: false, error: err };
        }
        state.flowsTemplates = Array.isArray(res.value.items) ? res.value.items : [];
        state.flowsTemplatesError = null;
        if (!state.flowsActiveTemplateId && !state.flowsDraftDirty && state.flowsTemplates.length > 0) {
          void selectFlowTemplate(state.flowsTemplates[0].id, { force: true });
        }
        return res;
      } catch {
        if (destroyed || ticket !== flowsListTicket) return null;
        const err = { code: 'internal', message: '读取协作流程列表时通信失败。' };
        state.flowsTemplatesError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === flowsListTicket) {
          state.flowsTemplatesLoading = false;
          emit({ type: 'flows' });
        }
      }
    }

    async function selectFlowTemplate(id, { force = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !id) return null;
      const ticket = ++flowsDetailTicket;
      state.flowsError = null;
      try {
        const res = await bridge.tools.call({ name: 'flows.get', input: { id } });
        if (destroyed || ticket !== flowsDetailTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'flowNotFound', message: '无法读取该协作流程。' };
          state.flowsError = err;
          emit({ type: 'flows' });
          return { ok: false, error: err };
        }
        const tpl = res.value;
        const switching = state.flowsActiveTemplateId !== tpl.id;
        if (switching) resetFlowRuns(tpl.id);
        state.flowsActiveTemplateId = tpl.id;
        state.flowsActiveTemplate = tpl;
        if (force || switching || !state.flowsDraftDirty) {
          state.flowsDraftGraph = flowsModel.cloneGraph(tpl.graph);
          state.flowsDraftRevision = tpl.revision || 0;
          state.flowsDraftDirty = false;
          state.flowsConflict = false;
        }
        state.flowsError = null;
        emit({ type: 'flows' });
        void loadFlowRuns({ templateId: tpl.id, silent: true });
        return res;
      } catch {
        if (destroyed || ticket !== flowsDetailTicket) return null;
        const err = { code: 'internal', message: '读取协作流程详情失败。' };
        state.flowsError = err;
        emit({ type: 'flows' });
        return { ok: false, error: err };
      }
    }

    function createBlankFlowTemplate() {
      ++flowsDetailTicket;
      resetFlowRuns('');
      state.flowsActiveTemplateId = '';
      state.flowsActiveTemplate = null;
      state.flowsDraftGraph = flowsModel.createEmptyGraph({ withStart: true });
      state.flowsDraftRevision = 0;
      state.flowsDraftDirty = true;
      state.flowsConflict = false;
      state.flowsError = null;
      state.flowsMode = 'edit';
      emit({ type: 'flows' });
    }

    function updateFlowDraft(nextGraphOrMutator) {
      const base = state.flowsDraftGraph
        ? flowsModel.cloneGraph(state.flowsDraftGraph)
        : flowsModel.createEmptyGraph({ withStart: true });
      const next = typeof nextGraphOrMutator === 'function'
        ? (nextGraphOrMutator(base) || base)
        : flowsModel.cloneGraph(nextGraphOrMutator);
      state.flowsDraftGraph = next;
      state.flowsDraftDirty = true;
      state.flowsError = null;
      emit({ type: 'flows' });
      return next;
    }

    async function saveFlowTemplate() {
      if (!state.bridgeReady || !capabilities.tools || state.flowsSaving) {
        return { ok: false, error: { code: 'unsupported', message: '当前无法保存协作流程。' } };
      }
      state.flowsSaving = true;
      state.flowsError = null;
      emit({ type: 'flows' });
      try {
        const graph = flowsModel.sanitizeGraphForWire(state.flowsDraftGraph || flowsModel.createEmptyGraph({ withStart: false }));
        const input = {
          operationId: randomUUID(),
          graph
        };
        if (state.flowsActiveTemplateId) {
          input.id = state.flowsActiveTemplateId;
          input.expectedRevision = state.flowsDraftRevision;
        }
        const res = await bridge.tools.call({ name: 'flows.save', input });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '保存协作流程失败。' };
          if (err.code === 'flowConflict') {
            // Preserve the user's unsaved draft strictly on conflict
            state.flowsConflict = true;
          }
          state.flowsError = err;
          setNotice(err.message || '保存协作流程失败。', err.code === 'flowConflict' ? 'warn' : 'error');
          return { ok: false, error: err };
        }
        const tpl = res.value;
        if (state.flowsActiveTemplateId !== tpl.id) resetFlowRuns(tpl.id);
        state.flowsActiveTemplateId = tpl.id;
        state.flowsActiveTemplate = tpl;
        state.flowsDraftGraph = flowsModel.cloneGraph(tpl.graph);
        state.flowsDraftRevision = tpl.revision;
        state.flowsDraftDirty = false;
        state.flowsConflict = false;
        state.flowsError = null;
        setNotice('已保存草稿', 'ok');
        void loadFlowsTemplates({ silent: true });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '保存协作流程时通信失败。' };
        state.flowsError = err;
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.flowsSaving = false;
          emit({ type: 'flows' });
        }
      }
    }

    async function publishFlowTemplate() {
      if (!state.bridgeReady || !capabilities.tools || state.flowsPublishing || state.flowsSaving) {
        return { ok: false, error: { code: 'unsupported', message: '当前无法发布协作流程。' } };
      }
      const check = flowsModel.validateForPublish(state.flowsDraftGraph || flowsModel.createEmptyGraph({ withStart: false }));
      if (!check.ok) {
        const err = { code: 'flowInvalid', message: check.issues[0] || '协作流程尚未填写完整。' };
        state.flowsError = err;
        setNotice(err.message, 'warn');
        emit({ type: 'flows' });
        return { ok: false, error: err };
      }

      if (!state.flowsActiveTemplateId || state.flowsDraftDirty) {
        const saved = await saveFlowTemplate();
        if (!saved || !saved.ok) return saved;
      }

      state.flowsPublishing = true;
      state.flowsError = null;
      emit({ type: 'flows' });
      try {
        const res = await bridge.tools.call({
          name: 'flows.publish',
          input: {
            id: state.flowsActiveTemplateId,
            expectedRevision: state.flowsDraftRevision,
            operationId: randomUUID()
          }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '发布协作流程失败。' };
          if (err.code === 'flowConflict') state.flowsConflict = true;
          state.flowsError = err;
          setNotice(err.message || '发布协作流程失败。', 'error');
          return { ok: false, error: err };
        }
        const tpl = res.value;
        state.flowsActiveTemplate = tpl;
        state.flowsDraftRevision = tpl.revision;
        state.flowsConflict = false;
        state.flowsError = null;
        setNotice('已发布协作流程', 'ok');
        void loadFlowsTemplates({ silent: true });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '发布协作流程时通信失败。' };
        state.flowsError = err;
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.flowsPublishing = false;
          emit({ type: 'flows' });
        }
      }
    }

    async function reloadFlowTemplateAfterConflict() {
      if (!state.flowsActiveTemplateId) return null;
      state.flowsConflict = false;
      state.flowsDraftDirty = false;
      return selectFlowTemplate(state.flowsActiveTemplateId, { force: true });
    }

    function resetFlowRuns(templateId) {
      flowsRunsTemplateId = templateId;
      ++flowsRunsTicket;
      ++flowsMoreTicket;
      ++flowsRunDetailTicket;
      state.flowsRuns = [];
      state.flowsRunsCursor = null;
      state.flowsRunsLoading = state.flowsMoreLoading = false;
      state.flowsRunsError = null;
      state.flowsActiveRunId = '';
      state.flowsActiveRun = null;
    }

    async function loadFlowRuns({ templateId = state.flowsActiveTemplateId, silent = false, more = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      if (templateId !== flowsRunsTemplateId) resetFlowRuns(templateId);
      if (more && (!state.flowsRunsCursor || state.flowsMoreLoading)) return null;
      // A live head refresh must not cancel a pending history page.
      const ticket = more ? ++flowsMoreTicket : ++flowsRunsTicket;
      const stale = () => destroyed || ticket !== (more ? flowsMoreTicket : flowsRunsTicket);
      const loading = more ? 'flowsMoreLoading' : 'flowsRunsLoading';
      state[loading] = true;
      if (!silent) emit({ type: 'flows' });
      try {
        const input = templateId ? { templateId } : {};
        if (more) input.cursor = state.flowsRunsCursor;
        const cached = new Set(state.flowsRuns.map(r => r.id));
        const page = new Map();
        let res;
        // Catch up across a burst larger than one page without leaving a gap.
        while (true) {
          res = await bridge.tools.call({ name: 'flows.runs', input: { ...input } });
          if (stale()) return null;
          if (!res?.ok || !Array.isArray(res.value?.items)) throw res?.error;
          const { items, nextCursor } = res.value;
          for (const run of items) page.set(run.id, run);
          if (more || !cached.size || !nextCursor || !items.length || items.some(r => cached.has(r.id))) break;
          if (nextCursor === input.cursor) throw new Error('无效的运行列表游标');
          input.cursor = nextCursor;
        }
        if (more || !cached.size) {
          state.flowsRunsCursor = res.value.nextCursor || null;
          state.flowsRunsError = null;
        }
        if (more) {
          state.flowsRuns = state.flowsRuns.concat([...page.values()].filter(r => !cached.has(r.id)));
        } else {
          state.flowsRuns = [...page.values(), ...state.flowsRuns.filter(r => !page.has(r.id))];
          const preferred = state.flowsRuns.find(r => ['running', 'queued', 'waiting'].includes(r.state)) || state.flowsRuns[0];
          const id = state.flowsActiveRunId || preferred?.id;
          if (id) void selectFlowRun(id, { silent: true });
        }
        return res;
      } catch (error) {
        if (stale()) return null;
        const err = error || { code: 'internal', message: '无法读取运行列表。' };
        if (more || !state.flowsRuns.length) state.flowsRunsError = err;
        return { ok: false, error: err };
      } finally {
        if (!stale()) {
          state[loading] = false;
          emit({ type: 'flows' });
        }
      }
    }

    async function selectFlowRun(id, { silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !id) return null;
      const ticket = ++flowsRunDetailTicket;
      if (id !== state.flowsActiveRunId) state.flowsActiveRun = null;
      state.flowsActiveRunId = id;
      if (!silent) emit({ type: 'flows' });
      try {
        const res = await bridge.tools.call({ name: 'flows.run', input: { id } });
        if (destroyed || ticket !== flowsRunDetailTicket) return null;
        if (!res || !res.ok || !res.value) {
          return { ok: false, error: (res && res.error) || { code: 'flowNotFound', message: '无法读取运行详情。' } };
        }
        state.flowsActiveRun = res.value;
        // An older selected run may no longer appear on the refreshed first page.
        const current = state.flowsRuns.find(r => r.id === id);
        if (current && res.value.state && current.state !== res.value.state) {
          state.flowsRuns = state.flowsRuns.map(r => r === current ? { ...r, state: res.value.state } : r);
        }
        emit({ type: 'flows' });
        return res;
      } catch {
        return null;
      }
    }

    async function startFlowRun({ templateId, input, bindings, occupancyOverrides } = {}) {
      const targetId = templateId || state.flowsActiveTemplateId;
      if (!state.bridgeReady || !capabilities.tools || !targetId || state.flowsStarting) {
        return { ok: false, error: { code: 'unsupported', message: '请先发布协作流程后再启动运行。' } };
      }
      state.flowsStarting = true;
      state.flowsError = null;
      emit({ type: 'flows' });
      try {
        const payload = {
          templateId: targetId,
          operationId: randomUUID(),
          input: typeof input === 'string' ? input : ''
        };
        if (bindings && Object.keys(bindings).length) payload.bindings = bindings;
        if (occupancyOverrides && Object.keys(occupancyOverrides).length) payload.occupancyOverrides = occupancyOverrides;
        const res = await bridge.tools.call({ name: 'flows.start', input: payload });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '启动协作流程失败。' };
          state.flowsError = err;
          setNotice(err.message || '启动协作流程失败。', 'error');
          return { ok: false, error: err };
        }
        const run = res.value;
        if (targetId !== state.flowsActiveTemplateId) return res;
        ++flowsRunDetailTicket;
        state.flowsActiveRunId = run.id;
        state.flowsActiveRun = run;
        state.flowsMode = 'run';
        setNotice(run.state === 'queued' ? '已加入排队，等待负责人空闲' : '已启动协作流程', run.state === 'queued' ? 'info' : 'ok');
        void loadFlowRuns({ templateId: targetId, silent: true });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '启动协作流程时通信失败。' };
        state.flowsError = err;
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.flowsStarting = false;
          emit({ type: 'flows' });
        }
      }
    }

    async function interveneFlowRun(text) {
      const runId = state.flowsActiveRunId;
      const clean = typeof text === 'string' ? text.trim() : '';
      if (!state.bridgeReady || !capabilities.tools || !runId || !clean || state.flowsIntervening) {
        return { ok: false, error: { code: 'flowInstruction', message: '请输入要发给流程负责人的消息。' } };
      }
      state.flowsIntervening = true;
      emit({ type: 'flows' });
      try {
        const res = await bridge.tools.call({
          name: 'flows.intervene',
          input: { runId, operationId: randomUUID(), text: clean }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '发送干预失败。' };
          setNotice(err.message || '发送干预失败。', 'error');
          return { ok: false, error: err };
        }
        if (state.flowsActiveRunId === runId) state.flowsActiveRun = res.value;
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '发送干预时通信失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.flowsIntervening = false;
          emit({ type: 'flows' });
        }
      }
    }

    async function stopFlowRun(runId) {
      const targetId = runId || state.flowsActiveRunId;
      if (!state.bridgeReady || !capabilities.tools || !targetId || state.flowsStopping) {
        return { ok: false, error: { code: 'unsupported', message: '当前无法停止运行。' } };
      }
      state.flowsStopping = true;
      emit({ type: 'flows' });
      try {
        const res = await bridge.tools.call({
          name: 'flows.stop',
          input: { runId: targetId, operationId: randomUUID() }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '停止运行失败。' };
          setNotice(err.message || '停止运行失败。', 'error');
          return { ok: false, error: err };
        }
        if (state.flowsActiveRunId === targetId) state.flowsActiveRun = res.value;
        setNotice('已停止流程运行', 'info');
        void loadFlowRuns({ templateId: state.flowsActiveTemplateId || undefined, silent: true });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '停止运行时通信失败。' };
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.flowsStopping = false;
          emit({ type: 'flows' });
        }
      }
    }

    function handleFlowsChangedEvent(ev) {
      if (destroyed || !capabilities.tools) return;
      if (activeTab().kind !== 'flows' && !state.flowsActiveRunId && state.flowsTemplates.length === 0) return;
      void loadFlowsTemplates({ silent: true });
      const runId = ev?.runId || ev?.input?.runId || ev?.value?.runId || '';
      if (activeTab().kind === 'flows' || state.flowsActiveRunId) {
        void loadFlowRuns({ templateId: state.flowsActiveTemplateId || undefined, silent: true });
        if (runId && runId === state.flowsActiveRunId) {
          void selectFlowRun(runId, { silent: true });
        }
      }
    }

    function closePluginWebView(tabId) {
      const entry = pluginWebTabsMap.get(tabId);
      if (!entry) return;
      pluginWebTabsMap.delete(tabId);
      browserTabsMap.delete(entry.browserId);
      if (capabilities.workspaceBrowser && entry.opened) {
        try {
          void Promise.resolve(bridge.workspace.browser({ id: entry.browserId, action: 'close' })).catch(() => {});
        } catch { /* ignore */ }
      }
    }

    function reconcilePluginWebViews() {
      for (const [tabId, entry] of [...pluginWebTabsMap.entries()]) {
        const plugin = state.plugins.find(p => p && p.id === entry.pluginId && p.enabled);
        const page = plugin && plugin.contributes && Array.isArray(plugin.contributes.pages)
          ? (plugin.contributes.pages.find(pg => pg.id === entry.pageId) || null)
          : null;
        const nextUrl = (plugin && page) ? fmt.pluginPageWebUrl(entry.pluginId, page) : '';
        if (!plugin || !nextUrl) {
          closePluginWebView(tabId);
        } else if (nextUrl !== entry.url) {
          closePluginWebView(tabId);
        }
      }
      const curTab = activeTab();
      if (curTab && curTab.kind === 'plugin') {
        void openPluginWebViewForTab(curTab);
      }
    }

    async function openPluginWebViewForTab(tab, { forceReload = false } = {}) {
      if (!state.bridgeReady || !capabilities.workspaceBrowser || !tab || tab.kind !== 'plugin') return null;
      const plugin = state.plugins.find(p => p && p.id === tab.pluginId && p.enabled);
      if (!plugin) return null;
      const pages = plugin.contributes && Array.isArray(plugin.contributes.pages) ? plugin.contributes.pages : [];
      const page = pages.find(pg => pg.id === tab.pageId) || null;
      const webUrl = fmt.pluginPageWebUrl(plugin.id, page);
      if (!webUrl) return null;

      const browserId = fmt.pluginPageBrowserId(plugin.id, page.id);
      const prev = pluginWebTabsMap.get(tab.id);
      if (prev && prev.opened && prev.url === webUrl && !prev.error && !forceReload) {
        return { ok: true, value: { id: browserId } };
      }

      const wasOpened = Boolean(prev && prev.opened);
      const action = wasOpened ? (prev.url === webUrl ? 'reload' : 'navigate') : 'open';
      const nextEntry = {
        browserId,
        pluginId: plugin.id,
        pageId: page.id,
        url: webUrl,
        title: (page.title || plugin.name || '插件页'),
        canBack: prev ? Boolean(prev.canBack) : false,
        canForward: prev ? Boolean(prev.canForward) : false,
        error: '',
        opened: wasOpened
      };
      pluginWebTabsMap.set(tab.id, nextEntry);
      browserTabsMap.set(browserId, {
        id: browserId,
        url: webUrl,
        title: nextEntry.title,
        canBack: nextEntry.canBack,
        canForward: nextEntry.canForward,
        error: '',
        opened: wasOpened
      });
      emit({ type: 'plugin-web', tabId: tab.id, browserId });

      try {
        const req = action === 'reload'
          ? { id: browserId, action: 'reload' }
          : { id: browserId, action, url: webUrl };
        const res = await bridge.workspace.browser(req);
        if (destroyed || !pluginWebTabsMap.has(tab.id)) return null;
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '无法打开插件网页。' };
          const cur = pluginWebTabsMap.get(tab.id) || nextEntry;
          pluginWebTabsMap.set(tab.id, { ...cur, opened: wasOpened, error: err.message });
          const curBrowser = browserTabsMap.get(browserId);
          if (curBrowser) browserTabsMap.set(browserId, { ...curBrowser, opened: wasOpened, error: err.message });
          emit({ type: 'plugin-web', tabId: tab.id, browserId });
          return { ok: false, error: err };
        }
        const cur = pluginWebTabsMap.get(tab.id) || nextEntry;
        pluginWebTabsMap.set(tab.id, { ...cur, opened: true, error: '' });
        const curBrowser = browserTabsMap.get(browserId);
        if (curBrowser) browserTabsMap.set(browserId, { ...curBrowser, opened: true, error: '' });
        emit({ type: 'plugin-web', tabId: tab.id, browserId });
        return res;
      } catch {
        if (destroyed || !pluginWebTabsMap.has(tab.id)) return null;
        const err = { code: 'internal', message: '打开插件网页时与桌面宿主通信失败。' };
        const cur = pluginWebTabsMap.get(tab.id) || nextEntry;
        pluginWebTabsMap.set(tab.id, { ...cur, opened: wasOpened, error: err.message });
        const curBrowser = browserTabsMap.get(browserId);
        if (curBrowser) browserTabsMap.set(browserId, { ...curBrowser, opened: wasOpened, error: err.message });
        emit({ type: 'plugin-web', tabId: tab.id, browserId });
        return { ok: false, error: err };
      }
    }

    async function controlPluginWeb(tabId, action) {
      if (!state.bridgeReady || !capabilities.workspaceBrowser || !tabId) return null;
      const tab = state.tabs.find(t => t.id === tabId && t.kind === 'plugin');
      if (!tab) return null;
      if (action === 'retry') {
        const prev = pluginWebTabsMap.get(tabId);
        if (prev && prev.opened) {
          closePluginWebView(tabId);
        }
        return openPluginWebViewForTab(tab, { forceReload: true });
      }
      const entry = pluginWebTabsMap.get(tabId);
      if (!entry || !entry.opened) return null;
      if (!['back', 'forward', 'reload'].includes(action)) return null;
      if (action === 'reload' && entry.error) {
        return openPluginWebViewForTab(tab, { forceReload: true });
      }
      return controlBrowser(entry.browserId, action);
    }

    function openPluginPageTab(pluginId, pageId) {
      const plugin = state.plugins.find(p => p.id === pluginId && p.enabled);
      if (!plugin) return false;
      const pages = plugin.contributes && Array.isArray(plugin.contributes.pages) ? plugin.contributes.pages : [];
      const page = (pageId ? pages.find(pg => pg.id === pageId) : pages[0]) || null;
      if (!page) return false;
      const tabId = makeTabKey('plugin', plugin.id, page.id);
      const tab = {
        id: tabId,
        kind: 'plugin',
        pluginId: plugin.id,
        pageId: page.id,
        title: page.title || plugin.name
      };
      ensureTab(tab);
      state.activeTabId = tabId;
      emit({ type: 'route' });
      void openPluginWebViewForTab(tab);
      return true;
    }

    async function togglePluginEnabled(pluginId, enable) {
      if (!state.bridgeReady || !capabilities.tools || !pluginId || pluginBusyIds.has(pluginId)) {
        return { ok: false, error: { code: 'unsupported', message: '当前无法切换插件状态。' } };
      }
      pluginBusyIds.add(pluginId);
      state.pluginsError = null;
      emit({ type: 'plugins' });
      try {
        const res = await bridge.tools.call({
          name: enable ? 'plugins.enable' : 'plugins.disable',
          input: { id: pluginId }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: enable ? '启用插件失败。' : '停用插件失败。' };
          state.pluginsError = err;
          return { ok: false, error: err };
        }
        await loadPlugins({ silent: true });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '切换插件状态时通信失败。' };
        state.pluginsError = err;
        return { ok: false, error: err };
      } finally {
        pluginBusyIds.delete(pluginId);
        if (!destroyed) emit({ type: 'plugins' });
      }
    }

    async function runPluginAction(pluginId, action) {
      if (!state.bridgeReady || !capabilities.tools || !pluginId || !action) {
        return { ok: false, error: { code: 'unsupported', message: '当前无法执行插件动作。' } };
      }
      const plugin = state.plugins.find(p => p.id === pluginId && p.enabled);
      if (!plugin) {
        return { ok: false, error: { code: 'denied', message: '插件未启用，无法执行动作。' } };
      }
      if (pluginBusyIds.has(pluginId)) {
        return { ok: false, error: { code: 'busy', message: '插件正在执行中，请稍候。' } };
      }
      pluginBusyIds.add(pluginId);
      emit({ type: 'plugin-run', pluginId });
      try {
        const res = await bridge.tools.call({
          name: 'plugins.run',
          input: { id: pluginId, action }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok) {
          const err = (res && res.error) || { code: 'internal', message: '执行插件动作失败。' };
          pluginActionResults.set(pluginId, { action, ok: false, text: '', error: err.message });
          setNotice(err.message, 'error');
          return { ok: false, error: err };
        }
        const formatted = fmt.formatPluginResult(res.value ? res.value.result : res.value);
        pluginActionResults.set(pluginId, { action, ok: true, text: formatted, error: '' });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '执行插件动作时通信失败。' };
        pluginActionResults.set(pluginId, { action, ok: false, text: '', error: err.message });
        setNotice(err.message, 'error');
        return { ok: false, error: err };
      } finally {
        pluginBusyIds.delete(pluginId);
        if (!destroyed) emit({ type: 'plugin-run', pluginId });
      }
    }

    // ---- Generic Plugin Settings (plugins.settings.get / set) & File Actions (plugins.runFileAction / fileResult) ----
    async function loadPluginSettings(pluginId, { silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !pluginId) return null;
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (!toolNames.has('plugins.settings.get')) return null;

      const ticket = (pluginSettingsTicketById.get(pluginId) || 0) + 1;
      pluginSettingsTicketById.set(pluginId, ticket);
      const prev = pluginSettingsMap.get(pluginId) || { values: {}, loaded: false, loading: false, savingKey: '', error: null };
      if (!silent) {
        pluginSettingsMap.set(pluginId, { ...prev, loading: true, error: null });
        emit({ type: 'plugin-settings', pluginId });
      }
      try {
        const res = await bridge.tools.call({ name: 'plugins.settings.get', input: { id: pluginId } });
        if (destroyed || ticket !== pluginSettingsTicketById.get(pluginId)) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取插件配置。' };
          if (!silent) {
            pluginSettingsMap.set(pluginId, { ...prev, loading: false, error: err });
            emit({ type: 'plugin-settings', pluginId });
          }
          return { ok: false, error: err };
        }
        const values = fmt.normalizePluginSettingsValues(res.value.values);
        pluginSettingsMap.set(pluginId, { values, loaded: true, loading: false, savingKey: '', error: null });
        for (const slot of Object.values(values)) {
          if (slot && slot.providerId && capabilities.providerModels && !modelCache.has(slot.providerId) && isProviderChatReady(slot.providerId)) {
            void loadProviderModels(slot.providerId);
          }
        }
        emit({ type: 'plugin-settings', pluginId });
        return res;
      } catch {
        if (destroyed || ticket !== pluginSettingsTicketById.get(pluginId)) return null;
        const err = { code: 'internal', message: '读取插件配置时与桌面宿主通信失败。' };
        if (!silent) {
          pluginSettingsMap.set(pluginId, { ...prev, loading: false, error: err });
          emit({ type: 'plugin-settings', pluginId });
        }
        return { ok: false, error: err };
      }
    }

    async function setPluginSetting({ pluginId, key, value } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !pluginId || !key) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持修改插件配置。' } };
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (!toolNames.has('plugins.settings.set')) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持修改插件配置。' } };
      }
      const prev = pluginSettingsMap.get(pluginId) || { values: {}, loaded: false, loading: false, savingKey: '', error: null };
      if (prev.savingKey) {
        return { ok: false, error: { code: 'busy', message: '正在保存插件配置，请稍候。' } };
      }

      let normalizedValue = null;
      if (value !== null && value !== undefined) {
        const pid = typeof value.providerId === 'string' ? value.providerId.trim() : '';
        if (!pid) {
          normalizedValue = null;
        } else {
          if (!isProviderChatReady(pid)) {
            const err = { code: 'unsupported', message: '所选客户端当前不可用，请重新选择或恢复默认。' };
            pluginSettingsMap.set(pluginId, { ...prev, error: err });
            emit({ type: 'plugin-settings', pluginId });
            return { ok: false, error: err };
          }
          const mod = typeof value.model === 'string' && value.model.trim() ? value.model.trim() : null;
          normalizedValue = mod ? { providerId: pid, model: mod } : { providerId: pid, model: null };
        }
      }

      pluginSettingsMap.set(pluginId, { ...prev, savingKey: key, error: null });
      emit({ type: 'plugin-settings', pluginId });
      try {
        const res = await bridge.tools.call({
          name: 'plugins.settings.set',
          input: { id: pluginId, key, value: normalizedValue }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '保存插件配置失败。' };
          pluginSettingsMap.set(pluginId, { ...prev, savingKey: '', error: err });
          emit({ type: 'plugin-settings', pluginId });
          return { ok: false, error: err };
        }
        const values = fmt.normalizePluginSettingsValues(res.value.values);
        pluginSettingsMap.set(pluginId, { values, loaded: true, loading: false, savingKey: '', error: null });
        emit({ type: 'plugin-settings', pluginId });
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '保存插件配置时与桌面宿主通信失败。' };
        pluginSettingsMap.set(pluginId, { ...prev, savingKey: '', error: err });
        emit({ type: 'plugin-settings', pluginId });
        return { ok: false, error: err };
      }
    }

    function setFileActionPanelOpen(open) {
      const next = Boolean(open);
      if (state.fileActionPanelOpen === next) return;
      state.fileActionPanelOpen = next;
      emit({ type: 'file-action-panel' });
    }

    function cancelPluginFileAction({ closePanel = false } = {}) {
      resetFileActionState({ closePanel });
      emit({ type: 'file-action' });
    }

    async function pollPluginFileResult({ quiet = false } = {}) {
      const run = state.fileActionRun;
      if (!state.bridgeReady || !capabilities.tools || !run || !run.operationId) return null;
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (!toolNames.has('plugins.fileResult')) return null;
      if (run.checking) return null;

      const ticket = fileActionTicket;
      const contextId = run.contextId;
      const pluginId = run.pluginId;
      const operationId = run.operationId;
      state.fileActionRun = { ...run, checking: true };
      if (!quiet) emit({ type: 'file-action' });

      try {
        const res = await bridge.tools.call({
          name: 'plugins.fileResult',
          input: { id: pluginId, operationId }
        });
        if (destroyed || ticket !== fileActionTicket || contextId !== state.filesPreviewContextId) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '读取插件执行结果失败。' };
          if (err.code === 'notFound' || err.code === 'denied' || err.code === 'unsupported' || err.code === 'invalid') {
            state.fileActionRun = { ...state.fileActionRun, checking: false, state: 'failed', error: err };
          } else {
            state.fileActionRun = { ...state.fileActionRun, checking: false };
          }
          emit({ type: 'file-action' });
          return { ok: false, error: err };
        }
        const v = res.value;
        const nextState = ['pending', 'running', 'completed', 'failed', 'interrupted', 'cancelled'].includes(v.state)
          ? v.state
          : 'running';
        state.fileActionRun = {
          ...state.fileActionRun,
          checking: false,
          sessionId: (typeof v.sessionId === 'string' && v.sessionId) ? v.sessionId : state.fileActionRun.sessionId,
          operationId: (typeof v.operationId === 'string' && v.operationId) ? v.operationId : operationId,
          state: nextState,
          answer: typeof v.answer === 'string' ? v.answer : state.fileActionRun.answer,
          error: v.error || null
        };
        emit({ type: 'file-action' });
        return res;
      } catch {
        if (destroyed || ticket !== fileActionTicket || contextId !== state.filesPreviewContextId) return null;
        state.fileActionRun = { ...state.fileActionRun, checking: false };
        emit({ type: 'file-action' });
        return { ok: false, error: { code: 'internal', message: '查询插件结果时通信失败。' } };
      }
    }

    async function runPluginFileAction({ pluginId, actionId } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !pluginId || !actionId) {
        return { ok: false, error: { code: 'unsupported', message: '当前无法执行文件动作。' } };
      }
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      if (!toolNames.has('plugins.runFileAction')) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持文件插件动作。' } };
      }
      const contextId = state.filesPreviewContextId;
      if (!contextId || (state.filesPreviewKind !== 'text' && state.filesPreviewKind !== 'markdown')) {
        return { ok: false, error: { code: 'unsupported', message: '当前预览不是可总结的文本文件。' } };
      }
      const plugin = state.plugins.find(p => p && p.id === pluginId && p.enabled);
      const actionDef = plugin && plugin.contributes && Array.isArray(plugin.contributes.fileActions)
        ? plugin.contributes.fileActions.find(a => a && a.id === actionId && a.for === 'text')
        : null;
      if (!plugin || !actionDef) {
        return { ok: false, error: { code: 'denied', message: '该插件未启用或不支持当前文件动作。' } };
      }

      // Duplicate-click guard: never double-send while submitting or running for same (contextId, plugin, action)
      const curRun = state.fileActionRun;
      if (
        curRun &&
        curRun.contextId === contextId &&
        curRun.pluginId === pluginId &&
        curRun.actionId === actionId &&
        (curRun.state === 'submitting' || curRun.state === 'running' || curRun.state === 'pending')
      ) {
        return { ok: true, duplicate: true, value: { result: { sessionId: curRun.sessionId, operationId: curRun.operationId } } };
      }

      const opKey = contextId + '\0' + pluginId + '\0' + actionId;
      const operationId = fileActionPendingOps.get(opKey) || randomUUID();
      fileActionPendingOps.set(opKey, operationId);

      const ticket = ++fileActionTicket;
      state.fileActionPanelOpen = true;
      state.fileActionRun = {
        pluginId,
        pluginName: plugin.name || plugin.id,
        actionId,
        actionTitle: actionDef.title || actionId,
        contextId,
        operationId,
        sessionId: '',
        state: 'submitting',
        answer: '',
        error: null,
        truncated: false,
        providerId: '',
        model: null,
        checking: false
      };
      emit({ type: 'file-action' });

      try {
        // Strictly send ONLY { id, action, contextId, operationId } — NEVER file text or path from renderer!
        const res = await bridge.tools.call({
          name: 'plugins.runFileAction',
          input: { id: pluginId, action: actionId, contextId, operationId }
        });
        if (destroyed || ticket !== fileActionTicket || contextId !== state.filesPreviewContextId) {
          return { ok: false, error: { code: 'interrupted', message: '已切换文件或取消当前操作。' } };
        }
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '执行文件插件动作失败。' };
          if (err.code !== 'internal') {
            fileActionPendingOps.delete(opKey);
          }
          state.fileActionRun = {
            ...state.fileActionRun,
            state: err.code === 'cancelled' ? 'cancelled' : 'failed',
            error: err
          };
          emit({ type: 'file-action' });
          return { ok: false, error: err };
        }

        fileActionPendingOps.delete(opKey);
        const v = res.value;
        const resultObj = (v.result && typeof v.result === 'object') ? v.result : {};
        const returnedOpId = (typeof resultObj.operationId === 'string' && resultObj.operationId) ? resultObj.operationId : operationId;
        const returnedSessionId = (typeof resultObj.sessionId === 'string' && resultObj.sessionId) ? resultObj.sessionId : '';
        state.fileActionRun = {
          ...state.fileActionRun,
          operationId: returnedOpId,
          sessionId: returnedSessionId,
          state: 'running',
          truncated: Boolean(v.truncated),
          providerId: typeof v.providerId === 'string' ? v.providerId : '',
          model: typeof v.model === 'string' && v.model.trim() ? v.model.trim() : null,
          error: null
        };
        emit({ type: 'file-action' });
        if (toolNames.has('plugins.fileResult')) {
          void pollPluginFileResult({ quiet: true });
        }
        return res;
      } catch {
        if (destroyed || ticket !== fileActionTicket || contextId !== state.filesPreviewContextId) {
          return { ok: false, error: { code: 'interrupted', message: '已切换文件或取消当前操作。' } };
        }
        const err = { code: 'internal', message: '执行文件动作时与桌面宿主通信失败，可点击重试（沿用同一请求编号）。' };
        state.fileActionRun = {
          ...state.fileActionRun,
          state: 'failed',
          error: err
        };
        emit({ type: 'file-action' });
        return { ok: false, error: err };
      }
    }

    // ---- Settings Default Models, Link Opening Preferences & Operator File Access ----
    async function loadFileAccess({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.workspaceFileAccess) return null;
      const ticket = ++fileAccessTicket;
      if (!silent) state.fileAccessLoading = true;
      if (!silent) state.fileAccessError = null;
      emit({ type: 'file-access' });
      try {
        const res = await bridge.workspace.fileAccess();
        if (destroyed || ticket !== fileAccessTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取本机文件只读访问状态。' };
          if (!silent) state.fileAccessError = err;
          return { ok: false, error: err };
        }
        state.fileAccessMode = fmt.normalizeFileAccessMode(res.value.mode);
        state.fileAccessLoaded = true;
        state.fileAccessError = null;
        return res;
      } catch {
        if (destroyed || ticket !== fileAccessTicket) return null;
        const err = { code: 'internal', message: '读取本机文件只读访问状态时通信失败。' };
        if (!silent) state.fileAccessError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === fileAccessTicket) {
          state.fileAccessLoading = false;
          emit({ type: 'file-access' });
        }
      }
    }

    async function configureFileAccess(action) {
      if (!state.bridgeReady || !capabilities.workspaceFileAccess) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持本机文件只读访问授权。' } };
      }
      if (action !== 'request' && action !== 'revoke') {
        return { ok: false, error: { code: 'invalid', message: '无效的文件访问操作。' } };
      }
      if (state.fileAccessSaving) {
        return { ok: false, error: { code: 'busy', message: '正在处理文件访问授权，请稍候。' } };
      }
      state.fileAccessSaving = action;
      state.fileAccessError = null;
      emit({ type: 'file-access' });
      try {
        const res = await bridge.workspace.configureFileAccess({ action });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: action === 'revoke' ? '撤销本机文件访问授权失败。' : '申请本机文件访问授权失败。' };
          if (err.code === 'cancelled') {
            state.fileAccessError = null;
            void loadFileAccess({ silent: true });
          } else {
            state.fileAccessError = err;
          }
          return { ok: false, error: err };
        }
        state.fileAccessMode = fmt.normalizeFileAccessMode(res.value.mode);
        state.filesComputerMode = state.fileAccessMode;
        state.fileAccessLoaded = true;
        state.fileAccessError = null;
        if (action === 'revoke' && state.filesRoot) {
          const scope = await verifyFilesRootScope(state.filesRoot.rootId);
          if (!destroyed && scope.checked && !scope.valid) {
            invalidateFilesRoot();
          }
        }
        if (!destroyed && hasFilesComputerTool()) {
          void loadFilesComputer({ silent: true });
        }
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '更新本机文件访问授权时与桌面宿主通信失败。' };
        state.fileAccessError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.fileAccessSaving = '';
          emit({ type: 'file-access' });
        }
      }
    }

    function openSettingsTab() {
      ensureTab({ id: 'settings', kind: 'settings', title: '设置' });
      state.activeTabId = 'settings';
      emit({ type: 'route' });
      if (capabilities.tools) {
        const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
        if (!state.settingsLoading && (toolNames.size === 0 || toolNames.has('settings.models.get'))) {
          void loadSettingsModels({ silent: state.settingsLoaded });
        }
        if (!state.openingPrefsLoading && (toolNames.size === 0 || toolNames.has('settings.opening.get'))) {
          void loadOpeningPrefs({ silent: state.openingPrefsLoaded });
        }
      }
      if (capabilities.workspaceFileAccess && !state.fileAccessLoading) {
        void loadFileAccess({ silent: state.fileAccessLoaded });
      }
      if (capabilities.codexAccounts && !state.codexProfilesLoading) {
        void loadCodexProfiles({ silent: state.codexProfilesLoaded });
      }
      if (capabilities.codexFactorySwitch && !state.codexFactoryLoading) {
        void loadCodexFactoryStatus({ silent: state.codexFactoryLoaded });
      }
    }

    async function loadCodexProfiles({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.codexAccounts) return null;
      const ticket = ++codexProfilesTicket;
      if (!silent) state.codexProfilesLoading = true;
      if (!silent) state.codexProfilesError = null;
      emit({ type: 'codex-profiles' });
      try {
        const res = await bridge.accounts.profiles();
        if (destroyed || ticket !== codexProfilesTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取 Codex 账号列表。' };
          state.codexProfilesError = err;
          return { ok: false, error: err };
        }
        state.codexProfiles = fmt.normalizeCodexProfiles(res.value);
        state.codexProfilesLoaded = true;
        state.codexProfilesError = null;
        return { ok: true, value: state.codexProfiles };
      } catch (e) {
        if (destroyed || ticket !== codexProfilesTicket) return null;
        const err = { code: 'internal', message: (e && e.message) || '无法读取 Codex 账号列表。' };
        state.codexProfilesError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === codexProfilesTicket) {
          state.codexProfilesLoading = false;
          emit({ type: 'codex-profiles' });
        }
      }
    }

    async function setDefaultCodexProfile(id) {
      if (!state.bridgeReady || !capabilities.codexAccounts) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主暂不支持多账号设置。' } };
      }
      const trimmed = typeof id === 'string' ? id.trim() : '';
      if (!trimmed) {
        return { ok: false, error: { code: 'invalid', message: '请选择有效的 Codex 账号。' } };
      }
      if (state.codexProfilesSavingId) {
        return { ok: false, error: { code: 'busy', message: '正在保存默认账号，请稍候。' } };
      }
      state.codexProfilesSavingId = trimmed;
      state.codexProfilesError = null;
      emit({ type: 'codex-profiles' });
      try {
        const res = await bridge.accounts.setDefault({ id: trimmed });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '切换默认 Codex 账号失败。' };
          state.codexProfilesError = err;
          return { ok: false, error: err };
        }
        state.codexProfiles = fmt.normalizeCodexProfiles(res.value);
        state.codexProfilesLoaded = true;
        state.codexProfilesError = null;
        return { ok: true, value: state.codexProfiles };
      } catch (e) {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: (e && e.message) || '切换默认 Codex 账号失败。' };
        state.codexProfilesError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.codexProfilesSavingId = '';
          emit({ type: 'codex-profiles' });
        }
      }
    }

    async function loadCodexProfileQuota(id, { silent = false } = {}) {
      if (!state.bridgeReady || !(capabilities.codexAccounts || typeof bridge?.accounts?.profileQuota === 'function')) return null;
      const trimmed = typeof id === 'string' ? id.trim() : '';
      if (!trimmed) return null;
      const ticket = (codexProfileQuotaTickets.get(trimmed) || 0) + 1;
      codexProfileQuotaTickets.set(trimmed, ticket);
      const prev = codexProfileQuotas.get(trimmed) || { loading: false, data: null, error: null, observedAt: 0 };
      if (!silent || !prev.data) {
        codexProfileQuotas.set(trimmed, { ...prev, loading: true, error: null });
        emit({ type: 'codex-profile-quota', id: trimmed });
      }
      try {
        const res = await bridge.accounts.profileQuota({ id: trimmed });
        if (destroyed || codexProfileQuotaTickets.get(trimmed) !== ticket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '暂时无法读取该账号额度。' };
          codexProfileQuotas.set(trimmed, { loading: false, data: prev.data, error: err, observedAt: prev.observedAt });
          emit({ type: 'codex-profile-quota', id: trimmed });
          return { ok: false, error: err };
        }
        const normalized = fmt.normalizeCodexProfileQuota(res.value);
        codexProfileQuotas.set(trimmed, { loading: false, data: normalized, error: null, observedAt: Date.now() });
        emit({ type: 'codex-profile-quota', id: trimmed });
        return { ok: true, value: normalized };
      } catch (e) {
        if (destroyed || codexProfileQuotaTickets.get(trimmed) !== ticket) return null;
        const err = { code: 'internal', message: (e && e.message) || '暂时无法读取该账号额度。' };
        codexProfileQuotas.set(trimmed, { loading: false, data: prev.data, error: err, observedAt: prev.observedAt });
        emit({ type: 'codex-profile-quota', id: trimmed });
        return { ok: false, error: err };
      }
    }

    async function loginCodexProfile(input = {}) {
      if (!state.bridgeReady || !capabilities.codexAccountLogin) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主暂不支持在此直接登录。' } };
      }
      if (state.codexLoginPending) {
        return { ok: false, error: { code: 'busy', message: '已有登录流程正在浏览器中进行，请先完成或取消。' } };
      }

      const rawId = typeof input.id === 'string' ? input.id.trim() : '';
      let payload;
      let pendingMeta;
      if (rawId) {
        if (fmt.isBuiltinCodexProfileId(rawId)) {
          const err = { code: 'denied', message: '内置账号不支持在此重新登录。' };
          state.codexLoginError = err;
          emit({ type: 'codex-profiles' });
          return { ok: false, error: err };
        }
        const existing = state.codexProfiles.items.find(x => x && x.id === rawId);
        if (existing && (existing.builtin || existing.external || existing.canLogin === false || existing.kind === 'builtin' || existing.kind === 'external' || existing.source === 'builtin' || existing.source === 'external')) {
          const err = { code: 'denied', message: '该账号不支持在此重新登录。' };
          state.codexLoginError = err;
          emit({ type: 'codex-profiles' });
          return { ok: false, error: err };
        }
        payload = { id: rawId };
        pendingMeta = { mode: 'existing', id: rawId, label: (existing && existing.label) || rawId };
      } else {
        const check = fmt.validateCodexAccountLabel(input.label);
        if (!check.ok) {
          const err = { code: 'invalid', message: check.error };
          state.codexLoginError = err;
          emit({ type: 'codex-profiles' });
          return { ok: false, error: err };
        }
        payload = { label: check.trimmed };
        pendingMeta = { mode: 'create', id: '', label: check.trimmed };
      }

      state.codexLoginPending = pendingMeta;
      state.codexLoginError = null;
      state.codexLoginNotice = '';
      emit({ type: 'codex-profiles' });
      try {
        const res = await bridge.accounts.login(payload);
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '登录未完成，可重试。' };
          state.codexLoginError = err;
          return { ok: false, error: err };
        }
        const logged = res.value;
        const loggedId = typeof logged.id === 'string' ? logged.id.trim() : rawId;
        const loggedLabel = (typeof logged.label === 'string' && logged.label.trim()) ? logged.label.trim() : pendingMeta.label;
        if (loggedId && logged.state === 'available') {
          codexProfileQuotas.set(loggedId, {
            loading: false,
            data: { state: 'available', windows: [] },
            error: null,
            observedAt: Date.now()
          });
        }
        state.codexLoginError = null;
        state.codexLoginNotice = '已完成「' + loggedLabel + '」登录。';
        await loadCodexProfiles({ silent: true });
        return { ok: true, value: logged };
      } catch (e) {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: (e && e.message) || '登录未完成，可重试。' };
        state.codexLoginError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.codexLoginPending = null;
          emit({ type: 'codex-profiles' });
        }
      }
    }

    function syncSessionCodexAccount(targetId, accountId) {
      if (!targetId || !accountId) return;
      if (sessionMap.has(targetId)) {
        const cur = sessionMap.get(targetId);
        if (cur && cur.codexAccount !== accountId) {
          const updated = { ...cur, codexAccount: accountId };
          sessionMap.set(targetId, updated);
          state.sessions = sortSummaries(sessionMap);
          if (state.activeSession && state.activeSession.id === targetId) {
            state.activeSession = updated;
          }
        }
      } else if (state.activeSession && state.activeSession.id === targetId && state.activeSession.codexAccount !== accountId) {
        state.activeSession = { ...state.activeSession, codexAccount: accountId };
      }
    }

    async function loadCodexAccountBinding(kind, id, { silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.codexAccountSwitch) return null;
      if ((kind !== 'session' && kind !== 'employee') || typeof id !== 'string' || !id.trim()) return null;
      const targetId = id.trim();
      const key = kind + ':' + targetId;
      const ticket = (codexAccountBindingTickets.get(key) || 0) + 1;
      codexAccountBindingTickets.set(key, ticket);
      const prev = codexAccountBindings.get(key) || { loading: false, switching: false, data: null, error: null, notice: '' };
      if (!silent || !prev.data) {
        codexAccountBindings.set(key, { ...prev, loading: true, error: null, notice: silent ? prev.notice : '' });
        emit({ type: 'codex-binding', kind, id: targetId });
      }
      try {
        const res = await bridge.accounts.binding({ kind, id: targetId });
        if (destroyed || codexAccountBindingTickets.get(key) !== ticket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取当前账号绑定状态。' };
          codexAccountBindings.set(key, { loading: false, switching: false, data: prev.data, error: err, notice: '' });
          emit({ type: 'codex-binding', kind, id: targetId });
          return { ok: false, error: err };
        }
        const normalized = fmt.normalizeCodexAccountBinding(res.value);
        codexAccountBindings.set(key, { loading: false, switching: false, data: normalized, error: null, notice: '' });
        if (kind === 'session' && normalized.accountId) {
          syncSessionCodexAccount(targetId, normalized.accountId);
        }
        emit({ type: 'codex-binding', kind, id: targetId });
        return { ok: true, value: normalized };
      } catch (e) {
        if (destroyed || codexAccountBindingTickets.get(key) !== ticket) return null;
        const err = { code: 'internal', message: (e && e.message) || '无法读取当前账号绑定状态。' };
        codexAccountBindings.set(key, { loading: false, switching: false, data: prev.data, error: err, notice: '' });
        emit({ type: 'codex-binding', kind, id: targetId });
        return { ok: false, error: err };
      }
    }

    async function switchCodexAccount({ kind, id, accountId, expected } = {}) {
      if (!state.bridgeReady || !capabilities.codexAccountSwitch) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主暂不支持会话/员工切号。' } };
      }
      if ((kind !== 'session' && kind !== 'employee') || typeof id !== 'string' || !id.trim()) {
        return { ok: false, error: { code: 'invalid', message: '缺少有效的切换目标。' } };
      }
      const targetId = id.trim();
      const targetAccount = typeof accountId === 'string' ? accountId.trim() : '';
      if (!targetAccount || typeof expected !== 'string' || !expected) {
        return { ok: false, error: { code: 'invalid', message: '账号状态已过期，请先刷新后再切换。' } };
      }
      const key = kind + ':' + targetId;
      const prev = codexAccountBindings.get(key) || { loading: false, switching: false, followSaving: false, data: null, error: null, notice: '' };
      if (prev.switching || prev.followSaving) {
        return { ok: false, error: { code: 'busy', message: '正在切换账号，请稍候。' } };
      }
      codexAccountBindings.set(key, { ...prev, switching: true, error: null, notice: '' });
      emit({ type: 'codex-binding', kind, id: targetId });
      try {
        const res = await bridge.accounts.switch({ kind, id: targetId, accountId: targetAccount, expected });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '切换账号失败。' };
          codexAccountBindings.set(key, { ...prev, switching: false, error: err, notice: '' });
          emit({ type: 'codex-binding', kind, id: targetId });
          return { ok: false, error: err };
        }
        const normalized = fmt.normalizeCodexAccountBinding(res.value);
        const matched = normalized.items.find(x => x.id === normalized.accountId);
        const label = (matched && matched.label) || normalized.accountId || targetAccount;
        codexAccountBindings.set(key, {
          loading: false,
          switching: false,
          followSaving: false,
          data: normalized,
          error: null,
          notice: '已切至「' + label + '」，下一条消息生效。'
        });
        if (kind === 'session' && normalized.accountId) {
          syncSessionCodexAccount(targetId, normalized.accountId);
        }
        emit({ type: 'codex-binding', kind, id: targetId });
        return { ok: true, value: normalized };
      } catch (e) {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: (e && e.message) || '切换账号失败。' };
        codexAccountBindings.set(key, { ...prev, switching: false, error: err, notice: '' });
        emit({ type: 'codex-binding', kind, id: targetId });
        return { ok: false, error: err };
      }
    }

    function clearStaleCodexAccountBindings() {
      codexAccountBindings.clear();
      for (const key of codexAccountBindingTickets.keys()) {
        codexAccountBindingTickets.set(key, (codexAccountBindingTickets.get(key) || 0) + 1);
      }
    }

    async function setCodexAccountFollow({ kind, id, expected, follow } = {}) {
      if (!state.bridgeReady || !capabilities.codexAccountFollow) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主暂不支持跟随全厂策略。' } };
      }
      if ((kind !== 'session' && kind !== 'employee') || typeof id !== 'string' || !id.trim()) {
        return { ok: false, error: { code: 'invalid', message: '缺少有效的目标对象。' } };
      }
      if (typeof follow !== 'boolean') {
        return { ok: false, error: { code: 'invalid', message: '无效的跟随策略。' } };
      }
      const targetId = id.trim();
      if (typeof expected !== 'string' || !expected) {
        return { ok: false, error: { code: 'invalid', message: '账号状态已过期，请先刷新后再试。' } };
      }
      const key = kind + ':' + targetId;
      const prev = codexAccountBindings.get(key) || { loading: false, switching: false, followSaving: false, data: null, error: null, notice: '' };
      if (prev.switching || prev.followSaving) {
        return { ok: false, error: { code: 'busy', message: '正在更新账号策略，请稍候。' } };
      }
      codexAccountBindings.set(key, { ...prev, followSaving: true, error: null, notice: '' });
      emit({ type: 'codex-binding', kind, id: targetId });
      try {
        const res = await bridge.accounts.setFollow({ kind, id: targetId, expected, follow });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '更新跟随策略失败。' };
          codexAccountBindings.set(key, { ...prev, followSaving: false, error: err, notice: '' });
          emit({ type: 'codex-binding', kind, id: targetId });
          return { ok: false, error: err };
        }
        const normalized = fmt.normalizeCodexAccountBinding(res.value);
        let notice = '';
        if (normalized.follow === true) {
          if (normalized.factoryAccountId) {
            const matched = normalized.items.find(x => x.id === (normalized.accountId || normalized.factoryAccountId));
            const label = (matched && matched.label) || normalized.accountId || normalized.factoryAccountId;
            notice = normalized.accountId === normalized.factoryAccountId
              ? ('已设为跟随全厂（' + label + '），下一条消息生效。')
              : '已设为跟随全厂，空闲后自动同步至全厂账号。';
          } else {
            notice = '已设为跟随全厂（全厂暂未指定账号）。';
          }
        } else {
          notice = '已固定当前账号，不随全厂切换。';
        }
        codexAccountBindings.set(key, {
          loading: false,
          switching: false,
          followSaving: false,
          data: normalized,
          error: null,
          notice
        });
        if (kind === 'session' && normalized.accountId) {
          syncSessionCodexAccount(targetId, normalized.accountId);
        }
        emit({ type: 'codex-binding', kind, id: targetId });
        return { ok: true, value: normalized };
      } catch (e) {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: (e && e.message) || '更新跟随策略失败。' };
        codexAccountBindings.set(key, { ...prev, followSaving: false, error: err, notice: '' });
        emit({ type: 'codex-binding', kind, id: targetId });
        return { ok: false, error: err };
      }
    }

    async function loadCodexFactoryStatus({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.codexFactorySwitch) return null;
      const ticket = ++codexFactoryTicket;
      if (!silent) {
        state.codexFactoryLoading = true;
        state.codexFactoryError = null;
        emit({ type: 'codex-factory' });
      }
      try {
        const res = await bridge.accounts.factoryStatus({});
        if (destroyed || ticket !== codexFactoryTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取全厂切换状态。' };
          state.codexFactoryError = err;
          return { ok: false, error: err };
        }
        const prev = state.codexFactoryStatus;
        const next = fmt.normalizeCodexFactoryStatus(res.value);
        state.codexFactoryStatus = next;
        state.codexFactoryLoaded = true;
        state.codexFactoryError = null;
        const progressed = Boolean(
          prev && (
            prev.accountId !== next.accountId ||
            prev.applied !== next.applied ||
            (prev.running && !next.running)
          )
        );
        if (progressed) {
          clearStaleCodexAccountBindings();
        }
        if (prev && ((prev.running && !next.running) || prev.accountId !== next.accountId)) {
          if (capabilities.codexAccounts && !state.codexProfilesLoading) {
            void loadCodexProfiles({ silent: true });
          }
          if (prev.running && !next.running) {
            const matched = next.items.find(x => x.id === next.accountId);
            const label = (matched && matched.label) || next.accountId || '';
            state.codexFactoryNotice = next.failed > 0
              ? ('全厂切换已结束，有 ' + next.failed + ' 项失败可重试。')
              : (label ? ('全厂已同步至「' + label + '」。') : '全厂切换已完成。');
          }
        }
        return { ok: true, value: next };
      } catch (e) {
        if (destroyed || ticket !== codexFactoryTicket) return null;
        const err = { code: 'internal', message: (e && e.message) || '无法读取全厂切换状态。' };
        state.codexFactoryError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === codexFactoryTicket) {
          state.codexFactoryLoading = false;
          emit({ type: 'codex-factory' });
        }
      }
    }

    async function switchCodexFactory({ accountId, expected } = {}) {
      if (!state.bridgeReady || !capabilities.codexFactorySwitch) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主暂不支持全厂切换。' } };
      }
      const targetAccount = typeof accountId === 'string' ? accountId.trim() : '';
      if (!targetAccount) {
        return { ok: false, error: { code: 'invalid', message: '请选择目标 Codex 账号。' } };
      }
      if (typeof expected !== 'string' || !expected) {
        return { ok: false, error: { code: 'invalid', message: '全厂状态已过期，请先刷新后再切换。' } };
      }
      if (state.codexFactorySwitching) {
        return { ok: false, error: { code: 'busy', message: '正在提交全厂切换，请稍候。' } };
      }
      state.codexFactorySwitching = true;
      state.codexFactoryError = null;
      state.codexFactoryNotice = '';
      emit({ type: 'codex-factory' });
      try {
        const res = await bridge.accounts.switchFactory({ accountId: targetAccount, expected });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '发起全厂切换失败。' };
          state.codexFactoryError = err;
          return { ok: false, error: err };
        }
        const next = fmt.normalizeCodexFactoryStatus(res.value);
        state.codexFactoryStatus = next;
        state.codexFactoryLoaded = true;
        state.codexFactoryError = null;
        const matched = next.items.find(x => x.id === next.accountId);
        const label = (matched && matched.label) || next.accountId || targetAccount;
        state.codexFactoryNotice = next.running
          ? ('已启动全厂切至「' + label + '」，空闲项已切换，忙碌项结束后自动跟进。')
          : (next.failed > 0
            ? ('全厂切至「' + label + '」已执行，有 ' + next.failed + ' 项失败可重试。')
            : ('全厂已切至「' + label + '」。'));
        clearStaleCodexAccountBindings();
        if (capabilities.codexAccounts) {
          void loadCodexProfiles({ silent: true });
        }
        return { ok: true, value: next };
      } catch (e) {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: (e && e.message) || '发起全厂切换失败。' };
        state.codexFactoryError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.codexFactorySwitching = false;
          emit({ type: 'codex-factory' });
        }
      }
    }

    async function loadSettingsModels({ silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const ticket = ++settingsModelsTicket;
      if (!silent) state.settingsLoading = true;
      if (!silent) state.settingsError = null;
      emit({ type: 'settings' });
      try {
        const res = await bridge.tools.call({ name: 'settings.models.get', input: {} });
        if (destroyed || ticket !== settingsModelsTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取默认模型设置。' };
          if (!silent) state.settingsError = err;
          return { ok: false, error: err };
        }
        state.settingsModels = fmt.normalizeSettingsModels(res.value);
        state.settingsLoaded = true;
        state.settingsError = null;
        // Preload model options for configured providers so selectors are ready immediately
        const configuredPids = new Set();
        for (const key of fmt.SETTINGS_MODEL_PURPOSES) {
          const slot = state.settingsModels[key];
          if (slot && slot.providerId) configuredPids.add(slot.providerId);
        }
        for (const pid of configuredPids) {
          if (capabilities.providerModels && !modelCache.has(pid)) {
            void loadProviderModels(pid);
          }
        }
        return res;
      } catch {
        if (destroyed || ticket !== settingsModelsTicket) return null;
        const err = { code: 'internal', message: '读取默认模型设置时与桌面宿主通信失败。' };
        if (!silent) state.settingsError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === settingsModelsTicket) {
          state.settingsLoading = false;
          emit({ type: 'settings' });
        }
      }
    }

    async function setSettingsModel({ purpose, providerId, model } = {}) {
      if (!state.bridgeReady || !capabilities.tools) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持默认模型设置。' } };
      }
      if (!fmt.SETTINGS_MODEL_PURPOSES.includes(purpose)) {
        return { ok: false, error: { code: 'invalid', message: '无效的模型用途。' } };
      }
      if (state.settingsSavingPurpose) {
        return { ok: false, error: { code: 'busy', message: '正在保存模型设置，请稍候。' } };
      }
      const cleanPid = typeof providerId === 'string' && providerId.trim() ? providerId.trim() : null;
      const cleanModel = cleanPid && typeof model === 'string' && model.trim() ? model.trim() : null;
      const input = cleanPid
        ? { purpose, providerId: cleanPid, model: cleanModel }
        : { purpose, providerId: null, model: null };

      state.settingsSavingPurpose = purpose;
      state.settingsError = null;
      emit({ type: 'settings' });
      try {
        const res = await bridge.tools.call({ name: 'settings.models.set', input });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '保存默认模型设置失败。' };
          state.settingsError = err;
          return { ok: false, error: err };
        }
        state.settingsModels = fmt.normalizeSettingsModels(res.value);
        state.settingsLoaded = true;
        state.settingsError = null;
        return res;
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '保存默认模型设置时与桌面宿主通信失败。' };
        state.settingsError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed) {
          state.settingsSavingPurpose = '';
          emit({ type: 'settings' });
        }
      }
    }

    // ---- Usage Statistics (usage.read + SWR Cache + optional usage.workers cached pagination + Coalesced usage.changed) ----
    function extractUsageSnapshotPrefix(cursor) {
      if (typeof cursor !== 'string' || !cursor) return '';
      const m = /^([^.]+)\.[1-9]\d{0,3}$/.exec(cursor);
      return m ? m[1] : '';
    }

    function buildUsageWorkersSnapshotKey(date, fac) {
      if (!fac || typeof fac !== 'object') return '';
      const d = typeof date === 'string' ? date : '';
      const prefix = extractUsageSnapshotPrefix(fac.workersNext);
      const hasReportAt = fac.reportAt !== undefined && fac.reportAt !== null && fac.reportAt !== '';
      const countPart = (typeof fac.workersCount === 'number' && Number.isFinite(fac.workersCount) && fac.workersCount >= 0)
        ? ('|n:' + fac.workersCount)
        : '';
      if (prefix && hasReportAt) return d + '|snap:' + prefix + '|at:' + String(fac.reportAt) + countPart;
      if (prefix) return d + '|snap:' + prefix + countPart;
      if (hasReportAt) return d + '|at:' + String(fac.reportAt) + countPart;
      return '';
    }

    function resetUsageWorkersState() {
      usageWorkersTicket++;
      state.usageWorkersItems = null;
      state.usageWorkersNext = null;
      state.usageWorkersCount = null;
      state.usageWorkersSnapshotKey = '';
      state.usageWorkersState = '';
      state.usageWorkersUnit = 'tokens';
      state.usageWorkersLoading = false;
      state.usageWorkersLoadingMore = false;
      state.usageWorkersError = null;
    }

    function clearUsageForSourceChange() {
      usageTicket++;
      usageInFlightKey = '';
      usageQueuedRefresh = false;
      usageCache.clear();
      state.usageData = null;
      state.usageLoading = false;
      state.usageRefreshing = false;
      state.usageError = null;
      state.usageWorkersLimit = state.usageWorkersPageSize;
      state.usageTrendLimit = state.usageTrendPageSize;
      state.usageSelectedTrendDate = '';
      resetUsageWorkersState();
      emit({ type: 'usage-source-reset' });
      if (activeTab().kind === 'usage' && capabilities.tools) {
        void loadUsage({ date: state.usageDate, days: state.usageDays });
      }
    }

    function openUsageTab() {
      ensureTab({ id: 'usage', kind: 'usage', title: '用量' });
      state.activeTabId = 'usage';
      emit({ type: 'route' });
      if (capabilities.tools) {
        void loadUsage({ date: state.usageDate, days: state.usageDays });
      }
    }

    function setUsageUnitMode(mode) {
      const normalized = fmt.normalizeUsageUnitMode(mode);
      if (state.usageUnitMode === normalized) return;
      state.usageUnitMode = normalized;
      persistUsageUnitMode(normalized);
      emit({ type: 'usage-unit' });
    }

    function setUsageDays(days) {
      const targetDays = Number.isInteger(days) && days > 0 ? days : 7;
      if (targetDays === state.usageDays && state.usageData) return;
      void loadUsage({ date: state.usageDate, days: targetDays });
    }

    function setUsageSelectedTrendDate(date) {
      const next = typeof date === 'string' ? date : '';
      if (state.usageSelectedTrendDate === next) return;
      state.usageSelectedTrendDate = next;
      emit({ type: 'usage-trend-select' });
    }

    function loadMoreUsageWorkers(step = state.usageWorkersPageSize) {
      if (state.usageWorkersLoadingMore) return;
      const inc = Number.isFinite(step) && step > 0 ? Math.floor(step) : state.usageWorkersPageSize;
      const loadedLen = Array.isArray(state.usageWorkersItems)
        ? state.usageWorkersItems.length
        : (state.usageData && state.usageData.factory && Array.isArray(state.usageData.factory.workers)
          ? state.usageData.factory.workers.length
          : 0);
      state.usageWorkersLimit = state.usageWorkersLimit + inc;
      emit({ type: 'usage-pagination' });
      // If user wants more rows than currently buffered and server cursor exists, pull next cached snapshot page
      if (state.usageWorkersLimit > loadedLen && state.usageWorkersNext && capabilities.tools) {
        const fetchLimit = Math.min(100, Math.max(state.usageWorkersPageSize, state.usageWorkersLimit - loadedLen));
        void loadUsageWorkers({ date: state.usageDate, limit: fetchLimit, append: true });
      }
    }

    function resetUsageWorkersPagination() {
      state.usageWorkersLimit = state.usageWorkersPageSize;
      emit({ type: 'usage-pagination' });
    }

    function loadMoreUsageTrend(step = state.usageTrendPageSize) {
      const inc = Number.isFinite(step) && step > 0 ? Math.floor(step) : state.usageTrendPageSize;
      state.usageTrendLimit = state.usageTrendLimit + inc;
      emit({ type: 'usage-pagination' });
    }

    function resetUsageTrendPagination() {
      state.usageTrendLimit = state.usageTrendPageSize;
      emit({ type: 'usage-pagination' });
    }

    async function loadUsageWorkers({ date = state.usageDate, limit = state.usageWorkersPageSize, cursor = null, append = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const targetDate = fmt.isValidIsoDate(date) ? date : state.usageDate;
      const effectiveCursor = append ? (cursor || state.usageWorkersNext) : (cursor || null);
      if (append && (!effectiveCursor || state.usageWorkersLoadingMore)) return null;

      const ticket = ++usageWorkersTicket;
      if (append) state.usageWorkersLoadingMore = true;
      else state.usageWorkersLoading = true;
      state.usageWorkersError = null;
      emit({ type: 'usage-workers' });

      try {
        const input = { date: targetDate };
        if (Number.isInteger(limit) && limit > 0) input.limit = Math.min(100, limit);
        if (typeof effectiveCursor === 'string' && effectiveCursor) input.cursor = effectiveCursor;
        const res = await bridge.tools.call({ name: 'usage.workers', input });
        if (destroyed || ticket !== usageWorkersTicket || targetDate !== state.usageDate) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取员工用量分页明细。' };
          if (err.code === 'conflict') {
            // Cached snapshot rotated on host: reload fresh page 1 + cursor cleanly
            resetUsageWorkersState();
            state.usageWorkersLimit = state.usageWorkersPageSize;
            void loadUsage({ date: targetDate, days: state.usageDays, silent: true, preservePagination: false });
            return { ok: false, error: err };
          }
          state.usageWorkersError = err;
          return { ok: false, error: err };
        }
        if (fmt.isValidIsoDate(res.value.date) && res.value.date !== targetDate) {
          return null;
        }
        const incoming = Array.isArray(res.value.items) ? res.value.items : [];
        if (append) {
          const base = Array.isArray(state.usageWorkersItems)
            ? state.usageWorkersItems
            : (state.usageData && state.usageData.factory && Array.isArray(state.usageData.factory.workers)
              ? state.usageData.factory.workers
              : []);
          const seen = new Set(base.map(w => (w && (w.id || w.name)) || ''));
          const merged = [...base];
          for (const w of incoming) {
            const key = (w && (w.id || w.name)) || '';
            if (!key || !seen.has(key)) {
              if (key) seen.add(key);
              merged.push(w);
            }
          }
          state.usageWorkersItems = merged;
        } else {
          state.usageWorkersItems = incoming;
        }
        state.usageWorkersNext = (typeof res.value.next === 'string' && res.value.next) ? res.value.next : null;
        state.usageWorkersCount = (typeof res.value.count === 'number' && Number.isFinite(res.value.count) && res.value.count >= 0)
          ? res.value.count
          : null;
        if (!state.usageWorkersSnapshotKey) {
          const nextPrefix = extractUsageSnapshotPrefix(state.usageWorkersNext);
          if (nextPrefix) {
            state.usageWorkersSnapshotKey = targetDate + '|snap:' + nextPrefix + (state.usageWorkersCount !== null ? '|n:' + state.usageWorkersCount : '');
          }
        }
        state.usageWorkersState = typeof res.value.state === 'string' ? res.value.state : '';
        state.usageWorkersUnit = typeof res.value.unit === 'string' && res.value.unit ? res.value.unit : 'tokens';
        state.usageWorkersError = null;
        return res;
      } catch {
        if (destroyed || ticket !== usageWorkersTicket || targetDate !== state.usageDate) return null;
        const err = { code: 'internal', message: '读取员工用量明细时与桌面宿主通信失败。' };
        state.usageWorkersError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === usageWorkersTicket) {
          state.usageWorkersLoading = false;
          state.usageWorkersLoadingMore = false;
          emit({ type: 'usage-workers' });
        }
      }
    }

    async function loadUsage({ date = state.usageDate, days = state.usageDays, silent = false, preservePagination = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools) return null;
      const targetDate = fmt.isValidIsoDate(date) ? date : fmt.formatUsageDateToday();
      const targetDays = Number.isInteger(days) && days > 0 ? days : 7;
      const reqKey = targetDate + ':' + targetDays;

      // Coalesce concurrent refreshes for the same date/days window (at most 1 follow-up).
      if (silent && usageInFlightKey === reqKey) {
        usageQueuedRefresh = true;
        return null;
      }

      const dateChanged = targetDate !== state.usageDate || Boolean(
        state.usageData && fmt.isValidIsoDate(state.usageData.date) && state.usageData.date !== targetDate
      );
      const daysChanged = targetDays !== state.usageDays;
      const cached = usageCache.get(reqKey);

      const ticket = ++usageTicket;
      usageInFlightKey = reqKey;
      usageQueuedRefresh = false;
      state.usageDate = targetDate;
      state.usageDays = targetDays;

      if (dateChanged && !preservePagination) {
        state.usageWorkersLimit = state.usageWorkersPageSize;
        state.usageTrendLimit = state.usageTrendPageSize;
        state.usageSelectedTrendDate = '';
      } else if (daysChanged && !preservePagination) {
        state.usageTrendLimit = state.usageTrendPageSize;
        state.usageSelectedTrendDate = '';
      }

      if (cached && cached.data) {
        state.usageData = cached.data;
        state.usageRefreshing = true;
        state.usageLoading = false;
        if (dateChanged) resetUsageWorkersState();
      } else {
        if (dateChanged) {
          state.usageData = null;
          resetUsageWorkersState();
        }
        state.usageLoading = !silent;
        state.usageRefreshing = Boolean(silent);
      }
      if (!silent) state.usageError = null;
      emit({ type: 'usage' });

      try {
        const hasUsageWorkersTool = state.toolsList.some(t => t && t.name === 'usage.workers');
        const readInput = { date: targetDate, days: targetDays };
        if (hasUsageWorkersTool) {
          readInput.workerLimit = state.usageWorkersPageSize;
        }
        const res = await bridge.tools.call({
          name: 'usage.read',
          input: readInput
        });
        if (destroyed || ticket !== usageTicket) return null;
        if (!res || !res.ok || !res.value) {
          const err = (res && res.error) || { code: 'internal', message: '无法读取用量统计。' };
          if (!silent || !state.usageData) state.usageError = err;
          return { ok: false, error: err };
        }
        // Reject mismatched date payload if user already switched dates
        if (fmt.isValidIsoDate(res.value.date) && res.value.date !== targetDate) {
          return null;
        }
        const resolvedDate = fmt.isValidIsoDate(res.value.date) ? res.value.date : targetDate;
        const fac = res.value.factory || null;
        const incomingWorkers = fac && Array.isArray(fac.workers) ? fac.workers : [];
        const nextSnapKey = buildUsageWorkersSnapshotKey(resolvedDate, fac);
        const prevSnapKey = state.usageWorkersSnapshotKey;
        const prevLoadedItems = Array.isArray(state.usageWorkersItems) ? state.usageWorkersItems : null;
        const sameSnapshotKeepLoaded = Boolean(
          !dateChanged &&
          nextSnapKey &&
          prevSnapKey &&
          nextSnapKey === prevSnapKey &&
          prevLoadedItems &&
          prevLoadedItems.length > incomingWorkers.length
        );

        state.usageData = res.value;
        state.usageDate = resolvedDate;
        state.usageError = null;
        const entry = { data: res.value, fetchedAt: Date.now(), stale: false };
        usageCache.set(reqKey, entry);
        usageCache.set(resolvedDate + ':' + targetDays, entry);

        if (sameSnapshotKeepLoaded) {
          // Same immutable report snapshot: keep already-loaded worker pages and cursor intact
          if (typeof fac.workersCount === 'number' && Number.isFinite(fac.workersCount) && fac.workersCount >= 0) {
            state.usageWorkersCount = fac.workersCount;
          }
          state.usageWorkersState = typeof fac.reportState === 'string' ? fac.reportState : state.usageWorkersState;
        } else {
          const snapshotChanged = Boolean(prevSnapKey && nextSnapKey !== prevSnapKey);
          resetUsageWorkersState();
          if (snapshotChanged) {
            state.usageWorkersLimit = state.usageWorkersPageSize;
          }
          if (fac) {
            state.usageWorkersSnapshotKey = nextSnapKey;
            if (typeof fac.workersNext === 'string' && fac.workersNext) state.usageWorkersNext = fac.workersNext;
            if (typeof fac.workersCount === 'number' && Number.isFinite(fac.workersCount) && fac.workersCount >= 0) {
              state.usageWorkersCount = fac.workersCount;
            }
            const reportReady = fac.reportState === 'ready' || fac.reportState === 'stale' || (!fac.reportState && fac.available);
            const inlineEmpty = incomingWorkers.length === 0;
            const hostProvidedPageMeta = (typeof fac.workersCount === 'number' && Number.isFinite(fac.workersCount)) || typeof fac.workersNext === 'string';
            if (hasUsageWorkersTool && reportReady && inlineEmpty && !hostProvidedPageMeta) {
              void loadUsageWorkers({ date: resolvedDate, limit: state.usageWorkersPageSize, append: false });
            }
          }
        }
        return res;
      } catch {
        if (destroyed || ticket !== usageTicket) return null;
        const err = { code: 'internal', message: '读取用量统计时与桌面宿主通信失败。' };
        if (!silent || !state.usageData) state.usageError = err;
        return { ok: false, error: err };
      } finally {
        if (!destroyed && ticket === usageTicket) {
          state.usageLoading = false;
          state.usageRefreshing = false;
          usageInFlightKey = '';
          emit({ type: 'usage' });
          if (usageQueuedRefresh && isVisible() && activeTab().kind === 'usage') {
            usageQueuedRefresh = false;
            void loadUsage({ date: state.usageDate, days: state.usageDays, silent: true, preservePagination: true });
          } else {
            usageQueuedRefresh = false;
          }
        }
      }
    }

    // ---- Ordinary Session -> Formal Employee Onboarding Application (sessions.promotion / sessions.promote) ----
    async function loadSessionPromotion(sessionId = state.activeSessionId, { silent = false } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !sessionId) return null;
      const prev = sessionPromotions.get(sessionId) || { loading: false, submitting: false, state: 'none', requestId: '', error: null };
      if (!silent) {
        sessionPromotions.set(sessionId, { ...prev, loading: true, error: null });
        emit({ type: 'session-promotion', sessionId });
      }
      try {
        const res = await bridge.tools.call({
          name: 'sessions.promotion',
          input: { sessionId }
        });
        if (destroyed) return null;
        if (res && res.ok && res.value) {
          const st = ['none', 'requested', 'unknown', 'blocked'].includes(res.value.state)
            ? res.value.state
            : 'none';
          sessionPromotions.set(sessionId, {
            loading: false,
            submitting: false,
            state: st,
            requestId: typeof res.value.requestId === 'string' ? res.value.requestId : '',
            error: null
          });
          emit({ type: 'session-promotion', sessionId });
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '无法查询转员工申请状态。' };
        if (!silent) {
          sessionPromotions.set(sessionId, { ...prev, loading: false, error: err });
          emit({ type: 'session-promotion', sessionId });
        }
        return { ok: false, error: err };
      } catch {
        if (destroyed) return null;
        const err = { code: 'internal', message: '查询转员工申请状态时与桌面宿主通信失败。' };
        if (!silent) {
          sessionPromotions.set(sessionId, { ...prev, loading: false, error: err });
          emit({ type: 'session-promotion', sessionId });
        }
        return { ok: false, error: err };
      }
    }

    async function promoteSession({ sessionId = state.activeSessionId, name, role } = {}) {
      if (!state.bridgeReady || !capabilities.tools || !sessionId) {
        return { ok: false, error: { code: 'unsupported', message: '当前宿主不支持申请转员工。' } };
      }
      const prev = sessionPromotions.get(sessionId) || { loading: false, submitting: false, state: 'none', requestId: '', error: null };
      if (prev.submitting) {
        return { ok: false, error: { code: 'busy', message: '正在提交入职申请，请稍候。' } };
      }
      if (prev.state === 'requested' || prev.state === 'unknown' || prev.state === 'blocked') {
        const msg = prev.state === 'requested'
          ? '该会话已提交入职申请，请勿重复提交。'
          : prev.state === 'unknown'
            ? '上次入职申请状态未确认，请先检查申请状态，勿盲目重发。'
            : '当前会话暂不可申请转员工。';
        return { ok: false, error: { code: 'conflict', message: msg } };
      }

      const valid = fmt.validatePromoteInput({ name, role });
      if (!valid.ok) {
        return { ok: false, error: { code: 'invalid', message: valid.error } };
      }

      // Strictly ONE fresh UUID per application; never blindly resend on uncertain outcome!
      const operationId = randomUUID();
      sessionPromotions.set(sessionId, { ...prev, submitting: true, error: null });
      emit({ type: 'session-promotion', sessionId });

      try {
        const res = await bridge.tools.call({
          name: 'sessions.promote',
          input: { sessionId, name: valid.name, role: valid.role, operationId }
        });
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        if (res && res.ok && res.value) {
          const st = ['requested', 'unknown', 'blocked'].includes(res.value.state)
            ? res.value.state
            : 'requested';
          sessionPromotions.set(sessionId, {
            loading: false,
            submitting: false,
            state: st,
            requestId: typeof res.value.requestId === 'string' ? res.value.requestId : '',
            error: null
          });
          emit({ type: 'session-promotion', sessionId });
          return res;
        }
        const err = (res && res.error) || { code: 'internal', message: '提交入职申请失败。' };
        if (err.code === 'internal') {
          sessionPromotions.set(sessionId, {
            loading: false,
            submitting: false,
            state: 'unknown',
            requestId: '',
            error: err
          });
        } else {
          sessionPromotions.set(sessionId, { ...prev, submitting: false, error: err });
        }
        emit({ type: 'session-promotion', sessionId });
        return { ok: false, error: err };
      } catch {
        if (destroyed) return { ok: false, error: { code: 'interrupted', message: '页面已关闭。' } };
        const err = { code: 'internal', message: '提交入职申请时通信中断，请检查申请状态，勿盲目重发。' };
        sessionPromotions.set(sessionId, {
          loading: false,
          submitting: false,
          state: 'unknown',
          requestId: '',
          error: err
        });
        emit({ type: 'session-promotion', sessionId });
        return { ok: false, error: err };
      }
    }

    async function handleFilesReveal(input) {
      if (!capabilities.tools || !input || typeof input.rootId !== 'string' || !input.rootId) {
        return false;
      }
      lastFilesRevealSeq++;
      const relPath = typeof input.path === 'string' ? input.path.replace(/^\/+|\/+$/g, '') : '';
      const entryType = input.entry === 'folder' ? 'folder' : 'file';
      const singleFile = Boolean(input.singleFile);
      const revealLine = (typeof input.line === 'number' && Number.isInteger(input.line) && input.line > 0)
        ? input.line
        : null;

      ensureTab({ id: 'files', kind: 'files', title: '文件' });
      state.activeTabId = 'files';
      state.filesRoot = {
        rootId: input.rootId,
        label: (typeof input.label === 'string' && input.label.trim()) ? input.label.trim() : '已选文件'
      };
      state.filesSingleFile = singleFile;
      state.filesFilter = '';
      state.filesError = null;

      if (entryType === 'folder') {
        clearFilesPreviewState();
        emit({ type: 'route' });
        await loadFilesList(relPath);
        return true;
      }

      // entry === 'file': NEVER re-enter links.open; list parent (unless singleFile) and preview directly
      if (singleFile) {
        const displayName = relPath.split('/').filter(Boolean).pop() || relPath || state.filesRoot.label;
        state.filesPath = '';
        state.filesEntries = [{ name: displayName, type: 'file', size: null }];
        state.filesTruncated = false;
        state.filesLoading = false;
        emit({ type: 'route' });
        await readFilePreview(relPath || displayName, { line: revealLine });
        return true;
      }

      const parentDir = fmt.parentRelPath(relPath);
      emit({ type: 'route' });
      await Promise.all([
        loadFilesList(parentDir),
        relPath ? readFilePreview(relPath, { line: revealLine }) : Promise.resolve(null)
      ]);
      return true;
    }

    async function handleUiCommand(ev) {
      const name = ev && ev.name;
      const input = (ev && ev.input && typeof ev.input === 'object') ? ev.input : {};
      let ok = false;
      let errorCode = '';
      let errorMessage = '';
      const captureError = err => {
        if (!err || typeof err !== 'object') return;
        if (typeof err.code === 'string' && err.code) errorCode = err.code;
        if (typeof err.message === 'string' && err.message.trim()) errorMessage = err.message.trim();
      };
      try {
        if (name === 'files.reveal') {
          ok = await handleFilesReveal(input);
        } else if (name === 'ui.tab.open') {
          const kind = input.kind;
          if (kind === 'workbench') {
            openWorkbench();
            ok = true;
          } else if (kind === 'session' && typeof input.id === 'string' && input.id) {
            await selectSession(input.id);
            ok = true;
          } else if (kind === 'library' && capabilities.library && typeof input.id === 'string' && input.id) {
            await selectLibrarySession(input.id);
            ok = true;
          } else if (kind === 'browser' && capabilities.workspaceBrowser) {
            const r = await openBrowserTab({ id: input.id, url: input.url });
            ok = Boolean(r && r.ok);
            if (!ok) captureError(r && r.error);
          } else if (kind === 'files' && capabilities.workspacePickFolder && capabilities.tools) {
            // Reuse authorized open flow (files.scope + pickFolder); never open an empty shell Files tab
            const r = await openFilesFromLauncher();
            ok = Boolean(r && r.ok && r.value);
            if (!ok) captureError(r && r.error);
          } else if (kind === 'plugin' && capabilities.tools && typeof input.pluginId === 'string' && input.pluginId) {
            const plugin = state.plugins.find(p => p.id === input.pluginId && p.enabled);
            const pages = plugin && plugin.contributes && Array.isArray(plugin.contributes.pages) ? plugin.contributes.pages : [];
            const page = (input.page ? pages.find(pg => pg.id === input.page) : pages[0]) || null;
            if (!plugin || !page) {
              ok = false;
              errorCode = 'notFound';
            } else {
              const tabId = makeTabKey('plugin', plugin.id, page.id);
              const webUrl = fmt.pluginPageWebUrl(plugin.id, page);
              const existed = state.tabs.some(t => t.id === tabId);
              const prevActive = state.activeTabId;
              const prevVisits = recentTabVisits.slice();
              const tab = {
                id: tabId,
                kind: 'plugin',
                pluginId: plugin.id,
                pageId: page.id,
                title: page.title || plugin.name
              };
              if (webUrl && capabilities.workspaceBrowser) {
                ensureTab(tab);
                state.activeTabId = tabId;
                emit({ type: 'route' });
                const wr = await openPluginWebViewForTab(tab);
                if (!wr || !wr.ok) {
                  ok = false;
                  captureError(wr && wr.error);
                  if (!existed) {
                    const entry = pluginWebTabsMap.get(tabId);
                    pluginWebTabsMap.delete(tabId);
                    if (entry && entry.browserId) browserTabsMap.delete(entry.browserId);
                    state.tabs = state.tabs.filter(t => t.id !== tabId);
                    recentTabVisits = prevVisits.filter(id => state.tabs.some(t => t.id === id));
                    state.activeTabId = state.tabs.some(t => t.id === prevActive)
                      ? prevActive
                      : (state.tabs[0] ? state.tabs[0].id : 'workbench');
                    emit({ type: 'route' });
                  }
                } else {
                  ok = true;
                }
              } else {
                ok = openPluginPageTab(input.pluginId, input.page);
              }
            }
          } else if (kind === 'flows' && capabilities.tools) {
            openFlowsTab();
            ok = true;
          } else if (kind === 'projects' && capabilities.tools) {
            openProjectsTab({ projectId: typeof input.projectId === 'string' ? input.projectId : undefined });
            ok = true;
          } else if (kind === 'connectors' && capabilities.tools) {
            openConnectorsTab();
            ok = true;
          } else if (kind === 'plugins' && capabilities.tools) {
            openPluginsTab();
            ok = true;
          } else if (kind === 'settings' && capabilities.tools) {
            openSettingsTab();
            ok = true;
          } else if (kind === 'usage' && capabilities.tools) {
            openUsageTab();
            ok = true;
          }
        } else if (name === 'ui.tab.activate' && typeof input.id === 'string' && input.id) {
          if (state.tabs.some(t => t.id === input.id)) {
            await activateTab(input.id);
            ok = true;
          } else {
            errorCode = 'notFound';
          }
        } else if (name === 'ui.tab.close' && typeof input.id === 'string' && input.id) {
          ok = await closeTab(input.id);
          if (!ok) errorCode = 'notFound';
        }
      } catch (err) {
        ok = false;
        captureError(err);
      }
      if (!destroyed && capabilities.workspaceReply && ev && typeof ev.requestId === 'string' && ev.requestId) {
        const replyPayload = ok
          ? { requestId: ev.requestId, ok: true }
          : {
              requestId: ev.requestId,
              ok: false,
              ...(errorCode ? { errorCode } : {}),
              ...(errorMessage ? { errorMessage } : {})
            };
        try {
          await bridge.workspace.reply(replyPayload);
        } catch { /* ignore */ }
      }
      return ok;
    }

    function handleUsageChangedEvent(ev) {
      const payload = (ev.input && typeof ev.input === 'object')
        ? ev.input
        : ((ev.value && typeof ev.value === 'object') ? ev.value : ev);
      const changedDate = typeof ev.date === 'string'
        ? ev.date
        : (typeof payload.date === 'string' ? payload.date : '');
      const changedDays = Number.isInteger(ev.days) && ev.days > 0
        ? ev.days
        : (Number.isInteger(payload.days) && payload.days > 0 ? payload.days : null);

      for (const [k, entry] of usageCache.entries()) {
        const [cDate, cDaysStr] = k.split(':');
        const cDays = Number(cDaysStr);
        const hitDate = !changedDate || cDate === changedDate;
        const hitDays = changedDays === null || cDays === changedDays;
        if (hitDate && hitDays) {
          usageCache.set(k, { ...entry, stale: true });
        }
      }

      if (!isVisible() || activeTab().kind !== 'usage') return;
      if (changedDate && changedDate !== state.usageDate) return;
      if (changedDays !== null && changedDays !== state.usageDays) return;
      if (capabilities.tools) {
        void loadUsage({
          date: state.usageDate,
          days: state.usageDays,
          silent: true,
          preservePagination: true
        });
      }
    }

    function handleToolsEvent(ev) {
      if (destroyed || !ev || typeof ev !== 'object') return;
      ensureToolsLoaded();
      if (ev.type === 'plugins.changed') {
        void loadPlugins({ silent: true });
      } else if (ev.type === 'ui.command') {
        void handleUiCommand(ev);
      } else if (
        ev.type === 'usage.changed' ||
        ev.name === 'usage.changed' ||
        (ev.type === 'tool.event' && ev.name === 'usage.changed')
      ) {
        handleUsageChangedEvent(ev);
      } else if (
        ev.type === 'library.directoryChanged' ||
        ev.name === 'library.directoryChanged' ||
        (ev.type === 'tool.event' && ev.name === 'library.directoryChanged')
      ) {
        handleLibraryDirectoryChangedEvent(ev);
      } else if (
        ev.type === 'flows.changed' ||
        ev.name === 'flows.changed' ||
        (ev.type === 'tool.event' && ev.name === 'flows.changed')
      ) {
        handleFlowsChangedEvent(ev);
      } else if (
        ev.type === 'projects.app.changed' ||
        ev.name === 'projects.app.changed' ||
        (ev.type === 'tool.event' && ev.name === 'projects.app.changed')
      ) {
        if (typeof ev.projectId === 'string' && ev.projectId) {
          void loadProjectAppsStatus(ev.projectId);
        }
        if (ev.autoOpen === true && typeof ev.url === 'string' && ev.url.trim()) {
          void openBrowserTab({ url: ev.url.trim() });
        }
      }
    }

    async function applyRoute(route, { userInitiated = true } = {}) {
      if (!route || route.kind === 'workbench') {
        openWorkbench();
        return;
      }
      if (route.kind === 'providers') {
        openProviders();
        return;
      }
      if (route.kind === 'files' && capabilities.workspacePickFolder && capabilities.tools) {
        // Never trigger folder picker or scope prompt on passive route/render; open only if root already exists
        if (state.filesRoot) openFilesTab();
        else openWorkbench();
        return;
      }
      if (route.kind === 'flows' && capabilities.tools) {
        openFlowsTab();
        return;
      }
      if (route.kind === 'projects' && capabilities.tools) {
        openProjectsTab();
        return;
      }
      if (route.kind === 'connectors' && capabilities.tools) {
        openConnectorsTab();
        return;
      }
      if (route.kind === 'plugins' && capabilities.tools) {
        openPluginsTab();
        return;
      }
      if (route.kind === 'settings' && (capabilities.tools || capabilities.workspaceFileAccess)) {
        openSettingsTab();
        return;
      }
      if (route.kind === 'usage' && capabilities.tools) {
        openUsageTab();
        return;
      }
      if (route.kind === 'session' && route.id) {
        await selectSession(route.id);
        return;
      }
      if (route.kind === 'library' && route.id && capabilities.library) {
        await selectLibrarySession(route.id, { clearManualUnread: Boolean(userInitiated) });
      }
    }

    function applyRestoredLayoutSpecs(restoredLayout) {
      const toolNames = new Set(state.toolsList.map(t => t && t.name).filter(Boolean));
      const canFiles = Boolean(capabilities.tools && (hasFilesComputerTool() || capabilities.workspacePickFolder));
      const canPlugins = Boolean(capabilities.tools && (!toolsLoaded || toolNames.has('plugins.list') || state.plugins.length > 0));
      const canFlows = Boolean(capabilities.tools && (!toolsLoaded || (toolNames.has('flows.list') && toolNames.has('flows.save'))));
      const canProjects = Boolean(capabilities.tools && (!toolsLoaded || (toolNames.has('projects.list') && toolNames.has('projects.get'))));
      const canConnectors = Boolean(capabilities.tools && (!toolsLoaded || toolNames.has('connectors.list')));
      const canSettings = Boolean(
        capabilities.workspaceFileAccess ||
        (capabilities.tools &&
          (toolNames.size === 0 || toolNames.has('settings.models.get') || toolNames.has('settings.models.set') || toolNames.has('settings.opening.get') || toolNames.has('settings.opening.set')))
      );
      const canUsage = Boolean(capabilities.tools && (toolNames.size === 0 || toolNames.has('usage.read')));

      const rebuiltTabs = [];
      let degraded = false;

      for (const rt of restoredLayout.tabs) {
        if (rt.kind === 'workbench') {
          rebuiltTabs.push({ id: 'workbench', kind: 'workbench', title: '工作台' });
        } else if (rt.kind === 'providers') {
          rebuiltTabs.push({ id: 'providers', kind: 'providers', title: '本机 AI 环境' });
        } else if (rt.kind === 'files') {
          if (!canFiles) {
            degraded = true;
            continue;
          }
          // Keep the Files tab position WITHOUT restoring old rootId authorization or triggering pickFolder
          rebuiltTabs.push({ id: 'files', kind: 'files', title: '文件' });
        } else if (rt.kind === 'flows') {
          if (!canFlows) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({ id: 'flows', kind: 'flows', title: '协作流程' });
        } else if (rt.kind === 'projects') {
          if (!canProjects) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({ id: 'projects', kind: 'projects', title: '项目工作台' });
        } else if (rt.kind === 'connectors') {
          if (!canConnectors) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({ id: 'connectors', kind: 'connectors', title: '连接器' });
        } else if (rt.kind === 'plugins') {
          if (!canPlugins) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({ id: 'plugins', kind: 'plugins', title: '插件' });
        } else if (rt.kind === 'settings') {
          if (!canSettings) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({ id: 'settings', kind: 'settings', title: '设置' });
        } else if (rt.kind === 'usage') {
          if (!canUsage) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({ id: 'usage', kind: 'usage', title: '用量' });
        } else if (rt.kind === 'session') {
          const known = sessionMap.get(rt.sessionId);
          if (!known && state.sessionsNext === null && !state.sessionsError) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({
            id: rt.id,
            kind: 'session',
            sessionId: rt.sessionId,
            title: known ? known.title : (rt.title || '会话'),
            providerId: known ? known.providerId : '',
            model: known ? known.model : undefined
          });
        } else if (rt.kind === 'library') {
          if (!capabilities.library) {
            degraded = true;
            continue;
          }
          const known = libraryItemMap.get(rt.libraryId);
          if (!known && state.libraryNext === null && !state.libraryError) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({
            id: rt.id,
            kind: 'library',
            libraryId: rt.libraryId,
            title: known ? known.title : (rt.title || '员工'),
            providerId: known ? known.providerId : '',
            sourceLabel: known ? known.sourceLabel : '',
            avatarUrl: known ? (known.avatarUrl || known.avatar || '') : ''
          });
        } else if (rt.kind === 'browser') {
          if (!capabilities.workspaceBrowser) {
            degraded = true;
            continue;
          }
          const safeUrl = rt.url || '';
          const title = rt.title || safeUrl || '浏览器';
          browserTabsMap.set(rt.browserId, {
            id: rt.browserId,
            url: safeUrl,
            title,
            canBack: false,
            canForward: false,
            error: '',
            opened: false
          });
          rebuiltTabs.push({
            id: rt.browserId,
            kind: 'browser',
            browserId: rt.browserId,
            title
          });
        } else if (rt.kind === 'plugin') {
          if (!capabilities.tools) {
            degraded = true;
            continue;
          }
          const p = state.plugins.find(x => x && x.id === rt.pluginId) || null;
          const pg = p && p.contributes && Array.isArray(p.contributes.pages)
            ? p.contributes.pages.find(x => x && x.id === rt.pageId)
            : null;
          if ((!p || !pg) && !state.pluginsError) {
            degraded = true;
            continue;
          }
          rebuiltTabs.push({
            id: rt.id,
            kind: 'plugin',
            pluginId: rt.pluginId,
            pageId: rt.pageId,
            title: (pg && pg.title) || (p && p.name) || rt.title || '插件页'
          });
        }
      }

      if (rebuiltTabs.length === 0) {
        rebuiltTabs.push({ id: 'workbench', kind: 'workbench', title: '工作台' });
        degraded = true;
      }

      const survivingIds = new Set(rebuiltTabs.map(t => t.id));
      state.tabs = rebuiltTabs;
      state.sidebarSection = (restoredLayout.sidebarSection === 'library' && capabilities.library) ? 'library' : 'sessions';

      // Restore chat drafts keyed by tabId WITHOUT auto-sending any message
      for (const [tabId, text] of Object.entries(restoredLayout.drafts || {})) {
        if (!survivingIds.has(tabId) || typeof text !== 'string' || text.length === 0) continue;
        if (tabId.startsWith('session:')) {
          drafts.set(tabId.slice('session:'.length), text);
        } else if (tabId.startsWith('library:')) {
          libraryDrafts.set(tabId.slice('library:'.length), text);
        }
      }

      const targetActiveId = survivingIds.has(restoredLayout.activeTabId)
        ? restoredLayout.activeTabId
        : rebuiltTabs[0].id;
      if (targetActiveId !== restoredLayout.activeTabId) degraded = true;
      state.activeTabId = targetActiveId;
      recentTabVisits = Array.isArray(restoredLayout.recentTabIds)
        ? restoredLayout.recentTabIds.filter(id => survivingIds.has(id))
        : [];
      syncRecentTabVisits({ activeId: targetActiveId, openTabs: rebuiltTabs });

      return { targetActiveId, degraded };
    }

    async function init(initialRoute) {
      if (!state.bridgeReady) {
        emit({ type: 'bridge-missing' });
        return;
      }

      // Read persisted layout FIRST before allowing any layout writes (prevents default workbench overwrite)
      const restorePromise = capabilities.workspaceRestoreLayout
        ? Promise.resolve().then(() => bridge.workspace.restoreLayout()).catch(() => null)
        : Promise.resolve(null);

      unsubscribeSessions = bridge.sessions.onChange(change => {
        if (destroyed || !change) return;
        void loadSessions({ append: false, silent: true });
        if (capabilities.sessionArchive && (state.archivedOpen || (change.sessionId && archivedSessionMap.has(change.sessionId)))) {
          void loadArchivedSessions({ append: false, silent: true });
        }
        if (change.sessionId && change.sessionId === state.activeSessionId) {
          void loadTurns({ older: false, silent: true, source: 'change' });
        } else if (change.sessionId && runningSessionIds.has(change.sessionId)) {
          void refreshBackgroundRunning(change.sessionId);
        }
        if (
          change.sessionId &&
          state.fileActionRun &&
          state.fileActionRun.sessionId === change.sessionId &&
          state.fileActionRun.contextId === state.filesPreviewContextId &&
          ['running', 'pending'].includes(state.fileActionRun.state)
        ) {
          void pollPluginFileResult({ quiet: true });
        }
      });

      if (capabilities.windowControls && typeof bridge.window.onState === 'function') {
        unsubscribeWindow = bridge.window.onState(winState => {
          if (destroyed || !winState) return;
          state.windowMaximized = Boolean(winState.maximized);
          emit({ type: 'window-state' });
        });
      }

      if (capabilities.workspaceBrowserEvents) {
        unsubscribeBrowser = bridge.workspace.onBrowser(info => {
          if (destroyed || !info || !fmt.isBrowserTabId(info.id)) return;
          if (typeof info.openExternalTabUrl === 'string' && info.openExternalTabUrl.trim()) {
            const safeExt = fmt.safeMarkdownHref(info.openExternalTabUrl.trim());
            if (safeExt) {
              void openBrowserTab({ url: safeExt }).then(r => {
                if (!destroyed && r && !r.ok && r.error && r.error.message) {
                  setNotice(r.error.message, 'warn');
                }
              });
            }
            if (!Object.prototype.hasOwnProperty.call(info, 'url') && !Object.prototype.hasOwnProperty.call(info, 'title')) return;
          }
          if (info.downloadNotice && typeof info.downloadNotice.text === 'string' && info.downloadNotice.text) {
            setNotice(info.downloadNotice.text, info.downloadNotice.tone || 'ok');
            if (!Object.prototype.hasOwnProperty.call(info, 'url') && !Object.prototype.hasOwnProperty.call(info, 'title')) return;
          }
          let matchedPluginTabId = '';
          for (const [pTabId, pEntry] of pluginWebTabsMap.entries()) {
            if (pEntry.browserId === info.id) {
              matchedPluginTabId = pTabId;
              pluginWebTabsMap.set(pTabId, {
                ...pEntry,
                url: typeof info.url === 'string' && info.url ? info.url : pEntry.url,
                title: typeof info.title === 'string' && info.title ? info.title : pEntry.title,
                canBack: Object.prototype.hasOwnProperty.call(info, 'canBack') ? Boolean(info.canBack) : Boolean(pEntry.canBack),
                canForward: Object.prototype.hasOwnProperty.call(info, 'canForward') ? Boolean(info.canForward) : Boolean(pEntry.canForward),
                error: typeof info.error === 'string' ? info.error : '',
                opened: true
              });
              break;
            }
          }
          const prev = browserTabsMap.get(info.id) || {
            id: info.id, url: '', title: '浏览器', canBack: false, canForward: false, error: '', opened: true
          };
          browserTabsMap.set(info.id, {
            ...prev,
            url: typeof info.url === 'string' ? info.url : prev.url,
            title: typeof info.title === 'string' ? info.title : prev.title,
            canBack: Object.prototype.hasOwnProperty.call(info, 'canBack') ? Boolean(info.canBack) : Boolean(prev.canBack),
            canForward: Object.prototype.hasOwnProperty.call(info, 'canForward') ? Boolean(info.canForward) : Boolean(prev.canForward),
            error: typeof info.error === 'string' ? info.error : '',
            agentGranted: Object.prototype.hasOwnProperty.call(info, 'agentGranted') ? Boolean(info.agentGranted) : Boolean(prev.agentGranted),
            agentOrigin: Object.prototype.hasOwnProperty.call(info, 'agentOrigin') ? (info.agentOrigin || null) : (prev.agentOrigin || null),
            agentHandoffReason: Object.prototype.hasOwnProperty.call(info, 'agentHandoffReason') ? String(info.agentHandoffReason || '') : String(prev.agentHandoffReason || ''),
            mirrorActive: Object.prototype.hasOwnProperty.call(info, 'mirrorActive') ? Boolean(info.mirrorActive) : Boolean(prev.mirrorActive),
            mirrorPrincipal: Object.prototype.hasOwnProperty.call(info, 'mirrorPrincipal') ? (info.mirrorPrincipal || null) : (prev.mirrorPrincipal || null),
            mirrorMode: Object.prototype.hasOwnProperty.call(info, 'mirrorMode') ? (info.mirrorMode || null) : (prev.mirrorMode || null),
            mirrorEmulated: Object.prototype.hasOwnProperty.call(info, 'mirrorEmulated') ? Boolean(info.mirrorEmulated) : Boolean(prev.mirrorEmulated),
            opened: true
          });
          if (matchedPluginTabId) {
            emit({ type: 'plugin-web', tabId: matchedPluginTabId, browserId: info.id });
          } else {
            emit({ type: 'browser-update', browserId: info.id });
          }
        });
      }

      if (capabilities.toolsEvents) {
        unsubscribeTools = bridge.tools.onEvent(handleToolsEvent);
      }

      if (capabilities.approvals) {
        unsubscribeApprovals = bridge.approvals.onRequest(ev => {
          if (destroyed || !ev || typeof ev !== 'object') return;
          if (ev.type === 'closed' && typeof ev.requestId === 'string') {
            const next=state.approvalQueue.filter(item=>item.requestId!==ev.requestId);
            if (next.length !== state.approvalQueue.length) {
              state.approvalQueue=next;
              emit({type:'approval-request'});
            }
            return;
          }
          if (ev.type === 'auto') {
            setNotice('已自动通过：' + (ev.ruleLabel || ev.label || '工具授权'), 'info');
            return;
          }
          if (ev.type === 'request' && typeof ev.requestId === 'string' && ev.requestId) {
            if (!state.approvalQueue.some(x => x.requestId === ev.requestId)) {
              state.approvalQueue = [...state.approvalQueue, {
                requestId: ev.requestId,
                name: ev.name || '',
                ruleKey: ev.ruleKey || ev.name || '',
                ruleLabel: ev.ruleLabel || ev.label || '',
                label: ev.label || '需要你的确认',
                detail: ev.detail || '',
                capabilities: Array.isArray(ev.capabilities) ? ev.capabilities : []
              }];
              emit({ type: 'approval-request' });
            }
          }
        });
        void loadApprovalRules();
      }

      const startup = [loadProviders(), loadSessions()];
      if (capabilities.windowControls) startup.push(syncWindowState());
      if (capabilities.library) startup.push(loadLibrary({ append: false }));
      if (capabilities.service) startup.push(loadServiceStatus({ silent: true }));
      if (capabilities.tools) startup.push(loadTools());
      const [restoredRes] = await Promise.all([restorePromise, Promise.all(startup)]);
      if (destroyed) return;
      if (capabilities.libraryRefreshUnread && isVisible()) {
        void refreshLibraryUnread();
      }

      const restoredLayout = (restoredRes && restoredRes.ok && restoredRes.value)
        ? fmt.normalizePersistedLayout(restoredRes.value)
        : null;

      if (restoredLayout) {
        const { targetActiveId, degraded } = applyRestoredLayoutSpecs(restoredLayout);
        if (initialRoute && initialRoute.kind !== 'workbench') {
          lastRememberedLayoutSig = JSON.stringify(buildLayoutPayload());
          layoutReady = true;
          await applyRoute(initialRoute, { userInitiated: false });
        } else {
          await activateTab(targetActiveId, { userInitiated: false });
          if (destroyed) return;
          const postSig = JSON.stringify(buildLayoutPayload());
          const changedDuringActivate = state.activeTabId !== targetActiveId;
          if (!degraded && !changedDuringActivate) {
            lastRememberedLayoutSig = postSig;
          }
          layoutReady = true;
          if (degraded || changedDuringActivate) {
            sendRememberLayoutNow();
          }
          emit({ type: 'ready' });
        }
        return;
      }

      lastRememberedLayoutSig = JSON.stringify(buildLayoutPayload());
      layoutReady = true;

      if (initialRoute && initialRoute.kind !== 'workbench') {
        await applyRoute(initialRoute, { userInitiated: false });
      } else {
        emit({ type: 'ready' });
      }
    }

    function syncVisibleReceipts() {
      const visible = Boolean(isVisible());
      const becameVisible = visible && !lastKnownVisible;
      lastKnownVisible = visible;
      syncFollowers();
      if (becameVisible && !destroyed && state.bridgeReady) {
        ensureToolsLoaded();
        libraryViewEpoch++;
        if (capabilities.libraryRefreshUnread) {
          void refreshLibraryUnread();
        }
        if (capabilities.libraryAssignedTasks && activeTab().kind === 'library' && state.activeLibraryId) {
          void loadLibraryAssignedTasks(state.activeLibraryId, { silent: true });
        }
        if (capabilities.codexFactorySwitch && activeTab().kind === 'settings' && state.codexFactoryStatus && state.codexFactoryStatus.running) {
          void loadCodexFactoryStatus({ silent: true });
        }
        void maybeMarkActiveLibraryRead();
      }
    }

    function destroy() {
      closeActivePdfPreview();
      clearLayoutRememberTimer();
      clearToolsRetryTimer();
      follow.dispose();
      liveFollow.dispose();
      serviceFollow.dispose();
      libraryStatusFollow.dispose();
      fileActionFollow.dispose();
      assignedListFollow.dispose();
      assignedDetailFollow.dispose();
      codexFactoryFollow.dispose();
      librarySilentSyncQueued = false;
      libraryMarkedReadWatermark.clear();
      libraryMarkReadAttempted.clear();
      libraryMarkReadInFlight.clear();
      if (destroyed) return;
      destroyed = true;
      if (typeof unsubscribeSessions === 'function') {
        try { unsubscribeSessions(); } catch { /* ignore */ }
        unsubscribeSessions = null;
      }
      if (typeof unsubscribeWindow === 'function') {
        try { unsubscribeWindow(); } catch { /* ignore */ }
        unsubscribeWindow = null;
      }
      if (typeof unsubscribeBrowser === 'function') {
        try { unsubscribeBrowser(); } catch { /* ignore */ }
        unsubscribeBrowser = null;
      }
      if (typeof unsubscribeTools === 'function') {
        try { unsubscribeTools(); } catch { /* ignore */ }
        unsubscribeTools = null;
      }
      if (typeof unsubscribeApprovals === 'function') {
        try { unsubscribeApprovals(); } catch { /* ignore */ }
        unsubscribeApprovals = null;
      }
    }

    return {
      init,
      destroy,
      flushLayout,
      getSnapshot,
      setSidebarSection,
      activateTab,
      closeTab,
      reorderTab,
      cycleTab,
      activateTabByIndex,
      openWorkbench,
      openProviders,
      returnToActiveSession,
      minimizeWindow,
      toggleMaximizeWindow,
      closeWindow,
      loadProviders,
      checkProvider,
      configureProvider,
      loadProviderModels,
      loadSessions,
      loadArchivedSessions,
      setArchivedOpen,
      archiveSession,
      configureSession,
      setSessionEffort,
      loadTurns,
      selectSession,
      createSession,
      setDraft,
      stageSessionImages,
      removeSessionImage,
      restorePromptToDraft,
      discardPendingRetry,
      sendMessage,
      loadLibrary,
      refreshLibraryUnread,
      chooseLibrarySource,
      loadLibraryStatus,
      loadLibraryDetail,
      loadLibraryAssignedTasks,
      loadLibraryAssignedTaskDetail,
      openLibraryAssignedTask,
      closeLibraryAssignedTask,
      refreshActiveLibrary,
      selectLibrarySession,
      markLibraryUnread,
      markLibraryRead,
      setLibraryUnreadOnly,
      setLibraryDraft,
      stageLibraryImages,
      removeLibraryImage,
      setLibraryTalkMode,
      talkToLibraryWorker,
      checkLibraryReceipt,
      syncVisibleReceipts,
      branchLibrarySession,
      setServicePanelOpen,
      loadServiceStatus,
      startService,
      restartService,
      loadServicePair,
      toggleServicePair,
      openBrowserTab,
      submitBrowserAddress,
      navigateBrowser,
      controlBrowser,
      toggleBrowserAgent,
      clearBrowserAgentNotice,
      syncBrowserBounds,
      controlPdf,
      syncPdfBounds,
      openFilesTab,
      openFilesFromLauncher,
      loadFilesComputer,
      openFilesComputer,
      openFilesDrive,
      authorizeFilesComputer,
      pickFilesFolder,
      setFilesFilter,
      loadFilesList,
      navigateFilesUp,
      readFilePreview,
      loadFileTextPage,
      readAllFileTextPages,
      setFilesPreviewImgZoom,
      setFilesPreviewImgError,
      openFilesLocation,
      openFilesEntry,
      openSelectedFileInSystem,
      loadOpeningPrefs,
      setOpeningPref,
      openLink,
      loadTools,
      loadPlugins,
      openFlowsTab,
      openProjectsTab,
      loadProjects,
      selectProject,
      setProjectsSearch,
      openProjectMember,
      setProjectsHomeBusy,
      addProjectPhoto,
      editProjectPhoto,
      loadProjectAppsStatus,
      startProjectApp,
      stopProjectApp,
      openProjectAppUrl,
      replyApproval,
      loadApprovalRules,
      revokeApprovalRule,
      openConnectorsTab,
      loadConnectors,
      setFlowsMode,
      loadFlowsTemplates,
      selectFlowTemplate,
      createBlankFlowTemplate,
      updateFlowDraft,
      saveFlowTemplate,
      publishFlowTemplate,
      reloadFlowTemplateAfterConflict,
      loadFlowRuns,
      selectFlowRun,
      startFlowRun,
      interveneFlowRun,
      stopFlowRun,
      openPluginsTab,
      openPluginPageTab,
      controlPluginWeb,
      togglePluginEnabled,
      runPluginAction,
      loadPluginSettings,
      setPluginSetting,
      setFileActionPanelOpen,
      runPluginFileAction,
      pollPluginFileResult,
      cancelPluginFileAction,
      openSettingsTab,
      loadCodexProfiles,
      setDefaultCodexProfile,
      loadCodexProfileQuota,
      loginCodexProfile,
      loadCodexAccountBinding,
      switchCodexAccount,
      setCodexAccountFollow,
      loadCodexFactoryStatus,
      switchCodexFactory,
      loadSettingsModels,
      setSettingsModel,
      loadFileAccess,
      configureFileAccess,
      openUsageTab,
      loadUsage,
      loadUsageWorkers,
      setUsageUnitMode,
      setUsageDays,
      setUsageSelectedTrendDate,
      loadMoreUsageWorkers,
      resetUsageWorkersPagination,
      loadMoreUsageTrend,
      resetUsageTrendPagination,
      loadSessionPromotion,
      promoteSession,
      applyRoute,
      setNotice,
      clearNotice
    };
  }

  const api = Object.freeze({ createDeskController, isValidBridge, detectCapabilities,makeReceiptFollower,mergeSpeech });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.OxState = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
