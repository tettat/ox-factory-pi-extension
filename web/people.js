import { mountPeopleCanvas } from './people-canvas.js';
import { buildPeopleTree, filterPeopleTree } from './people-tree.js';
const element = (tag, attrs = {}, children = []) => {
  const n = document.createElement(tag);
  for (const [key,value] of Object.entries(attrs)) { if (key === 'text') n.textContent = value; else n.setAttribute(key, value); }
  n.append(...children); return n;
};
const labels = { busy: '工作中', working: '工作中', idle: '空闲', vacation: '休假', stale: '待接管', error: '异常' };
const attention = { follow: '关注', mute: '不提醒', collapse: '已折叠' };
let stopCurrent = () => {};
export async function mountPeople(root) {
  stopCurrent();
  const page = element('section', { class: 'page people-page' }); root.replaceChildren(page);
  const title = element('h1', { text: '人员 · 星图' }), info = element('p', { class: 'muted', text: '团队是星系，每个人都是一个独立节点。连线来自已登记的上下级，大小来自对话记录的对数。' });
  const search = element('input', { type: 'search', class: 'input', placeholder: '搜索姓名、模型、思考深度或项目…', 'aria-label': '搜索组织架构' });
  const reload = element('button', { class: 'btn', type: 'button', text: '刷新人员' });
  const expand = element('button', { class: 'btn', type: 'button', text: '展开全部' });
  const fold = element('button', { class: 'btn', type: 'button', text: '收起团队' });
  const count = element('p', { class: 'muted', role: 'status', text: '正在读取人员…' });
  const tree = element('div', { class: 'people-forest' });tree.hidden=true;
  const stage=element('div',{class:'people-canvas-host'}), view=element('button',{class:'btn',type:'button',text:'切换人员列表'});
  page.append(title, info, element('div', { class: 'people-toolbar' }, [search, reload, view, expand, fold]), count, stage, tree);
  const graph=mountPeopleCanvas(stage);stopCurrent=()=>graph.stop();expand.hidden=fold.hidden=true;view.onclick=()=>{tree.hidden=!tree.hidden;stage.hidden=!tree.hidden;expand.hidden=fold.hidden=tree.hidden;view.textContent=tree.hidden?'切换人员列表':'切换组织星图';};
  let forest = null, loadId = 0, opened = new Set(), closed = new Set();
  const descendants = node => node.children.reduce((n,c) => n + 1 + descendants(c), 0);
  function renderNode(node, depth = 0) {
    const w = node.worker, group = element('details', { class: 'people-node' });
    group.dataset.worker = node.id;
    group.open = Boolean(search.value.trim()) || opened.has(node.id) || (!closed.has(node.id) && depth === 0 && (node.children.length > 0 || Boolean(node.issue)));
    const summary = element('summary', { class: 'people-summary' });
    const avatar = element('span', { class: 'people-avatar', 'aria-hidden': 'true', text: (w.displayName || node.id).slice(0,1) });
    if (w.avatar && /^\/(?!\/)/.test(w.avatar)) { const img = element('img', { src: w.avatar, alt: '', loading: 'lazy' }); img.onerror = () => img.remove(); avatar.append(img); }
    const link = element('a', { href: '#/workers/' + encodeURIComponent(node.id), text: w.displayName || node.id });
    link.addEventListener('click', e => e.stopPropagation());
    const name = element('div', { class: 'people-name' }, [link, element('span', { class: 'people-model', text: (w.model || w.backend || '默认模型') + ':' + (w.thinking || '默认') })]);
    const details = element('div', { class: 'people-meta', text: [labels[w.status] || w.status || '状态未知', attention[w.effectiveAttention] || '', w.remote ? '远端设备' : '', node.children.length ? `直属 ${node.children.length} 人 · 团队 ${descendants(node)} 人` : ''].filter(Boolean).join(' · ') });
    summary.append(avatar, element('div', { class: 'people-identity' }, [name, details]));
    group.append(summary);
    const body = element('div', { class: 'people-body' });
    if (node.issue) body.append(element('p', { class: 'people-warning', text: node.issue }));
    const projects = [...new Set((w.responsibilities || []).filter(r => r.status !== 'done' && r.status !== 'paused').map(r => r.project).filter(Boolean))];
    if (projects.length) body.append(element('p', { class: 'people-projects', text: '项目：' + projects.join('、') }));
    else if (w.responsibility) body.append(element('p', { class: 'people-projects', text: w.responsibility }));
    if (node.children.length) body.append(element('div', { class: 'people-children' }, node.children.map(c => renderNode(c, depth + 1))));
    else body.append(element('p', { class: 'muted', text: '暂无登记下属' }));
    group.append(body);
    group.addEventListener('toggle', e => { if (e.target !== group || search.value.trim()) return; if (group.open) { opened.add(node.id); closed.delete(node.id); } else { closed.add(node.id); opened.delete(node.id); } });
    return group;
  }
  function render() {
    if (!forest) return;
    const rows = filterPeopleTree(forest.roots, search.value);
    tree.replaceChildren(...rows.map(n => renderNode(n)));
    if (!rows.length) tree.append(element('p', { text: '没有匹配的人员。' }));
    count.textContent = `${forest.total} 位正式员工 · ${forest.teams} 位有下属的负责人${forest.remote ? ` · 含 ${forest.remote} 位远端员工` : ''}${search.value ? ' · 已筛选，保留上级路径' : ''}`;
  }
  search.addEventListener('input', ()=>{render();graph.search(search.value);});
  expand.onclick = () => { tree.querySelectorAll('details').forEach(d => { d.open = true; opened.add(d.dataset.worker); closed.delete(d.dataset.worker); }); };
  fold.onclick = () => { tree.querySelectorAll('details').forEach(d => { d.open = false; closed.add(d.dataset.worker); opened.delete(d.dataset.worker); }); };
  async function load() {
    const id = ++loadId; reload.disabled = true;
    try {
      const response = await fetch('/api/workers', { cache: 'no-store' }); if (!response.ok) throw Error('读取失败：HTTP ' + response.status);
      const data = await response.json(); if (id !== loadId || !page.isConnected) return;
      forest = buildPeopleTree(data.workers || []); render();graph.update(forest,data.workers||[],{refreshCounts:id>1});graph.search(search.value);
    } catch (e) { if (page.isConnected && id === loadId) count.textContent = e.message + '；可点击刷新重试。'; }
    finally { if (id === loadId) reload.disabled = false; }
  }
  reload.onclick = load; await load();
}
window.FactoryPeople = { mount: mountPeople, stop:()=>stopCurrent() };
