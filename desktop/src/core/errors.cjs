'use strict';
const messages = Object.freeze({
  invalid: '参数不正确。', missing: '这台电脑上没有找到这个客户端。',
  unsupported: '当前版本仅检测这个客户端，还不能用它对话。',
  incompatible: '这个 CLI 版本不支持本版需要的只读会话或续聊协议。',
  coreProtocol: '桌面核心的通信协议不兼容。客户端仍可打开；请从服务管理启动兼容的核心。',
  login: '请先在这台电脑上使用 CLI 自己的登录入口登录，再重新检查。',
  busy: '当前仍有对话在进行，请稍后再发。',
  coreBusy: '有正在生成的桌面会话或在途操作。请等它结束后再重启核心。',
  onboardingReviewerMissing:'这台工厂还没有配置负责入职的审核员。',
  onboardingUnavailable:'暂时无法联系入职审核员，申请尚未提交。',
  duplicateEmployee:'这个名字已被本机员工使用。',
  fileMissing:'找不到这个本地文件或文件夹。',
  factorySourceMissing:'请先选择本机工厂。',
  factorySourceChanged:'工厂已切换，请刷新。',
  projectCatalogUnavailable:'未能读取项目目录。',
  projectNotFound:'项目不存在或已归档。',
  projectHomeConflict:'主页已更改，请刷新后再试。',
  projectHomeUnavailable:'无法读取或保存这个项目的照片。',
  projectPhotoMissing:'这张照片已移除。',
  projectPhotoInvalid:'照片无法导入，请换一张再试。',
  projectHomeFull:'这个主页已挂满照片，请先移除一张。',
  connectorCatalogUnavailable:'未能连接本机工厂的连接器目录。',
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
  codexModelUnavailable:'当前 Codex 账号不能使用这个模型。请在此会话切换模型后再发送。',
  codexEffortUnavailable:'这个模型不支持所选思考深度。请选择其他档位或跟随默认。',
  toolNotApproved: '本轮所需工具未获单次允许。原会话保留，没有自动重发。',
  cli: '客户端未完成本轮，请检查本机 CLI 后再试。',
  internal: '桌面服务暂时不可用。', denied: '受 Windows 系统权限或受保护位置限制，无法访问。',
  coreUnavailable: '暂时连不上工厂员工服务。请刷新服务状态；重启桌面核心不会恢复工厂服务。',
  desktopCoreUnavailable: '未能在等待时间内连上桌面核心。请刷新服务状态，仍显示离线时再点启动。',
  factoryRecoveryMissing: '没有找到与这个客户端关联的本机工厂目录。请用工厂目录下的桌面版本启动。',
  factoryRecoveryFailed: '工厂恢复程序未能返回结果。请刷新服务状态检查哪些进程已经上线。',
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
  browserFrameUnavailable: '网页画面尚未就绪，请稍后重试。',
  browserStaleRef: '页面已变化，控件编号已失效，请重新调用 browser.snapshot 获取最新控件。',
  browserHumanRequired: '该页面或输入框涉及密码、登录或人机验证，已交回用户亲自操作。',
  browserCdpDenied: '该 CDP 方法超出已授权标签页边界，已拒绝。',
  browserCdpNotFound: '找不到对应的 CDP 订阅。',
  loginBusy:'已有账号正在登录，请先完成当前登录。',
  loginPageChanged:'网页已切换或还在加载，请在目标网页打开后再点「登录兼容」。',
  codexLoginChanged:'此会话绑定的 Codex 账号已变化；请恢复原登录，或另开会话。',
  codexLoginUnverified:'无法核实此 Codex 登录，未使用其他账号。',
  codexSwitchBusy:'请等当前任务和排队消息处理完再切换。',
  codexSwitchChanged:'会话或账号已变化，请重新选择。',
  codexSwitchTarget:'这个账号目前不能接手此会话。',
  codexSwitchLogin:'目标账号未登录，请在设置里登录后再试。',
  codexSameLogin:'这两个入口是同一个账号，共用额度。请选择另一个账号。',
  codexSwitchHost:'目标账号的本机服务没有就绪，原绑定未改动。',
  codexSwitchPending:'绑定已保存，暂时未能确认员工服务刷新。请重新打开会话查看。',
  codexSwitchUnsupported:'当前员工没有可切换的本机 Codex 连接。',
  codexFactoryChanged:'工厂或账号设置有变化，请刷新后重试。',
  codexFactorySource:'当前工厂未连接本机员工内核。',
  codexFactoryHistory:'未读到可交接的公开对话，已保留原账号。',
  codexFactoryRetry:'暂未切换，请稍后重试。',
  noBranchHistory: '还没有可带入独立会话的公开消息。',
  mirrorBusy: '当前已有其他手机正在控制桌面浏览器，请稍后再试。',
  mirrorViewChanged: '远程浏览器视图已变更或已关闭，请重新打开。',
  mirrorStaleEpoch: '页面状态已变化，请重新同步后再执行操作。',
  mirrorOffline: '桌面内置浏览器未就绪或窗口已关闭。',
  mirrorDenied: '无权控制该远程浏览器视图。'
});
class DeskError extends Error {
  constructor(code, customMessage) {
    const clean = typeof customMessage === 'string'
      ? customMessage.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 240)
      : '';
    super(clean || messages[code]);
    this.code = code;
    if (clean) this.customMessage = clean;
  }
}
function fail(code, customMessage) { throw new DeskError(code, customMessage); }
function publicError(e) {
  const code = e instanceof DeskError && Object.hasOwn(messages, e.code) ? e.code : 'internal';
  const message = e instanceof DeskError && e.customMessage ? e.customMessage : messages[code];
  return { code, message };
}
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
function keys(v, allowed) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !allowed.includes(k))) fail('invalid');
}
function integer(v, min, max) { return Number.isSafeInteger(v) && v >= min && v <= max; }
module.exports = { messages, DeskError, fail, publicError, uuid, keys, integer };
