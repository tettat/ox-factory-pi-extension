'use strict';
(function initWorkspaceViews(root) {
  const fmt = root.OxFormat;

  function mk(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function makeBadge(label, tone, extraClass) {
    const cls = extraClass ? 'ws-badge ' + extraClass : 'ws-badge';
    const badge = mk('span', cls, label);
    badge.setAttribute('data-tone', tone || 'muted');
    return badge;
  }

  function makeWorkerChip(workerName, canOpenLibrary, controller) {
    const clean = typeof workerName === 'string' ? workerName.trim() : '';
    if (!clean) return null;
    if (canOpenLibrary) {
      const btn = mk('button', 'proj-worker-chip proj-worker-chip-btn', clean);
      btn.type = 'button';
      btn.title = '在员工目录中打开 ' + clean;
      btn.addEventListener('click', () => {
        void controller.openProjectMember(clean);
      });
      return btn;
    }
    return mk('span', 'proj-worker-chip', clean);
  }

  function formatProjectTime(raw) {
    if (raw === null || raw === undefined || raw === '') return { rel: '', full: '' };
    const rel = fmt.formatRelativeTime(raw);
    const full = fmt.formatFullTime(raw);
    if (rel || full) return { rel: rel || full, full: full || rel };
    const text = typeof raw === 'string' ? raw.trim() : '';
    return { rel: text, full: text };
  }

  function inferProjectLinkKind(link) {
    const target = link && typeof link.target === 'string' ? link.target.trim() : '';
    if (/^https?:\/\//i.test(target)) return 'web';
    const type = link && typeof link.type === 'string' ? link.type.trim().toLowerCase() : '';
    if (['web', 'url', 'link', 'http', 'https', 'site', 'issue', 'pr', 'dashboard'].includes(type)) return 'web';
    return 'file';
  }

  const PHOTO_WEBP_QUALITIES = [0.88, 0.80, 0.72, 0.62, 0.50];
  const PHOTO_THUMB_QUALITIES = [0.82, 0.72, 0.62, 0.50];

  function isAcceptedPhotoFile(file) {
    if (!file) return false;
    const type = typeof file.type === 'string' ? file.type.toLowerCase() : '';
    if (fmt.PROJECT_PHOTO_MIME_TYPES.includes(type)) return true;
    const name = typeof file.name === 'string' ? file.name.toLowerCase() : '';
    return /\.(?:jpe?g|png|webp)$/.test(name);
  }

  function canvasToWebpBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
      if (typeof canvas.toBlob !== 'function') {
        reject(new Error('当前环境不支持 WebP 编码。'));
        return;
      }
      canvas.toBlob(blob => {
        if (blob && blob.size > 0) resolve(blob);
        else reject(new Error('无法将照片编码为 WebP。'));
      }, 'image/webp', quality);
    });
  }

  async function decodeImageSource(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release() {
            try { bitmap.close(); } catch { /* ignore */ }
          }
        };
      } catch {
        // Fall through to HTMLImageElement decoder
      }
    }
    if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      throw new Error('当前环境不支持本地图片解码。');
    }
    const objUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('无法解码所选图片。'));
        el.src = objUrl;
      });
      return {
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        release() {
          try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
        }
      };
    } catch (err) {
      try { URL.revokeObjectURL(objUrl); } catch { /* ignore */ }
      throw err;
    }
  }

  async function encodeDecodedToStaticWebP(source, srcWidth, srcHeight, { maxEdge, maxBytes, qualities }) {
    let target = fmt.fitProjectPhotoDimensions(srcWidth, srcHeight, maxEdge);
    for (let scaleStep = 0; scaleStep < 4; scaleStep++) {
      const canvas = document.createElement('canvas');
      canvas.width = target.width;
      canvas.height = target.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法初始化本地图片画布。');
      ctx.drawImage(source, 0, 0, target.width, target.height);

      for (const quality of qualities) {
        const blob = await canvasToWebpBlob(canvas, quality);
        if (blob.type && blob.type !== 'image/webp') {
          throw new Error('浏览器未输出静态 WebP 格式。');
        }
        if (blob.size <= maxBytes) {
          const buf = await blob.arrayBuffer();
          return {
            bytes: new Uint8Array(buf),
            width: target.width,
            height: target.height
          };
        }
      }
      target = {
        width: Math.max(1, Math.round(target.width * 0.82)),
        height: Math.max(1, Math.round(target.height * 0.82))
      };
    }
    return null;
  }

  async function encodeFileToStaticWebP(file) {
    if (!isAcceptedPhotoFile(file)) {
      throw new Error('仅支持 JPG、PNG、WebP 格式图片。');
    }
    const decoded = await decodeImageSource(file);
    try {
      if (!decoded.width || !decoded.height) {
        throw new Error('图片尺寸无效。');
      }
      const main = await encodeDecodedToStaticWebP(decoded.source, decoded.width, decoded.height, {
        maxEdge: fmt.PROJECT_PHOTO_MAX_EDGE,
        maxBytes: fmt.PROJECT_PHOTO_MAX_BYTES,
        qualities: PHOTO_WEBP_QUALITIES
      });
      if (!main) {
        throw new Error('照片压缩后仍超过 3 MiB 上限。');
      }

      let thumbBytes;
      if (
        Math.max(main.width, main.height) <= fmt.PROJECT_PHOTO_THUMB_EDGE &&
        main.bytes.byteLength <= fmt.PROJECT_PHOTO_THUMB_MAX_BYTES
      ) {
        thumbBytes = main.bytes;
      } else {
        try {
          const thumb = await encodeDecodedToStaticWebP(decoded.source, decoded.width, decoded.height, {
            maxEdge: fmt.PROJECT_PHOTO_THUMB_EDGE,
            maxBytes: fmt.PROJECT_PHOTO_THUMB_MAX_BYTES,
            qualities: PHOTO_THUMB_QUALITIES
          });
          if (thumb && thumb.bytes.byteLength <= fmt.PROJECT_PHOTO_THUMB_MAX_BYTES) {
            thumbBytes = thumb.bytes;
          }
        } catch {
          // Graceful degradation: thumbnail failure must never block main photo import
          thumbBytes = undefined;
        }
      }

      return {
        bytes: main.bytes,
        thumbBytes,
        width: main.width,
        height: main.height,
        name: fmt.sanitizeProjectPhotoName(file.name)
      };
    } finally {
      decoded.release();
    }
  }

  function makePhotoIconSvg() {
    const tpl = document.getElementById('icon-file-image-tpl');
    if (tpl && tpl.content && tpl.content.firstElementChild) {
      return tpl.content.firstElementChild.cloneNode(true);
    }
    return mk('span', '', '');
  }

  function createProjectsView({ controller, getSnapshot }) {
    const el = id => document.getElementById(id);

    const viewEl = el('view-projects');
    const countPillEl = el('projects-count-pill');
    const refreshBtn = el('projects-refresh-btn');
    const searchInput = el('projects-search-input');
    const listLoadingEl = el('projects-list-loading');
    const listErrorEl = el('projects-list-error');
    const listErrorTextEl = el('projects-list-error-text');
    const listRetryBtn = el('projects-list-retry-btn');
    const listEmptyEl = el('projects-list-empty');
    const listEmptyTextEl = el('projects-list-empty-text');
    const listEl = el('projects-list');

    const detailEmptyEl = el('projects-detail-empty');
    const detailShellEl = el('projects-detail-shell');
    const detailHeroEl = el('projects-detail-hero');
    const detailErrorEl = el('projects-detail-error');
    const detailErrorTextEl = el('projects-detail-error-text');
    const detailRetryBtn = el('projects-detail-retry-btn');
    const detailLoadingEl = el('projects-detail-loading');
    const homeLayoutEl = el('projects-home-layout');
    const detailSectionsEl = el('projects-detail-sections');
    const photoWallWrapEl = el('projects-photo-wall-wrap');
    const photoWallEl = el('projects-photo-wall');
    const photoInputEl = el('projects-photo-input');

    if (!viewEl) {
      return { render() {} };
    }

    let pendingPickLock = null;
    let selectedPhotoId = '';
    let activeDrag = null;
    let wallResizeObserver = null;
    let lastListSig = '';
    let lastDetailSig = '';
    let lastWallSig = '';

    function isSameLock(lock, snap) {
      if (!lock || !snap) return false;
      if (snap.projectsActiveId !== lock.projectId) return false;
      if (snap.projectsSourceEpoch !== lock.sourceEpoch) return false;
      const curHome = snap.projectsDetail && snap.projectsDetail.id === lock.projectId ? snap.projectsDetail.home : null;
      if (!curHome) return false;
      if (lock.sourceId && curHome.sourceId && curHome.sourceId !== lock.sourceId) return false;
      return true;
    }

    function openPhotoPicker() {
      const snap = getSnapshot();
      if (!snap || !photoInputEl || snap.projectsHomeBusy) return;
      const detail = snap.projectsDetail && snap.projectsDetail.id === snap.projectsActiveId ? snap.projectsDetail : null;
      const home = detail && detail.home ? detail.home : null;
      if (!home || !snap.capabilities || !snap.capabilities.projectHomeAdd) return;
      pendingPickLock = {
        projectId: detail.id,
        sourceId: home.sourceId || '',
        sourceEpoch: snap.projectsSourceEpoch
      };
      photoInputEl.value = '';
      photoInputEl.click();
    }

    if (photoInputEl) {
      photoInputEl.addEventListener('change', async () => {
        const files = Array.from(photoInputEl.files || []);
        photoInputEl.value = '';
        const lock = pendingPickLock;
        pendingPickLock = null;
        if (files.length === 0) return;

        const snap0 = getSnapshot();
        const effectiveLock = lock || (snap0 && snap0.projectsDetail && snap0.projectsDetail.home
          ? {
            projectId: snap0.projectsActiveId,
            sourceId: snap0.projectsDetail.home.sourceId || '',
            sourceEpoch: snap0.projectsSourceEpoch
          }
          : null);
        if (!isSameLock(effectiveLock, snap0)) return;

        controller.setProjectsHomeBusy(true, files.length > 1 ? '添加中 1/' + files.length + '…' : '添加中…');
        try {
          for (let i = 0; i < files.length; i++) {
            const snapBefore = getSnapshot();
            if (!isSameLock(effectiveLock, snapBefore)) return;
            if (files.length > 1) {
              controller.setProjectsHomeBusy(true, '添加中 ' + (i + 1) + '/' + files.length + '…');
            }
            let encoded;
            try {
              encoded = await encodeFileToStaticWebP(files[i]);
            } catch (err) {
              const snapErr = getSnapshot();
              if (!isSameLock(effectiveLock, snapErr)) return;
              controller.setNotice((err && err.message) || '照片处理失败。', 'warn');
              continue;
            }
            const snapAfterDecode = getSnapshot();
            if (!isSameLock(effectiveLock, snapAfterDecode)) return;

            const addRes = await controller.addProjectPhoto({
              projectId: effectiveLock.projectId,
              sourceId: effectiveLock.sourceId,
              name: encoded.name,
              bytes: encoded.bytes,
              thumbBytes: encoded.thumbBytes,
              expectedSourceEpoch: effectiveLock.sourceEpoch
            });
            if (!addRes || !addRes.ok) {
              const code = addRes && addRes.error && addRes.error.code;
              if (code === 'stale' || code === 'projectHomeConflict') {
                return;
              }
            }
          }
        } finally {
          const snapEnd = getSnapshot();
          if (isSameLock(effectiveLock, snapEnd)) {
            controller.setProjectsHomeBusy(false);
          }
        }
      });
    }

    if (photoWallEl) {
      photoWallEl.addEventListener('pointerdown', e => {
        if (e.target === photoWallEl && selectedPhotoId) {
          selectedPhotoId = '';
          syncSelectedCardAttrs();
        }
      });
      if (typeof ResizeObserver === 'function') {
        wallResizeObserver = new ResizeObserver(() => {
          if (!activeDrag) layoutPhotoWallCards();
        });
        wallResizeObserver.observe(photoWallEl);
      }
    }

    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        void controller.loadProjects({ silent: false, preserveSelection: true });
      });
    }
    if (listRetryBtn) {
      listRetryBtn.addEventListener('click', () => {
        void controller.loadProjects({ silent: false, preserveSelection: true });
      });
    }
    if (detailRetryBtn) {
      detailRetryBtn.addEventListener('click', () => {
        const snap = getSnapshot();
        if (snap && snap.projectsActiveId) {
          void controller.selectProject(snap.projectsActiveId, { force: true });
        }
      });
    }
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        controller.setProjectsSearch(searchInput.value);
      });
      searchInput.addEventListener('keydown', e => {
        if (e.key === 'Escape' && searchInput.value) {
          e.preventDefault();
          searchInput.value = '';
          controller.setProjectsSearch('');
        }
      });
    }

    function filterProjects(projects, query) {
      const q = (query || '').trim().toLowerCase();
      if (!q) return projects;
      return projects.filter(p => {
        const hay = [p.name, p.summary, p.status, p.priority, p.id].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(q);
      });
    }

    function renderList(snap) {
      const items = Array.isArray(snap.projects) ? snap.projects : [];
      const filtered = filterProjects(items, snap.projectsSearch);

      if (countPillEl) {
        countPillEl.hidden = !snap.projectsLoaded || items.length === 0;
        countPillEl.textContent = items.length + ' 个项目';
      }
      if (refreshBtn) {
        const busy = Boolean(snap.projectsLoading || snap.projectsDetailLoading);
        refreshBtn.disabled = busy;
        refreshBtn.dataset.loading = busy ? 'true' : 'false';
      }
      if (searchInput && searchInput.value !== (snap.projectsSearch || '')) {
        searchInput.value = snap.projectsSearch || '';
      }

      if (listLoadingEl) {
        listLoadingEl.hidden = !(snap.projectsLoading && items.length === 0);
      }
      if (listErrorEl) {
        if (snap.projectsError) {
          if (listErrorTextEl) listErrorTextEl.textContent = snap.projectsError.message || '无法加载项目列表。';
          listErrorEl.hidden = false;
        } else {
          listErrorEl.hidden = true;
        }
      }
      if (listEmptyEl) {
        const showEmpty = !snap.projectsLoading && !snap.projectsError && filtered.length === 0;
        listEmptyEl.hidden = !showEmpty;
        if (showEmpty && listEmptyTextEl) {
          listEmptyTextEl.textContent = (snap.projectsSearch || '').trim()
            ? '没有匹配的项目'
            : '暂无项目';
        }
      }

      const sig = JSON.stringify({
        activeId: snap.projectsActiveId || '',
        search: snap.projectsSearch || '',
        items: filtered.map(p => [p.id, p.name, p.summary, p.status, p.priority, p.updatedAt, p.memberCount, p.openTodoCount, p.documentCount])
      });
      if (sig === lastListSig) return;
      lastListSig = sig;

      const frag = document.createDocumentFragment();
      for (const proj of filtered) {
        const li = mk('li', 'proj-list-row');
        const btn = mk('button', 'proj-list-item');
        btn.type = 'button';
        btn.dataset.projectId = proj.id;
        if (proj.id === snap.projectsActiveId) {
          btn.setAttribute('aria-current', 'true');
        }

        const head = mk('div', 'proj-list-item-head');
        const nameEl = mk('span', 'proj-list-item-name', proj.name);
        nameEl.title = proj.name;
        head.append(nameEl);

        const priMeta = fmt.projectPriorityMeta(proj.priority);
        if (priMeta) {
          head.append(makeBadge(priMeta.label, priMeta.tone, 'ws-badge-xs'));
        }
        btn.append(head);

        if (proj.summary) {
          btn.append(mk('p', 'proj-list-item-summary', proj.summary));
        }

        const metaParts = [];
        const statusMeta = fmt.projectStatusMeta(proj.status);
        const metaRow = mk('div', 'proj-list-item-meta');
        if (statusMeta) {
          const stWrap = mk('span', 'proj-status-inline');
          stWrap.setAttribute('data-tone', statusMeta.tone);
          const dot = mk('span', 'proj-status-dot');
          dot.setAttribute('aria-hidden', 'true');
          stWrap.append(dot, mk('span', '', statusMeta.label));
          metaRow.append(stWrap);
        }
        if (proj.memberCount > 0) metaParts.push(proj.memberCount + ' 成员');
        if (proj.openTodoCount > 0) metaParts.push(proj.openTodoCount + ' 待办');
        if (proj.documentCount > 0) metaParts.push(proj.documentCount + ' 文档');
        const timeInfo = formatProjectTime(proj.updatedAt);
        if (timeInfo.rel) metaParts.push(timeInfo.rel);

        if (metaParts.length > 0) {
          const stats = mk('span', 'proj-list-item-stats', metaParts.join(' · '));
          if (timeInfo.full) stats.title = timeInfo.full;
          metaRow.append(stats);
        }
        if (metaRow.childNodes.length > 0) {
          btn.append(metaRow);
        }

        btn.addEventListener('click', () => {
          void controller.selectProject(proj.id, { force: false });
        });
        li.append(btn);
        frag.append(li);
      }
      listEl.replaceChildren(frag);
    }

    function buildAppsSection(projectId, apps, statusMap, busySet, canControlApps) {
      if (!Array.isArray(apps) || apps.length === 0) return null;
      const section = mk('section', 'proj-section proj-apps-section');
      const head = mk('div', 'proj-section-head');
      head.append(
        mk('h3', 'proj-section-title', '本地体验'),
        mk('span', 'proj-section-count', String(apps.length))
      );
      section.append(head);

      const list = mk('div', 'proj-apps-list');
      for (const app of apps) {
        const st = (statusMap && statusMap[app.id]) || { status: 'stopped', managed: false, logs: [], exitCode: null };
        const busy = Boolean(busySet && busySet.has(projectId + ':' + app.id));
        const statusMeta = st.status === 'running'
          ? { label: '运行中', tone: 'ok' }
          : st.status === 'starting'
            ? { label: '启动中…', tone: 'info' }
            : st.status === 'exited'
              ? { label: '已退出' + (typeof st.exitCode === 'number' && st.exitCode !== 0 ? ' (' + st.exitCode + ')' : ''), tone: 'warn' }
              : { label: '未启动', tone: 'muted' };

        const card = mk('div', 'proj-app-row');
        card.dataset.appId = app.id;
        card.dataset.status = st.status || 'stopped';

        const top = mk('div', 'proj-app-top');
        const info = mk('div', 'proj-app-info');
        const titleRow = mk('div', 'proj-app-title-row');
        titleRow.append(
          mk('span', 'proj-app-label', app.label),
          makeBadge(statusMeta.label, statusMeta.tone, 'ws-badge-xs')
        );
        info.append(titleRow);

        const subParts = [];
        if (app.url) subParts.push(app.url);
        const scriptBase = app.script ? app.script.split(/[\\/]/).pop() : '';
        if (scriptBase) subParts.push(scriptBase);
        if (subParts.length > 0) {
          const subEl = mk('span', 'proj-app-sub', subParts.join(' · '));
          subEl.title = app.script;
          info.append(subEl);
        }
        if (app.note) {
          info.append(mk('p', 'proj-app-note', app.note));
        }

        const actions = mk('div', 'proj-app-actions');
        if (st.status === 'running') {
          if (app.url) {
            const openBtn = mk('button', 'primary-btn compact-btn', '打开 ↗');
            openBtn.type = 'button';
            openBtn.addEventListener('click', () => {
              void controller.openProjectAppUrl(app.url);
            });
            actions.append(openBtn);
          }
          if (st.managed && canControlApps) {
            const stopBtn = mk('button', 'ghost-btn compact-btn', busy ? '停止中…' : '停止');
            stopBtn.type = 'button';
            stopBtn.disabled = busy;
            stopBtn.addEventListener('click', () => {
              void controller.stopProjectApp(projectId, app.id);
            });
            actions.append(stopBtn);
          }
        } else if (st.status === 'starting') {
          if (canControlApps) {
            const stopBtn = mk('button', 'ghost-btn compact-btn', busy ? '停止中…' : '停止');
            stopBtn.type = 'button';
            stopBtn.disabled = busy;
            stopBtn.addEventListener('click', () => {
              void controller.stopProjectApp(projectId, app.id);
            });
            actions.append(stopBtn);
          }
        } else {
          if (canControlApps) {
            const startBtn = mk('button', 'primary-btn compact-btn', busy ? '启动中…' : '启动');
            startBtn.type = 'button';
            startBtn.disabled = busy;
            startBtn.addEventListener('click', () => {
              void controller.startProjectApp(projectId, app.id);
            });
            actions.append(startBtn);
          } else if (app.url) {
            const openBtn = mk('button', 'ghost-btn compact-btn', '打开 ↗');
            openBtn.type = 'button';
            openBtn.addEventListener('click', () => {
              void controller.openProjectAppUrl(app.url);
            });
            actions.append(openBtn);
          }
        }

        top.append(info, actions);
        card.append(top);

        const logs = Array.isArray(st.logs) ? st.logs : [];
        if (logs.length > 0) {
          const details = mk('details', 'proj-app-logs');
          if (st.status === 'exited') details.open = true;
          details.append(
            mk('summary', 'proj-app-logs-summary', '运行输出 (' + logs.length + ' 行)'),
            mk('pre', 'proj-app-logs-pre', logs.join('\n'))
          );
          card.append(details);
        }

        list.append(card);
      }
      section.append(list);
      return section;
    }

    function buildLinksSection(links) {
      if (!Array.isArray(links) || links.length === 0) return null;
      const section = mk('section', 'proj-section');
      const head = mk('div', 'proj-section-head');
      head.append(
        mk('h3', 'proj-section-title', '文档与链接'),
        mk('span', 'proj-section-count', String(links.length))
      );
      section.append(head);

      const list = mk('div', 'proj-links-list');
      for (const link of links) {
        const isPrimary = link.primary === true;
        const canOpen = Boolean(link.target);
        const row = canOpen
          ? mk('button', 'proj-link-row proj-link-openable' + (isPrimary ? ' proj-link-primary' : ''))
          : mk('div', 'proj-link-row proj-link-static' + (isPrimary ? ' proj-link-primary' : ''));
        if (canOpen) {
          row.type = 'button';
          row.title = link.ref || link.label || link.target;
          row.addEventListener('click', () => {
            void controller.openLink({
              target: link.target,
              kind: inferProjectLinkKind(link)
            });
          });
        }

        const left = mk('div', 'proj-link-main');
        const tags = mk('div', 'proj-link-tags');
        const displayLabel = link.label || link.ref;
        const rawType = typeof link.type === 'string' ? link.type.trim() : '';
        const typeLabel = rawType ? fmt.projectLinkTypeLabel(rawType) : '';

        if (isPrimary) {
          tags.append(makeBadge('主文档', 'accent', 'ws-badge-xs'));
          if (typeLabel && typeLabel !== '文档' && typeLabel !== '链接' && typeLabel !== displayLabel) {
            tags.append(makeBadge(typeLabel, 'muted', 'ws-badge-xs'));
          }
        } else if (typeLabel && typeLabel !== displayLabel) {
          tags.append(makeBadge(typeLabel, 'muted', 'ws-badge-xs'));
        }
        if (tags.childNodes.length > 0) {
          left.append(tags);
        }

        const copy = mk('div', 'proj-link-copy');
        const showLabelText = !(isPrimary && displayLabel === '主文档' && link.ref);
        if (showLabelText) {
          copy.append(mk('span', 'proj-link-label', displayLabel));
        }
        if (link.ref && (link.ref !== displayLabel || !showLabelText)) {
          const refEl = mk('span', showLabelText ? 'proj-link-ref' : 'proj-link-label', link.ref);
          refEl.title = link.ref;
          copy.append(refEl);
        }
        left.append(copy);
        row.append(left);

        if (canOpen) {
          const arrow = mk('span', 'proj-link-action', '↗');
          arrow.setAttribute('aria-hidden', 'true');
          row.append(arrow);
        } else {
          row.append(mk('span', 'proj-link-readonly-tag', '仅记录'));
        }
        list.append(row);
      }
      section.append(list);
      return section;
    }

    function buildTeamSection(members, responsibilities, canOpenLibrary) {
      const hasMembers = Array.isArray(members) && members.length > 0;
      const hasResp = Array.isArray(responsibilities) && responsibilities.length > 0;
      if (!hasMembers && !hasResp) return null;

      const section = mk('section', 'proj-section');
      const head = mk('div', 'proj-section-head');
      head.append(mk('h3', 'proj-section-title', hasMembers && hasResp ? '成员与职责' : (hasMembers ? '成员' : '职责分工')));
      if (hasMembers) {
        head.append(mk('span', 'proj-section-count', String(members.length)));
      }
      section.append(head);

      if (hasMembers) {
        const grid = mk('div', 'proj-members-grid');
        for (const m of members) {
          const card = mk('div', 'proj-member-card');
          const top = mk('div', 'proj-member-top');
          const chip = makeWorkerChip(m.worker, canOpenLibrary, controller);
          if (chip) top.append(chip);
          if (m.relation) {
            top.append(makeBadge(m.relation, 'info', 'ws-badge-xs'));
          }
          card.append(top);
          if (m.note) {
            card.append(mk('p', 'proj-member-note', m.note));
          }
          grid.append(card);
        }
        section.append(grid);
      }

      if (hasResp) {
        const list = mk('ul', 'proj-resp-list');
        for (const r of responsibilities) {
          const li = mk('li', 'proj-resp-item');
          const who = mk('div', 'proj-resp-who');
          const chip = makeWorkerChip(r.worker, canOpenLibrary, controller);
          if (chip) who.append(chip);
          if (r.relation) {
            who.append(makeBadge(r.relation, 'muted', 'ws-badge-xs'));
          }
          if (who.childNodes.length > 0) li.append(who);
          if (r.scope) {
            li.append(mk('p', 'proj-resp-scope', r.scope));
          }
          list.append(li);
        }
        section.append(list);
      }

      return section;
    }

    function buildTodosSection(todos, canOpenLibrary) {
      if (!Array.isArray(todos) || todos.length === 0) return null;
      const openCount = todos.filter(t => !fmt.todoStatusMeta(t.status).done).length;
      const section = mk('section', 'proj-section');
      const head = mk('div', 'proj-section-head');
      head.append(
        mk('h3', 'proj-section-title', '待办'),
        mk('span', 'proj-section-count', openCount > 0 ? openCount + '/' + todos.length + ' 未完成' : '全部完成')
      );
      section.append(head);

      const list = mk('ul', 'proj-todos-list');
      for (const t of todos) {
        const stMeta = fmt.todoStatusMeta(t.status);
        const li = mk('li', 'proj-todo-item');
        li.dataset.done = stMeta.done ? 'true' : 'false';

        const indicator = mk('span', 'proj-todo-check', stMeta.done ? '✓' : '');
        indicator.setAttribute('data-tone', stMeta.tone);
        indicator.setAttribute('aria-hidden', 'true');

        const titleEl = mk('span', 'proj-todo-title', t.title);
        const right = mk('div', 'proj-todo-meta');
        if (t.owner) {
          const ownerChip = makeWorkerChip(t.owner, canOpenLibrary, controller);
          if (ownerChip) right.append(ownerChip);
        }
        right.append(makeBadge(stMeta.label, stMeta.tone, 'ws-badge-xs'));

        li.append(indicator, titleEl, right);
        list.append(li);
      }
      section.append(list);
      return section;
    }

    function buildProgressSection(progress, canOpenLibrary) {
      if (!Array.isArray(progress) || progress.length === 0) return null;
      const section = mk('section', 'proj-section');
      const head = mk('div', 'proj-section-head');
      head.append(
        mk('h3', 'proj-section-title', '最近进展'),
        mk('span', 'proj-section-count', String(progress.length))
      );
      section.append(head);

      const list = mk('ol', 'proj-progress-list');
      for (const item of progress) {
        const li = mk('li', 'proj-progress-item');
        const meta = mk('div', 'proj-progress-meta');
        if (item.worker) {
          const chip = makeWorkerChip(item.worker, canOpenLibrary, controller);
          if (chip) meta.append(chip);
        }
        const t = formatProjectTime(item.updatedAt);
        if (t.rel) {
          const timeEl = mk('span', 'proj-progress-time', t.rel);
          if (t.full) timeEl.title = t.full;
          meta.append(timeEl);
        }
        if (meta.childNodes.length > 0) li.append(meta);
        li.append(mk('p', 'proj-progress-summary', item.summary));
        list.append(li);
      }
      section.append(list);
      return section;
    }

    function syncSelectedCardAttrs() {
      if (!photoWallEl) return;
      for (const card of photoWallEl.querySelectorAll('.proj-photo-card')) {
        card.dataset.selected = card.dataset.photoId === selectedPhotoId ? 'true' : 'false';
      }
    }

    const WALL_PAD = 14;

    function layoutPhotoWallCards() {
      if (!photoWallEl || photoWallWrapEl.hidden) return;
      const wallW = photoWallEl.clientWidth;
      if (wallW <= 0) return;

      const isGrid = wallW < 300;
      photoWallEl.dataset.layout = isGrid ? 'grid' : 'freeform';
      const cards = Array.from(photoWallEl.querySelectorAll('.proj-photo-card'));
      if (isGrid) {
        photoWallEl.style.minHeight = '';
        for (const card of cards) {
          card.style.left = '';
          card.style.top = '';
          card.style.width = '';
          card.style.height = '';
        }
        return;
      }

      const desiredMinH = Math.max(300, Math.min(540, 220 + cards.length * 64));
      photoWallEl.style.minHeight = desiredMinH + 'px';
      const wallH = Math.max(desiredMinH, photoWallEl.clientHeight);

      for (const card of cards) {
        const pw = Number(card.dataset.photoWidth) || 0;
        const ph = Number(card.dataset.photoHeight) || 0;
        const x = fmt.clampUnitCoord(card.dataset.photoX, 0.5);
        const y = fmt.clampUnitCoord(card.dataset.photoY, 0.5);
        const size = fmt.computePhotoCardSize(pw, ph, wallW);
        const frameW = size.width + 8;
        const frameH = size.height + 8;
        const usableW = Math.max(0, wallW - WALL_PAD * 2 - frameW);
        const usableH = Math.max(0, wallH - WALL_PAD * 2 - frameH);
        const left = Math.round(WALL_PAD + x * usableW);
        const top = Math.round(WALL_PAD + y * usableH);
        card.style.width = frameW + 'px';
        card.style.height = frameH + 'px';
        card.style.left = left + 'px';
        card.style.top = top + 'px';
      }
    }

    function nudgePhotoPosition(projectId, photo, dx, dy) {
      const nextX = fmt.clampUnitCoord((photo.x ?? 0.5) + dx, 0.5);
      const nextY = fmt.clampUnitCoord((photo.y ?? 0.5) + dy, 0.5);
      if (nextX === fmt.clampUnitCoord(photo.x, 0.5) && nextY === fmt.clampUnitCoord(photo.y, 0.5)) return;
      void controller.editProjectPhoto({
        projectId,
        photoId: photo.id,
        action: 'move',
        x: nextX,
        y: nextY
      });
    }

    function renderPhotoWall(snap, detail, wallPhotos, hasSections) {
      if (!photoWallWrapEl || !photoWallEl || !homeLayoutEl) return;
      const hasWall = wallPhotos.length > 0;
      photoWallWrapEl.hidden = !hasWall;
      homeLayoutEl.dataset.hasWall = hasWall ? 'true' : 'false';
      homeLayoutEl.dataset.hasSections = hasSections ? 'true' : 'false';
      if (detailShellEl) {
        detailShellEl.dataset.hasWall = hasWall ? 'true' : 'false';
        detailShellEl.dataset.hasSections = hasSections ? 'true' : 'false';
      }

      if (!hasWall) {
        selectedPhotoId = '';
        activeDrag = null;
        if (lastWallSig !== '') {
          lastWallSig = '';
          photoWallEl.replaceChildren();
        }
        return;
      }

      if (selectedPhotoId && !wallPhotos.some(p => p.id === selectedPhotoId)) {
        selectedPhotoId = '';
      }
      if (activeDrag) return;

      const canEdit = Boolean(detail && detail.home && snap.hasProjectPhotosEditFeature);
      const sig = JSON.stringify({
        projectId: detail.id,
        revision: detail.home ? detail.home.revision : 0,
        canEdit,
        photos: wallPhotos.map(p => [p.id, p.url, p.name, p.width, p.height, p.x, p.y])
      });
      if (sig === lastWallSig) {
        syncSelectedCardAttrs();
        return;
      }
      lastWallSig = sig;

      const frag = document.createDocumentFragment();
      for (const photo of wallPhotos) {
        const card = mk('figure', 'proj-photo-card');
        card.dataset.photoId = photo.id;
        card.dataset.photoWidth = String(photo.width || 0);
        card.dataset.photoHeight = String(photo.height || 0);
        card.dataset.photoX = String(photo.x);
        card.dataset.photoY = String(photo.y);
        card.dataset.selected = photo.id === selectedPhotoId ? 'true' : 'false';
        card.dataset.editable = canEdit ? 'true' : 'false';
        card.tabIndex = 0;
        card.setAttribute('role', 'group');
        card.setAttribute('aria-label', canEdit ? (photo.name + '，可拖动或用方向键调整位置') : photo.name);

        const img = mk('img', 'proj-photo-img');
        img.src = photo.thumbUrl || photo.url;
        img.alt = photo.name;
        img.draggable = false;
        card.append(img);

        card.addEventListener('focus', () => {
          selectedPhotoId = photo.id;
          syncSelectedCardAttrs();
        });

        if (canEdit) {
          card.addEventListener('keydown', e => {
            if (e.target !== card) return;
            const step = e.shiftKey ? 0.02 : 0.06;
            if (e.key === 'ArrowLeft') { e.preventDefault(); nudgePhotoPosition(detail.id, photo, -step, 0); }
            else if (e.key === 'ArrowRight') { e.preventDefault(); nudgePhotoPosition(detail.id, photo, step, 0); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); nudgePhotoPosition(detail.id, photo, 0, -step); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); nudgePhotoPosition(detail.id, photo, 0, step); }
          });

          card.addEventListener('pointerdown', e => {
            if (e.button !== 0) return;
            if (e.target && typeof e.target.closest === 'function' && e.target.closest('.proj-photo-actions')) {
              return;
            }
            selectedPhotoId = photo.id;
            syncSelectedCardAttrs();
            if (photoWallEl.dataset.layout === 'grid') return;

            const startLeft = parseFloat(card.style.left) || WALL_PAD;
            const startTop = parseFloat(card.style.top) || WALL_PAD;
            const cardW = card.offsetWidth || 180;
            const cardH = card.offsetHeight || 135;
            const wallW = photoWallEl.clientWidth;
            const wallH = photoWallEl.clientHeight;
            const maxLeft = Math.max(WALL_PAD, wallW - WALL_PAD - cardW);
            const maxTop = Math.max(WALL_PAD, wallH - WALL_PAD - cardH);

            activeDrag = {
              pointerId: e.pointerId,
              photoId: photo.id,
              projectId: detail.id,
              startClientX: e.clientX,
              startClientY: e.clientY,
              startLeft,
              startTop,
              curLeft: startLeft,
              curTop: startTop,
              maxLeft,
              maxTop,
              moved: false
            };
            try { card.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          });

          card.addEventListener('pointermove', e => {
            if (!activeDrag || activeDrag.pointerId !== e.pointerId || activeDrag.photoId !== photo.id) return;
            const dx = e.clientX - activeDrag.startClientX;
            const dy = e.clientY - activeDrag.startClientY;
            if (!activeDrag.moved && Math.hypot(dx, dy) < 4) return;
            if (!activeDrag.moved) {
              activeDrag.moved = true;
              card.dataset.dragging = 'true';
              photoWallEl.dataset.dragging = 'true';
            }
            const nextLeft = Math.max(WALL_PAD, Math.min(activeDrag.maxLeft, activeDrag.startLeft + dx));
            const nextTop = Math.max(WALL_PAD, Math.min(activeDrag.maxTop, activeDrag.startTop + dy));
            activeDrag.curLeft = nextLeft;
            activeDrag.curTop = nextTop;
            card.style.left = Math.round(nextLeft) + 'px';
            card.style.top = Math.round(nextTop) + 'px';
          });

          const finishDrag = e => {
            if (!activeDrag || activeDrag.pointerId !== e.pointerId || activeDrag.photoId !== photo.id) return;
            const drag = activeDrag;
            activeDrag = null;
            card.dataset.dragging = 'false';
            photoWallEl.dataset.dragging = 'false';
            try { card.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
            if (!drag.moved) return;

            const usableW = Math.max(0, drag.maxLeft - WALL_PAD);
            const usableH = Math.max(0, drag.maxTop - WALL_PAD);
            const nextX = usableW > 0 ? fmt.clampUnitCoord((drag.curLeft - WALL_PAD) / usableW, 0.5) : 0.5;
            const nextY = usableH > 0 ? fmt.clampUnitCoord((drag.curTop - WALL_PAD) / usableH, 0.5) : 0.5;
            card.dataset.photoX = String(nextX);
            card.dataset.photoY = String(nextY);
            void controller.editProjectPhoto({
              projectId: drag.projectId,
              photoId: drag.photoId,
              action: 'move',
              x: nextX,
              y: nextY
            });
          };
          card.addEventListener('pointerup', finishDrag);
          card.addEventListener('pointercancel', finishDrag);

          const actions = mk('div', 'proj-photo-actions');
          const nudgeGroup = mk('div', 'proj-photo-nudge-group');
          const nudges = [
            { sym: '←', label: '向左移', dx: -0.08, dy: 0 },
            { sym: '↑', label: '向上移', dx: 0, dy: -0.08 },
            { sym: '↓', label: '向下移', dx: 0, dy: 0.08 },
            { sym: '→', label: '向右移', dx: 0.08, dy: 0 }
          ];
          for (const n of nudges) {
            const nBtn = mk('button', 'proj-photo-act-btn proj-photo-nudge-btn', n.sym);
            nBtn.type = 'button';
            nBtn.setAttribute('aria-label', n.label);
            nBtn.title = n.label;
            nBtn.addEventListener('click', ev => {
              ev.stopPropagation();
              nudgePhotoPosition(detail.id, photo, n.dx, n.dy);
            });
            nudgeGroup.append(nBtn);
          }

          const coverBtn = mk('button', 'proj-photo-act-btn', '横幅');
          coverBtn.type = 'button';
          coverBtn.title = '设为项目横幅';
          coverBtn.setAttribute('aria-label', '将 ' + photo.name + ' 设为项目横幅');
          coverBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            void controller.editProjectPhoto({
              projectId: detail.id,
              photoId: photo.id,
              action: 'cover'
            });
          });

          const removeBtn = mk('button', 'proj-photo-act-btn proj-photo-act-danger', '移除');
          removeBtn.type = 'button';
          removeBtn.title = '移除照片';
          removeBtn.setAttribute('aria-label', '移除 ' + photo.name);
          removeBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            void controller.editProjectPhoto({
              projectId: detail.id,
              photoId: photo.id,
              action: 'remove'
            });
          });

          actions.append(nudgeGroup, coverBtn, removeBtn);
          card.append(actions);
        }

        frag.append(card);
      }
      photoWallEl.replaceChildren(frag);
      layoutPhotoWallCards();
    }

    function renderDetail(snap) {
      const activeId = snap.projectsActiveId || '';
      const hasActive = Boolean(activeId);
      const detail = (snap.projectsDetail && snap.projectsDetail.id === activeId) ? snap.projectsDetail : null;
      const base = detail || snap.projectsActiveSummary || null;

      if (!hasActive) {
        if (detailShellEl) detailShellEl.hidden = true;
        if (detailEmptyEl) {
          // Only show right-pane placeholder if projects exist; avoid double empty boxes when list is empty/loading
          detailEmptyEl.hidden = snap.projectsLoading || snap.projects.length === 0;
        }
        if (photoWallWrapEl) photoWallWrapEl.hidden = true;
        lastDetailSig = '';
        lastWallSig = '';
        selectedPhotoId = '';
        activeDrag = null;
        return;
      }

      if (detailEmptyEl) detailEmptyEl.hidden = true;
      if (detailShellEl) detailShellEl.hidden = false;

      if (detailErrorEl) {
        if (snap.projectsDetailError) {
          if (detailErrorTextEl) detailErrorTextEl.textContent = snap.projectsDetailError.message || '无法加载项目详情。';
          detailErrorEl.hidden = false;
        } else {
          detailErrorEl.hidden = true;
        }
      }
      if (detailLoadingEl) {
        detailLoadingEl.hidden = !snap.projectsDetailLoading;
      }

      const canOpenLibrary = Boolean(snap.capabilities && snap.capabilities.library);
      const home = detail && detail.home ? detail.home : null;
      const canAddPhotos = Boolean(home && snap.capabilities && snap.capabilities.projectHomeAdd);
      const canEditPhotos = Boolean(home && snap.hasProjectPhotosEditFeature);
      const coverPhoto = home && home.coverId
        ? (home.photos.find(p => p.id === home.coverId) || null)
        : null;
      const wallPhotos = home
        ? (coverPhoto ? home.photos.filter(p => p.id !== coverPhoto.id) : home.photos)
        : [];
      const hasSections = Boolean(
        detail && (
          (Array.isArray(detail.apps) && detail.apps.length > 0) ||
          (Array.isArray(detail.links) && detail.links.length > 0) ||
          (Array.isArray(detail.members) && detail.members.length > 0) ||
          (Array.isArray(detail.responsibilities) && detail.responsibilities.length > 0) ||
          (Array.isArray(detail.todos) && detail.todos.length > 0) ||
          (Array.isArray(detail.progress) && detail.progress.length > 0)
        )
      );

      renderPhotoWall(snap, detail, wallPhotos, hasSections);

      const appStatusMap = snap.activeProjectAppsStatus || {};
      const appBusyArr = snap.projectAppsBusyIds ? [...snap.projectAppsBusyIds].sort() : [];
      const canControlApps = Boolean(snap.hasProjectAppsFeature);

      const sig = JSON.stringify({
        activeId,
        canOpenLibrary,
        canAddPhotos,
        canEditPhotos,
        canControlApps,
        appStatusMap,
        appBusyArr,
        busy: Boolean(snap.projectsHomeBusy),
        busyLabel: snap.projectsHomeBusyLabel || '',
        coverPhoto: coverPhoto ? [coverPhoto.id, coverPhoto.url, coverPhoto.name] : null,
        base: base ? [base.id, base.name, base.summary, base.status, base.priority, base.updatedAt] : null,
        sections: detail ? [detail.apps, detail.links, detail.members, detail.responsibilities, detail.todos, detail.progress] : null
      });
      if (sig === lastDetailSig) return;
      lastDetailSig = sig;

      if (detailHeroEl) {
        detailHeroEl.classList.toggle('proj-hero--has-cover', Boolean(coverPhoto));
        const frag = document.createDocumentFragment();
        if (coverPhoto) {
          const stage = mk('div', 'proj-cover-stage');
          const img = mk('img', 'proj-cover-img');
          img.src = coverPhoto.url;
          img.alt = (base && base.name ? base.name + ' 横幅' : coverPhoto.name);
          img.draggable = false;
          stage.append(img);

          if (canEditPhotos) {
            const coverActs = mk('div', 'proj-cover-actions');
            const uncoverBtn = mk('button', 'proj-cover-act-btn', '撤下横幅');
            uncoverBtn.type = 'button';
            uncoverBtn.addEventListener('click', () => {
              void controller.editProjectPhoto({
                projectId: detail.id,
                photoId: coverPhoto.id,
                action: 'uncover'
              });
            });
            const removeBtn = mk('button', 'proj-cover-act-btn proj-cover-act-danger', '移除');
            removeBtn.type = 'button';
            removeBtn.addEventListener('click', () => {
              void controller.editProjectPhoto({
                projectId: detail.id,
                photoId: coverPhoto.id,
                action: 'remove'
              });
            });
            coverActs.append(uncoverBtn, removeBtn);
            stage.append(coverActs);
          }
          frag.append(stage);
        }

        if (base) {
          const heroBody = mk('div', 'proj-hero-body');
          const top = mk('div', 'proj-hero-top');
          const title = mk('h2', 'proj-hero-title', base.name || activeId);
          top.append(title);

          const metaRight = mk('div', 'proj-hero-right');
          const badges = mk('div', 'proj-hero-badges');
          const stMeta = fmt.projectStatusMeta(base.status);
          if (stMeta) badges.append(makeBadge(stMeta.label, stMeta.tone));
          const priMeta = fmt.projectPriorityMeta(base.priority);
          if (priMeta) badges.append(makeBadge(priMeta.label, priMeta.tone));
          const timeInfo = formatProjectTime(base.updatedAt);
          if (timeInfo.rel) {
            const timeEl = mk('span', 'proj-hero-time', '更新于 ' + timeInfo.rel);
            if (timeInfo.full) timeEl.title = timeInfo.full;
            badges.append(timeEl);
          }
          if (badges.childNodes.length > 0) metaRight.append(badges);

          if (canAddPhotos) {
            const addBtn = mk('button', 'proj-add-photo-btn');
            addBtn.id = 'projects-add-photo-btn';
            addBtn.type = 'button';
            addBtn.disabled = Boolean(snap.projectsHomeBusy);
            addBtn.title = '在项目主页空白处挂照片';
            addBtn.append(
              makePhotoIconSvg(),
              mk('span', '', snap.projectsHomeBusy ? (snap.projectsHomeBusyLabel || '添加中…') : '挂照片')
            );
            addBtn.addEventListener('click', openPhotoPicker);
            metaRight.append(addBtn);
          }
          if (metaRight.childNodes.length > 0) top.append(metaRight);
          heroBody.append(top);

          if (base.summary) {
            heroBody.append(mk('p', 'proj-hero-summary', base.summary));
          }
          frag.append(heroBody);
        }
        detailHeroEl.replaceChildren(frag);
      }

      if (detailSectionsEl) {
        const frag = document.createDocumentFragment();
        if (detail) {
          const appsSec = buildAppsSection(detail.id, detail.apps, appStatusMap, snap.projectAppsBusyIds, canControlApps);
          if (appsSec) frag.append(appsSec);

          const linksSec = buildLinksSection(detail.links);
          if (linksSec) frag.append(linksSec);

          const teamSec = buildTeamSection(detail.members, detail.responsibilities, canOpenLibrary);
          if (teamSec) frag.append(teamSec);

          const todosSec = buildTodosSection(detail.todos, canOpenLibrary);
          if (todosSec) frag.append(todosSec);

          const progressSec = buildProgressSection(detail.progress, canOpenLibrary);
          if (progressSec) frag.append(progressSec);
        }
        detailSectionsEl.hidden = frag.childNodes.length === 0;
        detailSectionsEl.replaceChildren(frag);
      }
    }

    function render(snap) {
      if (!snap) return;
      renderList(snap);
      renderDetail(snap);
    }

    return { render };
  }

  function createConnectorsView({ controller }) {
    const el = id => document.getElementById(id);

    const viewEl = el('view-connectors');
    const devicePillEl = el('connectors-device-pill');
    const summaryPillEl = el('connectors-summary-pill');
    const refreshBtn = el('connectors-refresh-btn');
    const loadingEl = el('connectors-loading');
    const errorEl = el('connectors-error');
    const errorTextEl = el('connectors-error-text');
    const retryBtn = el('connectors-retry-btn');
    const emptyEl = el('connectors-empty');
    const gridEl = el('connectors-grid');

    if (!viewEl) {
      return { render() {} };
    }

    const expandedIds = new Set();
    let lastSig = '';

    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        void controller.loadConnectors({ silent: false });
      });
    }
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        void controller.loadConnectors({ silent: false });
      });
    }

    function render(snap) {
      if (!snap) return;
      const items = Array.isArray(snap.connectors) ? snap.connectors : [];
      const deviceId = typeof snap.connectorsDeviceId === 'string' ? snap.connectorsDeviceId.trim() : '';

      if (devicePillEl) {
        devicePillEl.hidden = !deviceId;
        devicePillEl.textContent = deviceId ? '设备 · ' + deviceId : '';
        devicePillEl.title = deviceId;
      }

      if (summaryPillEl) {
        if (snap.connectorsLoaded && items.length > 0) {
          const readyCount = items.filter(c => fmt.connectorStateMeta(c.state).ready).length;
          summaryPillEl.textContent = readyCount + '/' + items.length + ' 可用';
          summaryPillEl.hidden = false;
        } else {
          summaryPillEl.hidden = true;
        }
      }

      if (refreshBtn) {
        refreshBtn.disabled = Boolean(snap.connectorsLoading);
        refreshBtn.dataset.loading = snap.connectorsLoading ? 'true' : 'false';
      }

      if (loadingEl) {
        loadingEl.hidden = !(snap.connectorsLoading && items.length === 0);
      }

      if (errorEl) {
        if (snap.connectorsError) {
          if (errorTextEl) errorTextEl.textContent = snap.connectorsError.message || '无法读取连接器状态。';
          errorEl.hidden = false;
        } else {
          errorEl.hidden = true;
        }
      }

      if (emptyEl) {
        emptyEl.hidden = snap.connectorsLoading || Boolean(snap.connectorsError) || items.length > 0;
      }

      const sig = JSON.stringify({ deviceId, items });
      if (sig === lastSig) return;
      lastSig = sig;

      const frag = document.createDocumentFragment();
      for (const conn of items) {
        const card = mk('article', 'conn-card');
        card.dataset.connectorId = conn.id;

        const head = mk('div', 'conn-card-head');
        const titleWrap = mk('div', 'conn-card-title-wrap');
        titleWrap.append(mk('h2', 'conn-card-name', conn.name));
        if (conn.id && conn.id !== conn.name) {
          titleWrap.append(mk('span', 'conn-card-id', conn.id));
        }
        head.append(titleWrap);

        const stMeta = fmt.connectorStateMeta(conn.state);
        const statusBadge = mk('span', 'ws-badge conn-state-badge');
        statusBadge.setAttribute('data-tone', stMeta.tone);
        const dot = mk('span', 'conn-state-dot');
        dot.setAttribute('aria-hidden', 'true');
        statusBadge.append(dot, mk('span', '', stMeta.label));
        if (conn.state && conn.state !== stMeta.label) {
          statusBadge.title = conn.state;
        }
        head.append(statusBadge);
        card.append(head);

        if (conn.description) {
          card.append(mk('p', 'conn-card-desc', conn.description));
        }

        const actions = Array.isArray(conn.actions) ? conn.actions : [];
        const setupRows = fmt.normalizeConnectorSetup(conn.setup);

        if (actions.length > 0 || setupRows.length > 0) {
          const details = mk('details', 'conn-details');
          if (expandedIds.has(conn.id)) details.open = true;
          details.addEventListener('toggle', () => {
            if (details.open) expandedIds.add(conn.id);
            else expandedIds.delete(conn.id);
          });

          const previewParts = [];
          if (actions.length > 0) previewParts.push(actions.length + ' 项动作');
          if (setupRows.length > 0) previewParts.push('配置');

          const summary = mk('summary', 'conn-details-summary');
          summary.append(
            mk('span', 'conn-details-label', previewParts.join(' · ')),
            mk('span', 'conn-details-chevron', '▾')
          );
          details.append(summary);

          const body = mk('div', 'conn-details-body');

          if (actions.length > 0) {
            const actWrap = mk('div', 'conn-subblock');
            actWrap.append(mk('div', 'conn-subblock-title', '支持动作'));
            const actList = mk('ul', 'conn-actions-list');
            for (const act of actions) {
              const li = mk('li', 'conn-action-item');
              const row = mk('div', 'conn-action-head');
              row.append(mk('span', 'conn-action-label', act.label || act.id));
              if (act.id && act.id !== act.label) {
                row.append(mk('code', 'conn-action-id', act.id));
              }
              li.append(row);
              if (act.description) {
                li.append(mk('p', 'conn-action-desc', act.description));
              }
              actList.append(li);
            }
            actWrap.append(actList);
            body.append(actWrap);
          }

          if (setupRows.length > 0) {
            const setupWrap = mk('div', 'conn-subblock');
            setupWrap.append(mk('div', 'conn-subblock-title', '必要配置'));
            const dl = mk('dl', 'conn-setup-list');
            for (const row of setupRows) {
              const item = mk('div', 'conn-setup-row');
              if (row.key) {
                item.append(mk('dt', 'conn-setup-key', row.key));
              }
              item.append(mk('dd', 'conn-setup-val', row.value));
              dl.append(item);
            }
            setupWrap.append(dl);
            body.append(setupWrap);
          }

          details.append(body);
          card.append(details);
        }

        frag.append(card);
      }
      gridEl.replaceChildren(frag);
    }

    return { render };
  }

  const api = Object.freeze({ createProjectsView, createConnectorsView, encodeFileToStaticWebP });
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.OxWorkspaceViews = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
