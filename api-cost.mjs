import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import { actualTalkDelivery } from './talk-history.mjs';
import { readJobUsageEvents } from './job-usage-events.mjs';
const OPENAI_PRICING_SOURCE = 'https://developers.openai.com/api/docs/pricing';
const OPENAI_GPT55_SOURCE = 'https://developers.openai.com/api/docs/models/gpt-5.5';
const OPENAI_GPT54_SOURCE = 'https://developers.openai.com/api/docs/models/gpt-5.4';
const MINIMAX_PRICING_SOURCE = 'https://platform.minimaxi.com/docs/guides/pricing-paygo';
const DEEPSEEK_PRICING_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';
const ZAI_PRICING_SOURCE = 'https://docs.z.ai/guides/overview/pricing';
const OBSERVED_AT = '2026-09-08';
const REFERENCE_CNY_PER_USD = 7;
const OPENAI_LONG_CONTEXT = { inputThresholdTokens: 272000, inputMultiplier: 2, cachedInputMultiplier: 2, outputMultiplier: 1.5 };
const providerExclusive = { inputTokenMode: 'exclusive', allowSchemaLessUsage: true };
const openaiInclusive = { currency: 'USD', inputTokenMode: 'inclusive', longContext: OPENAI_LONG_CONTEXT };

function price(input, cachedInput, output, options = {}) {
  return {
    input,
    cachedInput,
    output,
    currency: options.currency || 'USD',
    source: options.source,
    observedAt: options.observedAt || OBSERVED_AT,
    basis: options.basis,
    inputTokenMode: options.inputTokenMode || 'inclusive',
    allowSchemaLessUsage: Boolean(options.allowSchemaLessUsage),
    ...(options.aliasOf ? { aliasOf: options.aliasOf } : {}),
    ...(options.cnyPerUsd ? { cnyPerUsd: options.cnyPerUsd } : {}),
    ...(options.cacheWrite != null ? { cacheWrite: options.cacheWrite } : {}),
    ...(options.longContext ? { longContext: options.longContext } : {}),
    ...(options.tiers ? { tiers: options.tiers } : {}),
  };
}

function openaiPrice(input, cachedInput, output, options = {}) {
  return price(input, cachedInput, output, {
    ...openaiInclusive,
    source: options.source || OPENAI_PRICING_SOURCE,
    basis: options.basis || 'openai-standard-short-context',
    ...options,
  });
}

function openaiProviderAlias(input, cachedInput, output, options = {}) {
  return openaiPrice(input, cachedInput, output, {
    ...providerExclusive,
    source: options.source || OPENAI_GPT55_SOURCE,
    basis: options.basis || 'openai-standard-short-context-via-provider-alias',
    ...options,
  });
}

function cnyPrice(input, cachedInput, output, options = {}) {
  return price(input, cachedInput, output, {
    ...providerExclusive,
    currency: 'CNY',
    cnyPerUsd: REFERENCE_CNY_PER_USD,
    basis: options.basis || 'provider-paygo-cny-converted-to-usd',
    ...options,
  });
}

function clonePrice(entry, patch = {}) {
  return JSON.parse(JSON.stringify({ ...entry, ...patch }));
}

// Reference tariff, not a claim about subscription billing, tier or context size.
const gpt55Alias = openaiProviderAlias(5, 0.5, 30, { aliasOf: 'gpt-5.5', source: OPENAI_GPT55_SOURCE });
const glm52 = price(1.4, 0.26, 4.4, {
  ...providerExclusive,
  currency: 'USD',
  source: ZAI_PRICING_SOURCE,
  basis: 'zai-paygo',
});

export const DEFAULT_API_PRICES = {
  'gpt-6.1-terra': openaiPrice(1, 0.05, 5, {
    source: 'https://developers.openai.com/api/docs/models/gpt-6.1-terra',
    observedAt: '2026-11-04', basis: 'openai-standard-short-context', longContext: null,
  }),
  'deepseek-flash': price(0.15, 0.003, 0.6, {
    ...providerExclusive, source: 'https://api-docs.deepseek.com/quick_start/pricing/', observedAt: '2026-10-26',
    basis: 'deepseek-flash-1017-reference-paygo',
    tiers: { offPeak: { input: 0.15, cachedInput: 0.003, output: 0.6 }, peak: { input: 0.3, cachedInput: 0.006, output: 1.2 } },
  }),
  'kimi-code/k3': price(3, 0.3, 15, { ...providerExclusive, cacheWrite: 3, source: 'https://platform.kimi.ai/', observedAt: '2026-10-26', basis: 'kimi-api-equivalent-not-code-subscription' }),
  'kimi-code/k3.1-pro': price(2, 0.2, 10, { ...providerExclusive, cacheWrite: 2, source: 'https://platform.kimi.ai/', observedAt: '2026-10-26', basis: 'kimi-api-equivalent-not-code-subscription' }),
  'GLM-5.3': price(1.4, 0.26, 4.4, { ...providerExclusive, source: ZAI_PRICING_SOURCE, observedAt: '2026-10-26', basis: 'zai-api-equivalent-not-coding-plan' }),
  // Public OpenRouter catalog, fetched 2026-10-07. Reference tariff only;
  // OpenAI's official page was unreachable, so do not label this as verified official pricing.
  'gpt-6.1-sol': openaiPrice(2, 0.1, 10, {
    source: 'https://openrouter.ai/api/v1/models',
    observedAt: '2026-10-07',
    basis: 'openrouter-reference-openai-official-unverified',
    longContext: { inputThresholdTokens: 272000, inputThresholdInclusive: true, prices: { input: 4, cachedInput: 0.2, output: 15 } },
  }),
  'gpt-6-astra': openaiPrice(10, 1, 50),
  'gpt-5.6-sol': openaiPrice(4, 0.4, 20),
  'gpt-5.6-terra': openaiPrice(2, 0.2, 12),
  'gpt-5.6-luna': openaiPrice(0.2, 0.02, 1.2),
  'gpt-5.5': openaiPrice(5, 0.5, 30, { source: OPENAI_GPT55_SOURCE, basis: 'openai-standard-short-context' }),
  'gpt-5.4': openaiPrice(2.5, 0.25, 15, { source: OPENAI_GPT54_SOURCE, basis: 'openai-standard-short-context' }),
  'gpt-5.4-mini': openaiPrice(0.75, 0.075, 4.5, { source: 'https://developers.openai.com/api/docs/models/gpt-5.4-mini', observedAt: '2026-10-26', basis: 'openai-standard-reference', longContext: null }),

  // Provider/relay aliases use provider-style usage records where `inputTokens`
  // excludes cache reads/writes, unlike Codex usage where cached input is a subset.
  'gpt-5.5-2026-04-24': clonePrice(gpt55Alias),
  'modelhub/gpt-5.5-2026-04-24': clonePrice(gpt55Alias),

  'MiniMax-M3': cnyPrice(2.1, 0.42, 8.4, {
    source: MINIMAX_PRICING_SOURCE,
    basis: 'minimax-standard-paygo-cny-converted-to-usd',
    longContext: { inputThresholdTokens: 512000, prices: { input: 4.2, cachedInput: 0.84, output: 16.8 } },
  }),
  'MiniMax-M2.7': cnyPrice(2.1, 0.42, 8.4, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),
  'MiniMax-M2.7-highspeed': cnyPrice(4.2, 0.42, 16.8, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),
  'MiniMax-M2.5': cnyPrice(2.1, 0.21, 8.4, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),
  'MiniMax-M2.5-highspeed': cnyPrice(4.2, 0.21, 16.8, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),
  'MiniMax-M2.1': cnyPrice(2.1, 0.21, 8.4, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),
  'MiniMax-M2.1-highspeed': cnyPrice(4.2, 0.21, 16.8, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),
  'MiniMax-M2': cnyPrice(2.1, 0.21, 8.4, { source: MINIMAX_PRICING_SOURCE, cacheWrite: 2.625 }),

  'deepseek-v4-flash': cnyPrice(1.5, 0.05, 4.5, {
    source: DEEPSEEK_PRICING_SOURCE,
    basis: 'deepseek-off-peak-cny-converted-to-usd',
    tiers: {
      offPeak: { input: 1.5, cachedInput: 0.05, output: 4.5 },
      peak: { input: 3.0, cachedInput: 0.10, output: 9.0 },
    },
  }),
  'deepseek-v4-pro': cnyPrice(4.5, 0.15, 13.5, {
    source: DEEPSEEK_PRICING_SOURCE,
    basis: 'deepseek-off-peak-cny-converted-to-usd',
    tiers: {
      offPeak: { input: 4.5, cachedInput: 0.15, output: 13.5 },
      peak: { input: 9.0, cachedInput: 0.30, output: 27.0 },
    },
  }),

  'opensource/glm5.2': clonePrice(glm52),
  'super-relay/opensource/glm5.2': clonePrice(glm52),
};

DEFAULT_API_PRICES['deepseek-v4-flash-0731'] = clonePrice(DEFAULT_API_PRICES['deepseek-v4-flash'], { basis: 'historical-v4-flash-reference-not-internlab-billing', aliasOf: 'deepseek-v4-flash' });
DEFAULT_API_PRICES['internlab/deepseek-v4-flash-0731'] = clonePrice(DEFAULT_API_PRICES['deepseek-v4-flash-0731']);
DEFAULT_API_PRICES['glm-5.3'] = clonePrice(DEFAULT_API_PRICES['GLM-5.3']);
DEFAULT_API_PRICES['k3'] = clonePrice(DEFAULT_API_PRICES['kimi-code/k3']);
DEFAULT_API_PRICES['k3.1-pro'] = clonePrice(DEFAULT_API_PRICES['kimi-code/k3.1-pro']);

export function readApiPrices(workersDir) {
  const file=join(workersDir,'config','api-prices.json');
  if(!existsSync(file)) return DEFAULT_API_PRICES;
  // Invalid configuration must not silently fall back to a plausible price.
  try {const value=JSON.parse(readFileSync(file,'utf8')); return value.models && typeof value.models==='object' && !Array.isArray(value.models) ? {...DEFAULT_API_PRICES, ...value.models} : {};}
  catch {return {};}
}
const valid = value=>typeof value==='number' && Number.isFinite(value) && value>=0;
const legacyCodexUsage = job=>!job.tokenUsageSchema && Boolean(job.codexThreadId || job.codexTurnId);
function effectivePriceForJob(job, basePrice) {
  const effective = clonePrice(basePrice);
  let pricingTier = effective.pricingTier || 'standard';
  if (effective.tiers?.peak && effective.tiers?.offPeak && ['peak','off-peak'].includes(job.pricingTier)) {
    pricingTier = job.pricingTier;
    const tier = pricingTier === 'peak' ? effective.tiers.peak : effective.tiers.offPeak;
    Object.assign(effective, tier);
  }
  const long = effective.longContext;
  if (long && job.pricingTier === 'long-context') {
    pricingTier = 'long-context';
    if (long.prices) {
      Object.assign(effective, long.prices);
    } else {
      effective.input *= Number(long.inputMultiplier || 1);
      effective.cachedInput *= Number(long.cachedInputMultiplier || long.inputMultiplier || 1);
      effective.output *= Number(long.outputMultiplier || 1);
    }
  }
  return { price: effective, pricingTier };
}
export function estimateApiCost(job, prices={}) {
  const missing=status=>({status,usd:null,currency:'USD'});
  if (!job.model && job.eventFile) {
    try { const observed=readJobUsageEvents(job).model; if(observed)job={...job,model:observed}; } catch {}
  }
  if (!job.model && !job.apiPrice) return missing('model_missing');
  const model = String(job.model || '');
  const basePrice=job.apiPrice || prices[model] || prices[model.replace(/^(deepseek|kimi|zai)\//, '')];
  if(!basePrice || !['input','cachedInput','output'].every(key=>valid(basePrice[key]))) return missing('price_missing');
  // Use standard API rates unless a special tier is explicitly recorded.
  // Aggregate usage is not evidence of long context; unsplit cache uses read rates.
  const {price, pricingTier}=effectivePriceForJob(job, basePrice);
  if(!price || !['input','cachedInput','output'].every(key=>valid(price[key]))) return missing('price_missing');
  const inferredLegacyCodex = legacyCodexUsage(job);
  const exclusiveSchema = ['pi-exclusive-v1','kimi-exclusive-v1','claude-exclusive-v1','zcode-exclusive-v1','agy-exclusive-v1'].includes(job.tokenUsageSchema);
  const inputTokenMode = job.tokenUsageSchema==='codex-inclusive-v1' || inferredLegacyCodex ? 'inclusive' : exclusiveSchema ? 'exclusive' : price.inputTokenMode || 'inclusive';
  const schemaAllowsUsage = job.tokenUsageSchema==='codex-inclusive-v1' || inferredLegacyCodex || exclusiveSchema || (price.allowSchemaLessUsage && inputTokenMode === 'exclusive');
  if(!schemaAllowsUsage) return missing('usage_unknown');
  if(!valid(job.inputTokens) || !valid(job.outputTokens)) return missing('usage_incomplete');
  const cachedInputTokens = job.cachedInputTokens == null ? 0 : job.cachedInputTokens;
  if(!valid(cachedInputTokens)) return missing('usage_incomplete');
  if(inputTokenMode === 'inclusive' && cachedInputTokens>job.inputTokens) return missing('usage_incomplete');
  const uncachedInputTokens = inputTokenMode === 'inclusive' ? job.inputTokens-cachedInputTokens : job.inputTokens;
  const nativeInput=uncachedInputTokens*price.input/1e6;
  const cacheWriteTokens=job.cacheWriteTokens ?? 0;
  if(!valid(cacheWriteTokens)||cacheWriteTokens>cachedInputTokens)return missing('usage_incomplete');
  if(cacheWriteTokens>0&&!valid(price.cacheWrite))return {...missing('price_missing'),note:'已有缓存写入用量，但缺少缓存写入单价，未按零费用处理。'};
  const nativeCached=(cachedInputTokens-cacheWriteTokens)*price.cachedInput/1e6;
  const nativeCacheWrite=cacheWriteTokens*(price.cacheWrite||0)/1e6;
  const nativeOutput=job.outputTokens*price.output/1e6;
  const nativeAmount=nativeInput+nativeCached+nativeCacheWrite+nativeOutput;
  const nativeCurrency = price.currency || 'USD';
  if(nativeCurrency !== 'USD' && nativeCurrency !== 'CNY') return missing('currency_unsupported');
  const cnyPerUsd = nativeCurrency === 'CNY' ? Number(price.cnyPerUsd || REFERENCE_CNY_PER_USD) : 1;
  if(nativeCurrency === 'CNY' && (!Number.isFinite(cnyPerUsd) || cnyPerUsd <= 0)) return missing('currency_unsupported');
  const inputUsd=nativeInput/cnyPerUsd;
  const cachedUsd=nativeCached/cnyPerUsd;
  const outputUsd=nativeOutput/cnyPerUsd;
  const cacheWriteUsd=nativeCacheWrite/cnyPerUsd;
  const usd=inputUsd+cachedUsd+cacheWriteUsd+outputUsd;
  return {status:'estimated',model:job.model || null,usd:Number(usd.toFixed(10)),currency:'USD',inputUsd,cachedUsd,cacheWriteUsd,outputUsd,
    nativeAmount:Number(nativeAmount.toFixed(10)),nativeCurrency,
    ...(nativeCurrency === 'CNY' ? { fx: { from: 'CNY', to: 'USD', cnyPerUsd } } : {}),
    legacyInferred:inferredLegacyCodex,
    inputTokenMode,
    pricingTier,
    uncachedInputTokens,
    provisional:!['done','failed','aborted','stale'].includes(job.status),price,
    note:`按参考 API 单价折算；非实际扣费；缓存读写按已记录用量分开计费，不含图片生成、搜索等额外收费；未自动识别 Fast/priority 或区域加价。${nativeCurrency === 'CNY' ? ` 原始价格为 CNY，按 ${cnyPerUsd} CNY/USD 参考换算。` : ''}${inferredLegacyCodex?' 该 job 缺少新 schema，因存在 Codex thread/turn 记录，按历史 Codex token 字段保守估算。':''}`};
}
export function summarizeApiCosts(jobs,prices) {
  jobs=jobs.filter(job=>actualTalkDelivery(job)!=='injected');
  const costs=jobs.map(job=>estimateApiCost(job,prices));
  const known=costs.filter(cost=>cost.usd!=null);
  const sum=known.reduce((total,cost)=>total+cost.usd,0);
  const ranged=known.filter(c=>c.status==='estimated_range');
  const unknownReasons={};const unpricedModels=new Set();
  costs.forEach((c,i)=>{if(c.usd==null){unknownReasons[c.status]=(unknownReasons[c.status]||0)+1;unpricedModels.add(jobs[i].model||'未记录模型');}});
  return {usd:known.length?Number(sum.toFixed(10)):null,
    ...(ranged.length?{status:'estimated_range',lowerUsd:Number(sum.toFixed(10)),upperUsd:Number(known.reduce((n,c)=>n+(c.upperUsd??c.usd),0).toFixed(10))}:{}),
    rangeJobs:ranged.length,unknownReasons,unpricedModels:[...unpricedModels],
    pricedJobs:known.length,unpricedJobs:costs.length-known.length,
    avgUsd:known.length?sum/known.length:null,
    avgUpperUsd:known.length?known.reduce((n,c)=>n+(c.upperUsd??c.usd),0)/known.length:null};
}
