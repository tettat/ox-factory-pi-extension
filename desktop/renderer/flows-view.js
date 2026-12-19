'use strict';
(function initFlowsView(root) {
  const model = root.OxFlowsModel;
  const fmt = root.OxFormat;

  function createFlowsView({ controller, getSnapshot, onOpenConversation }) {
    const el = id => document.getElementById(id);

    const viewEl = el('view-flows');
    const pickerBtn = el('flows-picker-btn');
    const pickerTitle = el('flows-topbar-title');
    const stateDot = el('flows-state-dot');
    const statePill = el('flows-state-pill');
    const popoverEl = el('flows-popover');
    const modeEditBtn = el('flows-mode-edit-btn');
    const modeRunBtn = el('flows-mode-run-btn');
    const modeLiveDot = el('flows-mode-live-dot');
    const saveBtn = el('flows-save-btn');
    const publishBtn = el('flows-publish-btn');
    const launchBtn = el('flows-launch-btn');

    const conflictBanner = el('flows-conflict-banner');
    const conflictReloadBtn = el('flows-conflict-reload-btn');

    const viewportEl = el('flows-canvas-viewport');
    const worldEl = el('flows-canvas-world');
    const frameEl = el('flows-frame');
    const frameHeaderEl = el('flows-frame-header');
    const frameTitleEl = el('flows-frame-title');
    const frameOwnerChipEl = el('flows-frame-owner-chip');
    const frameBriefEl = el('flows-frame-brief');
    const groupsLayer = el('flows-groups-layer');
    const edgesSvg = el('flows-edges-svg');
    const edgesLayer = el('flows-edges-layer');
    const guidesLayer = el('flows-guides-layer');
    const draftEdgePath = el('flows-draft-edge');
    const edgeLabelsLayer = el('flows-edge-labels-layer');
    const nodesLayer = el('flows-nodes-layer');

    const editDockEl = el('flows-edit-dock');
    const runDockEl = el('flows-run-dock');
    const addNodeBtn = el('flows-add-node-btn');
    const addGroupBtn = el('flows-add-group-btn');
    const connectBtn = el('flows-connect-btn');
    const snapBtn = el('flows-snap-btn');
    const tidyBtn = el('flows-tidy-btn');
    const zoomOutBtn = el('flows-zoom-out-btn');
    const zoomInBtn = el('flows-zoom-in-btn');
    const zoomTextEl = el('flows-zoom-text');
    const fitBtn = el('flows-fit-btn');
    const runFitBtn = el('flows-run-fit-btn');

    const inspectorEl = el('flows-inspector');
    const inspectorTitleEl = el('flows-inspector-title');
    const inspectorBodyEl = el('flows-inspector-body');
    const inspectorCloseBtn = el('flows-inspector-close-btn');

    const poolPanelEl = el('flows-pool-panel');
    const poolBindingsListEl = el('flows-pool-bindings-list');
    const poolSessionsListEl = el('flows-pool-sessions-list');
    const poolAddBindingBtn = el('flows-pool-add-binding-btn');
    const poolAddSessionBtn = el('flows-pool-add-session-btn');

    const runPanelEl = el('flows-run-panel');
    const runTabsRow = el('flows-run-tabs-row');
    const runCoordInfo = el('flows-run-coord-info');
    const runTimerEl = el('flows-run-timer');
    const runStopBtn = el('flows-run-stop-btn');
    const runAlertEl = el('flows-run-alert');
    const reportFeedEl = el('flows-report-feed');
    const interveneForm = el('flows-intervene-form');
    const interveneInput = el('flows-intervene-input');
    const interveneSendBtn = el('flows-intervene-send-btn');

    const startDialog = el('flows-start-dialog');
    const startForm = el('flows-start-form');
    const startTitleEl = el('flows-start-title');
    const startTaskInput = el('flows-start-task-input');
    const startBindingsWrap = el('flows-start-bindings');
    const startErrorEl = el('flows-start-error');
    const startCloseBtn = el('flows-start-close-btn');
    const startCancelBtn = el('flows-start-cancel-btn');
    const startSubmitBtn = el('flows-start-submit-btn');

    const SVG_NS = edgesSvg ? edgesSvg.namespaceURI : '';

    const ui = {
      popoverOpen: false,
      snap: true,
      connectMode: false,
      connectFrom: null,
      selection: null, // { kind: 'flow'|'node'|'edge'|'group', id }
      zoom: 1,
      panX: 64,
      panY: 88,
      guides: [],
      measuredSizes: {},
      lastAutoFitKey: '',
      drag: null, // active pointer drag state
      timerTickId: null
    };

    function mk(tag, className, text) {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function mkSvg(tag, attrs = {}) {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
      return node;
    }

    function currentGraph(snap) {
      if (snap.flowsMode === 'run' && snap.flowsActiveRun && snap.flowsActiveRun.graph) {
        return snap.flowsActiveRun.graph;
      }
      return snap.flowsDraftGraph || model.createEmptyGraph({ withStart: true });
    }

    function roleById(graph, id) {
      return (graph.roles || []).find(r => r.id === id) || null;
    }

    function employeeNameFor(snap, ref) {
      if (!ref || !ref.id) return '';
      const hit = (snap.libraryItems || []).find(item => item && item.id === ref.id);
      if (hit && hit.title) return hit.title;
      if (ref.name) return ref.name;
      return ref.id;
    }

    function roleDisplayName(snap, role, runBindings) {
      if (!role) return '未配置';
      if (role.kind === 'employee') {
        return employeeNameFor(snap, role.employee) || role.name || '选择员工';
      }
      if (role.kind === 'binding') {
        const bound = runBindings && runBindings[role.id];
        if (bound) return employeeNameFor(snap, bound);
        return role.name || '动态员工';
      }
      if (role.kind === 'session' || role.kind === 'freshSession') {
        if (role.model) return role.name ? `${role.name} · ${role.model}` : role.model;
        if (role.modelHint) return role.name ? `${role.name} · ${role.modelHint}` : role.modelHint;
        if (role.providerId) return role.name ? `${role.name} · ${fmt.providerDisplayName(role.providerId, snap.providers)}` : fmt.providerDisplayName(role.providerId, snap.providers);
        return role.name || (role.kind === 'freshSession' ? '临时会话' : '会话');
      }
      return role.name || role.id;
    }

    function avatarInitial(name) {
      const clean = String(name || '负').trim();
      return clean ? Array.from(clean)[0] : '负';
    }

    function applyTransform() {
      if (!worldEl) return;
      worldEl.style.transform = `translate(${Math.round(ui.panX)}px, ${Math.round(ui.panY)}px) scale(${ui.zoom})`;
      if (zoomTextEl) zoomTextEl.textContent = Math.round(ui.zoom * 100) + '%';
    }

    function fitCanvas(snap) {
      if (!viewportEl) return;
      const g = currentGraph(snap || getSnapshot());
      const rect = model.computeFrameRect(g, ui.measuredSizes);
      const padX = 56;
      const padTop = 86;
      const padBottom = 86;
      const availW = Math.max(320, viewportEl.clientWidth - padX * 2);
      const availH = Math.max(240, viewportEl.clientHeight - padTop - padBottom);
      const z = Math.min(1.08, Math.max(0.25, Math.min(availW / rect.w, availH / rect.h)));
      ui.zoom = Math.round(z * 100) / 100;
      ui.panX = Math.round((viewportEl.clientWidth - rect.w * ui.zoom) / 2 - rect.x * ui.zoom);
      ui.panY = Math.round((viewportEl.clientHeight - rect.h * ui.zoom) / 2 - rect.y * ui.zoom + 8);
      applyTransform();
    }

    function clientToWorld(clientX, clientY) {
      const box = viewportEl.getBoundingClientRect();
      return {
        x: (clientX - box.left - ui.panX) / ui.zoom,
        y: (clientY - box.top - ui.panY) / ui.zoom
      };
    }

    function setPopover(open) {
      ui.popoverOpen = Boolean(open);
      if (popoverEl) popoverEl.hidden = !ui.popoverOpen;
      if (pickerBtn) pickerBtn.setAttribute('aria-expanded', ui.popoverOpen ? 'true' : 'false');
      if (ui.popoverOpen) renderPopover(getSnapshot());
    }

    function setSelection(sel) {
      ui.selection = sel;
      const snap = getSnapshot();
      if (snap) render(snap);
    }

    function renderPopover(snap) {
      if (!popoverEl) return;
      const frag = document.createDocumentFragment();

      const newBtn = mk('button', 'flows-pop-item flows-pop-new');
      newBtn.type = 'button';
      const newTop = mk('span', 'flows-pop-item-top');
      newTop.append(mk('span', '', '+ 新建空白协作流程'));
      newBtn.append(newTop);
      newBtn.append(mk('span', 'flows-pop-item-sub', '从画布直接开始编排节点与执行人'));
      newBtn.addEventListener('click', () => {
        setPopover(false);
        ui.selection = { kind: 'flow', id: 'flow' };
        ui.lastAutoFitKey = '';
        controller.createBlankFlowTemplate();
      });
      frag.append(newBtn);

      if (snap.flowsTemplates.length > 0) {
        frag.append(mk('div', 'flows-pop-sep'));
      }

      for (const tpl of snap.flowsTemplates) {
        const item = mk('button', 'flows-pop-item');
        item.type = 'button';
        item.dataset.active = tpl.id === snap.flowsActiveTemplateId ? 'true' : 'false';
        const top = mk('span', 'flows-pop-item-top');
        top.append(mk('span', 'flows-pop-title', tpl.title || '未命名协作流程'));
        const badgeText = tpl.publishedId ? (tpl.hasUnpublishedChanges ? '有未发布改动' : '已发布') : '草稿';
        const badge = mk('span', 'flows-pop-badge', badgeText);
        badge.dataset.published = tpl.publishedId && !tpl.hasUnpublishedChanges ? 'true' : 'false';
        top.append(badge);
        item.append(top);
        const subParts = [`${tpl.nodeCount || 0} 节点`];
        if (tpl.createdBy === 'agent') subParts.push('员工沉淀');
        if (tpl.brief) subParts.push(tpl.brief.slice(0, 28));
        item.append(mk('span', 'flows-pop-item-sub', subParts.join(' · ')));
        item.addEventListener('click', () => {
          setPopover(false);
          ui.selection = null;
          ui.lastAutoFitKey = '';
          void controller.selectFlowTemplate(tpl.id, { force: true });
        });
        frag.append(item);
      }

      if (snap.flowsTemplates.length === 0) {
        frag.append(mk('div', 'flows-pop-empty', '还没有已保存的协作流程'));
      }

      popoverEl.replaceChildren(frag);
    }

    function renderGuides() {
      if (!guidesLayer) return;
      guidesLayer.replaceChildren();
      for (const g of ui.guides) {
        const line = g.axis === 'x'
          ? mkSvg('line', { class: 'flows-snap-guide', x1: g.pos, y1: g.a, x2: g.pos, y2: g.b })
          : mkSvg('line', { class: 'flows-snap-guide', x1: g.a, y1: g.pos, x2: g.b, y2: g.pos });
        guidesLayer.append(line);
      }
    }

    function renderEdges(snap, graph, runProj) {
      if (!edgesLayer || !edgeLabelsLayer) return;
      edgesLayer.replaceChildren();
      edgeLabelsLayer.replaceChildren();

      const isRun = snap.flowsMode === 'run' && Boolean(snap.flowsActiveRun);
      const nodeById = new Map((graph.nodes || []).map(n => [n.id, n]));

      for (const e of graph.edges || []) {
        const fn = nodeById.get(e.from);
        const tn = nodeById.get(e.to);
        if (!fn || !tn) continue;
        const geo = model.computeEdgeGeometry(fn, tn, ui.measuredSizes);
        const selected = !isRun && ui.selection && ui.selection.kind === 'edge' && ui.selection.id === e.id;
        const active = isRun && runProj.activeEdgeIds.has(e.id);
        const dim = isRun && !active;

        const gEl = mkSvg('g', {
          class: 'flows-edge-group',
          'data-edge-id': e.id,
          'data-back': geo.isBack ? 'true' : 'false',
          'data-selected': selected ? 'true' : 'false',
          'data-active': active ? 'true' : 'false',
          'data-dim': dim ? 'true' : 'false'
        });

        const marker = active
          ? (geo.isBack ? 'url(#flows-arrow-warn)' : 'url(#flows-arrow-accent)')
          : (selected ? 'url(#flows-arrow-accent)' : 'url(#flows-arrow-muted)');

        const basePath = mkSvg('path', {
          class: 'flows-edge-path-base',
          d: geo.d,
          'marker-end': marker
        });
        gEl.append(basePath);

        if (active) {
          gEl.append(mkSvg('path', { class: 'flows-edge-path-flow', d: geo.d }));
        }

        if (!isRun) {
          const hit = mkSvg('path', { class: 'flows-edge-hit', d: geo.d });
          hit.addEventListener('click', ev => {
            ev.stopPropagation();
            setSelection({ kind: 'edge', id: e.id });
          });
          gEl.append(hit);
        }

        edgesLayer.append(gEl);

        if (e.label || selected) {
          const pill = mk('button', 'flows-edge-label-pill', e.label || '点击标注连线动作');
          pill.type = 'button';
          pill.style.left = geo.lx + 'px';
          pill.style.top = geo.ly + 'px';
          pill.dataset.selected = selected ? 'true' : 'false';
          pill.dataset.active = active ? 'true' : 'false';
          pill.dataset.dim = dim ? 'true' : 'false';
          if (!isRun) {
            pill.addEventListener('click', ev => {
              ev.stopPropagation();
              setSelection({ kind: 'edge', id: e.id });
            });
          }
          edgeLabelsLayer.append(pill);
        }
      }
    }

    function renderCanvas(snap, runProj) {
      const graph = currentGraph(snap);
      const isRun = snap.flowsMode === 'run' && Boolean(snap.flowsActiveRun);
      const runBindings = isRun ? (snap.flowsActiveRun.bindings || {}) : null;

      viewportEl.dataset.connecting = ui.connectMode ? 'true' : 'false';
      viewportEl.dataset.mode = isRun ? 'run' : 'edit';

      // 1. Render Groups
      const groupFrag = document.createDocumentFragment();
      for (const gr of graph.groups || []) {
        const box = mk('div', 'flows-group-box');
        box.dataset.groupId = gr.id;
        box.dataset.selected = !isRun && ui.selection && ui.selection.kind === 'group' && ui.selection.id === gr.id ? 'true' : 'false';
        box.style.left = gr.x + 'px';
        box.style.top = gr.y + 'px';
        box.style.width = (gr.width || 420) + 'px';
        box.style.height = (gr.height || 240) + 'px';

        const tag = mk('div', 'flows-group-tag', '↻ ' + (gr.title || '分组框'));
        if (!isRun) {
          tag.addEventListener('pointerdown', ev => startGroupDrag(ev, gr));
          tag.addEventListener('click', ev => {
            ev.stopPropagation();
            setSelection({ kind: 'group', id: gr.id });
          });
        }
        box.append(tag);

        if (isRun && runProj.groupLoopCounts[gr.id] > 0) {
          box.append(mk('div', 'flows-group-loop-badge', `第 ${runProj.groupLoopCounts[gr.id]} 轮`));
        }

        if (!isRun) {
          box.addEventListener('click', ev => {
            ev.stopPropagation();
            setSelection({ kind: 'group', id: gr.id });
          });
          const resize = mk('div', 'flows-group-resize');
          resize.addEventListener('pointerdown', ev => startGroupResize(ev, gr));
          box.append(resize);
        }

        groupFrag.append(box);
      }
      groupsLayer.replaceChildren(groupFrag);

      // 2. Render Nodes FIRST so we can measure real DOM dimensions for pixel-flush Bezier arrows!
      const nodeFrag = document.createDocumentFragment();
      for (const n of graph.nodes || []) {
        const card = mk('div', 'flows-node-card');
        card.dataset.nodeId = n.id;
        card.dataset.kind = n.kind || 'task';
        card.style.left = n.x + 'px';
        card.style.top = n.y + 'px';

        const selected = !isRun && ui.selection && ui.selection.kind === 'node' && ui.selection.id === n.id;
        card.dataset.selected = selected ? 'true' : 'false';

        const runState = isRun ? (runProj.nodeStates[n.id] || 'idle') : '';
        if (isRun) card.dataset.runState = runState;

        const head = mk('div', 'flows-node-head');
        const titleWrap = mk('div', 'flows-node-title-wrap');
        titleWrap.append(mk('span', 'flows-node-kind-dot'));
        titleWrap.append(mk('span', 'flows-node-title', n.title || '未命名节点'));
        head.append(titleWrap);

        if (isRun && runState && runState !== 'idle') {
          const meta = model.SEAT_STATE_META[runState] || { label: runState, tone: 'muted' };
          if (meta.label) {
            const b = mk('span', 'flows-node-badge', meta.label);
            b.dataset.tone = meta.tone;
            head.append(b);
          }
        } else if (!isRun && (n.executors || []).length >= 2) {
          head.append(mk('span', 'flows-node-badge', `${n.executors.length} 席并行`));
        }
        card.append(head);

        if (n.brief && n.kind === 'task') {
          card.append(mk('p', 'flows-node-brief', n.brief));
        }

        const execIds = n.executors || [];
        if (execIds.length > 0) {
          const execList = mk('div', 'flows-node-executors');
          const seatMap = isRun ? (runProj.seatStatesByNode[n.id] || {}) : {};
          for (const rid of execIds) {
            const role = roleById(graph, rid);
            if (!role) continue;
            const kindMeta = model.ROLE_KIND_META[role.kind] || model.ROLE_KIND_META.session;
            const seatInfo = seatMap[rid] || null;
            const seatState = seatInfo ? seatInfo.state : 'idle';

            const row = mk('div', 'flows-exec-row');
            if (isRun && seatState) row.dataset.seat = seatState;

            const left = mk('div', 'flows-exec-left');
            const kTag = mk('span', 'flows-exec-kind-tag', kindMeta.short);
            kTag.dataset.kind = kindMeta.tag;
            left.append(kTag);
            left.append(mk('span', 'flows-exec-name', roleDisplayName(snap, role, runBindings)));
            row.append(left);

            const right = mk('div', 'flows-exec-right');
            if (isRun && seatInfo && seatState !== 'idle') {
              const sMeta = model.SEAT_STATE_META[seatState] || { label: '' };
              const statusTxt = seatState === 'queued' && seatInfo.waitReason
                ? seatInfo.waitReason
                : (sMeta.label + (seatInfo.durationText ? ' ' + seatInfo.durationText : ''));
              const stSpan = mk('span', 'flows-exec-status-text', statusTxt);
              stSpan.dataset.seat = seatState;
              right.append(stSpan);
              if (seatInfo.conversation) {
                const jumpBtn = mk('button', 'flows-exec-link-btn', '↗');
                jumpBtn.type = 'button';
                jumpBtn.title = '查看该执行人的真实对话';
                jumpBtn.setAttribute('aria-label', '查看该执行人的真实对话');
                jumpBtn.addEventListener('click', ev => {
                  ev.stopPropagation();
                  if (typeof onOpenConversation === 'function') {
                    onOpenConversation(seatInfo.conversation);
                  }
                });
                right.append(jumpBtn);
              }
            } else {
              const occMeta = model.OCCUPANCY_META[role.occupancy] || model.OCCUPANCY_META.shared;
              right.append(mk('span', 'flows-exec-occ', occMeta.label));
            }
            row.append(right);
            execList.append(row);
          }
          card.append(execList);
        } else if (!isRun && n.kind === 'task') {
          card.append(mk('div', 'flows-node-empty-exec', '点击配置执行人'));
        }

        if (!isRun) {
          const portR = mk('div', 'flows-node-port flows-node-port-right');
          portR.title = '拖出连线到另一个节点';
          portR.addEventListener('pointerdown', ev => startPortConnect(ev, n));
          card.append(portR);

          card.addEventListener('pointerdown', ev => {
            if (ev.target.closest('.flows-node-port') || ev.target.closest('button')) return;
            if (ui.connectMode) {
              ev.stopPropagation();
              handleConnectClick(n);
              return;
            }
            startNodeDrag(ev, n);
          });
          card.addEventListener('click', ev => {
            ev.stopPropagation();
            if (!ui.connectMode) setSelection({ kind: 'node', id: n.id });
          });
        }

        nodeFrag.append(card);
      }
      nodesLayer.replaceChildren(nodeFrag);

      // 3. Measure real DOM dimensions of rendered nodes
      const nextMeasured = {};
      for (const elCard of nodesLayer.querySelectorAll('.flows-node-card')) {
        const nid = elCard.dataset.nodeId;
        if (nid && elCard.offsetWidth > 0 && elCard.offsetHeight > 0) {
          nextMeasured[nid] = { w: elCard.offsetWidth, h: elCard.offsetHeight };
        }
      }
      ui.measuredSizes = nextMeasured;

      // 4. Update Outer Flow Frame around real dimensions
      const frameRect = model.computeFrameRect(graph, ui.measuredSizes);
      frameEl.style.left = frameRect.x + 'px';
      frameEl.style.top = frameRect.y + 'px';
      frameEl.style.width = frameRect.w + 'px';
      frameEl.style.height = frameRect.h + 'px';
      frameEl.dataset.running = isRun && snap.flowsActiveRun.state === 'running' ? 'true' : 'false';
      frameEl.dataset.selected = !isRun && ui.selection && ui.selection.kind === 'flow' ? 'true' : 'false';

      frameTitleEl.textContent = graph.title || '未命名协作流程';
      frameBriefEl.textContent = graph.brief || '';
      frameBriefEl.hidden = !graph.brief;

      const ownerRole = graph.owner ? roleById(graph, graph.owner) : null;
      frameOwnerChipEl.replaceChildren();
      if (ownerRole) {
        const ownerName = roleDisplayName(snap, ownerRole, runBindings);
        const occLabel = (model.OCCUPANCY_META[ownerRole.occupancy] || model.OCCUPANCY_META.exclusive).label;
        frameOwnerChipEl.append(mk('span', 'flows-avatar-dot', avatarInitial(ownerName)));
        frameOwnerChipEl.append(mk('span', '', `负责人 · ${ownerName} · ${occLabel}`));
        frameOwnerChipEl.dataset.empty = 'false';
      } else {
        frameOwnerChipEl.append(mk('span', '', '点击指定负责人'));
        frameOwnerChipEl.dataset.empty = 'true';
      }

      // 5. Render Edges using exact measured node sizes
      renderEdges(snap, graph, runProj);
      renderGuides();

      // Auto-fit when switching templates or entering flows view for the first time
      const fitKey = `${snap.flowsActiveTemplateId || 'blank'}:${isRun ? snap.flowsActiveRunId : 'edit'}`;
      if (ui.lastAutoFitKey !== fitKey && viewportEl.clientWidth > 100) {
        ui.lastAutoFitKey = fitKey;
        fitCanvas(snap);
      } else {
        applyTransform();
      }
    }

    function nextPoolRoleName(graph, kind) {
      const prefix = kind === 'binding' ? '动态员工 ' : '会话 ';
      const existing = new Set((graph.roles || []).map(r => r && r.name));
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (let i = 0; i < letters.length; i++) {
        const candidate = prefix + letters[i];
        if (!existing.has(candidate)) return candidate;
      }
      let n = 1;
      while (existing.has(prefix + n)) n++;
      return prefix + n;
    }

    function roleUsage(graph, roleId) {
      const nodes = [];
      for (const n of graph.nodes || []) {
        if ((n.executors || []).includes(roleId) || n.owner === roleId) nodes.push(n);
      }
      return {
        isOwner: graph.owner === roleId,
        nodes
      };
    }

    function formatSessionRoleSummary(role, snap) {
      const parts = [];
      if (role.providerId) parts.push(fmt.providerDisplayName(role.providerId, snap.providers || []));
      if (role.model) parts.push(role.model);
      if (role.effort) parts.push('深度 ' + fmt.formatEffortLabel(role.effort));
      if (role.modelHint) parts.push(role.modelHint);
      return parts.length > 0 ? parts.join(' · ') : '跟随默认模型';
    }

    function createPoolRole(kind, { attachToNodeId = '', assignAsOwner = false } = {}) {
      let createdId = '';
      controller.updateFlowDraft(g => {
        createdId = model.makeLocalId(kind === 'binding' ? 'role_dyn' : 'role_sess');
        g.roles.push({
          id: createdId,
          name: nextPoolRoleName(g, kind),
          kind,
          occupancy: kind === 'binding' ? 'exclusive' : 'shared'
        });
        if (assignAsOwner) g.owner = createdId;
        if (attachToNodeId) {
          const target = (g.nodes || []).find(n => n.id === attachToNodeId);
          if (target && !target.executors.includes(createdId)) target.executors.push(createdId);
        }
      });
      return createdId;
    }

    function renderPoolPanel(snap) {
      if (!poolPanelEl || !poolBindingsListEl || !poolSessionsListEl) return;
      const isRun = snap.flowsMode === 'run';
      poolPanelEl.hidden = isRun;
      if (isRun) return;

      const graph = currentGraph(snap);
      const roles = graph.roles || [];
      const bindings = roles.filter(r => r && r.kind === 'binding');
      const sessions = roles.filter(r => r && r.kind === 'session');

      function renderGroup(listEl, items, emptyText, isBinding) {
        const frag = document.createDocumentFragment();
        if (items.length === 0) {
          frag.append(mk('div', 'flows-pool-empty', emptyText));
        } else {
          for (const r of items) {
            const usage = roleUsage(graph, r.id);
            const totalRefs = usage.nodes.length + (usage.isOwner ? 1 : 0);
            const itemBtn = mk('button', 'flows-pool-item');
            itemBtn.type = 'button';
            itemBtn.dataset.roleId = r.id;
            itemBtn.dataset.roleKind = r.kind;
            itemBtn.dataset.selected = (ui.selection && ui.selection.kind === 'role' && ui.selection.id === r.id) ? 'true' : 'false';

            const top = mk('div', 'flows-pool-item-top');
            top.append(mk('span', 'flows-pool-item-name', r.name || r.id));
            const countText = usage.isOwner
              ? (usage.nodes.length > 0 ? `负责人 · ${usage.nodes.length}节点` : '负责人')
              : (usage.nodes.length > 0 ? `${usage.nodes.length} 节点` : '未使用');
            const badge = mk('span', 'flows-pool-item-count', countText);
            badge.dataset.used = totalRefs > 0 ? 'true' : 'false';
            top.append(badge);
            itemBtn.append(top);

            const sub = isBinding
              ? (model.OCCUPANCY_META[r.occupancy]?.label || '独占') + ' · 运行时指定'
              : formatSessionRoleSummary(r, snap);
            itemBtn.append(mk('span', 'flows-pool-item-meta', sub));

            itemBtn.addEventListener('click', () => {
              setSelection({ kind: 'role', id: r.id });
            });
            frag.append(itemBtn);
          }
        }
        listEl.replaceChildren(frag);
      }

      renderGroup(poolBindingsListEl, bindings, '点击「+ 新增」创建可复用的动态员工', true);
      renderGroup(poolSessionsListEl, sessions, '点击「+ 新增」创建可复用的持续会话', false);
    }

    function renderInspector(snap) {
      if (!inspectorEl || !inspectorBodyEl) return;
      const isRun = snap.flowsMode === 'run';
      if (isRun || !ui.selection) {
        inspectorEl.hidden = true;
        return;
      }

      const graph = currentGraph(snap);
      const sel = ui.selection;
      inspectorEl.hidden = false;
      const frag = document.createDocumentFragment();

      function addField(labelText, control) {
        const wrap = mk('div', 'flows-field');
        const lbl = mk('label', 'flows-field-label', labelText);
        wrap.append(lbl, control);
        frag.append(wrap);
        return wrap;
      }

      function makeEmployeeSelect(selectedRef, onChange) {
        const select = mk('select', 'flows-select');
        const placeholder = mk('option', '', '请选择员工…');
        placeholder.value = '';
        select.append(placeholder);
        const items = snap.libraryItems || [];
        let foundCurrent = false;
        for (const emp of items) {
          const opt = mk('option', '', emp.title || emp.id);
          opt.value = emp.id;
          if (selectedRef && selectedRef.id === emp.id) {
            opt.selected = true;
            foundCurrent = true;
          }
          select.append(opt);
        }
        if (selectedRef && selectedRef.id && !foundCurrent) {
          const opt = mk('option', '', selectedRef.name || selectedRef.id);
          opt.value = selectedRef.id;
          opt.selected = true;
          select.append(opt);
        }
        select.addEventListener('change', () => {
          const id = select.value;
          if (!id) { onChange(null); return; }
          const hit = items.find(e => e.id === id);
          onChange({
            sourceId: (hit && hit.sourceId) || 'local',
            id,
            name: (hit && hit.title) || id
          });
        });
        return select;
      }

      function makeOccupancyControl(role, onMutate) {
        const wrap = mk('div', 'flows-occ-wrap');
        const occSel = mk('select', 'flows-select');
        for (const [k, meta] of Object.entries(model.OCCUPANCY_META)) {
          const opt = mk('option', '', meta.label);
          opt.value = k;
          if ((role.occupancy || 'exclusive') === k) opt.selected = true;
          occSel.append(opt);
        }
        occSel.addEventListener('change', () => onMutate({ occupancy: occSel.value }));
        wrap.append(occSel);

        if (role.occupancy === 'decide' || role.occupancyNote) {
          const noteInput = mk('input', 'flows-input');
          noteInput.type = 'text';
          noteInput.placeholder = '自然语言说明忙闲判断规则…';
          noteInput.value = role.occupancyNote || '';
          noteInput.addEventListener('change', () => onMutate({ occupancyNote: noteInput.value.trim() }));
          wrap.append(noteInput);
        }
        return wrap;
      }

      function makeSessionModelControls(role, onMutate) {
        const box = mk('div', 'flows-model-controls');
        const chatProvs = (snap.providers || []).filter(fmt.isChatCapableProvider);
        const curPid = role.providerId || '';

        const provSel = mk('select', 'flows-select');
        const autoProv = mk('option', '', '客户端：不指定（自动）');
        autoProv.value = '';
        provSel.append(autoProv);
        for (const p of chatProvs) {
          const opt = mk('option', '', p.name || p.id);
          opt.value = p.id;
          if (curPid === p.id) opt.selected = true;
          provSel.append(opt);
        }
        if (curPid && !chatProvs.some(p => p.id === curPid)) {
          const opt = mk('option', '', curPid + '（当前）');
          opt.value = curPid;
          opt.selected = true;
          provSel.append(opt);
        }
        provSel.addEventListener('change', () => {
          const nextPid = provSel.value;
          onMutate({ providerId: nextPid || null, model: null, effort: null });
          if (nextPid && snap.capabilities && snap.capabilities.providerModels) {
            void controller.loadProviderModels(nextPid);
          }
        });
        box.append(provSel);

        if (curPid) {
          const entry = snap.modelsByProvider ? snap.modelsByProvider[curPid] : null;
          if (!entry && snap.capabilities && snap.capabilities.providerModels) {
            void controller.loadProviderModels(curPid);
          }
          const modelSel = mk('select', 'flows-select');
          const defModelLabel = (entry && entry.status === 'ready' && entry.defaultModel)
            ? ('模型：跟随默认（' + entry.defaultModel + '）')
            : '模型：跟随默认';
          const defOpt = mk('option', '', defModelLabel);
          defOpt.value = '';
          modelSel.append(defOpt);
          const catalogItems = (entry && entry.status === 'ready' && Array.isArray(entry.items))
            ? entry.items.filter(it => it && it.id)
            : [];
          const seenIds = new Set();
          if (role.model && !catalogItems.some(it => it.id === role.model)) {
            const curOpt = mk('option', '', role.model + '（当前）');
            curOpt.value = role.model;
            curOpt.selected = true;
            modelSel.append(curOpt);
            seenIds.add(role.model);
          }
          for (const it of catalogItems) {
            if (seenIds.has(it.id)) continue;
            seenIds.add(it.id);
            const opt = mk('option', '', it.label || it.id);
            opt.value = it.id;
            if (role.model === it.id) opt.selected = true;
            modelSel.append(opt);
          }
          modelSel.addEventListener('change', () => {
            const nextModel = modelSel.value || null;
            let nextEffort = role.effort || null;
            if (curPid === 'codex' && nextEffort && entry && entry.status === 'ready') {
              const cfg = fmt.resolveModelEffortConfig(entry, nextModel || '');
              if (!cfg.levels.includes(nextEffort)) nextEffort = null;
            }
            onMutate({ model: nextModel, effort: nextEffort });
          });
          box.append(modelSel);

          if (curPid === 'codex' && entry && entry.status === 'ready') {
            const cfg = fmt.resolveModelEffortConfig(entry, role.model || '');
            if (cfg.supported || role.effort) {
              const effSel = mk('select', 'flows-select');
              const defEff = mk('option', '', '思考深度：' + fmt.formatDefaultEffortOptionLabel(cfg.defaultEffort));
              defEff.value = '';
              effSel.append(defEff);
              for (const lvl of cfg.levels) {
                const opt = mk('option', '', '思考深度：' + fmt.formatEffortLabel(lvl));
                opt.value = lvl;
                if (role.effort === lvl) opt.selected = true;
                effSel.append(opt);
              }
              if (role.effort && !cfg.levels.includes(role.effort)) {
                const curEff = mk('option', '', '思考深度：' + fmt.formatEffortLabel(role.effort) + '（当前）');
                curEff.value = role.effort;
                curEff.selected = true;
                effSel.append(curEff);
              }
              effSel.addEventListener('change', () => {
                onMutate({ effort: effSel.value || null });
              });
              box.append(effSel);
            }
          }
        }

        const hintIn = mk('input', 'flows-input');
        hintIn.type = 'text';
        hintIn.placeholder = '可选：文本指定模型/要求，如 随意的 gemini 模型';
        hintIn.value = role.modelHint || '';
        hintIn.addEventListener('change', () => {
          onMutate({ modelHint: hintIn.value.trim() || null });
        });
        box.append(hintIn);
        return box;
      }

      function applyRolePatch(roleId, patch) {
        controller.updateFlowDraft(g => {
          const r = g.roles.find(x => x.id === roleId);
          if (!r) return;
          for (const [k, v] of Object.entries(patch)) {
            if (v === null || v === undefined || v === '') delete r[k];
            else r[k] = v;
          }
        });
      }

      if (sel.kind === 'role') {
        const role = roleById(graph, sel.id);
        if (!role || (role.kind !== 'binding' && role.kind !== 'session')) {
          inspectorEl.hidden = true;
          return;
        }
        const isBinding = role.kind === 'binding';
        inspectorTitleEl.textContent = isBinding ? '动态员工设置' : '持续会话设置';

        const nameIn = mk('input', 'flows-input');
        nameIn.type = 'text';
        nameIn.placeholder = isBinding ? '例如：动态员工 A、主开发' : '例如：会话 A、主实现会话';
        nameIn.value = role.name || '';
        nameIn.addEventListener('change', () => {
          const nextName = nameIn.value.trim();
          controller.updateFlowDraft(g => {
            const r = g.roles.find(x => x.id === role.id);
            if (r) r.name = nextName || (isBinding ? '动态员工' : '持续会话');
          });
        });
        addField(isBinding ? '动态员工名称' : '持续会话名称', nameIn);

        if (!isBinding) {
          addField('模型与思考深度（均非强制，可另填文本指定）', makeSessionModelControls(role, patch => applyRolePatch(role.id, patch)));
        }

        addField('并发占用方式', makeOccupancyControl(role, patch => {
          controller.updateFlowDraft(g => {
            const r = g.roles.find(x => x.id === role.id);
            if (r) Object.assign(r, patch);
          });
        }));

        const usage = roleUsage(graph, role.id);
        const refWrap = mk('div', 'flows-field');
        refWrap.append(mk('div', 'flows-field-label', `使用位置（${usage.nodes.length + (usage.isOwner ? 1 : 0)}）`));
        const chips = mk('div', 'flows-ref-nodes-list');
        if (usage.isOwner) {
          const oChip = mk('button', 'flows-ref-node-chip', '流程负责人');
          oChip.type = 'button';
          oChip.addEventListener('click', () => setSelection({ kind: 'flow', id: 'flow' }));
          chips.append(oChip);
        }
        for (const n of usage.nodes) {
          const nChip = mk('button', 'flows-ref-node-chip', n.title || '未命名节点');
          nChip.type = 'button';
          nChip.addEventListener('click', () => setSelection({ kind: 'node', id: n.id }));
          chips.append(nChip);
        }
        if (chips.childElementCount === 0) {
          chips.append(mk('span', 'flows-sub-label', '尚未分配到节点，可在任意节点中直接选用。'));
        }
        refWrap.append(chips);
        frag.append(refWrap);

        const delRoleBtn = mk('button', 'flows-danger-btn', isBinding ? '删除该动态员工' : '删除该持续会话');
        delRoleBtn.type = 'button';
        delRoleBtn.addEventListener('click', () => {
          ui.selection = null;
          controller.updateFlowDraft(g => {
            g.roles = g.roles.filter(x => x.id !== role.id);
            if (g.owner === role.id) g.owner = null;
            for (const gr of g.groups || []) if (gr.owner === role.id) delete gr.owner;
            for (const n of g.nodes || []) {
              if (n.owner === role.id) delete n.owner;
              n.executors = (n.executors || []).filter(id => id !== role.id);
            }
            for (const e of g.edges || []) if (e.executor === role.id) delete e.executor;
          });
        });
        frag.append(delRoleBtn);
      } else if (sel.kind === 'flow') {
        inspectorTitleEl.textContent = '流程与负责人';

        const titleInput = mk('input', 'flows-input');
        titleInput.type = 'text';
        titleInput.placeholder = '例如：强 Review 开发流程';
        titleInput.value = graph.title || '';
        titleInput.addEventListener('change', () => {
          controller.updateFlowDraft(g => { g.title = titleInput.value.trim(); });
        });
        addField('流程名称', titleInput);

        const briefArea = mk('textarea', 'flows-textarea');
        briefArea.placeholder = '用自然语言写清协作原则、分支判断与循环限制，流程负责人会按这段说明推进工作…';
        briefArea.value = graph.brief || '';
        briefArea.addEventListener('change', () => {
          controller.updateFlowDraft(g => { g.brief = briefArea.value.trim(); });
        });
        addField('流程总说明', briefArea);

        const ownerRole = graph.owner ? roleById(graph, graph.owner) : null;
        const ownerCard = mk('div', 'flows-exec-edit-card');
        ownerCard.append(mk('div', 'flows-field-label', '流程负责人（统一汇报与收口）'));

        const curOwnerKind = ownerRole ? ownerRole.kind : 'employee';
        const kindSel = mk('select', 'flows-select');
        for (const k of ['employee', 'binding', 'session']) {
          const opt = mk('option', '', model.ROLE_KIND_META[k].label);
          opt.value = k;
          if (curOwnerKind === k) opt.selected = true;
          kindSel.append(opt);
        }
        kindSel.addEventListener('change', () => {
          const targetKind = kindSel.value;
          controller.updateFlowDraft(g => {
            if (targetKind === 'binding' || targetKind === 'session') {
              const existingPool = (g.roles || []).find(r => r.kind === targetKind);
              if (existingPool) {
                g.owner = existingPool.id;
              } else {
                const rid = model.makeLocalId(targetKind === 'binding' ? 'role_dyn' : 'role_sess');
                g.roles.push({
                  id: rid,
                  name: nextPoolRoleName(g, targetKind),
                  kind: targetKind,
                  occupancy: targetKind === 'binding' ? 'exclusive' : 'shared'
                });
                g.owner = rid;
              }
              model.pruneUnusedRoles(g);
            } else {
              const rid = model.makeLocalId('role_owner');
              g.roles.push({ id: rid, name: '流程负责人', kind: 'employee', occupancy: 'exclusive' });
              g.owner = rid;
              model.pruneUnusedRoles(g);
            }
          });
        });
        ownerCard.append(kindSel);

        if (curOwnerKind === 'employee') {
          ownerCard.append(makeEmployeeSelect(ownerRole ? ownerRole.employee : null, empRef => {
            controller.updateFlowDraft(g => {
              let r = g.owner ? g.roles.find(x => x.id === g.owner && x.kind === 'employee') : null;
              if (!r) {
                r = { id: model.makeLocalId('role_owner'), name: empRef ? empRef.name : '流程负责人', kind: 'employee', occupancy: 'exclusive' };
                g.roles.push(r);
                g.owner = r.id;
              }
              if (empRef) {
                r.employee = empRef;
                r.name = empRef.name || r.name;
              } else {
                delete r.employee;
              }
            });
          }));
          if (ownerRole) {
            ownerCard.append(makeOccupancyControl(ownerRole, patch => {
              controller.updateFlowDraft(g => {
                const r = g.roles.find(x => x.id === g.owner);
                if (r) Object.assign(r, patch);
              });
            }));
          }
        } else {
          const poolList = (graph.roles || []).filter(r => r.kind === curOwnerKind);
          const poolSel = mk('select', 'flows-select');
          for (const pr of poolList) {
            const opt = mk('option', '', pr.name || pr.id);
            opt.value = pr.id;
            if (ownerRole && ownerRole.id === pr.id) opt.selected = true;
            poolSel.append(opt);
          }
          const addOpt = mk('option', '', curOwnerKind === 'binding' ? '+ 新建动态员工' : '+ 新建持续会话');
          addOpt.value = '__new__';
          poolSel.append(addOpt);
          poolSel.addEventListener('change', () => {
            if (poolSel.value === '__new__') {
              const rid = createPoolRole(curOwnerKind, { assignAsOwner: true });
              if (rid) setSelection({ kind: 'role', id: rid });
              return;
            }
            controller.updateFlowDraft(g => { g.owner = poolSel.value; });
          });
          ownerCard.append(poolSel);
          if (ownerRole) {
            const editOwnerBtn = mk('button', 'flows-text-action', '去左侧设置该' + model.ROLE_KIND_META[curOwnerKind].label);
            editOwnerBtn.type = 'button';
            editOwnerBtn.addEventListener('click', () => setSelection({ kind: 'role', id: ownerRole.id }));
            ownerCard.append(editOwnerBtn);
          }
        }
        frag.append(ownerCard);
      } else if (sel.kind === 'node') {
        const node = (graph.nodes || []).find(n => n.id === sel.id);
        if (!node) { inspectorEl.hidden = true; return; }
        inspectorTitleEl.textContent = '节点配置';

        const titleIn = mk('input', 'flows-input');
        titleIn.type = 'text';
        titleIn.placeholder = '节点名称，如：功能开发、代码 Review';
        titleIn.value = node.title || '';
        titleIn.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.nodes.find(x => x.id === node.id);
            if (target) target.title = titleIn.value.trim();
          });
        });
        addField('节点名称', titleIn);

        const kindSel = mk('select', 'flows-select');
        for (const [k, meta] of Object.entries(model.NODE_KIND_META)) {
          const opt = mk('option', '', meta.label);
          opt.value = k;
          if (node.kind === k) opt.selected = true;
          kindSel.append(opt);
        }
        kindSel.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.nodes.find(x => x.id === node.id);
            if (target) target.kind = kindSel.value;
          });
        });
        addField('节点类型', kindSel);

        if ((graph.groups || []).length > 0) {
          const grpSel = mk('select', 'flows-select');
          const noneOpt = mk('option', '', '不属于任何分组框');
          noneOpt.value = '';
          grpSel.append(noneOpt);
          for (const gr of graph.groups) {
            const opt = mk('option', '', gr.title || gr.id);
            opt.value = gr.id;
            if (node.groupId === gr.id) opt.selected = true;
            grpSel.append(opt);
          }
          grpSel.addEventListener('change', () => {
            controller.updateFlowDraft(g => {
              const target = g.nodes.find(x => x.id === node.id);
              if (!target) return;
              if (grpSel.value) target.groupId = grpSel.value;
              else delete target.groupId;
            });
          });
          addField('所属分组框', grpSel);
        }

        const briefArea = mk('textarea', 'flows-textarea');
        briefArea.placeholder = '说明这个节点要完成什么，或交给执行人的核心要求…';
        briefArea.value = node.brief || '';
        briefArea.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.nodes.find(x => x.id === node.id);
            if (target) target.brief = briefArea.value.trim();
          });
        });
        addField('节点说明', briefArea);

        // Direct Executors Section (Reuse pool roles + add fixed employee or one-off temp session)
        const execHead = mk('div', 'flows-field-label');
        execHead.append(mk('span', '', `执行人（${(node.executors || []).length} 席）`));
        frag.append(execHead);

        for (const rid of node.executors || []) {
          const role = roleById(graph, rid);
          if (!role) continue;
          const card = mk('div', 'flows-exec-edit-card');

          if (role.kind === 'binding' || role.kind === 'session') {
            const head = mk('div', 'flows-exec-ref-head');
            const titleBox = mk('div', 'flows-exec-ref-title');
            titleBox.append(
              mk('span', 'flows-exec-ref-tag', role.kind === 'binding' ? '动态员工' : '持续会话'),
              mk('span', 'flows-exec-ref-name', role.name || role.id)
            );
            const acts = mk('div', 'flows-exec-ref-actions');
            const editBtn = mk('button', 'flows-text-action', '配置');
            editBtn.type = 'button';
            editBtn.addEventListener('click', () => setSelection({ kind: 'role', id: role.id }));
            const delBtn = mk('button', 'flows-mini-del-btn', '移出');
            delBtn.type = 'button';
            delBtn.addEventListener('click', () => {
              controller.updateFlowDraft(g => {
                const target = g.nodes.find(x => x.id === node.id);
                if (target) target.executors = target.executors.filter(id => id !== role.id);
              });
            });
            acts.append(editBtn, delBtn);
            head.append(titleBox, acts);
            card.append(head);
            card.append(mk(
              'div',
              'flows-exec-ref-meta',
              role.kind === 'binding'
                ? ('运行时指派同一员工 · ' + (model.OCCUPANCY_META[role.occupancy]?.label || '独占'))
                : formatSessionRoleSummary(role, snap)
            ));
            frag.append(card);
            continue;
          }

          const top = mk('div', 'flows-exec-ref-head');
          const titleBox = mk('div', 'flows-exec-ref-title');
          titleBox.append(
            mk('span', 'flows-exec-ref-tag', role.kind === 'employee' ? '固定员工' : '临时会话'),
            mk('span', 'flows-exec-ref-name', role.kind === 'employee' ? (role.employee?.name || '未选员工') : (role.name || '临时会话'))
          );
          const delBtn = mk('button', 'flows-mini-del-btn', '移除');
          delBtn.type = 'button';
          delBtn.addEventListener('click', () => {
            controller.updateFlowDraft(g => {
              const target = g.nodes.find(x => x.id === node.id);
              if (target) target.executors = target.executors.filter(id => id !== role.id);
              model.pruneUnusedRoles(g);
            });
          });
          top.append(titleBox, delBtn);
          card.append(top);

          if (role.kind === 'employee') {
            card.append(makeEmployeeSelect(role.employee, empRef => {
              controller.updateFlowDraft(g => {
                const r = g.roles.find(x => x.id === role.id);
                if (!r) return;
                if (empRef) {
                  r.employee = empRef;
                  r.name = empRef.name || r.name;
                } else {
                  delete r.employee;
                }
              });
            }));
            card.append(makeOccupancyControl(role, patch => {
              controller.updateFlowDraft(g => {
                const r = g.roles.find(x => x.id === role.id);
                if (r) Object.assign(r, patch);
              });
            }));
          } else {
            const nameIn = mk('input', 'flows-input');
            nameIn.type = 'text';
            nameIn.placeholder = '临时会话名称，如：独立评审';
            nameIn.value = role.name || '';
            nameIn.addEventListener('change', () => {
              controller.updateFlowDraft(g => {
                const r = g.roles.find(x => x.id === role.id);
                if (r) r.name = nameIn.value.trim() || '临时会话';
              });
            });
            card.append(nameIn);
            card.append(makeSessionModelControls(role, patch => applyRolePatch(role.id, patch)));
          }
          frag.append(card);
        }

        // Reuse pool roles or add fixed/temp executor cleanly
        const pickerBox = mk('div', 'flows-exec-picker-box');
        const poolSelect = mk('select', 'flows-select');
        const ph = mk('option', '', '选用已建动态员工 / 持续会话…');
        ph.value = '';
        poolSelect.append(ph);
        const existingSet = new Set(node.executors || []);
        const availBindings = (graph.roles || []).filter(r => r.kind === 'binding' && !existingSet.has(r.id));
        const availSessions = (graph.roles || []).filter(r => r.kind === 'session' && !existingSet.has(r.id));
        for (const br of availBindings) {
          const opt = mk('option', '', '动态员工 · ' + (br.name || br.id));
          opt.value = br.id;
          poolSelect.append(opt);
        }
        for (const sr of availSessions) {
          const opt = mk('option', '', '持续会话 · ' + (sr.name || sr.id));
          opt.value = sr.id;
          poolSelect.append(opt);
        }
        const newDynOpt = mk('option', '', '+ 新建动态员工并加入此节点');
        newDynOpt.value = '__new_binding__';
        const newSessOpt = mk('option', '', '+ 新建持续会话并加入此节点');
        newSessOpt.value = '__new_session__';
        poolSelect.append(newDynOpt, newSessOpt);
        poolSelect.addEventListener('change', () => {
          const val = poolSelect.value;
          if (!val) return;
          if (val === '__new_binding__' || val === '__new_session__') {
            createPoolRole(val === '__new_binding__' ? 'binding' : 'session', { attachToNodeId: node.id });
            return;
          }
          controller.updateFlowDraft(g => {
            const target = g.nodes.find(x => x.id === node.id);
            if (target && !target.executors.includes(val)) target.executors.push(val);
          });
        });
        pickerBox.append(poolSelect);

        const quickRow = mk('div', 'flows-exec-quick-row');
        const addEmpBtn = mk('button', 'flows-btn', '+ 固定员工');
        addEmpBtn.type = 'button';
        addEmpBtn.addEventListener('click', () => {
          controller.updateFlowDraft(g => {
            const target = g.nodes.find(x => x.id === node.id);
            if (!target) return;
            const roleId = model.makeLocalId('role_emp');
            g.roles.push({ id: roleId, name: '固定员工', kind: 'employee', occupancy: 'exclusive' });
            target.executors.push(roleId);
          });
        });
        const addFreshBtn = mk('button', 'flows-btn', '+ 临时会话');
        addFreshBtn.type = 'button';
        addFreshBtn.addEventListener('click', () => {
          controller.updateFlowDraft(g => {
            const target = g.nodes.find(x => x.id === node.id);
            if (!target) return;
            const roleId = model.makeLocalId('role_tmp');
            g.roles.push({
              id: roleId,
              name: `临时会话 ${(target.executors || []).length + 1}`,
              kind: 'freshSession',
              occupancy: 'shared'
            });
            target.executors.push(roleId);
          });
        });
        quickRow.append(addEmpBtn, addFreshBtn);
        pickerBox.append(quickRow);
        frag.append(pickerBox);

        const delNodeBtn = mk('button', 'flows-danger-btn', '删除该节点');
        delNodeBtn.type = 'button';
        delNodeBtn.addEventListener('click', () => {
          ui.selection = null;
          controller.updateFlowDraft(g => {
            g.nodes = g.nodes.filter(x => x.id !== node.id);
            g.edges = g.edges.filter(e => e.from !== node.id && e.to !== node.id);
            model.pruneUnusedRoles(g);
          });
        });
        frag.append(delNodeBtn);
      } else if (sel.kind === 'edge') {
        const edge = (graph.edges || []).find(e => e.id === sel.id);
        if (!edge) { inspectorEl.hidden = true; return; }
        inspectorTitleEl.textContent = '连线动作';

        const lblIn = mk('input', 'flows-input');
        lblIn.type = 'text';
        lblIn.placeholder = '例如：合并结果、取最好的、不通过打回';
        lblIn.value = edge.label || '';
        lblIn.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.edges.find(x => x.id === edge.id);
            if (target) target.label = lblIn.value.trim();
          });
        });
        addField('连线文字（不指定执行人时由流程负责人执行）', lblIn);

        const briefArea = mk('textarea', 'flows-textarea');
        briefArea.placeholder = '补充流转条件或汇总规则…';
        briefArea.value = edge.brief || '';
        briefArea.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.edges.find(x => x.id === edge.id);
            if (target) target.brief = briefArea.value.trim();
          });
        });
        addField('补充说明', briefArea);

        const delEdgeBtn = mk('button', 'flows-danger-btn', '删除连线');
        delEdgeBtn.type = 'button';
        delEdgeBtn.addEventListener('click', () => {
          ui.selection = null;
          controller.updateFlowDraft(g => {
            g.edges = g.edges.filter(x => x.id !== edge.id);
          });
        });
        frag.append(delEdgeBtn);
      } else if (sel.kind === 'group') {
        const group = (graph.groups || []).find(gr => gr.id === sel.id);
        if (!group) { inspectorEl.hidden = true; return; }
        inspectorTitleEl.textContent = '分组框';

        const titleIn = mk('input', 'flows-input');
        titleIn.type = 'text';
        titleIn.placeholder = '例如：最多循环三次';
        titleIn.value = group.title || '';
        titleIn.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.groups.find(x => x.id === group.id);
            if (target) target.title = titleIn.value.trim();
          });
        });
        addField('分组标题 / 循环规则', titleIn);

        const briefArea = mk('textarea', 'flows-textarea');
        briefArea.placeholder = '说明该分组框内的推进约束，如打回上限或退出条件…';
        briefArea.value = group.brief || '';
        briefArea.addEventListener('change', () => {
          controller.updateFlowDraft(g => {
            const target = g.groups.find(x => x.id === group.id);
            if (target) target.brief = briefArea.value.trim();
          });
        });
        addField('规则说明', briefArea);

        const delGrpBtn = mk('button', 'flows-danger-btn', '删除分组框');
        delGrpBtn.type = 'button';
        delGrpBtn.addEventListener('click', () => {
          ui.selection = null;
          controller.updateFlowDraft(g => {
            g.groups = g.groups.filter(x => x.id !== group.id);
            for (const n of g.nodes) if (n.groupId === group.id) delete n.groupId;
          });
        });
        frag.append(delGrpBtn);
      }

      inspectorBodyEl.replaceChildren(frag);
    }

    let lastRunTabs = [];
    function renderRunTabs(snap) {
      const runs = snap.flowsRuns || [];
      const more = Boolean(snap.flowsRunsCursor);
      const loading = more ? snap.flowsMoreLoading : snap.flowsRunsLoading;
      const inputs = [runs, snap.flowsActiveTemplateId, snap.flowsActiveRunId, more, loading, snap.flowsRunsError];
      if (inputs.every((value, i) => value === lastRunTabs[i])) return;
      lastRunTabs = inputs;

      const tabsFrag = document.createDocumentFragment();
      const sameTemplate = runTabsRow.dataset.templateId === snap.flowsActiveTemplateId;
      const top = sameTemplate ? runTabsRow.scrollTop : 0;
      // An odd number of new runs can wrap the selected chip onto the next row.
      const selected = top && runTabsRow.querySelector('[aria-selected="true"]');
      const anchor = selected && selected.offsetTop >= top &&
        selected.offsetTop + selected.offsetHeight <= top + runTabsRow.clientHeight + 1
        ? selected : top && Array.from(runTabsRow.children).find(el => el.offsetTop >= top && el.dataset.runId);
      const offset = anchor && anchor.offsetTop - top;
      let restored;
      for (const r of runs) {
        const chip = mk('button', 'flows-run-chip');
        chip.dataset.runId = r.id;
        if (anchor && anchor.dataset.runId === r.id) restored = chip;
        chip.type = 'button';
        chip.setAttribute('aria-selected', r.id === snap.flowsActiveRunId ? 'true' : 'false');
        const stMeta = model.RUN_STATE_META[r.state] || model.RUN_STATE_META.running;
        chip.append(mk('span', 'flows-run-chip-title', `运行 #${r.seq || 1}`));
        const stSpan = mk('span', 'flows-run-chip-state', stMeta.label);
        stSpan.dataset.tone = stMeta.tone;
        chip.append(stSpan);
        chip.addEventListener('click', () => {
          ui.lastAutoFitKey = '';
          void controller.selectFlowRun(r.id);
        });
        tabsFrag.append(chip);
      }
      if (more || snap.flowsRunsError) {
        const btn = mk('button', 'flows-run-more', loading ? '加载中…' : snap.flowsRunsError ? '重试' : '加载更多');
        btn.type = 'button';
        btn.disabled = loading;
        btn.addEventListener('click', () => void controller.loadFlowRuns({ more }));
        tabsFrag.append(btn);
      } else if (!runs.length && !snap.flowsRunsLoading) {
        tabsFrag.append(mk('span', 'flows-run-empty-chip', '暂无运行记录，点击右上角「▶ 运行」发起'));
      }
      runTabsRow.replaceChildren(tabsFrag);
      runTabsRow.dataset.templateId = snap.flowsActiveTemplateId;
      runTabsRow.scrollTop = restored ? restored.offsetTop - offset : top;
    }

    function renderRunPanel(snap, runProj) {
      if (!runPanelEl) return;
      runPanelEl.hidden = snap.flowsMode !== 'run';
      if (runPanelEl.hidden) return;
      renderRunTabs(snap);

      const run = snap.flowsActiveRun;
      if (!run) {
        runCoordInfo.replaceChildren(mk('span', '', '负责人待启动'));
        runTimerEl.textContent = '00:00';
        runStopBtn.hidden = true;
        runAlertEl.hidden = true;
        reportFeedEl.replaceChildren(mk('div', 'flows-report-empty', '启动流程后，负责人会在这里向你汇报关键进展；你可以随时发消息干预。'));
        interveneInput.disabled = true;
        interveneSendBtn.disabled = true;
        return;
      }

      const ownerName = (run.owner && (run.owner.employee?.name || run.owner.name)) || '流程负责人';
      const stMeta = model.RUN_STATE_META[run.state] || model.RUN_STATE_META.running;
      const coordFrag = document.createDocumentFragment();
      coordFrag.append(mk('span', 'flows-avatar-dot', avatarInitial(ownerName)));
      coordFrag.append(mk('span', 'flows-run-coord-name', `负责人 · ${ownerName}`));
      const badge = mk('span', 'flows-node-badge', stMeta.label);
      badge.dataset.tone = stMeta.tone;
      coordFrag.append(badge);
      runCoordInfo.replaceChildren(coordFrag);

      runTimerEl.textContent = runProj.elapsedText;
      runStopBtn.hidden = !stMeta.active;
      runStopBtn.disabled = Boolean(snap.flowsStopping);

      if (run.error) {
        runAlertEl.textContent = run.error;
        runAlertEl.dataset.tone = 'err';
        runAlertEl.hidden = false;
      } else if (run.waitReason) {
        runAlertEl.textContent = run.waitReason;
        runAlertEl.dataset.tone = 'warn';
        runAlertEl.hidden = false;
      } else {
        runAlertEl.hidden = true;
      }

      // 2. Clean Chat-Style Coordinator Reports + User Interventions Feed
      const feedFrag = document.createDocumentFragment();
      if (runProj.timeline.length === 0) {
        const emptyMsg = run.state === 'queued'
          ? '当前正在排队等待负责人空闲，轮到后负责人会第一时间向你汇报。'
          : '负责人正在推进中，有进展后会在这里向你汇报。';
        feedFrag.append(mk('div', 'flows-report-empty', emptyMsg));
      } else {
        for (const item of runProj.timeline) {
          const wrap = mk('div', item.kind === 'report' ? 'flows-msg-report' : 'flows-msg-intervene');
          const metaRow = mk('div', 'flows-msg-meta');
          metaRow.append(mk('span', '', item.kind === 'report' ? ownerName : '我'));
          if (item.createdAt) {
            metaRow.append(mk('span', '', fmt.formatClockTime(item.createdAt).slice(0, 5)));
          }
          wrap.append(metaRow);
          wrap.append(mk('div', 'flows-msg-bubble', item.text));
          feedFrag.append(wrap);
        }
      }
      const top = reportFeedEl.scrollTop;
      const follow = reportFeedEl.dataset.runId !== run.id ||
        reportFeedEl.scrollHeight - reportFeedEl.clientHeight - top <= 2;
      reportFeedEl.dataset.runId = run.id;
      reportFeedEl.replaceChildren(feedFrag);
      reportFeedEl.scrollTop = follow ? reportFeedEl.scrollHeight : top;

      const canIntervene = Boolean(stMeta.active && !snap.flowsIntervening);
      interveneInput.disabled = !stMeta.active;
      interveneSendBtn.disabled = !canIntervene || !interveneInput.value.trim();
    }

    function syncRunTimer(snap) {
      const active = Boolean(
        snap &&
        snap.view === 'flows' &&
        snap.flowsMode === 'run' &&
        snap.flowsActiveRun &&
        (model.RUN_STATE_META[snap.flowsActiveRun.state] || {}).active
      );
      if (active && !ui.timerTickId) {
        ui.timerTickId = setInterval(() => {
          const cur = getSnapshot();
          if (!cur || cur.view !== 'flows' || cur.flowsMode !== 'run' || !cur.flowsActiveRun) {
            clearInterval(ui.timerTickId);
            ui.timerTickId = null;
            return;
          }
          const proj = model.projectRunCanvasState(cur.flowsActiveRun, Date.now());
          runTimerEl.textContent = proj.elapsedText;
        }, 1000);
      } else if (!active && ui.timerTickId) {
        clearInterval(ui.timerTickId);
        ui.timerTickId = null;
      }
    }

    function render(snap) {
      if (!viewEl || !snap) return;
      const graph = currentGraph(snap);
      const isRun = snap.flowsMode === 'run';
      const activeRun = snap.flowsActiveRun;
      const runProj = activeRun ? model.projectRunCanvasState(activeRun, Date.now()) : model.projectRunCanvasState(null);

      pickerTitle.textContent = (snap.flowsActiveTemplate && !snap.flowsDraftDirty
        ? snap.flowsActiveTemplate.title
        : (graph.title || '未命名协作流程'));

      const isPublishedClean = Boolean(
        snap.flowsActiveTemplate &&
        snap.flowsActiveTemplate.publishedId &&
        !snap.flowsActiveTemplate.hasUnpublishedChanges &&
        !snap.flowsDraftDirty
      );
      stateDot.dataset.dirty = isPublishedClean ? 'false' : 'true';
      statePill.dataset.dirty = isPublishedClean ? 'false' : 'true';
      statePill.textContent = snap.flowsConflict
        ? '存在冲突'
        : (snap.flowsDraftDirty ? '未保存' : (isPublishedClean ? '已发布' : '草稿'));

      modeEditBtn.setAttribute('aria-selected', !isRun ? 'true' : 'false');
      modeRunBtn.setAttribute('aria-selected', isRun ? 'true' : 'false');
      const hasLiveRun = (snap.flowsRuns || []).some(r => r.state === 'running' || r.state === 'queued' || r.state === 'waiting');
      modeLiveDot.hidden = !hasLiveRun;

      saveBtn.disabled = Boolean(snap.flowsSaving);
      saveBtn.textContent = snap.flowsSaving ? '保存中…' : '保存';
      publishBtn.disabled = Boolean(snap.flowsPublishing || snap.flowsSaving);
      publishBtn.textContent = snap.flowsPublishing ? '发布中…' : '发布';
      launchBtn.disabled = Boolean(snap.flowsStarting);

      if (conflictBanner) conflictBanner.hidden = !snap.flowsConflict;

      editDockEl.hidden = isRun;
      runDockEl.hidden = !isRun;
      connectBtn.setAttribute('aria-pressed', ui.connectMode ? 'true' : 'false');
      snapBtn.setAttribute('aria-pressed', ui.snap ? 'true' : 'false');

      // Show/hide side panels BEFORE measuring canvas viewport width for auto-fit!
      renderPoolPanel(snap);
      renderRunPanel(snap, runProj);
      renderInspector(snap);
      renderCanvas(snap, runProj);
      if (ui.popoverOpen) renderPopover(snap);
      syncRunTimer(snap);
    }

    // ---- Dragging, Snapping & Port Connection ----
    function startNodeDrag(ev, node) {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const startW = clientToWorld(ev.clientX, ev.clientY);
      const sz = model.estimateNodeSize(node, ui.measuredSizes);
      ui.drag = {
        kind: 'node',
        nodeId: node.id,
        offsetX: startW.x - node.x,
        offsetY: startW.y - node.y,
        w: sz.w,
        h: sz.h,
        moved: false
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp, { once: true });
    }

    function startGroupDrag(ev, group) {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const startW = clientToWorld(ev.clientX, ev.clientY);
      ui.drag = {
        kind: 'group',
        groupId: group.id,
        startX: startW.x,
        startY: startW.y,
        origX: group.x,
        origY: group.y,
        moved: false
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp, { once: true });
    }

    function startGroupResize(ev, group) {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const startW = clientToWorld(ev.clientX, ev.clientY);
      ui.drag = {
        kind: 'group-resize',
        groupId: group.id,
        startX: startW.x,
        startY: startW.y,
        origW: group.width || 420,
        origH: group.height || 240
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp, { once: true });
    }

    function startPortConnect(ev, fromNode) {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const sz = model.estimateNodeSize(fromNode, ui.measuredSizes);
      ui.drag = {
        kind: 'connect',
        fromId: fromNode.id,
        sx: fromNode.x + sz.w,
        sy: fromNode.y + sz.h / 2
      };
      draftEdgePath.hidden = false;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp, { once: true });
    }

    function handleConnectClick(targetNode) {
      if (!ui.connectFrom) {
        ui.connectFrom = targetNode.id;
        controller.setNotice(`已选起点「${targetNode.title || '节点'}」，请再点击目标节点`, 'info');
        return;
      }
      const fromId = ui.connectFrom;
      ui.connectFrom = null;
      ui.connectMode = false;
      addEdgeBetween(fromId, targetNode.id);
    }

    function addEdgeBetween(fromId, toId) {
      if (!fromId || !toId) return;
      const newEdgeId = model.makeLocalId('edge');
      controller.updateFlowDraft(g => {
        if (g.edges.some(e => e.from === fromId && e.to === toId)) return;
        g.edges.push({ id: newEdgeId, from: fromId, to: toId, label: '' });
      });
      setSelection({ kind: 'edge', id: newEdgeId });
    }

    function onPointerMove(ev) {
      if (!ui.drag) return;
      const snap = getSnapshot();
      const graph = currentGraph(snap);

      if (ui.drag.kind === 'pan') {
        ui.panX = ui.drag.origPanX + (ev.clientX - ui.drag.startClientX);
        ui.panY = ui.drag.origPanY + (ev.clientY - ui.drag.startClientY);
        applyTransform();
        return;
      }

      const pt = clientToWorld(ev.clientX, ev.clientY);

      if (ui.drag.kind === 'node') {
        const rawX = pt.x - ui.drag.offsetX;
        const rawY = pt.y - ui.drag.offsetY;
        const res = model.computeSnapMove({
          movingId: ui.drag.nodeId,
          rawX,
          rawY,
          w: ui.drag.w,
          h: ui.drag.h,
          graph,
          snap: ui.snap,
          measuredSizes: ui.measuredSizes
        });
        ui.guides = res.guides;
        ui.drag.moved = true;
        controller.updateFlowDraft(g => {
          const target = g.nodes.find(x => x.id === ui.drag.nodeId);
          if (target) { target.x = res.x; target.y = res.y; }
        });
        return;
      }

      if (ui.drag.kind === 'group') {
        const dx = Math.round((pt.x - ui.drag.startX) / (ui.snap ? 20 : 1)) * (ui.snap ? 20 : 1);
        const dy = Math.round((pt.y - ui.drag.startY) / (ui.snap ? 20 : 1)) * (ui.snap ? 20 : 1);
        const nextX = ui.drag.origX + dx;
        const nextY = ui.drag.origY + dy;
        controller.updateFlowDraft(g => {
          const gr = g.groups.find(x => x.id === ui.drag.groupId);
          if (!gr) return;
          const stepX = nextX - gr.x;
          const stepY = nextY - gr.y;
          gr.x = nextX;
          gr.y = nextY;
          for (const n of g.nodes) {
            if (n.groupId === gr.id) { n.x += stepX; n.y += stepY; }
          }
        });
        return;
      }

      if (ui.drag.kind === 'group-resize') {
        const nextW = Math.max(220, Math.round((ui.drag.origW + (pt.x - ui.drag.startX)) / (ui.snap ? 20 : 1)) * (ui.snap ? 20 : 1));
        const nextH = Math.max(150, Math.round((ui.drag.origH + (pt.y - ui.drag.startY)) / (ui.snap ? 20 : 1)) * (ui.snap ? 20 : 1));
        controller.updateFlowDraft(g => {
          const gr = g.groups.find(x => x.id === ui.drag.groupId);
          if (gr) { gr.width = nextW; gr.height = nextH; }
        });
        return;
      }

      if (ui.drag.kind === 'connect') {
        const { sx, sy } = ui.drag;
        const pull = Math.max(40, Math.abs(pt.x - sx) * 0.45);
        draftEdgePath.setAttribute('d', `M ${sx} ${sy} C ${sx + pull} ${sy}, ${pt.x - pull} ${pt.y}, ${pt.x} ${pt.y}`);
      }
    }

    function onPointerUp(ev) {
      window.removeEventListener('pointermove', onPointerMove);
      if (!ui.drag) return;
      const finished = ui.drag;
      ui.drag = null;
      ui.guides = [];
      renderGuides();

      if (finished.kind === 'connect') {
        draftEdgePath.hidden = true;
        draftEdgePath.setAttribute('d', '');
        const hitEl = document.elementFromPoint(ev.clientX, ev.clientY);
        const card = hitEl && hitEl.closest ? hitEl.closest('.flows-node-card') : null;
        if (card && card.dataset.nodeId) {
          addEdgeBetween(finished.fromId, card.dataset.nodeId);
        }
      }
    }

    // ---- Launch Dialog ----
    function openStartDialog() {
      const snap = getSnapshot();
      if (!snap) return;
      const tpl = snap.flowsActiveTemplate;
      if (!tpl || !tpl.publishedId) {
        controller.setNotice('请先发布协作流程，再发起运行。', 'warn');
        return;
      }
      const pubGraph = tpl.published ? tpl.published.graph : currentGraph(snap);
      const req = model.extractStartRequirements(pubGraph);
      startTitleEl.textContent = `运行 · ${pubGraph.title || tpl.title || '协作流程'}`;
      startErrorEl.hidden = true;
      startErrorEl.textContent = '';

      const frag = document.createDocumentFragment();
      for (const b of req.bindings) {
        const field = mk('div', 'field-group');
        const lbl = mk('label', 'field-label', `指派动态员工 · ${b.name}`);
        const sel = mk('select', 'select-input');
        sel.dataset.bindingRoleId = b.roleId;
        const emptyOpt = mk('option', '', '请选择员工…');
        emptyOpt.value = '';
        sel.append(emptyOpt);
        for (const emp of snap.libraryItems || []) {
          const opt = mk('option', '', emp.title || emp.id);
          opt.value = emp.id;
          opt.dataset.sourceId = emp.sourceId || 'local';
          opt.dataset.name = emp.title || emp.id;
          sel.append(opt);
        }
        field.append(lbl, sel);
        frag.append(field);
      }

      for (const c of req.occupancyChoices) {
        const field = mk('div', 'field-group');
        const lbl = mk('label', 'field-label', `占用方式 · ${c.name}` + (c.occupancyNote ? `（${c.occupancyNote}）` : ''));
        const sel = mk('select', 'select-input');
        sel.dataset.occRoleId = c.roleId;
        for (const [val, text] of [['coordinator', '由流程负责人按说明判断'], ['exclusive', '独占（排队）'], ['shared', '兼职（可并发）']]) {
          const opt = mk('option', '', text);
          opt.value = val;
          sel.append(opt);
        }
        field.append(lbl, sel);
        frag.append(field);
      }

      startBindingsWrap.replaceChildren(frag);
      startBindingsWrap.hidden = frag.childNodes.length === 0;

      if (typeof startDialog.showModal === 'function') {
        if (!startDialog.open) startDialog.showModal();
      } else {
        startDialog.setAttribute('open', '');
      }
      startTaskInput.focus();
    }

    function closeStartDialog() {
      if (typeof startDialog.close === 'function' && startDialog.open) startDialog.close();
      else startDialog.removeAttribute('open');
    }

    // ---- Wire All UI Events ----
    if (pickerBtn) {
      pickerBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        setPopover(!ui.popoverOpen);
      });
    }
    document.addEventListener('click', ev => {
      if (ui.popoverOpen && popoverEl && !popoverEl.contains(ev.target) && !pickerBtn.contains(ev.target)) {
        setPopover(false);
      }
    });

    if (modeEditBtn) modeEditBtn.addEventListener('click', () => {
      ui.lastAutoFitKey = '';
      controller.setFlowsMode('edit');
    });
    if (modeRunBtn) modeRunBtn.addEventListener('click', () => {
      ui.lastAutoFitKey = '';
      controller.setFlowsMode('run');
    });
    if (saveBtn) saveBtn.addEventListener('click', () => { void controller.saveFlowTemplate(); });
    if (publishBtn) publishBtn.addEventListener('click', () => { void controller.publishFlowTemplate(); });
    if (launchBtn) launchBtn.addEventListener('click', () => openStartDialog());
    if (conflictReloadBtn) conflictReloadBtn.addEventListener('click', () => { void controller.reloadFlowTemplateAfterConflict(); });

    if (frameHeaderEl) {
      frameHeaderEl.addEventListener('click', ev => {
        ev.stopPropagation();
        const snap = getSnapshot();
        if (snap && snap.flowsMode === 'edit') setSelection({ kind: 'flow', id: 'flow' });
      });
    }

    if (viewportEl) {
      viewportEl.addEventListener('pointerdown', ev => {
        if (ev.button !== 0) return;
        if (ev.target.closest('.flows-node-card') || ev.target.closest('.flows-group-tag') || ev.target.closest('.flows-group-resize') || ev.target.closest('.flows-frame-header') || ev.target.closest('.flows-edge-label-pill')) {
          return;
        }
        ui.drag = {
          kind: 'pan',
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          origPanX: ui.panX,
          origPanY: ui.panY
        };
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', onPointerUp, { once: true });
      });
      viewportEl.addEventListener('click', ev => {
        if (ev.target === viewportEl || ev.target === worldEl || ev.target === frameEl) {
          if (ui.connectMode) { ui.connectMode = false; ui.connectFrom = null; }
          setSelection(null);
        }
      });
      viewportEl.addEventListener('wheel', ev => {
        ev.preventDefault();
        const factor = ev.deltaY < 0 ? 1.08 : 0.92;
        ui.zoom = Math.min(1.8, Math.max(0.25, Math.round(ui.zoom * factor * 100) / 100));
        applyTransform();
      }, { passive: false });
    }

    if (addNodeBtn) {
      addNodeBtn.addEventListener('click', () => {
        const nid = model.makeLocalId('node');
        const rid = model.makeLocalId('role');
        controller.updateFlowDraft(g => {
          const maxX = g.nodes.reduce((m, n) => Math.max(m, n.x), 40);
          g.roles.push({ id: rid, name: '执行会话', kind: 'session', occupancy: 'shared' });
          g.nodes.push({
            id: nid,
            kind: 'task',
            title: `新节点 ${g.nodes.length + 1}`,
            brief: '',
            x: Math.round((maxX + 280) / 20) * 20,
            y: 140,
            executors: [rid]
          });
        });
        setSelection({ kind: 'node', id: nid });
      });
    }

    if (addGroupBtn) {
      addGroupBtn.addEventListener('click', () => {
        const gid = model.makeLocalId('group');
        controller.updateFlowDraft(g => {
          g.groups.push({
            id: gid,
            title: '最多循环三次',
            brief: '',
            x: 240,
            y: 80,
            width: 520,
            height: 260
          });
        });
        setSelection({ kind: 'group', id: gid });
      });
    }

    if (connectBtn) {
      connectBtn.addEventListener('click', () => {
        ui.connectMode = !ui.connectMode;
        ui.connectFrom = null;
        render(getSnapshot());
      });
    }

    if (snapBtn) {
      snapBtn.addEventListener('click', () => {
        ui.snap = !ui.snap;
        render(getSnapshot());
      });
    }

    if (tidyBtn) {
      tidyBtn.addEventListener('click', () => {
        controller.updateFlowDraft(g => model.tidyFlowLayout(g, ui.measuredSizes));
        window.requestAnimationFrame(() => fitCanvas(getSnapshot()));
      });
    }

    if (zoomOutBtn) zoomOutBtn.addEventListener('click', () => { ui.zoom = Math.max(0.25, Math.round((ui.zoom - 0.1) * 100) / 100); applyTransform(); });
    if (zoomInBtn) zoomInBtn.addEventListener('click', () => { ui.zoom = Math.min(1.8, Math.round((ui.zoom + 0.1) * 100) / 100); applyTransform(); });
    if (fitBtn) fitBtn.addEventListener('click', () => fitCanvas(getSnapshot()));
    if (runFitBtn) runFitBtn.addEventListener('click', () => fitCanvas(getSnapshot()));
    if (inspectorCloseBtn) inspectorCloseBtn.addEventListener('click', () => setSelection(null));
    if (poolAddBindingBtn) {
      poolAddBindingBtn.addEventListener('click', () => {
        const rid = createPoolRole('binding');
        if (rid) setSelection({ kind: 'role', id: rid });
      });
    }
    if (poolAddSessionBtn) {
      poolAddSessionBtn.addEventListener('click', () => {
        const rid = createPoolRole('session');
        if (rid) setSelection({ kind: 'role', id: rid });
      });
    }

    if (runStopBtn) {
      runStopBtn.addEventListener('click', () => {
        const snap = getSnapshot();
        if (snap && snap.flowsActiveRunId) void controller.stopFlowRun(snap.flowsActiveRunId);
      });
    }

    if (interveneInput) {
      interveneInput.addEventListener('input', () => {
        const snap = getSnapshot();
        const active = Boolean(snap && snap.flowsActiveRun && (model.RUN_STATE_META[snap.flowsActiveRun.state] || {}).active);
        interveneSendBtn.disabled = !active || !interveneInput.value.trim() || Boolean(snap && snap.flowsIntervening);
      });
      interveneInput.addEventListener('keydown', ev => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
          ev.preventDefault();
          interveneForm.requestSubmit();
        }
      });
    }

    if (interveneForm) {
      interveneForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        const text = interveneInput.value.trim();
        if (!text) return;
        const res = await controller.interveneFlowRun(text);
        if (res && res.ok) {
          interveneInput.value = '';
          interveneSendBtn.disabled = true;
        }
      });
    }

    if (startCloseBtn) startCloseBtn.addEventListener('click', closeStartDialog);
    if (startCancelBtn) startCancelBtn.addEventListener('click', closeStartDialog);
    if (startForm) {
      startForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        const snap = getSnapshot();
        const bindings = {};
        const bindingSelects = startBindingsWrap.querySelectorAll('[data-binding-role-id]');
        for (const sel of bindingSelects) {
          const rid = sel.dataset.bindingRoleId;
          if (!sel.value) {
            startErrorEl.textContent = '请为所有动态员工席位选择具体员工。';
            startErrorEl.hidden = false;
            return;
          }
          const opt = sel.options[sel.selectedIndex];
          bindings[rid] = {
            sourceId: (opt && opt.dataset.sourceId) || 'local',
            id: sel.value,
            name: (opt && opt.dataset.name) || sel.value
          };
        }

        const occupancyOverrides = {};
        for (const sel of startBindingsWrap.querySelectorAll('[data-occ-role-id]')) {
          if (sel.value === 'exclusive' || sel.value === 'shared') {
            occupancyOverrides[sel.dataset.occRoleId] = sel.value;
          }
        }

        startErrorEl.hidden = true;
        startSubmitBtn.disabled = true;
        try {
          const res = await controller.startFlowRun({
            templateId: snap.flowsActiveTemplateId,
            input: startTaskInput.value.trim(),
            bindings,
            occupancyOverrides
          });
          if (res && res.ok) {
            closeStartDialog();
          } else {
            startErrorEl.textContent = (res && res.error && res.error.message) || '启动失败，请重试。';
            startErrorEl.hidden = false;
          }
        } finally {
          startSubmitBtn.disabled = false;
        }
      });
    }

    return {
      render,
      fitCanvas,
      openStartDialog,
      destroy() {
        if (ui.timerTickId) {
          clearInterval(ui.timerTickId);
          ui.timerTickId = null;
        }
      }
    };
  }

  root.OxFlowsView = Object.freeze({ createFlowsView });
})(typeof globalThis !== 'undefined' ? globalThis : window);
