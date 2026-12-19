import { grantPermission, hasPermission, readPermissions, revokePermissionGrant } from './comm.mjs';

export const WEB_PERMISSION_ACTIONS = ['message:send', 'work:assign', 'message:broadcast'];
const error = (status, message) => { throw Object.assign(new Error(message), { status }); };
export function isLocalPermissionControl(req, { mutation = false } = {}) {
  const ip = req.socket?.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) return false;
  try {
    const host = new URL(`http://${req.headers.host}`);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host.hostname)) return false;
    if (mutation) {
      if (!req.headers.origin) return false;
      const origin = new URL(req.headers.origin);
      if (origin.protocol !== 'http:' || origin.host !== host.host) return false;
    }
    return true;
  } catch { return false; }
}
export function isWebEditableGrant(grant) {
  return Boolean(grant?.actions?.length) && grant.actions.every(a => WEB_PERMISSION_ACTIONS.includes(a));
}
export function mutateWebPermissions(workersDir, body, workers) {
  const actor = '用户'; // Authenticated local user control; never trust a body-supplied employee identity.
  if (['actor', 'grantedBy', 'revokedBy', 'from'].some(k => Object.hasOwn(body, k))) error(400, '不接受客户端伪造授权人');
  const operation = body.operation;
  if (operation === 'revoke') {
    const grant = readPermissions(workersDir).grants.find(g => g.id === body.grantId);
    if (!grant) error(404, '授权记录不存在或已撤销，请刷新列表');
    if (!isWebEditableGrant(grant)) error(403, '此页面不能撤销管理类或通配动作授权');
    if (!hasPermission(workersDir, { subject: actor, action: 'permission:manage', target: grant.subject })) error(403, '没有授权管理权限');
    return { revoked: revokePermissionGrant(workersDir, { grantId: grant.id, revokedBy: actor }) };
  }
  if (operation !== 'grant') error(400, '未知操作');
  const subject = String(body.subject || '').trim();
  const actions = Array.isArray(body.actions) ? [...new Set(body.actions)] : [];
  const targets = Array.isArray(body.targets) ? [...new Set(body.targets.map(x => String(x).trim()))] : [];
  const note = String(body.note || '').trim();
  const validWorker = name => workers.has(name) && workers.get(name).status !== 'fired';
  if (!validWorker(subject)) error(400, '请选择有效的本机员工');
  if (!actions.length || actions.some(a => !WEB_PERMISSION_ACTIONS.includes(a))) error(400, '只支持站内通信、派活和广播权限');
  if (!targets.length || targets.length > 100 || targets.some(t => t !== '*' && !validWorker(t))) error(400, '请选择有效目标员工');
  if (targets.includes(subject)) error(400, '请不要给员工对自己授权');
  if (targets.includes('*') && targets.length !== 1) error(400, '全员目标不能与具体员工混用');
  if (actions.includes('message:broadcast') && !targets.includes('*')) error(400, '广播权限需要选择全体员工');
  if (body.reciprocal && targets.includes('*')) error(400, '全员授权不能使用双向模式');
  if (note.length > 500) error(400, '备注不能超过500字');
  const plans = [{ subject, targets }];
  if (body.reciprocal === true) for (const target of targets) plans.push({ subject: target, targets: [subject] });
  for (const plan of plans) if (!hasPermission(workersDir, { subject: actor, action: 'permission:manage', target: plan.subject })) error(403, '没有授权管理权限');
  return { grants: plans.map(plan => grantPermission(workersDir, { ...plan, actions, grantedBy: actor, note: note || '用户通过本机权限页面授权' })) };
}
