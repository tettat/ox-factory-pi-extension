import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { sameAgyCwd, validAgyConversation } from "./agy-resume.mjs";

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const validUsage = u => u && typeof u === "object" && Number.isSafeInteger(u.input_tokens);
const limit = 8 * 1024 * 1024;

export const AGY_HEADLESS_BLOCKED = "AGY 无界面模式无法请求工具审批，所需权限未获批准，本轮未能完成。";
export function isAgyHeadlessPermissionDenial(stderr) {
  return /headless mode cannot prompt for[^\r\n]*auto-denied/i.test(String(stderr || ""));
}

export function listAgyGeminiProfiles(stdout = "") {
  return [...new Set(String(stdout).split(/\r?\n/).map(line => line.trim().split(/\s+/)[0]))]
    .flatMap(model => {
      const match = /^gemini-4-(neon|carbon)-(low|medium|high|xhigh|max)$/.exec(model);
      return match ? [{ model, family: match[1], thinking: match[2], name: "agy-" + model }] : [];
    });
}

const ORCHESTRATOR_MODELS = new Set([
  "gemini-pro-orchestrator", "gemini-pro-orchestrator-neon", "gemini-pro-orchestrator-argon",
]);

// Keep the formal-worker catalog unchanged. These additional models are for
// one-shot native CLI outsourcing; Orchestrator does not take an effort.
export function listAgyOutsourceProfiles(stdout = "") {
  return [...new Set(String(stdout).split(/\r?\n/).map(line => line.trim().split(/\s+/)[0]))]
    .flatMap(model => {
      const [standard] = listAgyGeminiProfiles(model);
      if (standard) return [standard];
      const helium = /^gemini-helium-(low|medium|high|xhigh)$/.exec(model);
      if (helium) return [{ model, family: "helium", thinking: helium[1], name: "agy-" + model }];
      const match = /^(?:gemini-4-(argon|hydrogen)|gemini-3\.8-(flash))-(low|medium|high|xhigh)$/.exec(model);
      if (match && (match[1] === "hydrogen" || match[3] !== "xhigh")) {
        return [{ model, family: match[1] || match[2], thinking: match[3], name: "agy-" + model }];
      }
      return ORCHESTRATOR_MODELS.has(model) ? [{ model, family: "orchestrator", thinking: "", name: "agy-" + model }] : [];
    });
}

export function normalizeAgyUsage(u = {}) {
  const cachedInputTokens = count(u.cache_read_tokens);
  // In agy the cache reads are separate; total is input + output and excludes cache reads.
  return { inputTokens: count(u.input_tokens), cachedInputTokens, cacheReadTokens: cachedInputTokens,
    outputTokens: count(u.output_tokens), reasoningOutputTokens: count(u.thinking_tokens),
    totalTokens: (count(u.total_tokens) || count(u.input_tokens) + count(u.output_tokens)) + cachedInputTokens };
}

export function getAgyCommand() {
  const localExe = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe");
  return process.env.OX_AGY_COMMAND || (localExe && existsSync(localExe) ? localExe : "agy");
}

export async function runAgyOutsource({ profile, task, cwd, signal, agyResume, spawnImpl = spawn,
  benchmarkAudit = agyResume ? agyResume.benchmarkAudit === true : process.env.OX_AGY_GAME_AUDIT === "1" }, onEvent = () => {}) {
  const model = String(profile.model || "");
  const [binding] = listAgyOutsourceProfiles(model);
  if (!binding || binding.model !== model || binding.thinking !== (profile.thinking ?? "")) throw new Error("agy model/effort binding is invalid");
  if (agyResume && !validAgyConversation(agyResume.conversationId)) throw Error("Invalid agy resume conversation");

  const command = getAgyCommand();
  const args = ["--model", model, ...(agyResume ? ["--conversation", agyResume.conversationId] : []),
    ...(benchmarkAudit ? ["--print", String(task)] : ["--input-format", "stream-json"]), "--output-format", "stream-json",
    // Let AGY finish the turn. Explicit caller cancellation (including a
    // separately configured outsource deadline) is still handled by signal.
    "--disable-slash-commands", "--print-timeout", "0"];
  // Session-only permission for the benchmark's literal client grammar. Do not
  // grant node, arbitrary JS, shell composition, general file access, or turbo.
  const printTimeout=args.at(-1);
  if (!benchmarkAudit) args.push("--dangerously-skip-permissions");
  if(benchmarkAudit) args.push("--settings",JSON.stringify({permissions:{allow:[
    "command(regex:^node play[.]mjs (state|SelectBlind|SkipBlind|PlayHand|Discard|BuyCard|SellCard|UseConsumable|RedeemVoucher|OpenBooster|Reroll|NextRound|PickPackCard|SkipPack|CashOut|SortHand|SwapHandLeft|SwapHandRight|SwapJokersLeft|SwapJokersRight)( (jokers|consumables|rank|suit|[0-9]+(,[0-9]+)*))*$)"
  ]}}));
  if (signal?.aborted) return { model, exitCode: 1, stopReason: "aborted", errorMessage: "agy cancelled before launch" };
  let output = "", stderr = "", errorMessage = "", final, initId, buffer = "", proc;
  let sessionCwd;
  let inputStep, partialUsage = false;
  const seenSteps = new Set(), stepUsage = {input_tokens:0, output_tokens:0, cache_read_tokens:0, thinking_tokens:0};
  const line = value => {
    if (!value.trim() || errorMessage || final) return;
    let msg;
    try { msg = JSON.parse(value); } catch { errorMessage = "Invalid agy NDJSON"; proc?.kill(); return; }
    if (msg.event === "init") {
      if (initId || !msg.conversation_id || msg.init?.model !== model ||
          (agyResume && (msg.conversation_id !== agyResume.conversationId || !sameAgyCwd(msg.init?.cwd, cwd)))) {
        errorMessage = "agy did not confirm the requested model/session"; proc?.kill(); return;
      }
      initId = msg.conversation_id;
      sessionCwd = msg.init.cwd;
      try { onEvent({type:"agy_init",model,cwd:sessionCwd,conversationId:initId,
        sourceRunId:agyResume?.sourceRunId,sourceJobId:agyResume?.sourceJobId,
        resumed:Boolean(agyResume),benchmarkAudit,permissionMode:msg.init.permission_mode,printTimeout}); }
      catch { errorMessage = "Could not persist agy session confirmation"; proc?.kill(); }
    } else if (msg.event === "step_update") {
      const step = msg.step_update;
      if (!initId || step?.conversation_id !== initId) return;
      if (agyResume && step.step_type === "user_input" && Number.isInteger(step.step_index)) inputStep ??= step.step_index;
      if (agyResume && (inputStep === undefined || step.step_index < inputStep)) return;
      if ((benchmarkAudit || agyResume) && step.state === "DONE" && Number.isInteger(step.step_index) && !seenSteps.has(step.step_index)) {
        seenSteps.add(step.step_index);
        if (validUsage(step.usage)) {
          partialUsage = true;
          for (const k of Object.keys(stepUsage)) stepUsage[k] += count(step.usage[k]);
          onEvent({type:"usage",...normalizeAgyUsage(stepUsage),model,tokenUsageSchema:"agy-exclusive-v1",usageStage:"steps"});
        }
        if (benchmarkAudit && step.subagent_info) onEvent({type:"tool_start",name:"agy:subagent",args:{}});
        if (benchmarkAudit && step.step_type === "tool") {
          const name=step.tool_name || step.tool_info?.name, params=step.tool_info?.parameters || {};
          // The CLI reports CommandLine and optionally Cwd; omit tool output, which can be private.
          const dir=params.Cwd ?? params.cwd ?? params.WorkingDirectory ?? sessionCwd;
          onEvent({type:"tool_start",name:name === "run_command" ? "bash" : "agy:"+(name||"unknown"),
            args:name === "run_command" ? {command:params.CommandLine ?? params.command_line,cwd:dir && sessionCwd ? resolve(sessionCwd,dir) : undefined} : {}});
        }
      }
      if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
        output += step.text_delta; onEvent({ type: "text", text: step.text_delta });
      }
      if (step.step_type === "tool" && step.state === "DONE") {
        onEvent({ type: "tool_end", name: step.tool_name || "tool", isError: Boolean(step.tool_info?.error) });
      }
    } else if (msg.event === "result" && msg.result) {
      final = msg.result;
      if (final.status !== "SUCCESS") errorMessage = String(final.error || ("agy: " + final.status));
      else if (!initId || final.conversation_id !== initId) errorMessage = "agy did not confirm the requested session";
      // Native result.usage is cumulative across resumed invocations. Only
      // usage of the streamed steps after this invocation's input is new.
      if (!agyResume && validUsage(final.usage)) onEvent({ type: "usage", ...normalizeAgyUsage(final.usage), model, tokenUsageSchema: "agy-exclusive-v1" });
    }
  };
  const exitCode = await new Promise(resolve => {
    const abort = () => proc?.kill();
    const finish = code => { signal?.removeEventListener("abort", abort); if (buffer) line(buffer); resolve(code ?? 1); };
    try {
      proc = spawnImpl(command, args, { cwd, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", chunk => {
        buffer += chunk;
        let next;
        while ((next = buffer.indexOf("\n")) >= 0) {
          const value = buffer.slice(0, next);
          buffer = buffer.slice(next + 1);
          if (value.length > limit) { errorMessage = "agy event exceeded the size limit"; abort(); return; }
          line(value);
        }
        if (buffer.length > limit) { errorMessage = "agy event exceeded the size limit"; buffer = ""; abort(); }
      });
      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-16000); });
      proc.on("error", err => { errorMessage ||= err.message; finish(1); });
      proc.on("close", finish);
      proc.stdin.on("error", err => { if (err.code !== "EPIPE") errorMessage ||= err.message; });
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      proc.stdin.end(benchmarkAudit?undefined:JSON.stringify({ event: "user", message: { content: String(task) } }) + "\n");
    } catch (err) { errorMessage ||= err.message; abort(); finish(1); }
  });
  if (!output.trim() && !String(final?.response || "").trim() && isAgyHeadlessPermissionDenial(stderr)) {
    errorMessage = AGY_HEADLESS_BLOCKED;
  }
  const stopReason = signal?.aborted ? "aborted" : (exitCode || errorMessage || !final) ? "error" : "stop";
  if(benchmarkAudit && stderr.trim()) onEvent({type:"agy_cli_notice",permissionNotice:/denied|approv|allowlist|permission/i.test(stderr),errorNotice:/quota|429|rate.limit|error/i.test(stderr)});
  if (stopReason !== "stop") errorMessage ||= signal?.aborted ? "agy cancelled" : stderr.trim() || "agy exited without a final result";
  if (!errorMessage && typeof final?.response === "string") {
    if (!output && final.response) onEvent({ type: "text", text: final.response });
    output = final.response;
  }
  if (agyResume && !partialUsage && initId) onEvent({type:"agy_usage_unconfirmed",message:"No usage for the new segment was reported; ignoring cumulative counters"});
  const usage = !agyResume && validUsage(final?.usage) ? final.usage : partialUsage ? stepUsage : undefined;
  return { exitCode: stopReason === "stop" ? 0 : exitCode || 1, stopReason, model, output, stderr, errorMessage,
    turns: agyResume ? Number(inputStep !== undefined) : count(final?.num_turns), ...normalizeAgyUsage(usage) };
}
