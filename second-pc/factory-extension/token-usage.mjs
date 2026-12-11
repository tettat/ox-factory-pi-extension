export function zeroTokens() {
  return {
    inputTokens: 0,
    uncachedInputTokens: 0,
    cachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    totalWithCachedTokens: 0,
  };
}

function numeric(value) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : 0;
}

function firstNumber(...values) {
  for (const value of values) {
    if (value == null) continue;
    const numberValue = Number(value);
    if (Number.isFinite(numberValue)) return numberValue;
  }
  return 0;
}

export function normalizeTokens(inputOrUsage, output, total) {
  if (inputOrUsage && typeof inputOrUsage === "object") {
    const usage = inputOrUsage;
    const rawInputTokens = firstNumber(usage.inputTokens, usage.input_tokens, usage.input, usage.promptTokens, usage.prompt_tokens, usage.prompt);
    const aggregateCachedInputTokens = firstNumber(usage.cachedInputTokens, usage.cached_input_tokens, usage.cachedInput, usage.cached_input, usage.cached);
    const cacheReadTokens = firstNumber(
      usage.cacheReadTokens,
      usage.cacheReadInputTokens,
      usage.cache_read_input_tokens,
      usage.cacheRead,
      usage.cache_read,
      usage.cache_read_tokens,
    );
    const cacheWriteTokens = firstNumber(
      usage.cacheWriteTokens,
      usage.cacheWrite,
      usage.cache_write,
      usage.cache_write_tokens,
    ) + firstNumber(usage.cacheWrite1h, usage.cache_write_1h) + firstNumber(usage.cacheWrite5m, usage.cache_write_5m);
    // Providers expose two incompatible input schemas:
    // - Codex app-server: inputTokens already includes cached input.
    // - Pi/Claude-style usage: input is uncached and cacheRead/cacheWrite are separate.
    // Normalize reports to one schema where inputTokens includes cache exactly once.
    const inclusiveInput = usage.tokenUsageSchema === "codex-inclusive-v1"
      || Boolean(usage.codexThreadId || usage.codexTurnId)
      || Object.hasOwn(usage, "uncachedInputTokens");
    const cachedInputTokens = Math.max(aggregateCachedInputTokens, cacheReadTokens + cacheWriteTokens);
    const uncachedInputTokens = inclusiveInput
      ? Math.max(0, rawInputTokens - cachedInputTokens)
      : rawInputTokens;
    const inputTokens = inclusiveInput
      ? rawInputTokens
      : rawInputTokens + cachedInputTokens;
    const outputTokens = firstNumber(usage.outputTokens, usage.output_tokens, usage.output, usage.completionTokens, usage.completion_tokens, usage.completion);
    const reasoningOutputTokens = firstNumber(usage.reasoningOutputTokens, usage.reasoning_output_tokens, usage.reasoningOutput, usage.reasoning_output);
    const totalTokens = inputTokens + outputTokens || firstNumber(usage.totalTokens, usage.total_tokens, usage.total);
    // Compatibility alias retained for old clients. It is intentionally equal to
    // totalTokens: cachedInputTokens is a subset of normalized inputTokens.
    const totalWithCachedTokens = totalTokens;
    return { inputTokens, uncachedInputTokens, cachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, reasoningOutputTokens, totalTokens, totalWithCachedTokens };
  }

  const inputTokens = numeric(inputOrUsage);
  const outputTokens = numeric(output);
  const totalTokens = total == null ? inputTokens + outputTokens : numeric(total);
  return {
    inputTokens,
    uncachedInputTokens: inputTokens,
    cachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens,
    reasoningOutputTokens: 0,
    totalTokens,
    totalWithCachedTokens: inputTokens + outputTokens,
  };
}

export function addTokens(target, inputOrUsage, output, total) {
  const usage = normalizeTokens(inputOrUsage, output, total);
  target.inputTokens += usage.inputTokens;
  target.uncachedInputTokens += usage.uncachedInputTokens;
  target.cachedInputTokens += usage.cachedInputTokens;
  target.cacheReadTokens += usage.cacheReadTokens;
  target.cacheWriteTokens += usage.cacheWriteTokens;
  target.outputTokens += usage.outputTokens;
  target.reasoningOutputTokens += usage.reasoningOutputTokens;
  target.totalTokens += usage.totalTokens;
  target.totalWithCachedTokens += usage.totalWithCachedTokens;
}

export function hasTokens(tokens) {
  return Boolean(
    tokens.inputTokens ||
    tokens.cachedInputTokens ||
    tokens.outputTokens ||
    tokens.reasoningOutputTokens ||
    tokens.totalTokens ||
    tokens.totalWithCachedTokens
  );
}

