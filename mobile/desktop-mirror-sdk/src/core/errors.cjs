'use strict';
const messages = Object.freeze({
  invalid: '参数不正确。', missing: '这台电脑上没有找到这个客户端。',
  unsupported: '当前版本仅检测这个客户端，还不能用它对话。',
  incompatible: '这个 CLI 版本不支持本版需要的只读会话或续聊协议。',
  login: '请先在这台电脑上使用 CLI 自己的登录入口登录，再重新检查。',
  busy: '当前仍有对话在进行，请稍后再发。',
  coreBusy: '有正在生成的桌面会话或在途操作。请等它结束后再重启核心。',
  duplicateEmployee:'这个名字已被本机员工使用。',
  fileMissing:'找不到这个本地文件或文件夹。',
  folderGrantExpired:'文件夹授权已失效，请重新选择。',
  fileContextExpired:'文件已切换、变更或授权已撤销，请重新预览。',
  emptyTextFile:'文件中没有可供分析的正文。',
  nativeLocationFailed:'无法打开这个本地位置，请检查目录是否仍然存在。',
  driveListUnavailable:'暂时无法读取盘符，可重试或选择文件夹。',
  cancelled:'已取消。',
  linkUnsupported:'这类链接不能在这里打开。',
  nativeFileUnsupported:'不能用系统应用启动这种文件，请在工厂内预览。',
  nativeOpenFailed:'系统没有打开此目标，请检查默认应用。',
  imageUnavailable:'已保存生图偏好，但当前没有能生成图片的桌面适配器。',
  chatImageInvalid:'不是可读取的 PNG、JPEG、WebP 或 GIF 图片。',
  chatImageLimit:'每条消息最多 6 张图片，每张不超过 10 MiB。',
  chatImageScope:'这张图片不在当前会话的草稿里，请重新粘贴。',
  chatImageUnsupported:'这个后端当前不能接收图片。请换一个支持看图的会话，或移除图片。',
  chatImageUpload:'图片没有上传成功，消息尚未发送。可以重试。',
  chatImageModelLimit:'图片无法转换成当前模型可读取的大小，请缩小图片再试。',
  chatTextUpstreamLimit:'员工所在的工厂服务拒绝了这段长文，尚未发送。草稿已保留。',
  noWindow: '请先打开桌面窗口。',
  conflict: '这次发送的编号已被另一个请求使用。',
  notFound: '找不到这段对话。', limit: '已达到本版的容量限制。',
  binding: '无法确认原生会话编号。历史已保留，不会另开会话冒充续聊。',
  interrupted: '上次运行已中断，消息没有自动重发。',
  timedOut: '客户端没有及时返回结果。',
  providerBusy: '模型服务繁忙或额度暂不可用。原会话保留，请稍后再试。',
  toolNotApproved: '本轮所需工具未获单次允许。原会话保留，没有自动重发。',
  cli: '客户端未完成本轮，请检查本机 CLI 后再试。',
  internal: '桌面服务暂时不可用。', denied: '受 Windows 系统权限或受保护位置限制，无法访问。',
  coreUnavailable: '核心未能启动。如果旧版桌面仍开着，请先正常退出旧窗口，再点启动。',
  flowInvalid: '协作流程配置不完整或格式不正确。',
  flowNotFound: '找不到这个协作流程或运行记录。',
  flowNotPublished: '请先发布协作流程，再发起运行。',
  flowConflict: '流程已被其他改动更新，请刷新后再保存或发布（当前草稿未丢弃）。',
  flowChildrenActive: '仍有子节点或席位在执行中，请稍候。',
  flowInstruction: '请向流程负责人发出有效指令。',
  flowChooseModel: '请为该会话角色选择模型或填写模型说明。',
  flowChooseOccupancy: '请确认该角色的占用方式（独占或兼职）。',
  flowEnded: '这次流程运行已经结束，不能再发送干预。',
  flowNotOwner: '只有流程负责人可以发布流程进度汇报。',
  browserNotGranted: '该浏览器标签尚未授权给员工操作，或授权已收回。',
  browserNotVisible: '已授权的浏览器标签当前不可见，请先切回该标签并保持窗口可见后再操作。',
  browserStaleRef: '页面已变化，控件编号已失效，请重新调用 browser.snapshot 获取最新控件。',
  browserHumanRequired: '该页面或输入框涉及密码、登录或人机验证，已交回用户亲自操作。',
  browserCdpDenied: '该 CDP 方法超出已授权标签页边界，已拒绝。',
  browserCdpNotFound: '找不到对应的 CDP 订阅。',
  noBranchHistory: '没有可带入的公开消息。',
  mirrorBusy: '当前已有其他手机正在控制桌面浏览器，请稍后再试。',
  mirrorViewChanged: '远程浏览器视图已变更或已关闭，请重新打开。',
  mirrorStaleEpoch: '页面状态已变化，请重新同步后再执行操作。',
  mirrorOffline: '桌面内置浏览器未就绪或窗口已关闭。',
  mirrorDenied: '无权控制该远程浏览器视图。'
});
class DeskError extends Error {
  constructor(code) { super(messages[code]); this.code = code; }
}
function fail(code) { throw new DeskError(code); }
function publicError(e) {
  const code = e instanceof DeskError && Object.hasOwn(messages, e.code) ? e.code : 'internal';
  return { code, message: messages[code] };
}
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
function keys(v, allowed) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !allowed.includes(k))) fail('invalid');
}
function integer(v, min, max) { return Number.isSafeInteger(v) && v >= min && v <= max; }
module.exports = { messages, DeskError, fail, publicError, uuid, keys, integer };
