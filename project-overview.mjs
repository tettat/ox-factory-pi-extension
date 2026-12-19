import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute, extname, join } from 'node:path';
import { resolveProject, upsertProject, normalizeProjectOverview } from './projects.mjs';
import { isFactoryAdmin } from './comm.mjs';
import { listWorkerResponsibilities } from './responsibilities.mjs';

const within = (root, path) => { const r = relative(root, path); return !isAbsolute(r) && r !== '..' && !r.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')); };
export const OVERVIEW_TYPES = { '.html':'text/html; charset=utf-8', '.htm':'text/html; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml',
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp', '.woff2':'font/woff2' };
export function resolveOverviewAsset(workersDir, project, asset) {
  if (!project?.overview) throw Error('项目尚未挂载概览');
  const part = String(asset || '').replaceAll('\\', '/');
  if (!part || part.includes(':') || part.startsWith('/') || part.split('/').some(x => !x || x === '.' || x === '..')) throw Error('非法概览资源路径');
  if (!OVERVIEW_TYPES[extname(part).toLowerCase()]) throw Error('不允许发布此资源类型');
  const workers = realpathSync(workersDir), base = realpathSync(join(workersDir, 'project-overviews'));
  if (!within(workers, base)) throw Error('概览目录不能链接到工厂数据目录外');
  const root = realpathSync(join(base, project.id));
  if (!within(base, root) || root === base) throw Error('概览项目目录越界');
  const path = realpathSync(resolve(root, part));
  if (!within(root, path)) throw Error('概览资源链接越界');
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 5 * 1024 * 1024) throw Error('概览资源不存在或超过5MB');
  return { path, stat, contentType: OVERVIEW_TYPES[extname(path).toLowerCase()] || OVERVIEW_TYPES[extname(part).toLowerCase()] };
}
export function describeProjectOverview(workersDir, project) {
  const folder = `project-overviews/${project.id}/`;
  if (!project.overview) return { configured:false, available:false, folder };
  try {
    const { stat } = resolveOverviewAsset(workersDir, project, project.overview.entry);
    const version = `${stat.size}-${Math.trunc(stat.mtimeMs)}`;
    return { configured:true, available:true, folder, ...project.overview, version,
      updatedAt:stat.mtime.toISOString(), url:`/api/project-overview/${encodeURIComponent(project.id)}/${project.overview.entry.split('/').map(encodeURIComponent).join('/')}?v=${version}` };
  } catch(error) { return { configured:true, available:false, folder, ...project.overview, error:error.code === 'ENOENT' ? '尚未找到概览 HTML，请负责人生成到专用目录。' : error.message }; }
}
export function setProjectOverview(workersDir, { project: query, worker, overview } = {}) {
  const project = resolveProject(workersDir, query);
  if (!project) throw Error('项目不存在');
  const names = new Set([project.id, project.name, ...(project.aliases || [])].map(s => s.toLowerCase()));
  const owner = (project.members || []).some(m => m.worker === worker && ['owner','lead'].includes(m.relation) && m.status !== 'inactive') ||
    listWorkerResponsibilities(workersDir).some(r => r.worker === worker && ['owner','lead'].includes(r.relation) && r.status === 'active' && names.has(r.project.toLowerCase()));
  if (!owner && !isFactoryAdmin(workersDir, worker)) throw Error('仅项目负责人或用户可以挂载项目概览');
  const config = normalizeProjectOverview(overview);
  if (config) resolveOverviewAsset(workersDir, { ...project, overview:config }, config.entry);
  return upsertProject(workersDir, { id:project.id, overview:config, updatedBy:worker });
}
