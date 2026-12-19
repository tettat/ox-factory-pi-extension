import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { initialState } from './hub.mjs';
import { token } from './protocol.mjs';
import { createPasswordRecord } from './password.mjs';
import { readJson, writeJson } from './store.mjs';
import { validateLanConfig } from './lan-config.mjs';

// Callers must ACL the private directory first on Windows. Nothing is installed
// in the OS trust store and no network/firewall/service configuration is changed.
export function initializeLan({ stateDir, address, prefixLength = 24, port = 8443, setupPort = 8795, transport = 'https', workersDir, factoryUrl = 'http://127.0.0.1:8787', actor, name = '家中工厂 · 局域网', password, entries = [], openssl = 'openssl', browserConfig, desktopConfig, browserInstances }) {
  const dir = resolve(stateDir), configFile = join(dir, 'lan-config.json'), tls = join(dir, 'tls');
  const c = validateLanConfig({ version: 1, address, prefixLength, port, setupPort, transport, origin: `${transport}://${address}:${port}`, entries });
  if ([configFile, join(dir, 'hub-state.json'), join(dir, 'connector-config.json'), tls].some(existsSync)) throw Error('LAN state already exists; refusing to replace identities, queues or certificates');
  if (!actor || typeof actor !== 'string' || actor.length > 100 || !existsSync(workersDir)) throw Error('An existing workers directory and explicit local actor are required');
  const f = new URL(factoryUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(f.hostname) || f.protocol !== 'http:' || f.username || f.password || f.origin !== factoryUrl) throw Error('Factory API must stay on loopback');
  const sharedLogin = createPasswordRecord(password);
  const principalId = 'owner_' + token().slice(0, 20), deviceId = 'factory_' + token().slice(0, 20), credential = token();
  // Map only a deliberately selected existing owner's grants, never '*'/all.
  function oldGrant(file) {
    if (!file) return null;
    const local = readJson(resolve(file), null), cc = local?.connectorConfig && readJson(local.connectorConfig, null);
    if (!local?.enabled || !cc) throw Error('Selected remote-control grant is not enabled');
    const principals = Object.entries(cc.grants || {}).filter(([, g]) => g.actor === actor && g.role === 'owner').map(([p]) => p);
    if (principals.length !== 1 || !['view', 'control'].includes(local.grants?.[principals[0]])) throw Error('Cannot unambiguously map the existing local remote-control grant');
    return { local, role: local.grants[principals[0]], file: resolve(file) };
  }
  const browser = oldGrant(browserConfig), desktop = oldGrant(desktopConfig);
  if (browser && (!browserInstances || !existsSync(browserInstances))) throw Error('Existing managed browser directory required');
  let desktopSecret;
  if (desktop) {
    const source = resolve(desktop.file, '..', 'vnc-secret.json');
    desktopSecret = readJson(source, null);
    if (!desktopSecret?.password || !Number.isInteger(desktop.local.port) || desktop.local.port < 1024 || desktop.local.port > 65535) throw Error('Existing loopback desktop configuration missing');
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let certificateInfo = { certificateRequired: false };
  if (transport === 'https') {
    mkdirSync(tls, { recursive: true, mode: 0o700 });
    const ca = join(tls, 'root-ca.pem'), rootKey = join(tls, 'root-ca-key.pem'), cert = join(tls, 'server.pem'), key = join(tls, 'server-key.pem');
    const caName = `Ox Factory LAN ${token().slice(0, 8)}`;
    // Root scope is limited to this RFC1918 subnet, never public web identities.
    const octets = address.split('.').map(Number), mask = (0xffffffff << (32 - prefixLength)) >>> 0;
    const network = octets.map((v, i) => v & ((mask >>> (24 - i * 8)) & 255)).join('.'), dottedMask = [24, 16, 8, 0].map(n => (mask >>> n) & 255).join('.');
    writeFileSync(join(tls, 'ca.cnf'), `[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=v3\n[dn]\nCN=${caName}\n[v3]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always\nnameConstraints=critical,permitted;IP:${network}/${dottedMask},permitted;DNS:factory-lan.invalid,excluded;IP:0:0:0:0:0:0:0:0/0:0:0:0:0:0:0:0\n`, { mode: 0o600 });
    writeFileSync(join(tls, 'server.cnf'), `[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=Ox Factory LAN\n[v3]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:${address}\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n`, { mode: 0o600 });
    function run(args) { try { execFileSync(openssl, args, { windowsHide: true, stdio: 'pipe', timeout: 30000 }); } catch { throw Error('Certificate creation failed; inspect OpenSSL availability. Existing services were not changed.'); } }
    run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1825', '-config', join(tls, 'ca.cnf'), '-keyout', rootKey, '-out', ca]);
    run(['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-config', join(tls, 'server.cnf'), '-keyout', key, '-out', join(tls, 'server.csr')]);
    run(['x509', '-req', '-in', join(tls, 'server.csr'), '-CA', ca, '-CAkey', rootKey, '-CAcreateserial', '-out', cert, '-days', '365', '-sha256', '-extfile', join(tls, 'server.cnf'), '-extensions', 'v3']);
    run(['verify', '-CAfile', ca, '-verify_ip', address, cert]);
    const certificate = new X509Certificate(readFileSync(ca));
    certificateInfo = { certificateRequired: true, certificateName: caName, fingerprint256: certificate.fingerprint256, certificateExpires: new X509Certificate(readFileSync(cert)).validTo };
  }
  const state = initialState({ principalId, deviceId, deviceName: name, deviceSecret: credential, pairingCode: token(), adminSecret: token() });
  state.invitations = {}; state.adminHash = null; state.sharedLogin = sharedLogin;
  writeJson(join(dir, 'hub-state.json'), state);
  const connectorConfig = join(dir, 'connector-config.json');
  writeJson(connectorConfig, { hub: c.origin, ...(transport === 'http' ? { allowInsecureLanOrigin: c.origin } : {}), deviceId, credential, workersDir: resolve(workersDir), stateDir: join(dir, 'connector'), factoryUrl, grants: { [principalId]: { actor, role: 'owner' } } });
  if (browser) writeJson(join(dir, 'browser/config.json'), { enabled: true, connectorConfig, grants: { [principalId]: browser.role } });
  if (desktop) {
    writeJson(join(dir, 'desktop/config.json'), { enabled: true, connectorConfig, port: desktop.local.port, grants: { [principalId]: desktop.role } });
    writeJson(join(dir, 'desktop/vnc-secret.json'), desktopSecret);
  }
  writeJson(configFile, { ...c, stateDir: dir, connectorConfig, browserInstances: browser ? resolve(browserInstances) : null });
  return { configured: true, origin: c.origin, setup: `http://${address}:${setupPort}`, configFile, ...certificateInfo, controls: { browser: !!browser, desktop: !!desktop } };
}
