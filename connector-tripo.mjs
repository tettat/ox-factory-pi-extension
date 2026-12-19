import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ALLOWED_BASE_URL = 'https://api.tripo3d.ai/v2/openapi';
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ALLOWED_TASK_TYPES = new Set([
  'text_to_model',
  'image_to_model',
  'multiview_to_model',
  'texture_model',
  'animate_prerigcheck',
  'animate_rig',
  'animate_retarget',
  'refine_model',
  'convert_model',
]);
const IMAGE_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function check(ok, code) {
  if (!ok) throw new Error(code);
}

export function loadTripoConfig(env = process.env) {
  const base = env.LOCALAPPDATA;
  check(base && isAbsolute(base), 'OPERATOR_SETUP_REQUIRED');
  const cfgPath = join(base, 'OxFactory', 'Tripo', 'config.json');
  const st = lstatSync(cfgPath, { throwIfNoEntry: false });
  check(st?.isFile() && st.size <= 16384, 'OPERATOR_SETUP_REQUIRED');
  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
  check(cfg.version === 1, 'OPERATOR_SETUP_REQUIRED');
  const apiKey = typeof cfg.apiKey === 'string' && cfg.apiKey.trim().length > 8
    ? cfg.apiKey.trim()
    : (typeof env.TRIPO_API_KEY === 'string' ? env.TRIPO_API_KEY.trim() : '');
  check(apiKey.length > 8, 'OPERATOR_SETUP_REQUIRED');
  const baseUrl = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.replace(/\/+$/, '') : ALLOWED_BASE_URL;
  check(baseUrl === ALLOWED_BASE_URL, 'INVALID_BASE_URL');
  const rootDir = join(base, 'OxFactory', 'Tripo');
  const jobsDir = typeof cfg.jobsDir === 'string' && isAbsolute(cfg.jobsDir) ? cfg.jobsDir : join(rootDir, 'jobs');
  const outputsDir = typeof cfg.outputsDir === 'string' && isAbsolute(cfg.outputsDir) ? cfg.outputsDir : join(rootDir, 'outputs');
  mkdirSync(jobsDir, { recursive: true });
  mkdirSync(outputsDir, { recursive: true });
  return { apiKey, baseUrl, jobsDir, outputsDir };
}

export function parseJobSpec(raw, jobsDir) {
  check(raw && typeof raw === 'object' && !Array.isArray(raw), 'INVALID_JOB_SPEC');
  check(ALLOWED_TASK_TYPES.has(raw.type), 'INVALID_TASK_TYPE');

  const payload = { type: raw.type };

  if (raw.type === 'text_to_model') {
    check(typeof raw.prompt === 'string' && raw.prompt.trim().length > 0 && raw.prompt.length <= 1000, 'INVALID_PROMPT');
    payload.prompt = raw.prompt.trim();
    if (typeof raw.negative_prompt === 'string' && raw.negative_prompt.trim()) {
      check(raw.negative_prompt.length <= 500, 'INVALID_PROMPT');
      payload.negative_prompt = raw.negative_prompt.trim();
    }
  } else if (raw.type === 'image_to_model') {
    check(typeof raw.image_file === 'string' && SLUG_RE.test(raw.image_file) && !raw.image_file.includes('..'), 'INVALID_IMAGE_FILE');
    const ext = extname(raw.image_file).toLowerCase();
    check(Object.hasOwn(IMAGE_MIMES, ext), 'UNSUPPORTED_IMAGE_TYPE');
    const fullPath = resolve(jobsDir, raw.image_file);
    check(fullPath.startsWith(resolve(jobsDir) + (process.platform === 'win32' ? '\\' : '/')), 'INVALID_IMAGE_FILE');
    const st = lstatSync(fullPath, { throwIfNoEntry: false });
    check(st?.isFile() && st.size > 0 && st.size <= 20 * 1024 * 1024, 'IMAGE_NOT_FOUND');
    payload._uploadPath = fullPath;
    payload._uploadMime = IMAGE_MIMES[ext];
    payload._uploadExt = ext.slice(1);
  } else if (raw.type === 'multiview_to_model') {
    check(Array.isArray(raw.image_files) && raw.image_files.length === 4, 'INVALID_MULTIVIEW_FILES');
    const uploads = [];
    for (const imgName of raw.image_files) {
      if (imgName === null || imgName === '') {
        uploads.push(null);
        continue;
      }
      check(typeof imgName === 'string' && SLUG_RE.test(imgName) && !imgName.includes('..'), 'INVALID_IMAGE_FILE');
      const ext = extname(imgName).toLowerCase();
      check(Object.hasOwn(IMAGE_MIMES, ext), 'UNSUPPORTED_IMAGE_TYPE');
      const fullPath = resolve(jobsDir, imgName);
      check(fullPath.startsWith(resolve(jobsDir) + (process.platform === 'win32' ? '\\' : '/')), 'INVALID_IMAGE_FILE');
      const st = lstatSync(fullPath, { throwIfNoEntry: false });
      check(st?.isFile() && st.size > 0 && st.size <= 20 * 1024 * 1024, 'IMAGE_NOT_FOUND');
      uploads.push({ path: fullPath, mime: IMAGE_MIMES[ext], ext: ext.slice(1) });
    }
    check(uploads[0] !== null, 'FRONT_VIEW_REQUIRED');
    payload._multiviewUploads = uploads;
  } else if (
    raw.type === 'refine_model' ||
    raw.type === 'convert_model' ||
    raw.type === 'texture_model' ||
    raw.type === 'animate_prerigcheck' ||
    raw.type === 'animate_rig' ||
    raw.type === 'animate_retarget'
  ) {
    check(typeof raw.original_model_task_id === 'string' && TASK_ID_RE.test(raw.original_model_task_id), 'INVALID_TASK_ID');
    payload.original_model_task_id = raw.original_model_task_id;
    if (raw.type === 'convert_model' && typeof raw.format === 'string') {
      check(['GLTF', 'GLB', 'USDZ', 'FBX', 'OBJ', 'STL'].includes(raw.format.toUpperCase()), 'INVALID_FORMAT');
      payload.format = raw.format.toUpperCase();
    }
    if (raw.type === 'animate_rig') {
      if (typeof raw.out_format === 'string' && ['glb', 'fbx'].includes(raw.out_format.toLowerCase())) {
        payload.out_format = raw.out_format.toLowerCase();
      }
      if (typeof raw.rig_type === 'string' && /^[a-z0-9_]{1,32}$/i.test(raw.rig_type)) {
        payload.rig_type = raw.rig_type;
      }
      if (typeof raw.spec === 'string' && ['mixamo', 'tripo'].includes(raw.spec.toLowerCase())) {
        payload.spec = raw.spec.toLowerCase();
      }
    }
    if (raw.type === 'animate_retarget') {
      if (typeof raw.out_format === 'string' && ['glb', 'fbx'].includes(raw.out_format.toLowerCase())) {
        payload.out_format = raw.out_format.toLowerCase();
      }
      if (typeof raw.animation === 'string' && /^[a-z0-9:_-]{1,64}$/i.test(raw.animation)) {
        payload.animation = raw.animation;
      }
      if (Array.isArray(raw.animations) && raw.animations.length > 0 && raw.animations.length <= 16) {
        check(raw.animations.every(a => typeof a === 'string' && /^[a-z0-9:_-]{1,64}$/i.test(a)), 'INVALID_ANIMATION');
        payload.animations = raw.animations;
      }
      if (typeof raw.bake_animation === 'boolean') payload.bake_animation = raw.bake_animation;
      if (typeof raw.animate_in_place === 'boolean') payload.animate_in_place = raw.animate_in_place;
    }
  }

  // Optional Tripo generation & texture parameters (H3.1 / v3.0 / P2 / Texture v3.5)
  if (typeof raw.model_version === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(raw.model_version)) {
    payload.model_version = raw.model_version;
  }
  if (typeof raw.geometry_quality === 'string' && ['standard', 'detailed'].includes(raw.geometry_quality)) {
    payload.geometry_quality = raw.geometry_quality;
  }
  if (typeof raw.texture === 'boolean') payload.texture = raw.texture;
  if (typeof raw.pbr === 'boolean') payload.pbr = raw.pbr;
  if (typeof raw.quad === 'boolean') payload.quad = raw.quad;
  if (typeof raw.smart_low_poly === 'boolean') payload.smart_low_poly = raw.smart_low_poly;
  if (typeof raw.generate_parts === 'boolean') payload.generate_parts = raw.generate_parts;
  if (typeof raw.delight === 'boolean') payload.delight = raw.delight;
  if (typeof raw.auto_size === 'boolean') payload.auto_size = raw.auto_size;
  if (typeof raw.export_uv === 'boolean') payload.export_uv = raw.export_uv;
  if (typeof raw.texture_quality === 'string' && ['standard', 'detailed', 'extreme', 'fast'].includes(raw.texture_quality)) {
    payload.texture_quality = raw.texture_quality;
  }
  if (typeof raw.texture_version === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(raw.texture_version)) {
    payload.texture_version = raw.texture_version;
  }
  if (typeof raw.export_orientation === 'string' && ['+x', '-x', '-y', '+y'].includes(raw.export_orientation)) {
    payload.export_orientation = raw.export_orientation;
  }
  if (typeof raw.compress === 'string' && ['geometry'].includes(raw.compress)) {
    payload.compress = raw.compress;
  }
  if (Number.isSafeInteger(raw.face_limit) && raw.face_limit >= 500 && raw.face_limit <= 2000000) {
    payload.face_limit = raw.face_limit;
  }
  if (Number.isSafeInteger(raw.model_seed) && raw.model_seed >= 0) {
    payload.model_seed = raw.model_seed;
  }
  if (Number.isSafeInteger(raw.texture_seed) && raw.texture_seed >= 0) {
    payload.texture_seed = raw.texture_seed;
  }

  return payload;
}

async function tripoFetch(cfg, path, options = {}, fetchImpl = fetch) {
  const res = await fetchImpl(`${cfg.baseUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(options.timeoutMs || 30000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    throw new Error('TRIPO_INVALID_RESPONSE');
  }
  if (!res.ok || body?.code !== 0) {
    const errCode = typeof body?.code === 'number' ? `TRIPO_API_ERROR_${body.code}` : `TRIPO_HTTP_${res.status}`;
    const detail = typeof body?.message === 'string' ? body.message.slice(0, 160).replace(/[^\x20-\x7e]/g, ' ') : '';
    const err = new Error(errCode);
    err.detail = detail;
    throw err;
  }
  return body.data;
}

export async function getBalance(cfg, fetchImpl = fetch) {
  const data = await tripoFetch(cfg, '/user/balance', { method: 'GET' }, fetchImpl);
  return {
    ok: true,
    balance: Number(data?.balance ?? 0),
    frozen: Number(data?.frozen ?? 0),
  };
}

export function listJobs(cfg) {
  const jobFiles = readdirSync(cfg.jobsDir)
    .filter(f => f.endsWith('.json') && SLUG_RE.test(f.slice(0, -5)))
    .map(f => f.slice(0, -5))
    .sort();
  const outputs = readdirSync(cfg.outputsDir)
    .filter(d => SLUG_RE.test(d) && lstatSync(join(cfg.outputsDir, d), { throwIfNoEntry: false })?.isDirectory())
    .sort();
  return { ok: true, jobs_dir: cfg.jobsDir, outputs_dir: cfg.outputsDir, jobs: jobFiles, outputs };
}

export async function getTaskStatus(cfg, taskId, fetchImpl = fetch) {
  check(TASK_ID_RE.test(taskId || ''), 'INVALID_TASK_ID');
  const data = await tripoFetch(cfg, `/task/${encodeURIComponent(taskId)}`, { method: 'GET' }, fetchImpl);
  const out = data?.output || {};
  return {
    ok: true,
    task_id: data?.task_id || taskId,
    type: data?.type || null,
    status: data?.status || 'unknown',
    progress: Number(data?.progress ?? 0),
    has_pbr_model: Boolean(out.pbr_model),
    has_model: Boolean(out.model || out.base_model),
    has_rendered_image: Boolean(out.rendered_image),
  };
}

export async function submitJob(cfg, jobSlug, fetchImpl = fetch) {
  check(SLUG_RE.test(jobSlug || '') && !jobSlug.includes('..'), 'INVALID_JOB_SLUG');
  const specPath = join(cfg.jobsDir, `${jobSlug}.json`);
  const st = lstatSync(specPath, { throwIfNoEntry: false });
  check(st?.isFile() && st.size <= 32768, 'JOB_NOT_FOUND');
  const raw = JSON.parse(readFileSync(specPath, 'utf8').replace(/^\uFEFF/, ''));
  const payload = parseJobSpec(raw, cfg.jobsDir);

  if (payload.type === 'image_to_model') {
    const bytes = readFileSync(payload._uploadPath);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: payload._uploadMime }), basename(payload._uploadPath));
    const uploadData = await tripoFetch(cfg, '/upload', { method: 'POST', body: form, timeoutMs: 60000 }, fetchImpl);
    const token = uploadData?.image_token || uploadData?.file_token;
    check(typeof token === 'string' && token.length > 0, 'UPLOAD_FAILED');
    payload.file = { type: payload._uploadExt, file_token: token };
    delete payload._uploadPath;
    delete payload._uploadMime;
    delete payload._uploadExt;
  } else if (payload.type === 'multiview_to_model') {
    const files = [];
    for (const item of payload._multiviewUploads) {
      if (!item) {
        files.push({});
        continue;
      }
      const bytes = readFileSync(item.path);
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: item.mime }), basename(item.path));
      const uploadData = await tripoFetch(cfg, '/upload', { method: 'POST', body: form, timeoutMs: 60000 }, fetchImpl);
      const token = uploadData?.image_token || uploadData?.file_token;
      check(typeof token === 'string' && token.length > 0, 'UPLOAD_FAILED');
      files.push({ type: item.ext, file_token: token });
    }
    payload.files = files;
    delete payload._multiviewUploads;
  }

  const data = await tripoFetch(
    cfg,
    '/task',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
    fetchImpl
  );
  const taskId = data?.task_id;
  check(typeof taskId === 'string' && taskId.length > 0, 'TASK_SUBMIT_FAILED');

  const outDir = join(cfg.outputsDir, jobSlug);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, 'receipt.json'),
    JSON.stringify({ job: jobSlug, task_id: taskId, type: payload.type, submitted_at: new Date().toISOString() }, null, 2) + '\n',
    'utf8'
  );

  return { ok: true, job: jobSlug, task_id: taskId, type: payload.type };
}

export async function downloadModel(cfg, jobSlug, taskId, fetchImpl = fetch) {
  check(SLUG_RE.test(jobSlug || '') && !jobSlug.includes('..'), 'INVALID_JOB_SLUG');
  check(TASK_ID_RE.test(taskId || ''), 'INVALID_TASK_ID');
  const data = await tripoFetch(cfg, `/task/${encodeURIComponent(taskId)}`, { method: 'GET' }, fetchImpl);
  check(data?.status === 'success', 'TASK_NOT_SUCCESSFUL');
  const out = data?.output || {};
  const modelUrl = out.pbr_model || out.model || out.rigged_model || out.base_model;
  check(typeof modelUrl === 'string' && /^https:\/\//i.test(modelUrl), 'MODEL_URL_MISSING');

  const modelRes = await fetchImpl(modelUrl, { signal: AbortSignal.timeout(180000) });
  check(modelRes.ok, 'MODEL_DOWNLOAD_FAILED');
  const buf = Buffer.from(await modelRes.arrayBuffer());
  check(buf.length > 0 && buf.length <= 350 * 1024 * 1024, 'MODEL_SIZE_INVALID');

  const outDir = join(cfg.outputsDir, jobSlug);
  mkdirSync(outDir, { recursive: true });
  const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(modelUrl);
  const modelExt = extMatch && ['glb', 'gltf', 'fbx', 'obj', 'usdz', 'stl'].includes(extMatch[1].toLowerCase()) ? extMatch[1].toLowerCase() : 'glb';
  const glbPath = join(outDir, `${jobSlug}.${modelExt}`);
  writeFileSync(glbPath, buf);
  const sha256 = createHash('sha256').update(buf).digest('hex');

  let previewPath = null;
  if (typeof out.rendered_image === 'string' && /^https:\/\//i.test(out.rendered_image)) {
    try {
      const pRes = await fetchImpl(out.rendered_image, { signal: AbortSignal.timeout(30000) });
      if (pRes.ok) {
        const pBuf = Buffer.from(await pRes.arrayBuffer());
        const ext = out.rendered_image.toLowerCase().includes('.png') ? 'png' : 'webp';
        previewPath = join(outDir, `preview.${ext}`);
        writeFileSync(previewPath, pBuf);
      }
    } catch {
      previewPath = null;
    }
  }

  return {
    ok: true,
    job: jobSlug,
    task_id: taskId,
    status: 'success',
    glb_path: glbPath,
    glb_bytes: buf.length,
    glb_sha256: sha256,
    preview_path: previewPath,
  };
}

export async function runJob(cfg, jobSlug, fetchImpl = fetch, pollMs = 3000, maxPolls = 90) {
  const submitted = await submitJob(cfg, jobSlug, fetchImpl);
  let last = null;
  for (let i = 0; i < maxPolls; i++) {
    await new Promise(r => setTimeout(r, pollMs));
    last = await getTaskStatus(cfg, submitted.task_id, fetchImpl);
    if (last.status === 'success') {
      const dl = await downloadModel(cfg, jobSlug, submitted.task_id, fetchImpl);
      const bal = await getBalance(cfg, fetchImpl).catch(() => null);
      return {
        ...dl,
        balance_after: bal ? { balance: bal.balance, frozen: bal.frozen } : null,
      };
    }
    if (['failed', 'cancelled', 'expired', 'banned'].includes(last.status)) {
      throw new Error(`TASK_${last.status.toUpperCase()}`);
    }
  }
  throw new Error('TASK_POLL_TIMEOUT');
}

export async function dispatch(action, args, cfg, fetchImpl = fetch) {
  if (action === 'balance' && args.length === 0) return await getBalance(cfg, fetchImpl);
  if (action === 'list-jobs' && args.length === 0) return listJobs(cfg);
  if (action === 'task-status' && args.length === 1) return await getTaskStatus(cfg, args[0], fetchImpl);
  if (action === 'submit-job' && args.length === 1) return await submitJob(cfg, args[0], fetchImpl);
  if (action === 'download-model' && args.length === 2) return await downloadModel(cfg, args[0], args[1], fetchImpl);
  if (action === 'run-job' && args.length === 1) return await runJob(cfg, args[0], fetchImpl);
  throw new Error('INVALID_ACTION_OR_ARGUMENTS');
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const cfg = loadTripoConfig(process.env);
  return await dispatch(action, args, cfg);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await main()));
  } catch (e) {
    const msg = typeof e?.message === 'string' ? e.message : 'TRANSPORT_OR_SETUP_FAILED';
    const safeCode = /^[A-Z][A-Z0-9_]{1,80}$/.test(msg) ? msg : 'TRANSPORT_OR_SETUP_FAILED';
    const out = { ok: false, code: safeCode };
    if (typeof e?.detail === 'string' && e.detail.length > 0) out.detail = e.detail;
    console.log(JSON.stringify(out));
    process.exitCode = 1;
  }
}
