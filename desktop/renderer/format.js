'use strict';
(function initFormat(root) {
  const TITLE_MAX = 80;
  const DEFAULT_SESSION_TITLE = '新会话';
  const CLIENT_DEFAULT_MODEL_LABEL = '客户端默认';
  const MODEL_MAX = 120;
  const PROMOTE_NAME_MAX = 40;

  const SETTINGS_MODEL_PURPOSES = Object.freeze(['session', 'title', 'image']);

  const PROMOTE_ROLES = Object.freeze([
    { id: 'programmer', label: '程序员' },
    { id: 'researcher', label: '研究员' },
    { id: 'designer', label: '设计师' },
    { id: 'tester', label: '测试工程师' }
  ]);

  const PROVIDER_NAMES = Object.freeze({
    codex: 'Codex',
    claude: 'Claude Code',
    pi: 'Pi',
    agy: 'Antigravity (agy)',
    kimi: 'Kimi',
    zcode: 'ZCode'
  });

  const ERROR_LABELS = Object.freeze({
    invalid: '参数无效',
    missing: '未安装客户端',
    unsupported: '暂不支持对话',
    incompatible: '版本不兼容',
    login: '需要本机登录',
    busy: '已有请求运行中',
    conflict: '请求编号冲突',
    notFound: '记录不存在',
    limit: '已达容量上限',
    chatTextUpstreamLimit: '超出服务端长度限制',
    binding: '会话绑定异常',
    interrupted: '运行已中断',
    timedOut: '响应超时',
    providerBusy: '服务繁忙',
    codexModelUnavailable: '模型不可用',
    codexEffortUnavailable: '深度不支持',
    cli: '客户端执行失败',
    internal: '服务暂时不可用',
    denied: '访问被拒绝'
  });

  const RECEIPT_STATUS_META = Object.freeze({
    sending: { label: '发送中…', tone: 'info' },
    pending: { label: '已提交', tone: 'info' },
    accepted: { label:'已接收',tone:'info' },
    delivered: { label:'插话已送达',tone:'ok' },
    cancelled: { label:'已取消',tone:'muted' },
    processing: { label: '处理中', tone: 'info' },
    completed: { label: '已完成', tone: 'ok' },
    failed: { label: '处理失败', tone: 'error' },
    unknown: { label: '送达待确认', tone: 'warn' }
  });

  const ASSIGNED_TASK_STATUS_META = Object.freeze({
    queued: { label: '排队中', tone: 'warn', busy: true },
    running: { label: '进行中', tone: 'info', busy: true },
    done: { label: '已完成', tone: 'ok', busy: false },
    failed: { label: '失败', tone: 'error', busy: false },
    interrupted: { label: '已中断', tone: 'muted', busy: false }
  });

  function assignedTaskStatusMeta(status) {
    const key = typeof status === 'string' ? status : 'done';
    return Object.prototype.hasOwnProperty.call(ASSIGNED_TASK_STATUS_META, key)
      ? ASSIGNED_TASK_STATUS_META[key]
      : ASSIGNED_TASK_STATUS_META.done;
  }

  const TALK_MODE_STORAGE_KEY = 'oxdesk-talk-mode';

  const TALK_MODES = Object.freeze([
    { id: 'queue', label: '排队' },
    { id: 'steer', label: '插话' }
  ]);

  function normalizeTalkMode(raw) {
    return raw === 'steer' ? 'steer' : 'queue';
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function providerDisplayName(providerId, providers) {
    if (Array.isArray(providers)) {
      const hit = providers.find(p => p && p.id === providerId);
      if (hit && hit.name) return hit.name;
    }
    if (providerId && Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, providerId)) {
      return PROVIDER_NAMES[providerId];
    }
    return providerId ? String(providerId) : '本机 AI';
  }

  // Strictly matches employee directory metadata only (title, provider, model, sourceLabel, id) — never chat message bodies.
  function filterEmployeeDirectory(items, rawQuery, providers = []) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const q = typeof rawQuery === 'string' ? rawQuery.trim().toLowerCase() : '';
    if (!q) return items.slice();
    const tokens = q.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return items.slice();

    const scored = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') continue;
      const title = String(item.title || '').toLowerCase();
      const pid = String(item.providerId || '').toLowerCase();
      const pname = providerDisplayName(item.providerId, providers).toLowerCase();
      const model = String(item.model || '').toLowerCase();
      const sourceLabel = String(item.sourceLabel || '').toLowerCase();
      const id = String(item.id || '').toLowerCase();
      const haystack = title + '\n' + pid + '\n' + pname + '\n' + model + '\n' + sourceLabel + '\n' + id;
      if (!tokens.every(tok => haystack.includes(tok))) continue;
      let rank = 2;
      if (title.startsWith(q)) rank = 0;
      else if (title.includes(q)) rank = 1;
      scored.push({ item, rank, idx: i });
    }
    scored.sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx));
    return scored.map(x => x.item);
  }

  function providerKindLabel(kind) {
    if (kind === 'native') return '原生可执行文件';
    if (kind === 'package') return '受信 Node CLI 包';
    if (kind === 'launcher') return '启动脚本';
    return '本机入口';
  }

  function isChatCapableProvider(provider) {
    return Boolean(provider && provider.found && provider.adapter === 'chat');
  }

  function safeAvatarUrl(raw, currentOrigin = '') {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 512 || /[\u0000-\u001f\s\\]/.test(s) || s.includes('..')) return '';
    if (/\.(?:svg|html?|m?js)(?:$|[?#])/i.test(s)) return '';

    if (/^oxdesk:\/\/app\/avatars\/[a-f0-9]{64}$/.test(s)) return s;
    // Only the isolated HTTP fixture uses named raster assets. The desktop
    // renderer receives opaque, source-verified portrait tokens exclusively.
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin)) return '';
    if (!s.includes(':') && !s.startsWith('/')) {
      return /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:png|webp|jpe?g|gif)$/i.test(s) ? s : '';
    }

    // 2. Host-served same-origin oxdesk://app/... or loopback test origin
    try {
      const u = new URL(s);
      if (u.username || u.password || u.hash || u.search) return '';
      if (!/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+$/.test(u.pathname) || u.pathname.includes('..')) return '';
      if (u.origin === currentOrigin && /^\/avatars\/[\w-]+\.(png|webp|jpe?g|gif)$/i.test(u.pathname)) {
        return s;
      }
      return '';
    } catch {
      return '';
    }
  }

  function receiptStatusMeta(status) {
    const key = typeof status === 'string' ? status : 'unknown';
    return Object.prototype.hasOwnProperty.call(RECEIPT_STATUS_META, key)
      ? RECEIPT_STATUS_META[key]
      : RECEIPT_STATUS_META.unknown;
  }

  function isReceiptException(status) {
    return status === 'failed' || status === 'unknown' || status === 'cancelled';
  }

  // A receipt and the history row are different views of the same operation.
  // Never match on text: sending identical messages is valid. A :q or a :a
  // alone proves neither successful delivery nor successful processing.
  function planLibraryReceipts(history, receipts, dismissed = () => false) {
    const rows = new Map(history.map(m => [m.id, m]));
    const notices = new Map(), omit = new Set(), floating = [];
    for (const m of history) {
      if (!m.noticeStatus || !m.jobId || m.id !== m.jobId + ':a') continue;
      const q = rows.get(m.jobId + ':q');
      if (!q || q.role !== 'user') continue;
      omit.add(m.id);
      if (!q.receiptOutcome && !dismissed(m.jobId)) {
        notices.set(q.id, { jobId: m.jobId, status: m.noticeStatus, error: m.text, text: q.text });
      }
    }
    for (const rec of receipts) {
      if (!rec) continue;
      const q = rec.jobId && rows.get(rec.jobId + ':q');
      const a = rec.jobId && rows.get(rec.jobId + ':a');
      if (rec.status === 'failed' || rec.status === 'cancelled') {
        if (dismissed(rec.jobId || rec.operationId) || q?.receiptOutcome) continue;
        if (q?.role === 'user') {
          if (!notices.has(q.id)) notices.set(q.id, { ...rec, text: q.text || rec.text });
          continue;
        }
      } else if (rec.status === 'unknown') {
        if (q?.receiptOutcome) continue;
      } else if (q || a) continue;
      floating.push(rec);
    }
    const messages = omit.size || notices.size
      ? history.filter(m => !omit.has(m.id)).map(m => notices.has(m.id) ? { ...m, receiptNotice: notices.get(m.id) } : m)
      : history;
    return { messages, floating };
  }

  function summarizeEmployeeWorkState({
    canTalk = true,
    status = null,
    receipts = [],
    hasLiveWatch = false,
    talking = false
  } = {}) {
    if (!canTalk) {
      return { key: 'readonly', label: '只读', tone: 'neutral', variant: 'badge', busy: false };
    }
    const st = status || { checked: false, loading: false, online: false, canSend: false, reason: '' };
    if (!st.checked || (st.loading && !st.online)) {
      return { key: 'checking', label: '检查中', tone: 'info', variant: 'inline', busy: false };
    }
    if (!st.online) {
      return { key: 'offline', label: '离线 · 历史可读', tone: 'muted', variant: 'badge', busy: false };
    }
    if (!st.canSend) {
      return { key: 'blocked', label: '暂不可发', tone: 'warn', variant: 'badge', busy: false };
    }

    const list = Array.isArray(receipts) ? receipts : [];
    let processingCount = 0;
    let queuedWaitingCount = 0;
    let steerWaitingCount = 0;
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      if (r.status === 'processing') {
        processingCount++;
      } else if (r.status === 'pending' || r.status === 'accepted') {
        if (r.mode === 'steer') steerWaitingCount++;
        else queuedWaitingCount++;
      }
    }

    const isActivelyWorking = Boolean(hasLiveWatch || processingCount > 0);
    if (isActivelyWorking && queuedWaitingCount > 0) {
      return { key: 'working', label: '工作中 · ' + queuedWaitingCount + ' 排队', tone: 'info', variant: 'inline', busy: true };
    }
    if (isActivelyWorking && steerWaitingCount > 0) {
      return { key: 'working', label: '工作中 · 插话投递中', tone: 'info', variant: 'inline', busy: true };
    }
    if (isActivelyWorking) {
      return { key: 'working', label: '工作中', tone: 'info', variant: 'inline', busy: true };
    }
    if (queuedWaitingCount > 0) {
      return {
        key: 'queued',
        label: queuedWaitingCount > 1 ? ('排队中 (' + queuedWaitingCount + ')') : '排队中',
        tone: 'info',
        variant: 'inline',
        busy: true
      };
    }
    if (steerWaitingCount > 0) {
      return { key: 'working', label: '插话投递中', tone: 'info', variant: 'inline', busy: true };
    }
    if (talking) {
      return { key: 'working', label: '发送中', tone: 'info', variant: 'inline', busy: true };
    }
    return { key: 'online', label: '在线', tone: 'ok', variant: 'inline', busy: false };
  }

  function normalizeTimestampMs(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
    return Math.trunc(raw);
  }

  function normalizeEmployeePreview(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\r\n\t\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function formatEmployeeListSubline(item, now = Date.now()) {
    const preview = normalizeEmployeePreview(item && item.lastMessagePreview);
    if (preview) {
      return { text: preview, kind: 'preview' };
    }
    const ts = normalizeTimestampMs(item && item.updatedAt);
    if (ts !== null) {
      const rel = formatRelativeTime(ts, now);
      if (rel) return { text: rel, kind: 'date' };
    }
    return { text: '', kind: 'empty' };
  }

  const UNKNOWN_EMPLOYEE_MODEL_TOKENS = new Set([
    'auto',
    'default',
    'unknown',
    'unset',
    'none',
    'null',
    'undefined'
  ]);

  function formatEmployeeModelMeta(model, modelSource) {
    const cleanModel = typeof model === 'string' ? model.trim() : '';
    if (!cleanModel || UNKNOWN_EMPLOYEE_MODEL_TOKENS.has(cleanModel.toLowerCase())) {
      return { model: '', source: '', sourceLabel: '', text: '' };
    }
    const rawSource = typeof modelSource === 'string' ? modelSource.trim().toLowerCase() : '';
    const source = rawSource === 'configured' || rawSource === 'recent' ? rawSource : '';
    const sourceLabel = source === 'configured'
      ? '当前配置'
      : (source === 'recent' ? '最近任务' : '');
    const text = sourceLabel ? (cleanModel + ' · ' + sourceLabel) : cleanModel;
    return { model: cleanModel, source, sourceLabel, text };
  }

  const MANUAL_UNREAD_STORAGE_KEY = 'oxdesk-library-manual-unread-v1';

  function normalizeUnreadCount(raw) {
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
    return Math.trunc(raw);
  }

  function computeEffectiveUnreadCount(realUnread, manualUnread) {
    const real = normalizeUnreadCount(realUnread);
    return manualUnread ? Math.max(real, 1) : real;
  }

  function normalizeManualUnreadMap(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const src = (raw.v === 1 && raw.bySource && typeof raw.bySource === 'object' && !Array.isArray(raw.bySource))
      ? raw.bySource
      : raw;
    let sourceCount = 0;
    for (const [rawKey, rawList] of Object.entries(src)) {
      if (sourceCount >= 64) break;
      const sourceKey = typeof rawKey === 'string' ? rawKey.trim().slice(0, 200) : '';
      if (!sourceKey || !Array.isArray(rawList)) continue;
      const seen = new Set();
      const ids = [];
      for (const rawId of rawList) {
        if (ids.length >= 500) break;
        const empId = typeof rawId === 'string' ? rawId.trim().slice(0, 200) : '';
        if (!empId || seen.has(empId)) continue;
        seen.add(empId);
        ids.push(empId);
      }
      if (ids.length > 0) {
        out[sourceKey] = ids;
        sourceCount++;
      }
    }
    return out;
  }

  function formatUnreadBadge(count) {
    const n = normalizeUnreadCount(count);
    if (n <= 0) return '';
    return n > 99 ? '99+' : String(n);
  }

  function formatRelativeTime(ms, now = Date.now()) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    const ref = new Date(now);
    const diff = now - ms;
    if (diff >= 0 && diff < 60 * 1000) return '刚刚';

    const sameDay =
      d.getFullYear() === ref.getFullYear() &&
      d.getMonth() === ref.getMonth() &&
      d.getDate() === ref.getDate();
    if (sameDay) return pad2(d.getHours()) + ':' + pad2(d.getMinutes());

    const yesterday = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - 1);
    const isYesterday =
      d.getFullYear() === yesterday.getFullYear() &&
      d.getMonth() === yesterday.getMonth() &&
      d.getDate() === yesterday.getDate();
    if (isYesterday) return '昨天 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());

    if (d.getFullYear() === ref.getFullYear()) {
      return (d.getMonth() + 1) + '月' + d.getDate() + '日';
    }
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
  }

  function formatClockTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  function formatFullTime(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '';
    const d = new Date(ms);
    return (
      d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
    );
  }

  function formatDuration(startMs, endMs) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return '';
    const ms = endMs - startMs;
    if (ms < 1000) return '不足 1 秒';
    const sec = ms / 1000;
    if (sec < 60) return (sec < 10 ? sec.toFixed(1) : Math.round(sec)) + ' 秒';
    const mins = Math.floor(sec / 60);
    const rem = Math.round(sec % 60);
    return rem > 0 ? mins + ' 分 ' + rem + ' 秒' : mins + ' 分钟';
  }

  function validateTitle(raw) {
    const text = typeof raw === 'string' ? raw : '';
    const trimmed = text.trim();
    if (!trimmed) {
      return { ok: true, trimmed: DEFAULT_SESSION_TITLE, length: 0, error: '' };
    }
    if (trimmed.length > TITLE_MAX) {
      return {
        ok: false,
        trimmed,
        length: trimmed.length,
        error: '对话名称不能超过 ' + TITLE_MAX + ' 个字符。'
      };
    }
    return { ok: true, trimmed, length: trimmed.length, error: '' };
  }

  function formatSessionModelLabel(model) {
    if (typeof model === 'string' && model.trim()) return model.trim();
    return CLIENT_DEFAULT_MODEL_LABEL;
  }

  function normalizeModelSlot(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const pid = typeof raw.providerId === 'string' ? raw.providerId.trim() : '';
    if (!pid) return null;
    const mod = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : null;
    return { providerId: pid, model: mod };
  }

  function normalizeSettingsModels(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      session: normalizeModelSlot(src.session),
      title: normalizeModelSlot(src.title),
      image: normalizeModelSlot(src.image),
      imageAdapter: Boolean(src.imageAdapter)
    };
  }

  function normalizeOpeningPrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      web: src.web === 'system' ? 'system' : 'tab',
      files: src.files === 'system' ? 'system' : 'tab'
    };
  }

  function normalizePluginSettingsValues(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const out = {};
    for (const [key, val] of Object.entries(src)) {
      if (typeof key !== 'string' || !key.trim()) continue;
      out[key] = normalizeModelSlot(val);
    }
    return out;
  }

  function normalizeFileAccessMode(raw) {
    if (raw === 'allowed' || raw === 'declined' || raw === 'ask') return raw;
    return 'ask';
  }

  function fileAccessMeta(mode) {
    const normalized = normalizeFileAccessMode(mode);
    if (normalized === 'allowed') {
      return { mode: 'allowed', label: '已允许', tone: 'ok', allowed: true };
    }
    if (normalized === 'declined') {
      return { mode: 'declined', label: '未允许', tone: 'muted', allowed: false };
    }
    return { mode: 'ask', label: '待授权', tone: 'muted', allowed: false };
  }

  const STANDARD_UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const LOCAL_TILE_FIT_OXDESK_RE = /^oxdesk:\/\/app\/local-tiles\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/fit$/i;
  const LOCAL_TILE_BASE_OXDESK_RE = /^oxdesk:\/\/app\/local-tiles\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/$/i;
  const CHAT_IMAGE_OXDESK_RE = /^oxdesk:\/\/app\/chat-image\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
  const CHAT_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
  const CHAT_IMAGE_MAX_COUNT = 6;
  const CHAT_IMAGE_MIME_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
  const CHAT_IMAGE_MIME_SET = new Set(CHAT_IMAGE_MIME_TYPES);

  function normalizeChatImageMimeType(raw) {
    if (typeof raw !== 'string') return '';
    const lower = raw.trim().toLowerCase().split(';')[0].trim();
    if (lower === 'image/jpg') return 'image/jpeg';
    return CHAT_IMAGE_MIME_SET.has(lower) ? lower : '';
  }

  function safeChatImageUrl(raw, currentOrigin = '') {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 512 || /[\u0000-\u001f\s\\]/.test(s) || s.includes('..') || s.includes('?') || s.includes('#')) {
      return '';
    }
    if (CHAT_IMAGE_OXDESK_RE.test(s)) return s;
    // Isolated loopback test fixture only
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin) && s.startsWith(currentOrigin + '/chat-image/')) {
      const rest = s.slice((currentOrigin + '/chat-image/').length);
      if (STANDARD_UUID_RE.test(rest)) return s;
    }
    return '';
  }

  function normalizeChatAttachment(raw, currentOrigin = '') {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const url = safeChatImageUrl(raw.url, currentOrigin);
    if (!url) return null;
    const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
    // Keep display basename only (strip any accidental path separators or control chars)
    const cleanName = rawName
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .split(/[\\/]/)
      .pop()
      .slice(0, 120);
    const mimeType = normalizeChatImageMimeType(raw.mimeType);
    const size = (typeof raw.size === 'number' && Number.isFinite(raw.size) && raw.size >= 0) ? Math.floor(raw.size) : null;
    const afterLine = (Number.isSafeInteger(raw.afterLine) && raw.afterLine >= 0) ? raw.afterLine : null;
    return {
      id: id || url.slice(url.lastIndexOf('/') + 1),
      name: cleanName || 'image',
      mimeType: mimeType || '',
      size,
      url,
      ...(afterLine !== null ? { afterLine } : {})
    };
  }

  function normalizeChatAttachments(list, currentOrigin = '') {
    if (!Array.isArray(list) || list.length === 0) return [];
    const out = [];
    for (const item of list) {
      const norm = normalizeChatAttachment(item, currentOrigin);
      if (norm) out.push(norm);
      if (out.length >= 24) break;
    }
    return out;
  }

  function validateChatImageCandidate({ mimeType, size } = {}) {
    const mime = normalizeChatImageMimeType(mimeType);
    if (!mime) {
      return { ok: false, mimeType: '', error: '仅支持 PNG、JPEG、WebP、GIF 格式图片。' };
    }
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
      return { ok: false, mimeType: mime, error: '图片内容为空或无法读取。' };
    }
    if (size > CHAT_IMAGE_MAX_BYTES) {
      return { ok: false, mimeType: mime, error: '单张图片不能超过 10 MiB。' };
    }
    return { ok: true, mimeType: mime, error: '' };
  }

  function chatAttachmentsSignature(list) {
    if (!Array.isArray(list) || list.length === 0) return '';
    return list.map(a => (a && typeof a === 'object' ? (String(a.id || '') + ':' + String(a.url || '') + ':' + (Number.isSafeInteger(a.afterLine) ? a.afterLine : '')) : '')).join('|');
  }

  // Split message text and positioned attachments into ordered text / attachment blocks so
  // inline reply images render at their exact authored positions instead of being dumped at the bottom.
  function buildInterleavedMessageSegments(rawText, rawAttachments, currentOrigin = '') {
    const text = typeof rawText === 'string' ? rawText : '';
    const atts = normalizeChatAttachments(rawAttachments, currentOrigin);
    if (atts.length === 0) {
      return text ? [{ kind: 'text', text }] : [];
    }
    const positioned = [];
    const trailing = [];
    for (const a of atts) {
      if (Number.isSafeInteger(a.afterLine) && a.afterLine >= 0) positioned.push(a);
      else trailing.push(a);
    }
    if (positioned.length === 0) {
      const out = [];
      if (text) out.push({ kind: 'text', text });
      if (trailing.length) out.push({ kind: 'attachments', attachments: trailing });
      return out;
    }
    if (!text) {
      return [{ kind: 'attachments', attachments: [...positioned, ...trailing] }];
    }

    const lines = text.split('\n');
    positioned.sort((a, b) => a.afterLine - b.afterLine);
    const segments = [];
    let cursor = 0;

    for (const att of positioned) {
      const pos = Math.max(0, Math.min(lines.length, att.afterLine));
      const chunk = lines.slice(cursor, pos).join('\n').trim();
      if (chunk) {
        segments.push({ kind: 'text', text: chunk });
      }
      cursor = Math.max(cursor, pos);
      const last = segments[segments.length - 1];
      if (last && last.kind === 'attachments') {
        last.attachments.push(att);
      } else {
        segments.push({ kind: 'attachments', attachments: [att] });
      }
    }

    const tailChunk = lines.slice(cursor).join('\n').trim();
    if (tailChunk) {
      segments.push({ kind: 'text', text: tailChunk });
    }
    if (trailing.length) {
      const last = segments[segments.length - 1];
      if (last && last.kind === 'attachments') {
        last.attachments.push(...trailing);
      } else {
        segments.push({ kind: 'attachments', attachments: trailing });
      }
    }
    return segments;
  }

  function isStandardUuid(raw) {
    return typeof raw === 'string' && STANDARD_UUID_RE.test(raw);
  }

  function parseLocalTileFitId(raw, currentOrigin = '') {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 512 || /[\u0000-\u001f\s\\]/.test(s) || s.includes('..')) return '';
    const m = LOCAL_TILE_FIT_OXDESK_RE.exec(s);
    if (m) return m[1];
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin) && s.startsWith(currentOrigin + '/local-tiles/')) {
      const rest = s.slice((currentOrigin + '/local-tiles/').length);
      const lm = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/fit$/i.exec(rest);
      if (lm) return lm[1];
    }
    return '';
  }

  function safeLocalTileBaseUrl(raw, expectedId = '', currentOrigin = '') {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 512 || /[\u0000-\u001f\s\\]/.test(s) || s.includes('..')) return '';
    let id = '';
    const m = LOCAL_TILE_BASE_OXDESK_RE.exec(s);
    if (m) {
      id = m[1];
    } else if (/^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin) && s.startsWith(currentOrigin + '/local-tiles/')) {
      const rest = s.slice((currentOrigin + '/local-tiles/').length);
      const lm = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/$/i.exec(rest);
      if (lm) id = lm[1];
    }
    if (!id || !isStandardUuid(id)) return '';
    if (expectedId && id.toLowerCase() !== String(expectedId).toLowerCase()) return '';
    return s;
  }

  function buildLocalTileUrl(tileBase, col, row, { expectedId = '', currentOrigin = '' } = {}) {
    const safeBase = safeLocalTileBaseUrl(tileBase, expectedId, currentOrigin);
    if (!safeBase) return '';
    if (!Number.isSafeInteger(col) || col < 0 || col > 9999999) return '';
    if (!Number.isSafeInteger(row) || row < 0 || row > 9999999) return '';
    return safeBase + col + '/' + row;
  }

  function computeVisibleTileRange({
    scrollLeft = 0,
    scrollTop = 0,
    viewportWidth = 0,
    viewportHeight = 0,
    imageWidth = 0,
    imageHeight = 0,
    tileSize = 768
  } = {}) {
    if (
      !Number.isFinite(imageWidth) || imageWidth <= 0 ||
      !Number.isFinite(imageHeight) || imageHeight <= 0 ||
      !Number.isFinite(tileSize) || tileSize <= 0
    ) {
      return { colStart: 0, colEnd: -1, rowStart: 0, rowEnd: -1, cols: 0, rows: 0, tiles: [] };
    }
    const cols = Math.ceil(imageWidth / tileSize);
    const rows = Math.ceil(imageHeight / tileSize);
    const vw = Math.max(1, Number.isFinite(viewportWidth) ? viewportWidth : 1);
    const vh = Math.max(1, Number.isFinite(viewportHeight) ? viewportHeight : 1);
    const sl = Math.max(0, Number.isFinite(scrollLeft) ? scrollLeft : 0);
    const st = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);

    const colStart = Math.min(cols - 1, Math.max(0, Math.floor(sl / tileSize)));
    const colEnd = Math.min(cols - 1, Math.max(colStart, Math.floor((sl + vw - 1) / tileSize)));
    const rowStart = Math.min(rows - 1, Math.max(0, Math.floor(st / tileSize)));
    const rowEnd = Math.min(rows - 1, Math.max(rowStart, Math.floor((st + vh - 1) / tileSize)));

    const tiles = [];
    for (let row = rowStart; row <= rowEnd; row++) {
      for (let col = colStart; col <= colEnd; col++) {
        tiles.push({
          key: col + ':' + row,
          col,
          row,
          left: col * tileSize,
          top: row * tileSize,
          width: Math.min(tileSize, imageWidth - col * tileSize),
          height: Math.min(tileSize, imageHeight - row * tileSize)
        });
      }
    }
    return { colStart, colEnd, rowStart, rowEnd, cols, rows, tiles };
  }

  function safeFilePreviewUrl(raw, currentOrigin = '') {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 512 || /[\u0000-\u001f\s\\]/.test(s) || s.includes('..')) return '';
    if (/\.(?:svg|html?|m?js)(?:$|[?#])/i.test(s)) return '';
    if (/^oxdesk:\/\/app\/file-preview\/[0-9a-f-]{8,64}$/i.test(s)) return s;
    if (LOCAL_TILE_FIT_OXDESK_RE.test(s)) return s;
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin)) return '';
    if (parseLocalTileFitId(s, currentOrigin)) return s;
    if (!s.includes(':') && !s.startsWith('/')) {
      return /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:png|webp|jpe?g|gif|bmp)$/i.test(s) ? s : '';
    }
    if (s.startsWith(currentOrigin + '/')) {
      const rel = s.slice(currentOrigin.length + 1);
      return /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:png|webp|jpe?g|gif|bmp)$/i.test(rel) ? s : '';
    }
    return '';
  }

  function fileEntryKind(entryOrName, maybeType) {
    if (!entryOrName) return 'file';
    const isObj = typeof entryOrName === 'object';
    const type = isObj ? entryOrName.type : maybeType;
    if (type === 'folder') return 'folder';
    const name = String(isObj ? (entryOrName.name || '') : entryOrName).toLowerCase();
    if (/\.(?:md|markdown|mdx)$/.test(name)) return 'markdown';
    if (/\.(?:png|jpe?g|webp|gif|bmp|ico)$/.test(name)) return 'image';
    if (/\.(?:c?js|mjs|ts|tsx|jsx|json|css|html?|py|go|rs|java|c|cpp|h|sh|ps1|yml|yaml|toml|sql)$/.test(name)) return 'code';
    if (/\.(?:txt|log|csv|ini|env)$/.test(name)) return 'text';
    return 'file';
  }

  const USAGE_UNIT_STORAGE_KEY = 'oxdesk-usage-unit-mode';
  const USAGE_UNIT_MODES = Object.freeze([
    { id: 'compact', label: 'K/M 紧凑' }
  ]);
  const USAGE_DAYS_OPTIONS = Object.freeze([7, 14, 30]);
  const USAGE_SECTION_STATES = Object.freeze(['ready', 'loading', 'stale', 'unavailable']);
  const USAGE_WORKERS_PAGE_SIZE = 5;
  const USAGE_TREND_PAGE_SIZE = 7;

  function normalizeUsageUnitMode() {
    return 'compact';
  }

  function isMeasuredTokenCount(val) {
    return typeof val === 'number' && Number.isFinite(val) && val >= 0;
  }

  function trimCompactDecimal(str) {
    return String(str).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
  }

  function formatUsageNumber(val) {
    if (!isMeasuredTokenCount(val)) return '—';
    return Math.round(val).toLocaleString('en-US');
  }

  function formatUsageCompact(val, { withUnit = false } = {}) {
    if (!isMeasuredTokenCount(val)) return '—';
    const n = Math.round(val);
    const unitSuffix = withUnit ? ' Tokens' : '';
    if (n < 1000) return n.toLocaleString('en-US') + unitSuffix;
    if (n < 1000000) {
      const k = n / 1000;
      const rounded = k >= 100 ? (Math.round(k * 10) / 10).toFixed(1) : (Math.round(k * 100) / 100).toFixed(2);
      return trimCompactDecimal(rounded) + 'K' + unitSuffix;
    }
    if (n < 1000000000) {
      const m = n / 1000000;
      const rounded = m >= 100 ? (Math.round(m * 10) / 10).toFixed(1) : (Math.round(m * 100) / 100).toFixed(2);
      return trimCompactDecimal(rounded) + 'M' + unitSuffix;
    }
    const b = n / 1000000000;
    const rounded = b >= 100 ? (Math.round(b * 10) / 10).toFixed(1) : (Math.round(b * 100) / 100).toFixed(2);
    return trimCompactDecimal(rounded) + 'B' + unitSuffix;
  }

  function formatUsageExact(val, { withUnit = true } = {}) {
    if (!isMeasuredTokenCount(val)) return '—';
    return Math.round(val).toLocaleString('en-US') + (withUnit ? ' Tokens' : '');
  }

  function formatUsageTokens(val, { withUnit = false } = {}) {
    if (!isMeasuredTokenCount(val)) return '—';
    return formatUsageCompact(val, { withUnit });
  }

  function formatUsageShare(part, total) {
    if (!isMeasuredTokenCount(part) || !isMeasuredTokenCount(total) || total <= 0) return '—';
    const pct = Math.min(100, Math.max(0, (part / total) * 100));
    if (pct === 0) return '0%';
    if (pct < 0.1) return '<0.1%';
    return trimCompactDecimal(pct.toFixed(1)) + '%';
  }

  /**
   * Decompose a usage record under the rule that `cached` is ALREADY included in `input`,
   * so `total = input + output = uncachedInput + cached + output` (never input + output + cached).
   * Example: input=100, cached=80, output=20, total=120 ->
   *   uncachedInput=20, cachedSeg=80, outputSeg=20, segmentSum=120, effectiveTotal=120.
   */
  function decomposeUsageTokens(row) {
    const src = row && typeof row === 'object' ? row : {};
    const input = isMeasuredTokenCount(src.input) ? src.input : null;
    const output = isMeasuredTokenCount(src.output) ? src.output : null;
    const cached = isMeasuredTokenCount(src.cached) ? src.cached : null;
    const total = isMeasuredTokenCount(src.total) ? src.total : null;

    let uncachedInput = 0;
    let cachedSeg = 0;
    if (input !== null) {
      cachedSeg = cached !== null ? Math.min(cached, input) : 0;
      uncachedInput = Math.max(0, input - cachedSeg);
    } else if (cached !== null) {
      cachedSeg = cached;
    }
    const outputSeg = output !== null ? output : 0;
    const segmentSum = uncachedInput + cachedSeg + outputSeg;
    const effectiveTotal = total !== null ? Math.max(total, segmentSum) : segmentSum;
    return {
      input,
      output,
      cached,
      total,
      uncachedInput,
      cachedSeg,
      outputSeg,
      segmentSum,
      effectiveTotal,
      hasMeasuredBreakdown: input !== null || output !== null || cached !== null
    };
  }

  function normalizeUsageSectionState(rawState, fallbackAvailable = false, fallbackLoading = false) {
    if (typeof rawState === 'string' && USAGE_SECTION_STATES.includes(rawState)) {
      return rawState;
    }
    if (fallbackLoading) return 'loading';
    return fallbackAvailable ? 'ready' : 'unavailable';
  }

  function usageSectionStateMeta(state, updating = false) {
    const st = USAGE_SECTION_STATES.includes(state) ? state : 'unavailable';
    const isUpd = Boolean(updating);
    if (st === 'ready') {
      return {
        state: 'ready',
        label: isUpd ? '后台更新中' : '',
        tone: isUpd ? 'info' : 'ok',
        isAvailable: true,
        isUpdating: isUpd,
        showBadge: isUpd
      };
    }
    if (st === 'stale') {
      return {
        state: 'stale',
        label: isUpd ? '缓存快照 · 更新中' : '缓存快照',
        tone: 'warn',
        isAvailable: true,
        isUpdating: isUpd,
        showBadge: true
      };
    }
    if (st === 'loading') {
      return {
        state: 'loading',
        label: '加载中…',
        tone: 'info',
        isAvailable: false,
        isUpdating: true,
        showBadge: true
      };
    }
    return {
      state: 'unavailable',
      label: '离线 / 未计量',
      tone: 'muted',
      isAvailable: false,
      isUpdating: isUpd,
      showBadge: true
    };
  }

  function formatUsageDateToday(now = new Date()) {
    const d = now instanceof Date ? now : new Date(now);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function isValidIsoDate(str) {
    return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str);
  }

  function validatePromoteInput({ name, role } = {}) {
    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName) {
      return { ok: false, name: '', role: '', error: '请填写申请员工名称。' };
    }
    if (trimmedName.length > PROMOTE_NAME_MAX) {
      return { ok: false, name: trimmedName, role: '', error: '员工名称不能超过 ' + PROMOTE_NAME_MAX + ' 个字符。' };
    }
    const validRoles = PROMOTE_ROLES.map(r => r.id);
    if (typeof role !== 'string' || !validRoles.includes(role)) {
      return { ok: false, name: trimmedName, role: '', error: '请选择有效的员工角色。' };
    }
    return { ok: true, name: trimmedName, role, error: '' };
  }

  function promotionStateMeta(state) {
    if (state === 'requested') {
      return { label: '已提交入职申请', tone: 'info', canApply: false, canCheck: true };
    }
    if (state === 'unknown') {
      return { label: '申请状态待确认', tone: 'warn', canApply: false, canCheck: true };
    }
    if (state === 'blocked') {
      return { label: '暂不可申请转员工', tone: 'muted', canApply: false, canCheck: false };
    }
    return { label: '', tone: 'neutral', canApply: true, canCheck: false };
  }

  function validateMessage(raw, { attachmentCount = 0 } = {}) {
    const text = typeof raw === 'string' ? raw : '';
    const hasAttachments = Number.isInteger(attachmentCount) && attachmentCount > 0;
    if (!text.trim() && !hasAttachments) {
      return { ok: false, length: text.length, error: '消息内容不能为空。' };
    }
    return { ok: true, length: text.length, error: '' };
  }

  function validateCustomModel(raw) {
    const text = typeof raw === 'string' ? raw : '';
    const trimmed = text.trim();
    if (!trimmed) {
      return { ok: false, trimmed: '', error: '请输入自定义模型名称，或切换回默认模型。' };
    }
    if (trimmed.length > MODEL_MAX) {
      return { ok: false, trimmed, error: '模型名称不能超过 ' + MODEL_MAX + ' 个字符。' };
    }
    return { ok: true, trimmed, error: '' };
  }

  function errorLabel(code) {
    return Object.prototype.hasOwnProperty.call(ERROR_LABELS, code)
      ? ERROR_LABELS[code]
      : '执行异常';
  }

  function providerStatusMeta(provider, checkState) {
    if (!provider) {
      return {
        badge: '未知状态',
        tone: 'muted',
        capabilityLabel: '未接通',
        installLabel: '未检测',
        summary: '尚未获取客户端检测结果。',
        canChat: false,
        canCheck: false
      };
    }

    if (!provider.found) {
      const isZcode = provider.id === 'zcode';
      const isKnownCatalog = Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, provider.id);
      return {
        badge: '未安装',
        tone: 'muted',
        capabilityLabel: isZcode ? '需手动关联' : ((provider.adapter === 'chat' || isKnownCatalog) ? '未安装' : '仅检测'),
        installLabel: '未发现',
        summary: isZcode
          ? '未在默认路径发现，可点击“选择已有安装”手动关联。'
          : (provider.adapter === 'chat' || isKnownCatalog)
            ? '本机未安装，安装并在官方 CLI 登录后重新检测。'
            : '本机未安装，当前版本暂不支持对话。',
        canChat: false,
        canCheck: false
      };
    }

    const kindText = providerKindLabel(provider.kind);

    if (provider.adapter !== 'chat') {
      const isLauncherOnly = provider.kind === 'launcher';
      return {
        badge: isLauncherOnly ? '已发现 · 未接通' : '已发现 · 仅检测',
        tone: isLauncherOnly ? 'warn' : 'neutral',
        capabilityLabel: isLauncherOnly ? '暂不可对话' : '暂不支持对话',
        installLabel: kindText,
        summary: isLauncherOnly
          ? '仅发现启动脚本（出于安全不执行脚本包装），未找到受信任的 CLI 入口，暂不可用于普通会话。'
          : '已发现本机安装，当前版本暂未开放聊天入口。',
        canChat: false,
        canCheck: false
      };
    }

    if (checkState && checkState.status === 'checking') {
      return {
        badge: '检查中…',
        tone: 'info',
        capabilityLabel: '支持普通对话',
        installLabel: kindText,
        summary: '正在核验版本与 CLI 状态…',
        canChat: true,
        canCheck: true
      };
    }

    if (checkState && checkState.status === 'ready') {
      const unverified = checkState.auth === 'unverified';
      return {
        badge: (unverified ? 'CLI 可调用 · v' : '可用 · v') + checkState.version,
        tone: unverified ? 'ready-unchecked' : 'ok',
        capabilityLabel: unverified ? '未验证账号登录' : '已验证登录',
        installLabel: kindText,
        summary: unverified
          ? 'CLI 可调用（未验证账号登录）；发送如提示未登录请在官方 CLI 完成登录。'
          : '兼容性与本机登录均已通过，可直接新建普通会话。',
        canChat: true,
        canCheck: true
      };
    }

    if (checkState && checkState.status === 'error' && checkState.error) {
      const isLogin = checkState.error.code === 'login';
      return {
        badge: errorLabel(checkState.error.code),
        tone: isLogin ? 'warn' : 'error',
        capabilityLabel: isLogin ? '待本机登录' : '检查未通过',
        installLabel: kindText,
        summary: checkState.error.message,
        canChat: true,
        canCheck: true
      };
    }

    return {
      badge: '已发现',
      tone: 'ready-unchecked',
      capabilityLabel: '支持普通对话',
      installLabel: kindText,
      summary: '已发现本机安装；可新建普通会话，或点击“检查可用性”核验状态。',
      canChat: true,
      canCheck: true
    };
  }

  function summarizeProvidersDock(providers, providerChecks, loading, error) {
    if (loading && (!providers || providers.length === 0)) {
      return { tone: 'info', short: '检测中…', sub: '正在扫描本机 AI 客户端…' };
    }
    if (error && (!providers || providers.length === 0)) {
      return { tone: 'error', short: '检测失败', sub: error.message || '无法读取本机客户端' };
    }
    const list = Array.isArray(providers) ? providers : [];
    const foundCount = list.filter(p => p.found).length;
    const chatReady = list.filter(isChatCapableProvider);

    if (chatReady.length === 0) {
      return {
        tone: 'warn',
        short: '无可用对话客户端',
        sub: '未发现可对话 AI · 已检测 ' + foundCount + '/' + list.length
      };
    }

    const checks = providerChecks || {};
    const checkingOne = chatReady.find(p => checks[p.id] && checks[p.id].status === 'checking');
    if (checkingOne) {
      return {
        tone: 'info',
        short: '检查 ' + checkingOne.name + '…',
        sub: '正在验证本机 CLI 状态'
      };
    }

    const readyList = chatReady.filter(p => checks[p.id] && checks[p.id].status === 'ready');
    if (readyList.length > 0) {
      const first = readyList[0];
      const firstCheck = checks[first.id];
      const isUnverified = firstCheck.auth === 'unverified';
      const label = readyList.length === 1
        ? first.name + (isUnverified ? ' CLI 可调用' : ' v' + firstCheck.version)
        : readyList.length + ' 个客户端已核验';
      return {
        tone: isUnverified ? 'ready-unchecked' : 'ok',
        short: label,
        sub: '可对话 ' + chatReady.length + ' 个 · 已发现 ' + foundCount + '/' + list.length
      };
    }

    const errored = chatReady.filter(p => checks[p.id] && checks[p.id].status === 'error');
    if (errored.length === chatReady.length) {
      const firstErr = checks[errored[0].id].error;
      return {
        tone: firstErr && firstErr.code === 'login' ? 'warn' : 'error',
        short: errored[0].name + ' ' + errorLabel(firstErr ? firstErr.code : 'cli'),
        sub: errored[0].name + ' 检查未通过'
      };
    }

    return {
      tone: 'ready-unchecked',
      short: chatReady.length === 1 ? chatReady[0].name + ' 已安装' : chatReady.length + ' 个 AI 可对话',
      sub: '可对话 ' + chatReady.length + ' 个 · 已发现 ' + foundCount + '/' + list.length
    };
  }

  const CODEX_ACCOUNT_LABEL_MAX = 40;
  const BUILTIN_CODEX_PROFILE_IDS = Object.freeze(['default', 'factory']);

  function normalizeCodexProfiles(raw) {
    const out = { items: [], defaultId: '' };
    if (!raw || typeof raw !== 'object') return out;
    const seen = new Set();
    const list = Array.isArray(raw.items) ? raw.items : [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = (typeof row.label === 'string' && row.label.trim()) ? row.label.trim() : id;
      const item = { id, label };
      if (row.builtin === true) item.builtin = true;
      if (row.external === true) item.external = true;
      if (row.empty === true) item.empty = true;
      if (typeof row.canLogin === 'boolean') item.canLogin = row.canLogin;
      if (typeof row.kind === 'string' && row.kind.trim()) item.kind = row.kind.trim();
      if (typeof row.source === 'string' && row.source.trim()) item.source = row.source.trim();
      if (row.state === 'available' || row.state === 'login' || row.state === 'unavailable') item.state = row.state;
      out.items.push(item);
    }
    const rawDef = typeof raw.defaultId === 'string' ? raw.defaultId.trim() : '';
    if (rawDef && seen.has(rawDef)) out.defaultId = rawDef;
    return out;
  }

  function isBuiltinCodexProfileId(id) {
    if (typeof id !== 'string') return false;
    return BUILTIN_CODEX_PROFILE_IDS.includes(id.trim().toLowerCase());
  }

  function canLoginCodexProfile(item, quotaEntry) {
    if (!item || typeof item !== 'object') return false;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || isBuiltinCodexProfileId(id)) return false;
    if (item.builtin === true || item.external === true || item.canLogin === false) return false;
    if (item.kind === 'builtin' || item.kind === 'external' || item.source === 'builtin' || item.source === 'external') return false;
    if (item.state === 'available') return false;
    if (quotaEntry && quotaEntry.data && quotaEntry.data.state === 'available') return false;
    if (item.canLogin === true || item.empty === true || item.state === 'login') return true;
    if (quotaEntry && quotaEntry.data && quotaEntry.data.state === 'login') return true;
    return false;
  }

  function validateCodexAccountLabel(raw) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) return { ok: false, error: '请输入账号名称。' };
    if (trimmed.length > CODEX_ACCOUNT_LABEL_MAX) {
      return { ok: false, error: '账号名称最多 ' + CODEX_ACCOUNT_LABEL_MAX + ' 个字。' };
    }
    if (/[\u0000-\u001f]/.test(trimmed)) {
      return { ok: false, error: '账号名称包含无效控制字符。' };
    }
    return { ok: true, trimmed };
  }

  function normalizeCodexAccountBinding(raw) {
    const out = {
      accountId: '',
      expected: '',
      canSwitch: false,
      reason: '',
      items: []
    };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.accountId === 'string') out.accountId = raw.accountId.trim();
    if (typeof raw.expected === 'string') out.expected = raw.expected;
    out.canSwitch = Boolean(raw.canSwitch);
    if (typeof raw.reason === 'string') out.reason = raw.reason.trim();
    if (typeof raw.follow === 'boolean') out.follow = raw.follow;
    if ('factoryAccountId' in raw) {
      out.factoryAccountId = (typeof raw.factoryAccountId === 'string' && raw.factoryAccountId.trim())
        ? raw.factoryAccountId.trim()
        : null;
    }
    const seen = new Set();
    const list = Array.isArray(raw.items) ? raw.items : [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = (typeof row.label === 'string' && row.label.trim()) ? row.label.trim() : id;
      out.items.push({ id, label });
    }
    return out;
  }

  function normalizeCodexFactoryStatus(raw) {
    const nonNegInt = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
    const out = {
      accountId: null,
      expected: '',
      items: [],
      running: false,
      applied: 0,
      waiting: 0,
      pinned: 0,
      failed: 0,
      errors: [],
      updatedAt: 0
    };
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.accountId === 'string' && raw.accountId.trim()) {
      out.accountId = raw.accountId.trim();
    }
    if (typeof raw.expected === 'string') out.expected = raw.expected;
    out.running = Boolean(raw.running);
    out.applied = nonNegInt(raw.applied);
    out.waiting = nonNegInt(raw.waiting);
    out.pinned = nonNegInt(raw.pinned);
    out.failed = nonNegInt(raw.failed);
    out.updatedAt = nonNegInt(raw.updatedAt);
    const seen = new Set();
    const list = Array.isArray(raw.items) ? raw.items : [];
    for (const row of list) {
      if (!row || typeof row !== 'object') continue;
      const id = typeof row.id === 'string' ? row.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label = (typeof row.label === 'string' && row.label.trim()) ? row.label.trim() : id;
      out.items.push({ id, label });
    }
    const errs = Array.isArray(raw.errors) ? raw.errors : [];
    for (const row of errs.slice(0, 64)) {
      if (!row || typeof row !== 'object') continue;
      const label = typeof row.label === 'string' ? row.label.trim() : '';
      const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
      if (!label && !reason) continue;
      out.errors.push({ label: label || '未知目标', reason: reason || '切换失败' });
    }
    return out;
  }

  function normalizeCodexProfileQuota(raw) {
    if (!raw || typeof raw !== 'object') {
      return { state: 'unavailable', windows: [] };
    }
    const state = raw.state === 'available' || raw.state === 'login' ? raw.state : 'unavailable';
    const windows = [];
    if (Array.isArray(raw.windows)) {
      for (const w of raw.windows.slice(0, 24)) {
        if (!w || typeof w !== 'object') continue;
        const label = typeof w.label === 'string' ? w.label.trim() : '';
        const rem = typeof w.remaining === 'number' && Number.isFinite(w.remaining)
          ? Math.max(0, Math.min(100, Math.round(w.remaining)))
          : null;
        if (rem === null) continue;
        const resetAt = typeof w.resetAt === 'number' && Number.isFinite(w.resetAt) && w.resetAt > 0
          ? Math.trunc(w.resetAt)
          : null;
        windows.push({ label: label || '额度', remaining: rem, resetAt });
      }
    }
    return { state, windows };
  }

  function formatCodexResetAt(ms, now = Date.now()) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
    try {
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return '';
      const cur = new Date(now);
      const sameDay = d.getFullYear() === cur.getFullYear() &&
        d.getMonth() === cur.getMonth() &&
        d.getDate() === cur.getDate();
      const hhmm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      if (sameDay) return hhmm;
      return pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) + ' ' + hhmm;
    } catch {
      return '';
    }
  }

  function formatCodexProfileQuotaSummary(quota, now = Date.now()) {
    if (!quota || typeof quota !== 'object') return { tone: 'muted', text: '未查询', lines: [] };
    const norm = normalizeCodexProfileQuota(quota);
    if (norm.state === 'login') {
      return { tone: 'warn', text: '需要本机 CLI 登录', lines: ['需要本机 CLI 登录'] };
    }
    if (norm.state !== 'available') {
      return { tone: 'muted', text: '暂不可用', lines: ['暂不可用'] };
    }
    if (norm.windows.length === 0) {
      return { tone: 'ok', text: '可用', lines: ['当前账号可用'] };
    }
    const lines = norm.windows.map(w => {
      const reset = formatCodexResetAt(w.resetAt, now);
      return [w.label, '剩余 ' + w.remaining + '%', reset ? ('重置 ' + reset) : ''].filter(Boolean).join(' · ');
    });
    const minRem = Math.min(...norm.windows.map(w => w.remaining));
    const tone = minRem <= 10 ? 'error' : (minRem <= 25 ? 'warn' : 'ok');
    const shortText = norm.windows.slice(0, 2).map(w => `${w.label} ${w.remaining}%`).join(' / ');
    return { tone, text: shortText, lines };
  }

  function formatCodexDefaultAccountOptionLabel(items, defaultId) {
    if (Array.isArray(items) && defaultId) {
      const hit = items.find(x => x && x.id === defaultId);
      if (hit && hit.label) return '跟随默认（' + hit.label + '）';
    }
    return '跟随默认';
  }

  function parseHashRoute(hash) {
    const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
    if (!raw || raw === 'workbench') return { kind: 'workbench', id: '' };
    if (raw === 'providers') return { kind: 'providers', id: '' };
    if (raw === 'files') return { kind: 'files', id: '' };
    if (raw === 'flows') return { kind: 'flows', id: '' };
    if (raw === 'projects') return { kind: 'projects', id: '' };
    if (raw === 'connectors') return { kind: 'connectors', id: '' };
    if (raw === 'plugins') return { kind: 'plugins', id: '' };
    if (raw === 'settings') return { kind: 'settings', id: '' };
    if (raw === 'usage') return { kind: 'usage', id: '' };
    if (raw.startsWith('session/')) {
      try {
        const id = decodeURIComponent(raw.slice('session/'.length));
        if (id) return { kind: 'session', id };
      } catch {
        return { kind: 'workbench', id: '' };
      }
    }
    if (raw.startsWith('library/')) {
      try {
        const id = decodeURIComponent(raw.slice('library/'.length));
        if (id) return { kind: 'library', id };
      } catch {
        return { kind: 'workbench', id: '' };
      }
    }
    return { kind: 'workbench', id: '' };
  }

  function buildHashRoute(tab) {
    if (!tab || tab.kind === 'workbench') return '';
    if (tab.kind === 'providers') return '#providers';
    if (tab.kind === 'files') return '#files';
    if (tab.kind === 'flows') return '#flows';
    if (tab.kind === 'projects') return '#projects';
    if (tab.kind === 'connectors') return '#connectors';
    if (tab.kind === 'plugins') return '#plugins';
    if (tab.kind === 'settings') return '#settings';
    if (tab.kind === 'usage') return '#usage';
    if (tab.kind === 'session' && tab.sessionId) return '#session/' + encodeURIComponent(tab.sessionId);
    if (tab.kind === 'library' && tab.libraryId) return '#library/' + encodeURIComponent(tab.libraryId);
    return '';
  }

  function isBrowserTabId(id) {
    return typeof id === 'string' && /^browser:[0-9a-f-]{8,64}$/i.test(id);
  }

  const BAD_LINK_CHARS_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
  const BARE_LOOPBACK_WEB_RE = /^(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i;
  const BARE_PRIVATE_IPV4_RE = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?::\d{1,5})?(?:[/?#].*)?$/;
  const BARE_HOST_PORT_RE = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+):\d{1,5}(?:[/?#].*)?$/i;

  function isLoopbackHost(rawHostname) {
    if (typeof rawHostname !== 'string') return false;
    const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host) return false;
    if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
    const ipv4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      return Number(ipv4[1]) <= 255 && Number(ipv4[2]) <= 255 && Number(ipv4[3]) <= 255;
    }
    return false;
  }

  function isPrivateLanHost(rawHostname) {
    if (typeof rawHostname !== 'string') return false;
    const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host || isLoopbackHost(host)) return false;
    if (
      /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:local|lan|home|internal)$/.test(host)
    ) {
      return true;
    }
    if (host.includes(':')) {
      return /^f[cd][0-9a-f]{0,2}:/.test(host);
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!ipv4) return false;
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    const c = Number(ipv4[3]);
    const d = Number(ipv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }

  function isAllowedLocalOrPrivateHost(rawHostname) {
    return isLoopbackHost(rawHostname) || isPrivateLanHost(rawHostname);
  }

  function isLocalOrPrivateWebUrl(raw) {
    if (typeof raw !== 'string') return false;
    const s = raw.trim();
    if (!s || BAD_LINK_CHARS_RE.test(s) || /\s/.test(s)) return false;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      if (u.username || u.password) return false;
      return Boolean(u.hostname && isAllowedLocalOrPrivateHost(u.hostname));
    } catch {
      return false;
    }
  }

  function parseAllowedWebUrl(raw, { allowBareDomain = false } = {}) {
    if (typeof raw !== 'string') return { ok: false, url: '', isLocalOrPrivate: false, error: '请输入有效网址。' };
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 4096 || BAD_LINK_CHARS_RE.test(trimmed) || /\s/.test(trimmed)) {
      return { ok: false, url: '', isLocalOrPrivate: false, error: '网址不能包含空格或控制字符。' };
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('\\\\') || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('/')) {
      return { ok: false, url: '', isLocalOrPrivate: false, error: '仅支持 http 或 https 网页地址。' };
    }

    const HTTP_PREFIX = 'http:' + '//';
    const HTTPS_PREFIX = 'https:' + '//';
    const lowerTrimmed = trimmed.toLowerCase();
    let candidate = '';
    if (lowerTrimmed.startsWith(HTTP_PREFIX) || lowerTrimmed.startsWith(HTTPS_PREFIX)) {
      candidate = trimmed;
    } else if (BARE_LOOPBACK_WEB_RE.test(trimmed)) {
      candidate = HTTP_PREFIX + trimmed;
    } else if (allowBareDomain && BARE_PRIVATE_IPV4_RE.test(trimmed)) {
      candidate = HTTP_PREFIX + trimmed;
    } else if (allowBareDomain && !trimmed.includes('://') && BARE_HOST_PORT_RE.test(trimmed)) {
      const hostMatch = BARE_HOST_PORT_RE.exec(trimmed);
      const scheme = hostMatch && isAllowedLocalOrPrivateHost(hostMatch[1]) ? HTTP_PREFIX : HTTPS_PREFIX;
      candidate = scheme + trimmed;
    } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return { ok: false, url: '', isLocalOrPrivate: false, error: '仅支持 http 或 https 网页地址。' };
    } else if (allowBareDomain) {
      const hostPart = trimmed.split(/[/?#]/)[0] || '';
      const scheme = isAllowedLocalOrPrivateHost(hostPart) ? HTTP_PREFIX : HTTPS_PREFIX;
      candidate = scheme + trimmed;
    } else {
      return { ok: false, url: '', isLocalOrPrivate: false, error: '仅支持 http 或 https 网页地址。' };
    }

    try {
      const u = new URL(candidate);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') {
        return { ok: false, url: '', isLocalOrPrivate: false, error: '仅支持 http 或 https 网页地址。' };
      }
      if (u.username || u.password) {
        return { ok: false, url: '', isLocalOrPrivate: false, error: '网址不能包含账号或密码信息。' };
      }
      if (!u.hostname) {
        return { ok: false, url: '', isLocalOrPrivate: false, error: '请输入有效的主机地址。' };
      }
      const isLocalOrPrivate = isAllowedLocalOrPrivateHost(u.hostname);
      const isPublic = !isPrivateOrNonPublicHost(u.hostname);
      if (!isLocalOrPrivate && !isPublic) {
        return { ok: false, url: '', isLocalOrPrivate: false, error: '不支持访问该受限或无效主机地址。' };
      }
      if (u.protocol === 'http:' && !isLocalOrPrivate) {
        return { ok: false, url: '', isLocalOrPrivate: false, error: '公网地址请使用 https，仅本机与私有局域网支持 http。' };
      }
      return { ok: true, url: u.href, isLocalOrPrivate, error: '' };
    } catch {
      return { ok: false, url: '', isLocalOrPrivate: false, error: '网址格式无效。' };
    }
  }

  function normalizeBrowserUrl(raw) {
    const parsed = parseAllowedWebUrl(raw, { allowBareDomain: true });
    return { ok: parsed.ok, url: parsed.url, error: parsed.error };
  }

  function classifyLocalFileTarget(raw, { allowRelative = false, allowBracketedSpace = false } = {}) {
    if (typeof raw !== 'string') return null;
    let s = raw.trim();
    let bracketed = false;
    if (s.startsWith('<') && s.endsWith('>') && s.length > 2) {
      s = s.slice(1, -1).trim();
      bracketed = true;
    }
    if (!s || s.length > 2048 || BAD_LINK_CHARS_RE.test(s)) return null;

    const anchorMatch = /#L([1-9]\d{0,6})(?:[-:]L?\d{1,7})?$/i.exec(s);
    const anchor = anchorMatch ? anchorMatch[0] : '';
    const body = anchorMatch ? s.slice(0, anchorMatch.index) : s;
    if (!body || /%(?:2f|5c|00)/i.test(body)) return null;

    // 1. Local file URI: strictly file:/// or file://localhost/ (block remote SMB/UNC file://host/...)
    if (/^file:/i.test(body)) {
      if (!/^file:\/\/(?:localhost)?\/(?![\\/])/i.test(body) || /[?#\\]/.test(body)) return null;
      const normalizedBody = body.replace(/^file:\/\/(?:localhost)?\//i, 'file:///');
      const uriPath = normalizedBody.slice('file://'.length);
      if (uriPath.length <= 1) return null;
      let decoded = '';
      try {
        decoded = decodeURIComponent(uriPath);
      } catch {
        return null;
      }
      if (!decoded || BAD_LINK_CHARS_RE.test(decoded) || /^[\\/]{2}/.test(decoded) || /^\/[\\/]/.test(decoded)) {
        return null;
      }
      return { kind: 'file', target: normalizedBody + anchor };
    }

    // 2. Reject UNC / protocol-relative / Windows device paths
    if (/^(?:\/\/|\\\\)/.test(body)) return null;

    // 3. Windows absolute path (C:/..., C:\..., or /C:/...)
    if (/^[A-Za-z]:[\\/]/.test(body) || /^\/[A-Za-z]:\//.test(body)) {
      if (/[?#]/.test(body)) return null;
      let decoded = body;
      try { decoded = decodeURIComponent(body); } catch { /* literal % in local filename */ }
      if (!decoded || BAD_LINK_CHARS_RE.test(decoded) || /^[\\/]{2}/.test(decoded)) return null;
      return { kind: 'file', target: body + anchor };
    }

    // 4. Reject all other URI schemes (javascript:, data:, vbscript:, oxdesk:, http:, custom:, etc.)
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(body)) return null;

    // 5. POSIX absolute path (/Users/..., /home/..., etc.) — never // or /\ or bare /
    if (body.startsWith('/') && !body.startsWith('//') && !body.startsWith('/\\') && body.length > 1) {
      if (/[?#]/.test(body)) return null;
      let decoded = body;
      try { decoded = decodeURIComponent(body); } catch { /* literal % in local filename */ }
      if (!decoded || BAD_LINK_CHARS_RE.test(decoded) || /^[\\/]{2}/.test(decoded)) return null;
      return { kind: 'file', target: body + anchor };
    }

    // 6. Reject stray leading backslash, pure #anchor, or ?query
    if (body.startsWith('\\') || body.startsWith('#') || body.startsWith('?')) return null;

    // 7. Relative local file path (Markdown links only; never browser address bar)
    if (!allowRelative) return null;
    const beforeHash = body.split(/[?#]/)[0];
    if (!beforeHash || beforeHash.includes(':')) return null;
    if (/\s/.test(beforeHash)) {
      const hasPathHint = bracketed || allowBracketedSpace || beforeHash.startsWith('./') || beforeHash.startsWith('../') || beforeHash.includes('/');
      if (!hasPathHint) return null;
    }
    let decodedRel = beforeHash;
    try { decodedRel = decodeURIComponent(beforeHash); } catch { /* literal % in local filename */ }
    if (!decodedRel || BAD_LINK_CHARS_RE.test(decodedRel)) return null;
    return { kind: 'file', target: s };
  }

  function classifyBrowserAddressInput(raw) {
    if (typeof raw !== 'string') {
      return { ok: false, kind: '', url: '', target: '', error: '请输入有效网址或本地文件路径。' };
    }
    let trimmed = raw.trim();
    if (!trimmed || trimmed.length > 4096 || BAD_LINK_CHARS_RE.test(trimmed)) {
      return { ok: false, kind: '', url: '', target: '', error: '地址不能包含控制字符。' };
    }
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      const unwrapped = trimmed.slice(1, -1).trim();
      if (/^(?:file:\/\/|[A-Za-z]:[\\/]|\/(?!\/))/i.test(unwrapped)) {
        trimmed = unwrapped;
      }
    }

    // 1. Local absolute path or file:/// / file://localhost/ -> route to read-only file viewer via links.open
    if (/^(?:file:|[A-Za-z]:[\\/]|\/(?!\/))/i.test(trimmed)) {
      const fileHit = classifyLocalFileTarget(trimmed, { allowRelative: false });
      if (fileHit) {
        return { ok: true, kind: 'file', url: '', target: fileHit.target, error: '' };
      }
      return { ok: false, kind: '', url: '', target: '', error: '不支持该本地文件地址（仅支持本机绝对路径、file:/// 或 file://localhost/）。' };
    }

    // 2. Reject UNC / protocol-relative explicitly
    if (/^(?:\/\/|\\\\)/.test(trimmed)) {
      return { ok: false, kind: '', url: '', target: '', error: '不支持 UNC 或网络共享路径。' };
    }

    // 3. Web URL (public HTTPS, or loopback / private LAN http/https with port)
    const web = parseAllowedWebUrl(trimmed, { allowBareDomain: true });
    if (web.ok) {
      return { ok: true, kind: 'web', url: web.url, target: web.url, error: '' };
    }
    return { ok: false, kind: '', url: '', target: '', error: web.error };
  }

  const LAYOUT_VERSION = 1;
  const LAYOUT_MAX_TABS = 40;
  const LAYOUT_TAB_KINDS = Object.freeze([
    'workbench',
    'providers',
    'session',
    'library',
    'browser',
    'files',
    'flows',
    'projects',
    'connectors',
    'plugins',
    'plugin',
    'settings',
    'usage'
  ]);
  const LAYOUT_SINGLETON_KINDS = new Set(['workbench', 'providers', 'files', 'flows', 'projects', 'connectors', 'plugins', 'settings', 'usage']);

  function parsePluginTabId(tabId) {
    if (typeof tabId !== 'string' || !tabId.startsWith('plugin:')) return null;
    const rest = tabId.slice('plugin:'.length);
    const sep = rest.indexOf(':');
    if (sep <= 0 || sep >= rest.length - 1) return null;
    const pluginId = rest.slice(0, sep).trim();
    const pageId = rest.slice(sep + 1).trim();
    if (!pluginId || !pageId || /[\u0000-\u001f]/.test(pluginId) || /[\u0000-\u001f]/.test(pageId)) return null;
    return { pluginId, pageId };
  }

  function sanitizeLayoutRelPath(raw) {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!trimmed || trimmed.length > 512 || /[\u0000-\u001f]/.test(trimmed)) return '';
    const segs = trimmed.split('/').filter(Boolean);
    if (segs.some(s => s === '.' || s === '..')) return '';
    return segs.join('/');
  }

  function normalizePersistedLayout(raw) {
    if (!raw || typeof raw !== 'object' || raw.v !== LAYOUT_VERSION || !Array.isArray(raw.tabs)) {
      return null;
    }
    const tabs = [];
    const seen = new Set();
    for (const entry of raw.tabs) {
      if (tabs.length >= LAYOUT_MAX_TABS) break;
      if (!entry || typeof entry !== 'object') continue;
      const kind = typeof entry.kind === 'string' ? entry.kind : '';
      if (!LAYOUT_TAB_KINDS.includes(kind)) continue;
      const rawTitle = typeof entry.title === 'string' ? entry.title.trim().slice(0, 200) : '';

      let item = null;
      if (LAYOUT_SINGLETON_KINDS.has(kind)) {
        item = { id: kind, kind };
        if (rawTitle) item.title = rawTitle;
        if (kind === 'files') {
          if (typeof entry.rootId === 'string' && entry.rootId.trim() && !/[\u0000-\u001f]/.test(entry.rootId)) {
            item.rootId = entry.rootId.trim().slice(0, 128);
          }
          const cleanPath = sanitizeLayoutRelPath(entry.path);
          if (cleanPath) item.path = cleanPath;
        }
      } else if (kind === 'session') {
        const sid = (typeof entry.id === 'string' && entry.id.startsWith('session:'))
          ? entry.id.slice('session:'.length).trim()
          : '';
        if (!sid || sid.length > 128 || /[\u0000-\u001f]/.test(sid)) continue;
        item = { id: 'session:' + sid, kind: 'session', sessionId: sid };
        if (rawTitle) item.title = rawTitle;
      } else if (kind === 'library') {
        const lid = (typeof entry.id === 'string' && entry.id.startsWith('library:'))
          ? entry.id.slice('library:'.length).trim()
          : '';
        if (!lid || lid.length > 128 || /[\u0000-\u001f]/.test(lid)) continue;
        item = { id: 'library:' + lid, kind: 'library', libraryId: lid };
        if (rawTitle) item.title = rawTitle;
      } else if (kind === 'browser') {
        if (!isBrowserTabId(entry.id)) continue;
        item = { id: entry.id, kind: 'browser', browserId: entry.id };
        if (rawTitle) item.title = rawTitle;
        if (typeof entry.url === 'string' && entry.url.trim()) {
          const check = normalizeBrowserUrl(entry.url);
          if (check.ok) item.url = check.url;
        }
      } else if (kind === 'plugin') {
        const parsed = parsePluginTabId(entry.id);
        const pluginId = (typeof entry.pluginId === 'string' && entry.pluginId.trim() && !/[\u0000-\u001f]/.test(entry.pluginId))
          ? entry.pluginId.trim()
          : (parsed ? parsed.pluginId : '');
        const pageId = (typeof entry.pageId === 'string' && entry.pageId.trim() && !/[\u0000-\u001f]/.test(entry.pageId))
          ? entry.pageId.trim()
          : (parsed ? parsed.pageId : '');
        if (!pluginId || !pageId) continue;
        item = { id: 'plugin:' + pluginId + ':' + pageId, kind: 'plugin', pluginId, pageId };
        if (rawTitle) item.title = rawTitle;
      }

      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      tabs.push(item);
    }

    if (tabs.length === 0) return null;
    const activeTabId = (typeof raw.activeTabId === 'string' && seen.has(raw.activeTabId))
      ? raw.activeTabId
      : tabs[0].id;
    const sidebarSection = raw.sidebarSection === 'library' ? 'library' : 'sessions';

    let recentTabIds;
    if (Array.isArray(raw.recentTabIds)) {
      const visits = new Set();
      for (const id of raw.recentTabIds.slice(-512)) {
        if (typeof id !== 'string' || !seen.has(id)) continue;
        visits.delete(id);
        visits.add(id);
      }
      visits.delete(activeTabId);
      visits.add(activeTabId);
      recentTabIds = [...visits];
    }

    const drafts = {};
    if (raw.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
      for (const [k, v] of Object.entries(raw.drafts)) {
        if (typeof v !== 'string' || v.length === 0) continue;
        if (!seen.has(k)) continue;
        if (k.startsWith('session:') || k.startsWith('library:')) {
          drafts[k] = v;
        }
      }
    }

    return {
      v: LAYOUT_VERSION,
      tabs,
      activeTabId,
      ...(recentTabIds ? { recentTabIds } : {}),
      sidebarSection,
      drafts
    };
  }

  function formatFileSize(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function parentRelPath(relPath) {
    if (typeof relPath !== 'string' || !relPath) return '';
    const parts = relPath.split('/').filter(Boolean);
    parts.pop();
    return parts.join('/');
  }

  function joinRelPath(base, name) {
    const cleanName = typeof name === 'string' ? name.replace(/^\/+|\/+$/g, '') : '';
    if (!cleanName) return base || '';
    return base ? base.replace(/\/+$/g, '') + '/' + cleanName : cleanName;
  }

  function matchesShortcutChord(event, spec) {
    if (!event || typeof spec !== 'string' || !spec.trim()) return false;
    const parts = spec.split('+').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (parts.length === 0) return false;
    const keyPart = parts[parts.length - 1];
    const mods = new Set(parts.slice(0, -1));
    const wantCtrl = mods.has('ctrl') || mods.has('control') || mods.has('mod') || mods.has('cmdorctrl');
    const wantAlt = mods.has('alt') || mods.has('option');
    const wantShift = mods.has('shift');
    const hasMod = Boolean(event.ctrlKey || event.metaKey);
    if (wantCtrl !== hasMod) return false;
    if (wantAlt !== Boolean(event.altKey)) return false;
    if (wantShift !== Boolean(event.shiftKey)) return false;
    const evKey = typeof event.key === 'string' ? event.key.toLowerCase() : '';
    return evKey === keyPart;
  }

  function formatPluginResult(result) {
    if (result === undefined) return '';
    if (typeof result === 'string') return result;
    try {
      return JSON.stringify(result, null, 2);
    } catch {
      return String(result);
    }
  }

  const SERVICE_CORE_META = Object.freeze({
    online: { label: '在线', tone: 'ok' },
    offline: { label: '已离线', tone: 'warn' },
    starting: { label: '启动中', tone: 'info' },
    unknown: { label: '状态未知', tone: 'muted' }
  });

  const EMPLOYEE_SERVICE_META = Object.freeze({
    online: { label: '在线', tone: 'ok' },
    offline: { label: '离线', tone: 'warn' },
    unknown: { label: '未知', tone: 'muted' }
  });

  function isNonNegativeInt(v) {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0;
  }

  function serviceStatusMeta(status, { loading = false, error = null } = {}) {
    if (!status) {
      if (loading) return { coreLabel: '检查中…', coreTone: 'info', dockSub: '检查中…', empLabel: '检查中', empTone: 'info', canRestart: false, restartGuard: '', restartGuardTone: 'info' };
      if (error) return { coreLabel: '读取失败', coreTone: 'error', dockSub: '读取失败', empLabel: '未知', empTone: 'muted', canRestart: false, restartGuard: '未能读取服务状态，请刷新后再试。', restartGuardTone: 'warn' };
      return { coreLabel: '状态未知', coreTone: 'muted', dockSub: '状态未知', empLabel: '未知', empTone: 'muted', canRestart: false, restartGuard: '未能确认本机运行任务数，暂不可重启。', restartGuardTone: 'warn' };
    }

    const coreKey = Object.prototype.hasOwnProperty.call(SERVICE_CORE_META, status.core) ? status.core : 'unknown';
    const core = SERVICE_CORE_META[coreKey];
    const empKey = Object.prototype.hasOwnProperty.call(EMPLOYEE_SERVICE_META, status.employeeService) ? status.employeeService : 'unknown';
    const emp = EMPLOYEE_SERVICE_META[empKey];

    const nativeKnown = isNonNegativeInt(status.nativeRunning);
    const nativeCount = nativeKnown ? status.nativeRunning : null;
    const empRunning = isNonNegativeInt(status.employeesRunning) ? status.employeesRunning : null;
    const empQueued = isNonNegativeInt(status.employeesQueued) ? status.employeesQueued : null;

    let dockSub = core.label;
    if (coreKey === 'online') {
      if (nativeCount !== null && nativeCount > 0) dockSub = '在线 · ' + nativeCount + ' 任务运行中';
      else if (empRunning !== null && empRunning > 0) dockSub = '在线 · ' + empRunning + ' 员工运行中';
    }

    let canRestart = false;
    let restartGuard = '';
    let restartGuardTone = 'warn';
    if (coreKey === 'starting') {
      restartGuard = '核心服务正在启动，请稍候。';
      restartGuardTone = 'info';
    } else if (coreKey === 'unknown') {
      restartGuard = status.coreError === 'coreProtocol'
        ? '核心通信协议不兼容，不是客户端版本号不同。客户端仍可打开，请检查核心安装。'
        : '服务状态未知，暂不可重启，请先刷新状态。';
    } else if (!nativeKnown) {
      restartGuard = '本机运行任务数未知，暂不可重启，请先刷新状态。';
    } else if (nativeCount > 0) {
      restartGuard = '当前有 ' + nativeCount + ' 轮桌面会话由核心直接执行，重启会中断。员工任务不计入。';
    } else if (coreKey === 'online') {
      canRestart = true;
    }

    let empDetail = '';
    if (empRunning !== null || empQueued !== null) {
      const parts = [];
      if (empRunning !== null) parts.push(empRunning + ' 运行');
      if (empQueued !== null) parts.push(empQueued + ' 排队');
      empDetail = parts.join(' · ');
    }

    return {
      coreKey,
      coreLabel: core.label,
      coreTone: core.tone,
      dockSub,
      empLabel: emp.label,
      empTone: emp.tone,
      empDetail,
      nativeLabel: nativeKnown ? (nativeCount > 0 ? nativeCount + ' 运行中' : '空闲 (0)') : '未知',
      canStart: coreKey === 'offline',
      canRestart,
      restartGuard,
      restartGuardTone
    };
  }

  function validateQrMatrix(modules) {
    if (!Array.isArray(modules)) return { ok: false, rows: 0, cols: 0, error: '二维码矩阵格式无效。' };
    const rows = modules.length;
    if (rows < 21 || rows > 177) return { ok: false, rows: 0, cols: 0, error: '二维码尺寸超出支持范围（21–177）。' };
    const first = modules[0];
    if (typeof first !== 'string') return { ok: false, rows: 0, cols: 0, error: '二维码矩阵行格式无效。' };
    const cols = first.length;
    if (cols < 21 || cols > 177) return { ok: false, rows: 0, cols: 0, error: '二维码宽度超出支持范围（21–177）。' };
    for (let i = 0; i < rows; i++) {
      const row = modules[i];
      if (typeof row !== 'string' || row.length !== cols || !/^[01]+$/.test(row)) {
        return { ok: false, rows: 0, cols: 0, error: '二维码矩阵包含非 0/1 字符或行宽不一致。' };
      }
    }
    return { ok: true, rows, cols, error: '' };
  }

  function computeQrCanvasLayout(rows, cols, targetPx = 196, minQuietModules = 4) {
    const quiet = Math.max(4, Math.floor(minQuietModules));
    const totalW = cols + quiet * 2;
    const totalH = rows + quiet * 2;
    const scale = Math.max(1, Math.floor(targetPx / Math.max(totalW, totalH)));
    return {
      quiet,
      scale,
      width: totalW * scale,
      height: totalH * scale
    };
  }

  // ---- Safe Zero-Dependency Markdown Parser (Pure AST, No Raw HTML, No Remote Images/Scripts) ----
  function isPrivateOrNonPublicHost(rawHostname) {
    if (typeof rawHostname !== 'string') return true;
    const host = rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host) return true;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.lan') ||
      host.endsWith('.home') ||
      host.endsWith('.arpa')
    ) {
      return true;
    }

    // IPv6 literal checks: block loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), multicast, IPv4-mapped
    if (host.includes(':')) {
      if (
        host === '::' ||
        host === '::1' ||
        host.startsWith('::ffff:') ||
        /^0+:/.test(host) ||
        /^f[cd][0-9a-f]{0,2}:/.test(host) ||
        /^fe[89ab][0-9a-f]:/.test(host) ||
        /^ff[0-9a-f]{0,2}:/.test(host)
      ) {
        return true;
      }
      return false;
    }

    // IPv4 literal checks (URL already canonicalizes integer/hex/octal IPv4 to dotted quad)
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      const c = Number(ipv4[3]);
      const d = Number(ipv4[4]);
      if (a > 255 || b > 255 || c > 255 || d > 255) return true;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
      if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16
      if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
      if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
      if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
      if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
      if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
      if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
      if (a >= 224) return true; // multicast & reserved
      return false;
    }

    // Require a public multi-label hostname (reject bare single-label intranet hostnames)
    if (!host.includes('.')) return true;
    return false;
  }

  function safeMarkdownHref(raw) {
    if (typeof raw !== 'string') return '';
    let s = raw.trim();
    if (s.startsWith('<') && s.endsWith('>') && s.length > 2) {
      s = s.slice(1, -1).trim();
    }
    if (!s || s.length > 2048) return '';
    const parsed = parseAllowedWebUrl(s, { allowBareDomain: false });
    return parsed.ok ? parsed.url : '';
  }

  function extractMarkdownLinkDestination(rawInner) {
    const trimmed = typeof rawInner === 'string' ? rawInner.trim() : '';
    if (!trimmed) return { dest: '', bracketed: false };
    if (trimmed.startsWith('<')) {
      const endAngle = trimmed.indexOf('>');
      if (endAngle > 1) {
        const after = trimmed.slice(endAngle + 1).trim();
        if (!after || /^"[^"]*"$/.test(after) || /^'[^']*'$/.test(after)) {
          return { dest: trimmed.slice(1, endAngle).trim(), bracketed: true };
        }
      }
    }
    const strippedTitle = trimmed.replace(/\s+(?:"[^"]*"|'[^']*')$/, '').trim();
    return { dest: strippedTitle, bracketed: false };
  }

  function classifyMarkdownLinkTarget(raw, { allowBracketedSpace = false } = {}) {
    if (typeof raw !== 'string') return null;
    let s = raw.trim();
    let bracketed = allowBracketedSpace;
    if (s.startsWith('<') && s.endsWith('>') && s.length > 2) {
      s = s.slice(1, -1).trim();
      bracketed = true;
    }
    if (!s || s.length > 2048 || BAD_LINK_CHARS_RE.test(s)) return null;

    // 1. Allowed web URL (public HTTPS, explicit http/https loopback & private LAN, or bare loopback)
    const webHref = safeMarkdownHref(s);
    if (webHref) return { kind: 'web', target: webHref };

    // 2. Local file target (file:///, file://localhost/, Windows/POSIX absolute, or local relative path)
    return classifyLocalFileTarget(s, { allowRelative: true, allowBracketedSpace: bracketed });
  }

  function findClosingBracket(str, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\' && i + 1 < str.length) { i++; continue; }
      if (ch === '\n') return -1;
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function findClosingParen(str, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < str.length; i++) {
      const ch = str[i];
      if (ch === '\\' && i + 1 < str.length) { i++; continue; }
      if (ch === '\n') return -1;
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function findInlineDelim(str, from, delim) {
    let i = from;
    while (i < str.length) {
      const ch = str[i];
      if (ch === '\n') return -1;
      if (ch === '\\' && i + 1 < str.length) { i += 2; continue; }
      if (ch === '`') {
        let ticks = 1;
        while (i + ticks < str.length && str[i + ticks] === '`') ticks++;
        const closeCode = str.indexOf('`'.repeat(ticks), i + ticks);
        if (closeCode !== -1 && str.slice(i + ticks, closeCode).indexOf('\n') === -1) {
          i = closeCode + ticks;
          continue;
        }
        i += ticks;
        continue;
      }
      if (str.startsWith(delim, i)) {
        if (i > from && str[i - 1] !== ' ') return i;
      }
      i++;
    }
    return -1;
  }

  function isEscapedAt(str, idx) {
    let slashes = 0;
    for (let k = idx - 1; k >= 0 && str[k] === '\\'; k--) slashes++;
    return (slashes & 1) === 1;
  }

  function isLikelyCurrencyOrProseMath(content) {
    if (typeof content !== 'string') return true;
    const trimmed = content.trim();
    if (!trimmed || trimmed.includes('`')) return true;
    // Block currency / prose phrases like "$50 USD and 60" or "$100 买两个"
    if (/^\d+(?:[.,]\d+)?\s+[^\\=+\-*/^_<>()[\]{}|]+$/.test(trimmed)) return true;
    // Block pure CJK prose accidentally wrapped in $...$ without any TeX command or math operator
    if (/[\u3400-\u9fff\uf900-\ufaff]/.test(trimmed) && !/[\\=^_<>+\-*/]/.test(trimmed)) return true;
    return false;
  }

  function findMathClosing(str, start, close, allowNewline) {
    const endLimit = str.length - close.length;
    for (let j = start; j <= endLimit; j++) {
      if (!allowNewline && str[j] === '\n') return -1;
      if (!str.startsWith(close, j) || isEscapedAt(str, j)) continue;
      if (close === '$') {
        // An unescaped '$' inside single-dollar math is never valid TeX; abort instead of swallowing later formulas
        if (str[j - 1] === '$' || str[j + 1] === '$') return -1;
        if (/\s/.test(str[j - 1] || '')) return -1;
        if (/\d/.test(str[j + 1] || '')) return -1;
      }
      return j;
    }
    return -1;
  }

  function matchBlockMath(lines, startIdx) {
    const line = lines[startIdx];
    const m = /^\s*(\$\$|\\\[)(.*)$/.exec(line);
    if (!m) return null;
    const open = m[1];
    const close = open === '$$' ? '$$' : '\\]';
    const rest = m[2];

    // Single-line block math: $$ ... $$ or \[ ... \]
    if (rest.trim()) {
      const closeInRest = findMathClosing(rest, 0, close, false);
      if (closeInRest !== -1) {
        const after = rest.slice(closeInRest + close.length);
        if (!after.trim()) {
          const tex = rest.slice(0, closeInRest).trim();
          if (tex) {
            return { tex, raw: line.trim(), nextIdx: startIdx + 1 };
          }
        }
        return null;
      }
    }

    // Multi-line block math: must find an explicit closing delimiter before EOF/code fence
    const bodyLines = [];
    if (rest.trim()) bodyLines.push(rest);
    const rawLines = [line];
    for (let j = startIdx + 1; j < lines.length; j++) {
      const cur = lines[j];
      if (isFenceStart(cur)) return null;
      rawLines.push(cur);
      const closeAt = findMathClosing(cur, 0, close, false);
      if (closeAt !== -1) {
        const after = cur.slice(closeAt + close.length);
        if (!after.trim()) {
          const before = cur.slice(0, closeAt);
          if (before.trim()) bodyLines.push(before);
          const tex = bodyLines.join('\n').trim();
          if (!tex) return null;
          return { tex, raw: rawLines.join('\n'), nextIdx: j + 1 };
        }
      }
      bodyLines.push(cur);
    }
    // Unclosed block math (e.g. incomplete / streaming): never swallow the rest of the message
    return null;
  }

  function parseMarkdownInlines(input, { allowLinks = true, depth = 0 } = {}) {
    const str = typeof input === 'string' ? input : '';
    const out = [];
    let buf = '';
    const flush = () => {
      if (buf) {
        out.push({ type: 'text', text: buf });
        buf = '';
      }
    };

    let i = 0;
    while (i < str.length) {
      const ch = str[i];

      // Preserve single line breaks for both live streaming fragments and plain-text messages
      if (ch === '\n') {
        flush();
        out.push({ type: 'br' });
        i++;
        continue;
      }

      // Inline code span (`...` or ``...``) — always takes precedence over math and formatting
      if (ch === '`') {
        let ticks = 1;
        while (i + ticks < str.length && str[i + ticks] === '`') ticks++;
        const delim = '`'.repeat(ticks);
        const closeIdx = str.indexOf(delim, i + ticks);
        if (closeIdx !== -1) {
          let codeText = str.slice(i + ticks, closeIdx);
          if (codeText.length >= 2 && codeText.startsWith(' ') && codeText.endsWith(' ') && codeText.trim().length > 0) {
            codeText = codeText.slice(1, -1);
          }
          flush();
          out.push({ type: 'code', text: codeText });
          i = closeIdx + ticks;
          continue;
        }
        buf += delim;
        i += ticks;
        continue;
      }

      // TeX math delimiters ($$...$$, \[...\], \(...\), $...$) — parsed before emphasis so _ / * inside TeX stay intact
      if (ch === '$' && str[i + 1] === '$' && !isEscapedAt(str, i)) {
        const closeIdx = findMathClosing(str, i + 2, '$$', true);
        if (closeIdx > i + 2) {
          const tex = str.slice(i + 2, closeIdx).trim();
          if (tex) {
            flush();
            out.push({ type: 'math', display: true, tex, raw: str.slice(i, closeIdx + 2) });
            i = closeIdx + 2;
            continue;
          }
        }
      }

      if (ch === '\\' && str[i + 1] === '[' && !isEscapedAt(str, i)) {
        const closeIdx = findMathClosing(str, i + 2, '\\]', true);
        if (closeIdx > i + 2) {
          const tex = str.slice(i + 2, closeIdx).trim();
          if (tex) {
            flush();
            out.push({ type: 'math', display: true, tex, raw: str.slice(i, closeIdx + 2) });
            i = closeIdx + 2;
            continue;
          }
        }
      }

      if (ch === '\\' && str[i + 1] === '(' && !isEscapedAt(str, i)) {
        const closeIdx = findMathClosing(str, i + 2, '\\)', false);
        if (closeIdx > i + 2) {
          const tex = str.slice(i + 2, closeIdx).trim();
          if (tex) {
            flush();
            out.push({ type: 'math', display: false, tex, raw: str.slice(i, closeIdx + 2) });
            i = closeIdx + 2;
            continue;
          }
        }
      }

      if (
        ch === '$' &&
        str[i + 1] !== '$' &&
        !/\s/.test(str[i + 1] || '') &&
        !/[A-Za-z0-9$]/.test(str[i - 1] || '') &&
        !isEscapedAt(str, i)
      ) {
        const closeIdx = findMathClosing(str, i + 1, '$', false);
        if (closeIdx > i + 1) {
          const content = str.slice(i + 1, closeIdx);
          if (!isLikelyCurrencyOrProseMath(content)) {
            flush();
            out.push({ type: 'math', display: false, tex: content.trim(), raw: str.slice(i, closeIdx + 1) });
            i = closeIdx + 1;
            continue;
          }
        }
      }

      // Backslash escape for ASCII punctuation (keep unclosed \( or \[ literal)
      if (ch === '\\' && i + 1 < str.length && /[\\`*_{}[\]()#+\-.!|>~$]/.test(str[i + 1])) {
        if ((str[i + 1] === '(' || str[i + 1] === '[') && !isEscapedAt(str, i)) {
          buf += '\\' + str[i + 1];
          i += 2;
          continue;
        }
        buf += str[i + 1];
        i += 2;
        continue;
      }

      // Angle-bracket autolink (<https:...>, <http:...>, <file:///...>, <file://localhost/...>)
      if (allowLinks && ch === '<' && depth < 4) {
        const closeA = str.indexOf('>', i + 1);
        if (closeA > i + 6 && str.slice(i + 1, closeA).indexOf('\n') === -1) {
          const candidate = str.slice(i + 1, closeA).trim();
          const safeHref = !/\s/.test(candidate) ? safeMarkdownHref(candidate) : '';
          if (safeHref) {
            flush();
            out.push({ type: 'link', kind: 'web', href: safeHref, target: safeHref, children: [{ type: 'text', text: safeHref }] });
            i = closeA + 1;
            continue;
          }
          if (/^file:\/\//i.test(candidate)) {
            const fileHit = classifyLocalFileTarget(candidate, { allowRelative: false });
            if (fileHit) {
              flush();
              out.push({ type: 'link', kind: 'file', target: fileHit.target, children: [{ type: 'text', text: candidate }] });
              i = closeA + 1;
              continue;
            }
          }
        }
      }

      // Markdown image ![alt](url) -> NEVER render <img> or load remote assets; render safe text placeholder
      if (ch === '!' && str[i + 1] === '[') {
        const closeB = findClosingBracket(str, i + 1);
        if (closeB !== -1 && str[closeB + 1] === '(') {
          const closeP = findClosingParen(str, closeB + 1);
          if (closeP !== -1) {
            const alt = str.slice(i + 2, closeB).trim();
            buf += alt ? ('[图片: ' + alt + ']') : '[图片]';
            i = closeP + 1;
            continue;
          }
        }
      }

      // Markdown link [label](url) -> allow safe web URLs (public HTTPS + local/LAN http/https) or local file targets
      if (allowLinks && ch === '[' && depth < 4) {
        const closeB = findClosingBracket(str, i);
        if (closeB !== -1 && str[closeB + 1] === '(') {
          const closeP = findClosingParen(str, closeB + 1);
          if (closeP !== -1) {
            const rawLabel = str.slice(i + 1, closeB);
            const rawUrl = str.slice(closeB + 2, closeP).trim();
            const { dest, bracketed } = extractMarkdownLinkDestination(rawUrl);
            const classified = classifyMarkdownLinkTarget(dest, { allowBracketedSpace: bracketed });
            if (classified) {
              flush();
              const children = rawLabel
                ? parseMarkdownInlines(rawLabel, { allowLinks: false, depth: depth + 1 })
                : [{ type: 'text', text: classified.target }];
              if (classified.kind === 'web') {
                out.push({ type: 'link', kind: 'web', href: classified.target, target: classified.target, children });
              } else {
                // File links NEVER expose a native href attribute
                out.push({ type: 'link', kind: 'file', target: classified.target, children });
              }
              i = closeP + 1;
              continue;
            }
            // Unsafe/non-public/HTTP/auth link: neutralize as selectable plain text label
            buf += rawLabel || '';
            i = closeP + 1;
            continue;
          }
        }
      }

      // Bold-italic (***...***)
      if (depth < 4 && ch === '*' && str[i + 1] === '*' && str[i + 2] === '*' && i + 3 < str.length && str[i + 3] !== ' ' && str[i + 3] !== '\n') {
        const closeIdx = findInlineDelim(str, i + 3, '***');
        if (closeIdx > i + 3) {
          flush();
          out.push({
            type: 'strong',
            children: [{
              type: 'em',
              children: parseMarkdownInlines(str.slice(i + 3, closeIdx), { allowLinks, depth: depth + 1 })
            }]
          });
          i = closeIdx + 3;
          continue;
        }
      }

      // Bold (**...** or __...__) — backtick-aware and same-line safe
      if (depth < 4 && ((ch === '*' && str[i + 1] === '*') || (ch === '_' && str[i + 1] === '_'))) {
        const marker = ch + ch;
        const prevCh = i > 0 ? str[i - 1] : '';
        const wordBoundBad = ch === '_' && /[A-Za-z0-9]/.test(prevCh);
        if (!wordBoundBad && i + 2 < str.length && str[i + 2] !== ' ' && str[i + 2] !== '\n') {
          const closeIdx = findInlineDelim(str, i + 2, marker);
          if (closeIdx > i + 2) {
            const afterCh = closeIdx + 2 < str.length ? str[closeIdx + 2] : '';
            if (!(ch === '_' && /[A-Za-z0-9]/.test(afterCh))) {
              flush();
              out.push({
                type: 'strong',
                children: parseMarkdownInlines(str.slice(i + 2, closeIdx), { allowLinks, depth: depth + 1 })
              });
              i = closeIdx + 2;
              continue;
            }
          }
        }
      }

      // Strikethrough (~~...~~)
      if (depth < 4 && ch === '~' && str[i + 1] === '~' && i + 2 < str.length && str[i + 2] !== ' ' && str[i + 2] !== '\n') {
        const closeIdx = findInlineDelim(str, i + 2, '~~');
        if (closeIdx > i + 2) {
          flush();
          out.push({
            type: 'del',
            children: parseMarkdownInlines(str.slice(i + 2, closeIdx), { allowLinks, depth: depth + 1 })
          });
          i = closeIdx + 2;
          continue;
        }
      }

      // Italic (*...*) — avoid single underscore to protect snake_case code identifiers
      if (depth < 4 && ch === '*' && str[i + 1] !== '*' && str[i + 1] !== ' ' && str[i + 1] !== '\n') {
        let closeIdx = -1;
        for (let j = i + 1; j < str.length; j++) {
          if (str[j] === '\\' && j + 1 < str.length) { j++; continue; }
          if (str[j] === '\n') break;
          if (str[j] === '`') {
            let ticks = 1;
            while (j + ticks < str.length && str[j + ticks] === '`') ticks++;
            const cc = str.indexOf('`'.repeat(ticks), j + ticks);
            if (cc !== -1 && str.slice(j + ticks, cc).indexOf('\n') === -1) { j = cc + ticks - 1; continue; }
          }
          if (str[j] === '*' && str[j - 1] !== ' ' && str[j + 1] !== '*' && str[j - 1] !== '*') {
            closeIdx = j;
            break;
          }
        }
        if (closeIdx > i + 1) {
          flush();
          out.push({
            type: 'em',
            children: parseMarkdownInlines(str.slice(i + 1, closeIdx), { allowLinks, depth: depth + 1 })
          });
          i = closeIdx + 1;
          continue;
        }
      }

      buf += ch;
      i++;
    }

    flush();
    return out;
  }

  function splitTableRow(line) {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
    const cells = [];
    let cur = '';
    let inTicks = 0;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === '\\' && trimmed[i + 1] === '|' && inTicks === 0) {
        cur += '|';
        i++;
      } else if (ch === '`') {
        let count = 1;
        while (i + count < trimmed.length && trimmed[i + count] === '`') count++;
        cur += '`'.repeat(count);
        if (inTicks === 0) inTicks = count;
        else if (inTicks === count) inTicks = 0;
        i += count - 1;
      } else if (ch === '|' && inTicks === 0) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableSeparator(line) {
    const trimmed = line.trim();
    if (!trimmed.includes('-') || !trimmed.includes('|')) return null;
    if (!/^\s*\|?\s*:?-+?:?(?:\s*\|\s*:?-+?:?)*\s*\|?\s*$/.test(trimmed)) return null;
    const cells = splitTableRow(trimmed);
    if (cells.length === 0) return null;
    return cells.map(c => {
      const left = c.startsWith(':');
      const right = c.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    });
  }

  function isFenceStart(line) {
    const m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) return null;
    const marker = m[1];
    const info = m[2].trim();
    if (marker[0] === '`' && info.includes('`')) return null;
    const langMatch = /^([A-Za-z0-9_+#.-]{1,24})/.exec(info);
    return { char: marker[0], len: marker.length, lang: langMatch ? langMatch[1] : '' };
  }

  function isBlockBoundary(lines, idx) {
    const line = lines[idx];
    if (!line.trim()) return true;
    if (isFenceStart(line)) return true;
    if (matchBlockMath(lines, idx)) return true;
    if (/^\s*#{1,6}\s+/.test(line)) return true;
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) return true;
    if (/^\s*>\s?/.test(line)) return true;
    if (/^\s*[-*+]\s+/.test(line)) return true;
    if (/^\s*\d+[.)]\s+/.test(line)) return true;
    if (line.includes('|') && idx + 1 < lines.length && parseTableSeparator(lines[idx + 1])) return true;
    return false;
  }

  function parseMarkdown(raw, depth = 0) {
    if (typeof raw !== 'string' || !raw) return [];
    const normalized = raw.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      // 1. Fenced code block (supports unclosed fences mid-stream!)
      const fence = isFenceStart(line);
      if (fence) {
        i++;
        const codeLines = [];
        let closed = false;
        const closeRe = new RegExp('^\\s*' + (fence.char === '`' ? '`' : '~') + '{' + fence.len + ',}\\s*$');
        while (i < lines.length) {
          if (closeRe.test(lines[i])) {
            closed = true;
            i++;
            break;
          }
          codeLines.push(lines[i]);
          i++;
        }
        blocks.push({ type: 'code', lang: fence.lang, text: codeLines.join('\n'), closed });
        continue;
      }

      // 1b. Block TeX math ($$...$$ or \[...\], single-line or multi-line; unclosed stays plain text)
      const blockMath = matchBlockMath(lines, i);
      if (blockMath) {
        blocks.push({ type: 'math', display: true, tex: blockMath.tex, raw: blockMath.raw });
        i = blockMath.nextIdx;
        continue;
      }

      // 2. ATX Heading (# .. ######)
      const headM = /^\s*(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (headM) {
        blocks.push({
          type: 'heading',
          level: headM[1].length,
          inlines: parseMarkdownInlines(headM[2])
        });
        i++;
        continue;
      }

      // 3. Horizontal rule
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
        blocks.push({ type: 'hr' });
        i++;
        continue;
      }

      // 4. GFM Table
      if (line.includes('|') && i + 1 < lines.length) {
        const sepAligns = parseTableSeparator(lines[i + 1]);
        if (sepAligns) {
          const headerCells = splitTableRow(line);
          if (headerCells.length === sepAligns.length && (headerCells.length >= 2 || line.trim().startsWith('|'))) {
            const colCount = headerCells.length;
            i += 2;
            const rows = [];
            while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !isFenceStart(lines[i])) {
              const rawCells = splitTableRow(lines[i]);
              const padded = [];
              for (let c = 0; c < colCount; c++) {
                padded.push(parseMarkdownInlines(rawCells[c] || ''));
              }
              rows.push(padded);
              i++;
            }
            blocks.push({
              type: 'table',
              alignments: sepAligns,
              headers: headerCells.map(c => parseMarkdownInlines(c)),
              rows
            });
            continue;
          }
        }
      }

      // 5. Blockquote
      if (/^\s*>\s?/.test(line) && depth < 3) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        blocks.push({ type: 'blockquote', blocks: parseMarkdown(quoteLines.join('\n'), depth + 1) });
        continue;
      }

      // 6 & 7. Unordered / Ordered lists (with task checkboxes & nested sub-lists)
      const listInfo = line => {
        const ul = /^(\s*)[-*+]\s+(.*)$/.exec(line);
        if (ul) return { indent: ul[1].length, ordered: false, start: 1, text: ul[2] };
        const ol = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line);
        if (ol) return { indent: ol[1].length, ordered: true, start: Math.max(1, Number(ol[2]) || 1), text: ol[3] };
        return null;
      };
      const firstList = listInfo(line);
      if (firstList) {
        const baseIndent = firstList.indent;
        const ordered = firstList.ordered;
        const startNum = firstList.start;
        const items = [];
        while (i < lines.length) {
          const cur = listInfo(lines[i]);
          if (!cur || cur.ordered !== ordered || cur.indent !== baseIndent) break;
          let headText = cur.text;
          let task = null;
          if (!ordered) {
            const tm = /^\[([ xX])\]\s+(.*)$/.exec(headText);
            if (tm) {
              task = tm[1].toLowerCase() === 'x' ? 'done' : 'todo';
              headText = tm[2];
            }
          }
          const itemLines = [headText];
          const childLines = [];
          i++;
          while (i < lines.length) {
            const nxt = lines[i];
            if (!nxt.trim()) break;
            const nxtIndent = /^(\s*)/.exec(nxt)[1].length;
            const nxtList = listInfo(nxt);
            if (nxtList && nxtList.indent === baseIndent) break;
            if (nxtList && nxtList.indent > baseIndent) {
              childLines.push(nxt.slice(Math.min(nxtIndent, baseIndent + 2)));
              i++;
              continue;
            }
            if (nxtIndent >= baseIndent + 2 && !isFenceStart(nxt)) {
              if (childLines.length > 0) childLines.push(nxt.slice(Math.min(nxtIndent, baseIndent + 2)));
              else itemLines.push(nxt.trim());
              i++;
              continue;
            }
            break;
          }
          const children = childLines.length > 0 && depth < 3
            ? parseMarkdown(childLines.join('\n'), depth + 1)
            : [];
          items.push({ inlines: parseMarkdownInlines(itemLines.join('\n')), task, children });
        }
        blocks.push({ type: 'list', ordered, start: startNum, items });
        continue;
      }

      // 8. Paragraph (preserves single newlines as <br> for plain text & streaming fragments)
      const paraLines = [line];
      i++;
      while (i < lines.length && !isBlockBoundary(lines, i)) {
        paraLines.push(lines[i]);
        i++;
      }
      blocks.push({
        type: 'paragraph',
        inlines: parseMarkdownInlines(paraLines.join('\n'))
      });
    }

    return blocks;
  }

  function projectStatusMeta(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s) return null;
    const key = s.toLowerCase().replace(/[\s-]+/g, '_');
    if (['active', 'running', 'in_progress', 'ongoing', 'working', 'open'].includes(key)) {
      return { label: '进行中', tone: 'ok' };
    }
    if (['planning', 'planned', 'draft', 'proposed', 'backlog'].includes(key)) {
      return { label: '规划中', tone: 'info' };
    }
    if (['blocked', 'at_risk', 'risk', 'stuck'].includes(key)) {
      return { label: '阻塞', tone: 'warn' };
    }
    if (['paused', 'hold', 'on_hold', 'suspended'].includes(key)) {
      return { label: '暂停', tone: 'warn' };
    }
    if (['done', 'completed', 'finished', 'shipped', 'delivered'].includes(key)) {
      return { label: '已完成', tone: 'ok' };
    }
    if (['archived', 'closed'].includes(key)) {
      return { label: '已归档', tone: 'muted' };
    }
    if (['cancelled', 'canceled'].includes(key)) {
      return { label: '已取消', tone: 'muted' };
    }
    return { label: s.length > 24 ? s.slice(0, 23) + '…' : s, tone: 'muted' };
  }

  function projectPriorityMeta(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s) return null;
    const key = s.toLowerCase().replace(/[\s-]+/g, '_');
    if (['p0', 'urgent', 'critical', 'highest'].includes(key)) {
      return { label: key === 'p0' ? 'P0' : '紧急', tone: 'error' };
    }
    if (['p1', 'high'].includes(key)) {
      return { label: key === 'p1' ? 'P1' : '高优', tone: 'warn' };
    }
    if (['p2', 'medium', 'normal'].includes(key)) {
      return { label: key === 'p2' ? 'P2' : '常规', tone: 'info' };
    }
    if (['p3', 'p4', 'low', 'lowest'].includes(key)) {
      return { label: key.startsWith('p') ? key.toUpperCase() : '低优', tone: 'muted' };
    }
    return { label: s.length > 16 ? s.slice(0, 15) + '…' : s, tone: 'muted' };
  }

  function todoStatusMeta(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    const key = s.toLowerCase().replace(/[\s-]+/g, '_');
    if (['done', 'completed', 'closed', 'resolved', 'finished'].includes(key)) {
      return { label: '已完成', tone: 'ok', done: true };
    }
    if (['in_progress', 'doing', 'active', 'running', 'working'].includes(key)) {
      return { label: '进行中', tone: 'info', done: false };
    }
    if (['blocked', 'stuck', 'waiting'].includes(key)) {
      return { label: '阻塞', tone: 'warn', done: false };
    }
    if (['cancelled', 'canceled'].includes(key)) {
      return { label: '已取消', tone: 'muted', done: true };
    }
    if (['dropped'].includes(key)) {
      return { label: '已放弃', tone: 'muted', done: true };
    }
    if (!s || ['open', 'todo', 'pending', 'new'].includes(key)) {
      return { label: '待办', tone: 'muted', done: false };
    }
    return { label: s.length > 18 ? s.slice(0, 17) + '…' : s, tone: 'muted', done: false };
  }

  function projectLinkTypeLabel(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s) return '链接';
    const key = s.toLowerCase();
    if (['doc', 'document', 'docs', 'spec', 'markdown', 'md', 'readme'].includes(key)) return '文档';
    if (['file', 'local', 'path'].includes(key)) return '文件';
    if (['dir', 'directory', 'folder', 'workspace'].includes(key)) return '目录';
    if (['repo', 'repository', 'git'].includes(key)) return '仓库';
    if (['web', 'url', 'link', 'http', 'https', 'site'].includes(key)) return '网页';
    if (['issue', 'pr', 'ticket', 'task'].includes(key)) return '工单';
    if (['note', 'memo', 'minutes', 'meeting'].includes(key)) return '备注';
    if (['dashboard', 'board', 'monitor'].includes(key)) return '面板';
    return s.length > 14 ? s.slice(0, 13) + '…' : s;
  }

  function connectorStateMeta(raw) {
    const s = typeof raw === 'string' ? raw.trim() : '';
    const key = s.toLowerCase().replace(/[\s-]+/g, '_');
    if (['ready', 'available', 'ok', 'healthy', 'active', 'enabled'].includes(key)) {
      return { label: '可用', tone: 'ok', ready: true };
    }
    if (['connected', 'online'].includes(key)) {
      return { label: '已连接', tone: 'ok', ready: true };
    }
    if (['needs_setup', 'unconfigured', 'setup_required', 'not_configured', 'missing_config'].includes(key)) {
      return { label: '待配置', tone: 'warn', ready: false };
    }
    if (['draft', 'pending_review', 'review'].includes(key)) {
      return { label: '草稿', tone: 'info', ready: false };
    }
    if (['degraded', 'partial', 'warning', 'pending', 'connecting', 'starting'].includes(key)) {
      return { label: key === 'connecting' || key === 'starting' ? '连接中' : '受限', tone: 'warn', ready: false };
    }
    if (['error', 'failed', 'unhealthy', 'broken', 'unauthorized', 'denied'].includes(key)) {
      return { label: '异常', tone: 'error', ready: false };
    }
    if (['disabled'].includes(key)) {
      return { label: '已停用', tone: 'muted', ready: false };
    }
    if (['disconnected', 'offline', 'inactive', 'unavailable', 'not_installed', 'unsupported'].includes(key)) {
      return { label: key === 'not_installed' ? '未安装' : '未连接', tone: 'muted', ready: false };
    }
    if (!s) return { label: '未知', tone: 'muted', ready: false };
    return { label: s.length > 16 ? s.slice(0, 15) + '…' : s, tone: 'muted', ready: false };
  }

  const CONNECTOR_SETUP_KEY_LABELS = Object.freeze({
    summary: '说明',
    note: '说明',
    notes: '说明',
    hint: '提示',
    guide: '配置方式',
    steps: '配置步骤',
    required: '必需项',
    missing: '缺失项',
    env: '环境变量',
    envVars: '环境变量',
    command: '依赖命令',
    binary: '依赖程序',
    path: '路径',
    configPath: '配置文件',
    endpoint: '地址',
    url: '地址',
    scope: '权限范围',
    status: '状态',
    detail: '详情'
  });

  function formatSetupPrimitive(val) {
    if (val === null || val === undefined) return '';
    if (typeof val === 'string') return val.trim();
    if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
    if (typeof val === 'boolean') return val ? '是' : '否';
    if (Array.isArray(val)) {
      const parts = val.map(formatSetupPrimitive).filter(Boolean);
      return parts.join('、');
    }
    if (typeof val === 'object') {
      const pairs = [];
      for (const [k, v] of Object.entries(val)) {
        const formatted = formatSetupPrimitive(v);
        if (formatted) pairs.push(k + ': ' + formatted);
      }
      return pairs.join('；');
    }
    return '';
  }

  function normalizeConnectorSetup(setup) {
    if (setup === null || setup === undefined) return [];
    if (typeof setup === 'string') {
      const lines = setup.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      return lines.map(value => ({ key: '', value }));
    }
    if (Array.isArray(setup)) {
      const rows = [];
      for (const item of setup) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const k = typeof item.label === 'string' && item.label.trim()
            ? item.label.trim()
            : (typeof item.key === 'string' && item.key.trim() ? item.key.trim() : '');
          const v = formatSetupPrimitive(
            item.value !== undefined ? item.value : (item.detail !== undefined ? item.detail : item.description)
          );
          if (v) rows.push({ key: k, value: v });
        } else {
          const v = formatSetupPrimitive(item);
          if (v) rows.push({ key: '', value: v });
        }
      }
      return rows;
    }
    if (typeof setup === 'object') {
      const rows = [];
      for (const [rawKey, rawVal] of Object.entries(setup)) {
        if (rawVal === null || rawVal === undefined) continue;
        if (typeof rawVal === 'string' && !rawVal.trim()) continue;
        if (Array.isArray(rawVal) && rawVal.length === 0) continue;
        const label = CONNECTOR_SETUP_KEY_LABELS[rawKey] || rawKey;
        const val = formatSetupPrimitive(rawVal);
        if (val) rows.push({ key: label, value: val });
      }
      return rows;
    }
    const fallback = formatSetupPrimitive(setup);
    return fallback ? [{ key: '', value: fallback }] : [];
  }

  const PROJECT_PHOTO_MAX_EDGE = 1920;
  const PROJECT_PHOTO_MAX_BYTES = 3 * 1024 * 1024;
  const PROJECT_PHOTO_THUMB_EDGE = 480;
  const PROJECT_PHOTO_THUMB_MAX_BYTES = 256 * 1024;
  const PROJECT_PHOTO_MIME_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
  const PROJECT_PHOTO_OXDESK_RE = /^oxdesk:\/\/app\/project-photo\/[A-Za-z0-9._/-]+$/;

  function clampUnitCoord(raw, fallback = 0.5) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.max(0, Math.min(1, n));
    return Math.round(clamped * 10000) / 10000;
  }

  function fitProjectPhotoDimensions(srcWidth, srcHeight, maxEdge = PROJECT_PHOTO_MAX_EDGE) {
    const w = Number(srcWidth);
    const h = Number(srcHeight);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      return { width: 1, height: 1 };
    }
    const cap = Number.isFinite(maxEdge) && maxEdge > 0 ? Math.floor(maxEdge) : PROJECT_PHOTO_MAX_EDGE;
    const longest = Math.max(w, h);
    if (longest <= cap) {
      return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
    }
    const scale = cap / longest;
    return {
      width: Math.max(1, Math.round(w * scale)),
      height: Math.max(1, Math.round(h * scale))
    };
  }

  function sanitizeProjectPhotoName(rawName) {
    const raw = typeof rawName === 'string' ? rawName : '';
    const cleaned = raw
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .split(/[\\/]/)
      .pop()
      .trim();
    const base = cleaned.replace(/\.[^.]{1,10}$/, '').trim();
    const stem = (base || 'photo').slice(0, 100);
    return stem + '.webp';
  }

  function safeProjectPhotoUrl(raw, currentOrigin = '') {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s || s.length > 1720 || /[\u0000-\u001f\s\\]/.test(s) || s.includes('..') || s.includes('?') || s.includes('#')) {
      return '';
    }
    if (/\.(?:svg|html?|m?js)(?:$|[?#])/i.test(s)) return '';
    if (PROJECT_PHOTO_OXDESK_RE.test(s)) return s;
    // Isolated local loopback visual/E2E verification harness only
    if (/^http:\/\/127\.0\.0\.1:\d+$/.test(currentOrigin) && s.startsWith(currentOrigin + '/project-photo/')) {
      const rest = s.slice((currentOrigin + '/project-photo/').length);
      if (/^[A-Za-z0-9._/-]+$/.test(rest) && !rest.includes('..')) return s;
    }
    return '';
  }

  function computePhotoCardSize(photoWidth, photoHeight, wallWidth) {
    const w = Number(photoWidth);
    const h = Number(photoHeight);
    const ratio = (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0)
      ? Math.max(0.58, Math.min(1.85, w / h))
      : 4 / 3;
    // Balanced tactile print scale: landscape slightly wider, portrait slightly taller
    const baseW = ratio >= 1.25 ? 204 : (ratio <= 0.85 ? 148 : 174);
    const maxW = Number.isFinite(wallWidth) && wallWidth > 0
      ? Math.max(116, Math.min(baseW, Math.floor(wallWidth * 0.44)))
      : baseW;
    const width = Math.round(maxW);
    const height = Math.max(96, Math.min(248, Math.round(width / ratio)));
    return { width, height };
  }

  function pluginPageWebUrl(pluginId, page) {
    if (!page || typeof page !== 'object') return '';
    if (typeof page.url === 'string' && page.url.trim()) return page.url.trim();
    if (typeof page.entry === 'string' && page.entry.trim() && typeof pluginId === 'string' && pluginId.trim()) {
      const rel = page.entry.trim().replace(/^\/+/, '');
      if (rel) return 'oxplugin://' + pluginId.trim() + '/' + rel;
    }
    return '';
  }

  function pluginPageWebBadge(page) {
    if (!page || typeof page !== 'object') return '';
    if (typeof page.url === 'string' && page.url.trim()) {
      try {
        const u = new URL(page.url.trim());
        return u.host || page.url.trim();
      } catch {
        return page.url.trim();
      }
    }
    if (typeof page.entry === 'string' && page.entry.trim()) {
      return '内置静态页';
    }
    return '';
  }

  function fnv1a32(str, seed) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function pluginPageBrowserId(pluginId, pageId) {
    const key = 'ox-plugin-web:' + String(pluginId || '') + ':' + String(pageId || '');
    const p1 = fnv1a32(key + '#1', 0x811c9dc5).toString(16).padStart(8, '0');
    const p2 = fnv1a32(key + '#2', 0x9e3779b9).toString(16).padStart(8, '0');
    const p3 = fnv1a32(key + '#3', 0x85ebca6b).toString(16).padStart(8, '0');
    const p4 = fnv1a32(key + '#4', 0xc2b2ae35).toString(16).padStart(8, '0');
    const hex = p1 + p2 + p3 + p4;
    const v4 = '4' + hex.slice(13, 16);
    const variantNibble = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
    return 'browser:' +
      hex.slice(0, 8) + '-' +
      hex.slice(8, 12) + '-' +
      v4 + '-' +
      variantNibble + hex.slice(17, 20) + '-' +
      hex.slice(20, 32);
  }

  const EFFORT_LABELS = Object.freeze({
    none: '关闭',
    minimal: '极简',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '超高',
    max: '极限',
    ultra: '极致'
  });

  function normalizeEffortLevels(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const val = item.trim();
      if (!val || val.length > 32 || /[\u0000-\u001f\s]/.test(val) || seen.has(val)) continue;
      seen.add(val);
      out.push(val);
    }
    return out;
  }

  function formatEffortLabel(level) {
    if (typeof level !== 'string' || !level.trim()) return '跟随默认';
    const key = level.trim();
    return Object.prototype.hasOwnProperty.call(EFFORT_LABELS, key) ? EFFORT_LABELS[key] : key;
  }

  function formatDefaultEffortOptionLabel(defaultEffort) {
    const clean = typeof defaultEffort === 'string' ? defaultEffort.trim() : '';
    return clean ? ('跟随默认（' + formatEffortLabel(clean) + '）') : '跟随默认';
  }

  function formatSessionEffortMeta(effort) {
    const clean = typeof effort === 'string' ? effort.trim() : '';
    return clean ? ('深度 ' + formatEffortLabel(clean)) : '';
  }

  function formatSessionConfigPillLabel(model, effort) {
    const cleanModel = typeof model === 'string' ? model.trim() : '';
    const cleanEffort = typeof effort === 'string' ? effort.trim() : '';
    const modelPart = cleanModel || '默认模型';
    const effortPart = cleanEffort ? formatEffortLabel(cleanEffort) : '默认深度';
    return modelPart + ' · ' + effortPart;
  }

  const APPROVAL_RULE_LABELS = Object.freeze({
    'links.open': '打开本机链接',
    'plugins.enable': '启用插件',
    'agy.commandOnce': 'AGY 执行命令',
    'projects.photos.edit': '编辑项目主页照片',
    'workspace.fileAccess': '本机文件只读访问',
    'employees.list': '查看员工列表',
    'employees.history': '读取员工历史',
    'employees.status': '查看员工状态',
    'employees.talk': '给员工发消息',
    'employees.request': '申请招募员工',
    'sessions.list': '查看会话列表',
    'sessions.get': '读取会话内容',
    'sessions.create': '新建普通会话',
    'sessions.send': '向会话发消息',
    'sessions.promote': '申请转正式员工',
    'projects.list': '查看项目列表',
    'projects.get': '查看项目详情',
    'connectors.list': '查看连接器',
    'files.list': '浏览本地文件',
    'files.read': '读取本地文件',
    'usage.read': '查看用量统计',
    'callAI': '外部调用 AI'
  });

  function formatApprovalRuleLabel(key, rawLabel) {
    const k = typeof key === 'string' ? key.trim() : '';
    if (k && Object.prototype.hasOwnProperty.call(APPROVAL_RULE_LABELS, k)) {
      return APPROVAL_RULE_LABELS[k];
    }
    const lbl = typeof rawLabel === 'string' ? rawLabel.trim() : '';
    if (lbl && lbl !== '本机工具请求') return lbl;
    return k || '自动通过项';
  }

  function resolveModelEffortConfig(modelEntry, selectedModel, { isCustom = false } = {}) {
    const entry = modelEntry && typeof modelEntry === 'object' ? modelEntry : null;
    const topLevels = normalizeEffortLevels(entry && entry.effortLevels);
    const items = Array.isArray(entry && entry.items) ? entry.items : [];
    const findItem = id => items.find(it => it && typeof it.id === 'string' && it.id.trim() === id) || null;
    const cleanSelected = typeof selectedModel === 'string' ? selectedModel.trim() : '';

    if (cleanSelected) {
      const hit = findItem(cleanSelected);
      if (hit) {
        const levels = Array.isArray(hit.effortLevels) ? normalizeEffortLevels(hit.effortLevels) : topLevels;
        const rawDef = typeof hit.defaultEffort === 'string' ? hit.defaultEffort.trim() : '';
        const defaultEffort = rawDef && (levels.length === 0 || levels.includes(rawDef)) ? rawDef : '';
        return { levels, defaultEffort, supported: levels.length > 0 };
      }
      return { levels: topLevels, defaultEffort: '', supported: topLevels.length > 0 };
    }

    if (isCustom) {
      return { levels: topLevels, defaultEffort: '', supported: topLevels.length > 0 };
    }

    const defaultModelId = typeof (entry && entry.defaultModel) === 'string' ? entry.defaultModel.trim() : '';
    const defaultHit = defaultModelId ? findItem(defaultModelId) : null;
    if (defaultHit) {
      const levels = Array.isArray(defaultHit.effortLevels) ? normalizeEffortLevels(defaultHit.effortLevels) : topLevels;
      const rawDef = typeof defaultHit.defaultEffort === 'string' ? defaultHit.defaultEffort.trim() : '';
      const defaultEffort = rawDef && (levels.length === 0 || levels.includes(rawDef)) ? rawDef : '';
      return { levels, defaultEffort, supported: levels.length > 0 };
    }
    return { levels: topLevels, defaultEffort: '', supported: topLevels.length > 0 };
  }

  const api = Object.freeze({
    TITLE_MAX,
    DEFAULT_SESSION_TITLE,
    CLIENT_DEFAULT_MODEL_LABEL,
    MODEL_MAX,
    PROMOTE_NAME_MAX,
    SETTINGS_MODEL_PURPOSES,
    PROMOTE_ROLES,
    PROVIDER_NAMES,
    ERROR_LABELS,
    TALK_MODE_STORAGE_KEY,
    TALK_MODES,
    normalizeTalkMode,
    providerDisplayName,
    filterEmployeeDirectory,
    providerKindLabel,
    isChatCapableProvider,
    safeAvatarUrl,
    receiptStatusMeta,
    ASSIGNED_TASK_STATUS_META,
    assignedTaskStatusMeta,
    isReceiptException,
    planLibraryReceipts,
    summarizeEmployeeWorkState,
    normalizeTimestampMs,
    normalizeEmployeePreview,
    formatEmployeeListSubline,
    formatEmployeeModelMeta,
    MANUAL_UNREAD_STORAGE_KEY,
    normalizeUnreadCount,
    computeEffectiveUnreadCount,
    normalizeManualUnreadMap,
    formatUnreadBadge,
    formatRelativeTime,
    formatClockTime,
    formatFullTime,
    formatDuration,
    validateTitle,
    formatSessionModelLabel,
    normalizeSettingsModels,
    normalizeOpeningPrefs,
    normalizePluginSettingsValues,
    normalizeFileAccessMode,
    fileAccessMeta,
    isStandardUuid,
    CHAT_IMAGE_MAX_BYTES,
    CHAT_IMAGE_MAX_COUNT,
    CHAT_IMAGE_MIME_TYPES,
    normalizeChatImageMimeType,
    safeChatImageUrl,
    normalizeChatAttachment,
    normalizeChatAttachments,
    validateChatImageCandidate,
    chatAttachmentsSignature,
    buildInterleavedMessageSegments,
    parseLocalTileFitId,
    safeLocalTileBaseUrl,
    buildLocalTileUrl,
    computeVisibleTileRange,
    safeFilePreviewUrl,
    fileEntryKind,
    USAGE_UNIT_STORAGE_KEY,
    USAGE_UNIT_MODES,
    USAGE_DAYS_OPTIONS,
    USAGE_SECTION_STATES,
    USAGE_WORKERS_PAGE_SIZE,
    USAGE_TREND_PAGE_SIZE,
    normalizeUsageUnitMode,
    isMeasuredTokenCount,
    formatUsageNumber,
    formatUsageCompact,
    formatUsageExact,
    formatUsageTokens,
    formatUsageShare,
    decomposeUsageTokens,
    normalizeUsageSectionState,
    usageSectionStateMeta,
    formatUsageDateToday,
    isValidIsoDate,
    validatePromoteInput,
    promotionStateMeta,
    validateMessage,
    validateCustomModel,
    errorLabel,
    providerStatusMeta,
    summarizeProvidersDock,
    serviceStatusMeta,
    validateQrMatrix,
    computeQrCanvasLayout,
    isBrowserTabId,
    isLoopbackHost,
    isPrivateLanHost,
    isLocalOrPrivateWebUrl,
    normalizeBrowserUrl,
    classifyLocalFileTarget,
    classifyBrowserAddressInput,
    LAYOUT_VERSION,
    LAYOUT_TAB_KINDS,
    parsePluginTabId,
    normalizePersistedLayout,
    formatFileSize,
    parentRelPath,
    joinRelPath,
    matchesShortcutChord,
    formatPluginResult,
    safeMarkdownHref,
    classifyMarkdownLinkTarget,
    parseMarkdownInlines,
    parseMarkdown,
    projectStatusMeta,
    projectPriorityMeta,
    todoStatusMeta,
    projectLinkTypeLabel,
    connectorStateMeta,
    normalizeConnectorSetup,
    PROJECT_PHOTO_MAX_EDGE,
    PROJECT_PHOTO_MAX_BYTES,
    PROJECT_PHOTO_THUMB_EDGE,
    PROJECT_PHOTO_THUMB_MAX_BYTES,
    PROJECT_PHOTO_MIME_TYPES,
    clampUnitCoord,
    fitProjectPhotoDimensions,
    sanitizeProjectPhotoName,
    safeProjectPhotoUrl,
    computePhotoCardSize,
    pluginPageWebUrl,
    pluginPageWebBadge,
    pluginPageBrowserId,
    EFFORT_LABELS,
    normalizeEffortLevels,
    formatEffortLabel,
    formatDefaultEffortOptionLabel,
    formatSessionEffortMeta,
    formatSessionConfigPillLabel,
    APPROVAL_RULE_LABELS,
    formatApprovalRuleLabel,
    resolveModelEffortConfig,
    normalizeCodexProfiles,
    CODEX_ACCOUNT_LABEL_MAX,
    isBuiltinCodexProfileId,
    canLoginCodexProfile,
    validateCodexAccountLabel,
    normalizeCodexAccountBinding,
    normalizeCodexFactoryStatus,
    normalizeCodexProfileQuota,
    formatCodexResetAt,
    formatCodexProfileQuotaSummary,
    formatCodexDefaultAccountOptionLabel,
    parseHashRoute,
    buildHashRoute
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.OxFormat = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
