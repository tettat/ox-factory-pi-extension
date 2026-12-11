#!/usr/bin/env node
// Read-only second-PC onboarding & remote-control diagnostic CLI.
// Never prints credentials, VNC passwords, tokens, or private key material.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJson } from './store.mjs';
import { createFactoryReader } from './factory-reader.mjs';

const STALE_HEALTH_MS = 60000;
const DIRECTORY_MAX_AGE_MS = 30000;

function readPcDirectoryStatus(workersDir, runtimeDir, hub, now) {
  const ptr = readJson(join(workersDir, '..', 'mobile-pc.json'), null);
  const dir = readJson(join(runtimeDir, 'hub-directory.json'), null);
  const fresh = Boolean(dir && dir.version === 1 && Array.isArray(dir.devices) && Number.isFinite(dir.receivedAt) && now - dir.receivedAt <= DIRECTORY_MAX_AGE_MS && (!hub || dir.hub === hub));
  return {
    selectedPointer: Boolean(ptr && typeof ptr.config === 'string'),
    directoryFresh: fresh,
    devices: fresh ? dir.devices.map(d => ({ id: d.id, name: d.name, online: Boolean(d.online), local: Boolean(d.local), workers: Array.isArray(d.workers) ? d.workers.length : 0 })) : [],
  };
}

function safeHealth(file, now) {
  const raw = readJson(file, null);
  if (!raw || typeof raw !== 'object') return null;
  const observedAt = Number.isFinite(raw.observedAt) ? raw.observedAt : null;
  const ageMs = observedAt !== null ? Math.max(0, now - observedAt) : null;
  return {
    pid: Number.isInteger(raw.pid) ? raw.pid : null,
    status: typeof raw.status === 'string' ? raw.status : 'unknown',
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    directorySource: typeof raw.directorySource === 'string' ? raw.directorySource : null,
    observedAt,
    ageMs,
    fresh: ageMs !== null && ageMs <= STALE_HEALTH_MS,
  };
}

function summarizeGrants(grants) {
  if (!grants || typeof grants !== 'object') return { count: 0, roles: [] };
  const roles = [...new Set(
    Object.values(grants)
      .map(v => (typeof v === 'string' ? v : v?.role))
      .filter(Boolean)
  )].sort();
  return { count: Object.keys(grants).length, roles };
}

export async function diagnoseSecondPc({
  workersDir = '.pi/workers',
  stateDir = '.pi/mobile-cloudflare',
  connectorConfigFile = '',
  connectorRuntimeState = '',
  browserStateDir = '',
  desktopStateDir = '',
  factoryUrl = '',
  factoryFetch = fetch,
  probe = pid => process.kill(pid, 0),
  now = Date.now,
} = {}) {
  const ts = now();
  const resolvedWorkers = resolve(workersDir);
  const resolvedState = resolve(stateDir);
  const cfgPath = resolve(connectorConfigFile || join(resolvedState, 'connector-config.json'));
  const cfg = readJson(cfgPath, null);
  const runtimeDir = resolve(connectorRuntimeState || cfg?.stateDir || join(resolvedState, 'connector'));

  const connectorGrants = summarizeGrants(cfg?.grants);
  const connectorHealth = safeHealth(join(runtimeDir, 'health.json'), ts);
  const connectorConfigured = Boolean(cfg && typeof cfg.hub === 'string' && cfg.credential);
  const connectorConnected = Boolean(connectorHealth?.fresh && connectorHealth.status === 'connected');

  const effectiveFactoryUrl = factoryUrl || cfg?.factoryUrl || 'http://127.0.0.1:8787';
  const factory = {
    workersDirExists: existsSync(resolvedWorkers),
    reachable: false,
    source: null,
    error: null,
  };
  if (factory.workersDirExists) {
    try {
      const reader = createFactoryReader({ workersDir: resolvedWorkers, factoryUrl: effectiveFactoryUrl, factoryFetch, probe });
      const res = await reader.read('/api/health', 2500);
      factory.reachable = true;
      factory.source = res.source;
    } catch (err) {
      factory.error = err?.code || 'FACTORY_UNAVAILABLE';
    }
  } else {
    factory.error = 'WORKERS_DIR_MISSING';
  }

  let pcDirectory = null;
  if (factory.workersDirExists) {
    try {
      pcDirectory = readPcDirectoryStatus(resolvedWorkers, runtimeDir, cfg?.hub || null, ts);
    } catch {
      pcDirectory = null;
    }
  }

  const bDir = resolve(browserStateDir || join(resolvedState, 'browser'));
  const bCfg = readJson(join(bDir, 'config.json'), null);
  const bHealth = safeHealth(join(bDir, 'health.json'), ts);
  const browserRelay = {
    configured: Boolean(bCfg),
    enabled: bCfg?.enabled === true,
    grants: summarizeGrants(bCfg?.grants),
    health: bHealth,
    connected: Boolean(bCfg?.enabled === true && bHealth?.fresh && bHealth.status === 'connected'),
  };

  const dDir = resolve(desktopStateDir || join(resolvedState, 'desktop'));
  const dCfg = readJson(join(dDir, 'config.json'), null);
  const dHealth = safeHealth(join(dDir, 'health.json'), ts);
  const desktopRelay = {
    configured: Boolean(dCfg),
    enabled: dCfg?.enabled === true,
    grants: summarizeGrants(dCfg?.grants),
    vncBinaryExists: Boolean(typeof dCfg?.vnc === 'string' && existsSync(dCfg.vnc)),
    port: Number.isInteger(dCfg?.port) ? dCfg.port : null,
    health: dHealth,
    connected: Boolean(dCfg?.enabled === true && dHealth?.fresh && ['connected', 'sharing'].includes(dHealth.status)),
  };

  let code = 'ready';
  const nextSteps = [];
  if (!connectorConfigured) {
    code = 'connector_not_configured';
    nextSteps.push('在 Web PWA（设置 → 连接另一台工厂电脑）生成 10 分钟一次性接入码并写入私密文件，再执行 node mobile/cli.mjs enroll。');
  } else if (connectorGrants.count === 0) {
    code = 'registered_no_grant';
    nextSteps.push('Connector 配置中缺少本机 grants（owner/operator/viewer）；重新检查本机授权绑定，否则手机 /api/state 无法看到此设备。');
  } else if (!factory.reachable) {
    code = 'factory_unreachable';
    nextSteps.push('本机工厂内核（unified-kernel 或 127.0.0.1:8787）不可达，请先启动本机工厂后再确认 Connector 同步。');
  } else if (connectorHealth?.status === 'DEVICE_AUTH_FAILED') {
    code = 'connector_auth_failed';
    nextSteps.push('Hub 拒绝了当前设备凭据（可能已被撤销），请在 Web PWA 重新生成设备接入码并 enroll 到新状态目录。');
  } else if (!connectorConnected) {
    code = 'connector_not_connected';
    nextSteps.push('Connector 未连接或心跳已过期，请启动 node mobile/cli.mjs connector 并检查网络与 Hub 地址。');
  } else if (!browserRelay.connected && !desktopRelay.connected) {
    code = 'factory_online_relays_unregistered';
    nextSteps.push('工厂已在线，但浏览器/电脑网页中继与远程桌面中继均未在线：Android「电脑网页」需运行 browser-cli init + agent；Web PWA「远程桌面」需运行 desktop-cli init + agent。');
  } else if (!desktopRelay.connected) {
    code = 'factory_online_desktop_relay_unregistered';
    nextSteps.push('工厂已在线，但远程桌面中继未在线：配置便携版 UltraVNC 1.8.3.0 后执行 node mobile/desktop-cli.mjs init 与 agent（仅 Web PWA 支持远程桌面）。');
  } else if (!browserRelay.connected) {
    code = 'factory_online_browser_relay_unregistered';
    nextSteps.push('工厂与远程桌面均在线，但浏览器/镜像中继未在线：Android「电脑网页」需执行 node mobile/browser-cli.mjs init 与 agent。');
  }

  return {
    code,
    ready: code === 'ready',
    observedAt: ts,
    hub: typeof cfg?.hub === 'string' ? cfg.hub : null,
    factory,
    connector: {
      configured: connectorConfigured,
      grants: connectorGrants,
      health: connectorHealth,
      connected: connectorConnected,
    },
    pcDirectory,
    browserRelay,
    desktopRelay,
    clientCapabilities: {
      androidApk: {
        deviceSwitching: true,
        browserMirror: true,
        remoteDesktopVnc: false,
        enrollmentCodeUi: false,
      },
      webPwa: {
        deviceSwitching: true,
        browserMirror: true,
        remoteDesktopVnc: true,
        enrollmentCodeUi: true,
      },
    },
    nextSteps,
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!/^--[a-z-]+$/.test(argv[i] || '') || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error('Usage: node mobile/second-pc-diagnose.mjs [--workers DIR] [--state DIR] [--config FILE] [--browser-state DIR] [--desktop-state DIR] [--factory URL]');
    }
    opts[argv[i].slice(2)] = argv[i + 1];
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const o = parseArgs(process.argv.slice(2));
    const report = await diagnoseSecondPc({
      workersDir: o.workers || '.pi/workers',
      stateDir: o.state || '.pi/mobile-cloudflare',
      connectorConfigFile: o.config || '',
      connectorRuntimeState: o['runtime-state'] || '',
      browserStateDir: o['browser-state'] || '',
      desktopStateDir: o['desktop-state'] || '',
      factoryUrl: o.factory || '',
    });
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.ready ? 0 : 2;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}
