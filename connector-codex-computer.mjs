import { pathToFileURL } from 'node:url';

const mention = '[@Computer](plugin://computer-use@openai-bundled)';
export const smokeTask = '只使用 Computer Use 操作 Windows 记事本：打开一个新的未保存窗口，键入 OX-CUA-OK，确认可见后回复。不要保存、关闭其他窗口或切换到其他应用。若需要授权或工具不可用，明确说明并停止。';

export function prepareComputerDraft(task) {
  if (typeof task !== 'string' || !task.trim() || task.length > 1000 || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(task)) {
    throw Error('请提供 1–1000 字的具体桌面任务，不含控制字符');
  }
  const prompt = mention + '\n只在用户明确批准的应用和范围内使用 Computer Use；有额外权限提示或范围不清时停下来询问，不要改用脚本绕过。\n任务：' + task.trim();
  return { state: 'awaiting-desktop-user', prompt, url: 'codex://new?prompt=' + encodeURIComponent(prompt) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === 'probe-draft') console.log(JSON.stringify(prepareComputerDraft(smokeTask)));
    else if (args.length === 2 && args[0] === 'prepare') console.log(JSON.stringify(prepareComputerDraft(args[1])));
    else throw Error('用法: connector-codex-computer.mjs probe-draft | prepare "桌面任务"');
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
