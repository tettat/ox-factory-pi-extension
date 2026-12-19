'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const RULE_LABELS = Object.freeze({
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

function ruleForApproval(name, input = {}) {
  const key = typeof name === 'string' && name.trim() ? name.trim().slice(0, 80) : 'tool';
  const label = RULE_LABELS[key] || (typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 80) : key);
  return { key, label };
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
  try {
    fs.renameSync(tmp, file);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

class ApprovalPrefs {
  constructor(profileDir) {
    this.file = path.join(profileDir, 'approval-prefs-v1.json');
    this.rules = {};
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.rules && typeof raw.rules === 'object' && !Array.isArray(raw.rules)) {
        const clean = {};
        for (const [k, v] of Object.entries(raw.rules)) {
          if (typeof k !== 'string' || !k || k.length > 80 || ['__proto__', 'constructor', 'prototype'].includes(k)) continue;
          if (!v || typeof v !== 'object' || v.autoApprove !== true) continue;
          clean[k] = {
            autoApprove: true,
            label: RULE_LABELS[k] || (typeof v.label === 'string' && v.label.trim() && v.label.trim() !== '本机工具请求' ? v.label.trim().slice(0, 80) : k),
            updatedAt: Number.isFinite(Number(v.updatedAt)) ? Number(v.updatedAt) : Date.now()
          };
        }
        this.rules = clean;
      }
    } catch {
      this.rules = {};
    }
  }

  _save() {
    atomicWrite(this.file, { v: 1, rules: this.rules });
  }

  isAutoApproved(key) {
    if (typeof key !== 'string' || !key) return false;
    return Boolean(Object.hasOwn(this.rules, key) && this.rules[key]?.autoApprove === true);
  }

  setAutoApprove(key, enabled, label) {
    if (typeof key !== 'string' || !key || key.length > 80 || ['__proto__', 'constructor', 'prototype'].includes(key)) {
      return this.list();
    }
    if (enabled) {
      this.rules[key] = {
        autoApprove: true,
        label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 80) : (RULE_LABELS[key] || key),
        updatedAt: Date.now()
      };
    } else {
      delete this.rules[key];
    }
    this._save();
    return this.list();
  }

  revoke(key) {
    if (key === '*') {
      this.rules = {};
      this._save();
      return this.list();
    }
    return this.setAutoApprove(key, false);
  }

  list() {
    return Object.entries(this.rules)
      .map(([key, v]) => ({ key, label: v.label, updatedAt: v.updatedAt }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

module.exports = { ApprovalPrefs, ruleForApproval, RULE_LABELS };
