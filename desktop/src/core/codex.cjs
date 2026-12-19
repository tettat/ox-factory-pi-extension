'use strict';
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { DeskError, uuid, fail } = require('./errors.cjs');
const { DISABLED, cliEnv } = require('./providers.cjs');
function argsFor(nativeId,model,images=[],{fullAccess=false,effort=null}={}) {
  model=require('./catalog.cjs').selectedModel(model);
  effort=require('./catalog.cjs').selectedEffort('codex',effort);
  const reasoning=effort?['-c','model_reasoning_effort='+JSON.stringify(effort)]:[];
  if (nativeId !== null && !uuid(nativeId)) fail('binding');
  if (fullAccess) {
    return ['exec', ...(nativeId ? ['resume'] : []), '--ignore-user-config', '--skip-git-repo-check', '--json',
      '-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"',
      '-c', 'shell_environment_policy.inherit="all"',
      ...(model?['--model',model]:[]), ...reasoning,
      ...images.map(i=>'--image='+i.path), ...(nativeId ? [nativeId] : []), '-'];
  }
  return ['exec', ...(nativeId ? ['resume'] : []), '--ignore-user-config', '--skip-git-repo-check', '--json',
    '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', '-c', 'web_search="disabled"',
    '-c', 'shell_environment_policy.inherit="none"', '-c', 'project_doc_max_bytes=0',
    ...DISABLED.flatMap(k => ['--disable', k]), '--enable', 'skip_host_skill_discovery', ...(model?['--model',model]:[]), ...reasoning,
    ...images.map(i=>'--image='+i.path), ...(nativeId ? [nativeId] : []), '-'];
}
// Codex wraps upstream errors in a JSON string in some builds. Expose our error codes, never its
// raw body (may contain account details, credentials, request IDs, prompts, or filesystem paths).
function failureCode(value){
  if(value==null)return null;
  let s;try{s=(typeof value==='string'?value:JSON.stringify(value)).slice(0,16384).toLowerCase();}catch{return null;}
  if(/(?:reasoning[._ -]effort|model_reasoning_effort|reasoning level)/.test(s)&&/unsupported|not supported|invalid|not available|allowed values/.test(s))return 'codexEffortUnavailable';
  if(/model_not_found|model_not_in_accessible_catalog|unsupported_model|model.{0,120}(?:not supported|not available|does not exist|not found)|do not have access to (?:model|the model)/.test(s))return 'codexModelUnavailable';
  if(/rate_limit_exceeded|usage_limit_reached|insufficient_quota|server_overloaded/.test(s))return 'providerBusy';
  if(/invalid_api_key|invalid_authentication|token_expired|refresh_token_reused|not logged in/.test(s))return 'login';
  return null;
}
function runCodex({ exe, row, cwd, nativeId, model, effort=null, text, images=[],signal, onBind,onLaunch,onUsage, fullAccess = false, spawnImpl = spawn, timeoutMs = fullAccess ? 20 * 60 * 1000 : 150000 }) {
  const args = [...require('./codex-accounts.cjs').loginArgs(row?.account),...argsFor(nativeId,model,images,{fullAccess,effort})];
  const maxBytes = fullAccess ? 32 * 1024 * 1024 : 4 * 1024 * 1024;
  if (signal.aborted) fail('interrupted');
  onLaunch?.();
  return new Promise((resolve, reject) => {
    const proc = spawnImpl(exe, args, { cwd, env: row?.account?require('./codex-accounts.cjs').profileEnv(cliEnv(),row.account):cliEnv(), windowsHide: true, shell: false, stdio: ['pipe','pipe','pipe'] });
    let bound = false, complete = false, error = null, diagnostic=null, bytes = 0;
    const answers = [];
    function stop(code) { if (!error) error = code; proc.kill(); }
    const abort = () => stop('interrupted');
    signal.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(() => stop('timedOut'), timeoutMs);
    proc.stderr.resume(); // Vendor stderr may include paths or account details; never send it to the renderer.
    proc.on('error', () => { error ||= 'cli'; });
    proc.stdin.on('error', () => { error ||= 'cli'; });
    proc.stdout.on('data', chunk => { bytes += chunk.length; if (bytes > maxBytes) stop('limit'); });
    const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (error || !line.trim()) return;
      try {
        const e = JSON.parse(line);
        if (e.type === 'thread.started') {
          if (bound || !uuid(e.thread_id) || (nativeId && nativeId !== e.thread_id)) return stop('binding');
          onBind(e.thread_id); bound = true;
        } else if (e.type === 'item.completed' && e.item?.type === 'agent_message') {
          if (typeof e.item.text !== 'string') return stop('cli');
          answers.push(e.item.text);
        } else if (e.type === 'turn.completed') {complete=true;if(e.usage)onUsage?.({input:e.usage.input_tokens,output:e.usage.output_tokens,cached:e.usage.cached_input_tokens});}
        else if(e.type==='error')diagnostic=failureCode(e.message||e.error)||diagnostic;
        else if(e.type==='turn.failed')stop(failureCode(e.error)||diagnostic||'cli');
      } catch (e) { stop(e instanceof DeskError ? e.code : 'cli'); }
    });
    proc.once('close', code => {
      clearTimeout(timeout); signal.removeEventListener('abort', abort); lines.close();
      const answer = answers.join('\n\n');
      if (error || code !== 0 || !bound || !complete || !answer.trim()) reject(new DeskError(error || diagnostic || 'cli'));
      else if (answer.length > 120000) reject(new DeskError('limit'));
      else resolve(answer);
    });
    proc.stdin.end(text); // Prompt is never part of a shell command or process command line.
  });
}
module.exports = { argsFor, runCodex };
