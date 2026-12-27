const { hasVideoAttachments, DEFAULT_VIDEO_PROMPT } = require('./chat-video-format.cjs');
const { classifyOperationEffect, successfulWrite } = require('./tool-effects.cjs');
// Standalone continuation commands may explicitly say to continue implementation.
// Arbitrary prose containing "继续" must not take over a task.
const CONTINUE_PROMPT = /^(?:继续(?:任务|执行|实施|原方案)?|接着(?:做|执行|实施)?)[。.!！]?$/u;
const isContinuationCommand = value => CONTINUE_PROMPT.test(String(value || '').trim());
const WORK_MODES = new Set(['answer', 'plan', 'code', 'office']);
const uncertainFailure = item => /(?:HTTP\s*5\d\d|结果未确认|响应流中断|未自动重发)/u.test(String(item?.error || ''));
const interruptedAssistant = item => item?.role === 'assistant' && item.resumeDisabled !== true && (item.cancelled === true || item.resumable === true
  || uncertainFailure(item) || (item.operations || []).some(operation => operation?.status === 'succeeded'
    && (successfulWrite(operation) || classifyOperationEffect(operation) === 'unknown')));
const implementationAction = /(?:修复|修改|实现|实施|新增|增加|添加|补充|删除|写入|保存|创建|构建|打包|安装|替换|运行|执行|部署|优化|调整|更新|修正|改进|开发|制作|生成|完成|移动|移到|放置|放在|放到|接入|配置|重构)/u;
const implementationTarget = /(?:程序|代码|文件|配置|脚本|功能|版本|项目|模块|界面|工作流|测试|错误|异常|颜色|配色|图标|主题|页面|菜单|按钮|布局|单据|样式|组件|上下文|压缩|附件|任务|快捷方式|安装包|对话|聊天)/u;
const permissionHandoff = item => /(?:切换|切到|改成|更改|启用|打开)[\s\S]{0,60}(?:允许|项目|文件|修改|编辑|工具|权限|模式|访问|完全访问)[\s\S]{0,80}(?:发送|输入|回复|再发)[\s\S]{0,8}[「“"']?继续[」”"']?/u.test(String(item?.content || ''));

const waitForApproval = /(?:等(?:待)?|待)(?:我|本人|用户)?的?(?:确认|批准|同意)(?=后|再|才|通过|[，,。.!！?？；;\s]|$)|(?:由我|我)(?:确认|批准|同意)后(?:再|才)?(?:实施|执行|修改|改|动手|开工|写入|运行)/gu;

function waitsForImplementationApproval(value) {
  const text = String(value || '');
  return [...text.matchAll(waitForApproval)].some(match => !/(?:无需|不用|不要|不必|不需要|别|不)\s*$/u.test(text.slice(0, match.index)));
}

function plansBeforeExecuting(text) {
  return /(?:给出|给|制定|设计|列出).{0,30}(?:方案|计划|步骤)[，,、。；;\s]*(?:(?:然后|随后|并|再|直接|开始)(?:立即|直接|开始)?(?:实施|执行|落实|修改|修复)|按(?:照)?(?:上述|这个|该)?(?:方案|计划|建议)(?:实施|执行|落实|修改))/u.test(text);
}

function isPlanDraftRequest(text) {
  const requestAtStart = /^(?:(?:请|帮我|先|只|仅)\s*)*(?:给出|给|制定|设计|列出|写出|提供|说明|总结|规划).{0,40}(?:方案|计划|步骤)/u.test(text);
  const requestAtEnd = /(?:给出|提供|制定|设计|列出)\s*[^。！？.!?；;\n]{0,30}(?:方案|计划|步骤)[。.!！?？]?$/u.test(text);
  return (requestAtStart || requestAtEnd) && !plansBeforeExecuting(text)
    && !/(?:按.{0,40}(?:方案|计划|建议).{0,16}|并|然后|随后|再)(?:实施|执行|落实)/u.test(text);
}

function isTextOnlyIntent(value) {
  return /(?:^|[\n。.!！?？；;，,])\s*(?:请勿|不要|无需|不用|禁止)\s*(?:调用(?:任何)?工具(?:[、，,]\s*联网(?:或修改文件)?)?|执行任何操作)\s*(?=[\n。.!！?？；;，,]|$)/u.test(String(value || ''));
}

function isReadOnlyIntent(value) {
  const text = String(value || '').trim();
  return isTextOnlyIntent(text) || waitsForImplementationApproval(text) || isPlanDraftRequest(text)
    || /(?:不要|禁止|暂不|先不|不用|无需|别)\s*(?:实施|执行|落实)(?:下一步|上述|这个|原)(?:计划|方案|步骤)/u.test(text)
    || /(?:计划|方案|实施|执行)(?:确认)?授权[？?]$/u.test(text)
    || /^(?:请\s*)?(?:只|仅)(?:做)?(?:解释|说明|分析|评审|审查|总结|给出|提供|列出|制定|规划|查看|预览)/u.test(text)
    || /(?:不要|无需|不需要|暂不|暂时不|先不|不许|别)\s*(?:(?:实施|执行|动手)(?:任何(?:操作|任务)?|(?:本|该|这个)?(?:方案|计划|任务|操作))?|(?:做)?(?:任何)?(?:修改|写入|运行)(?:任何)?(?:(?:项目|程序)?(?:文件|代码|源码)|项目|程序)?)\s*(?=[，,。.!！?？；;：:]|$)/u.test(text)
    || /^(?:请\s*)?(?:不要|别|暂不|暂时不|不用|不必|无需|不需要)\s*(?:再\s*)?(?:按(?:照)?|采用|采纳)/u.test(text)
    || /(?:吗|么|可以|行不行|可行|如何)[？?]\s*$/u.test(text)
    || /(?:^|[，,。；;])\s*(?:先\s*)?不\s*(?:再\s*)?(?:修改|写入|创建|删除|运行|执行)(?:任何)?(?:项目|程序)?(?:文件|代码|命令|操作)?/u.test(text)
    || /^(?:为什么|为何|怎么|如何|是否|能否|是什么)/u.test(text)
      && !/[。!?？；;]\s*(?:请|帮我|麻烦)?[^。!?？；;]{0,16}(?:修改|修复|实施|执行|优化|更新|提交)/u.test(text);
}

const namedRecommendation = /^(?:请\s*)?(?:实施|执行)推荐\s*[：:]\s*([^\n。！？!?；;，,]{1,160})/u;

function explicitApproval(text) {
  const value = text.normalize('NFKC').replace(/\*\*(确认|授权|实施|执行)\*\*/gu, '$1').replace(/[，、,\s]/gu, '').replace(/[。.!]+$/u, '');
  if (/^(?:请)?(?:确认授权|确认|授权)?(?:实施|执行|落实)(?:下一步|上述|原|这版|该|此)(?:计划|方案|步骤)(?:确认授权|确认|授权)?$/u.test(value)) return { scope: '' };
  const steps = value.match(/^(?:请)?(?:确认授权|确认|授权)?(?:仅|只)?(?:执行|实施|落实)(第[一二三四五六七八九十\d]+(?:[-至到][一二三四五六七八九十\d]+)?步)(?:确认授权|授权)?$/u)
    || value.match(/^(?:确认|授权|确认授权)(?:仅|只)?(第?\d+(?:[-至到]\d+)?步?)(?:实施|执行|落实)(?:授权)?$/u);
  return steps ? { scope: steps[1] } : null;
}

function normalizedPlanTitle(value) {
  return String(value || '').normalize('NFKC').replace(/[\s*`「」“”]/gu, '').replace(/方案$/u, '').toLowerCase();
}

function isPlanExecutionRequest(value) {
  const text = String(value || '').trim();
  if (!text || isReadOnlyIntent(text) || /[？?]\s*$/u.test(text)) return false;
  return Boolean(explicitApproval(text)) || namedRecommendation.test(text)
    || /(?:(?:全部|都)\s*)?(?:确认|同意|授权)[，,、\s]*(?:按(?:照)?|根据)(?:(?:上(?:述|面))|以上|前述|这版)?\s*\d+\s*步(?:骤)?(?:开始)?(?:实施|执行|落实|修改|修复)/u.test(text)
    || /(?:按(?:照)?(?:以上|上述|前述|上面)\s*\d+\s*步(?:骤)?(?:开始)?(?:实施|执行|落实|修改|修复))/u.test(text)
    || /(?:按(?:照)?|采用|采纳).{0,40}(?:方案|计划|建议|推荐|第[一二三四五六七八九十\d]+(?:版|种|个)).{0,16}(?:实施|执行|落实|开工|修改|修复|动手|做|来)/u.test(text)
    || /按(?:照)?(?:你|您)(?:刚才|之前)?(?:说的|建议的|推荐的)(?:去)?(?:做|来|办|执行|实施|落实)/u.test(text)
    || /按(?:照)?(?:这个|这套|上面|之前的|刚才的|上述)(?:去)?(?:做|办|来|实施|执行|落实)/u.test(text)
    || /^(?:(?:我)?(?:确认|同意)[，,、：:\s]*)?(?:(?:现在|开始|直接)\s*)?(?:按此|按上面|按这版)?(?:实施|开工|开始执行)[。.!！\s]*$/u.test(text)
    || plansBeforeExecuting(text)
    || /^(?:好的?[,，\s]*)?(?:就|那就)?(?:这么|这样)(?:做|办|执行|实施)[。.!！\s]*$/u.test(text);
}

function isImplementationRequest(value) {
  const text = String(value || '').trim();
  if (!text || isReadOnlyIntent(text)) return false;
  return isPlanExecutionRequest(text) || implementationAction.test(text) && implementationTarget.test(text);
}

const shortAgreement = /^(?:好(?:的)?|可以|行|同意|确认|没问题|是的?|ok)[。.!！\s]*$/iu;
const refinement = /(?:补充|补上|补全|完善|细化|调整|改一下|加上).{0,28}(?:方案|计划|步骤|验收标准)|(?:方案|计划|步骤|验收标准).{0,24}(?:补充|补全|完善|细化|调整)|(?:补上|补测|补充).{0,16}(?:的验收|验收条件)|^(?:(?:这个|该)?方向|(?:这版)?方案)(?:可以|可行|没问题)(?:[，,。！!]|$)/u;
const hasExecuted = successfulWrite;
const uncertainEffect = operation => operation?.status === 'succeeded' && classifyOperationEffect(operation) === 'unknown';
const changed = message => Boolean(message?.fileChanges) || message?.operations?.some(operation => hasExecuted(operation) || uncertainEffect(operation));

function planHistory(messages) {
  return (Array.isArray(messages) ? messages : []).filter(item => ['user', 'assistant'].includes(item?.role) && !item.contextAction && !item.steering && !item.resumeCommand);
}

function isProposal(message, source) {
  if (!source || message?.role !== 'assistant' || message.pending || message.error || message.cancelled || message.resumable
    || changed(message)
    || typeof message.content !== 'string' || !message.content.trim()) return false;
  if (message.operations?.some(item => item.name === 'update_plan' && item.status === 'succeeded' && item.plan?.length)) return true;
  const statements = message.content.split(/(?<=[。！？!?])|\r?\n/u).map(line => line.trim())
    .filter(line => !/[？?]$|^(?:请|需要你)(?:先)?(?:告诉|提供|补充|说明|决定)/u.test(line));
  const body = statements.join('\n');
  const labeled = /(?:^|\n)\s*(?:(?:#{1,6}|\*\*|[-*])\s*)*(?:.{0,12}(?:方案|计划|步骤)|推荐(?:第[一二三四五六七八九十\d]+版)?)(?:\*\*)?(?:[：:]|\s*$)/mu.test(body);
  const ordered = /(?:^|\n)\s*(?:\d+[.)、]|第[一二三四五六七八九十]+步)|先.{1,70}(?:然后|再|最后)/u.test(body);
  const hasAction = /(?:修改|修复|增加|补充|调整|替换|整理|编写|新增|写入|创建|实现|接入|更新|删除|保存|部署|发布|运行|执行|测试|验证|核对|配置|构建|统一)/u.test(body);
  const recommendationHeader = body.split(/\r?\n/u).some(line => line.includes('|')
    && line.includes('优先级') && /(?:代码)?评审发现/u.test(line) && /(?:修复)?建议/u.test(line));
  const acceptancePlan = /(?:验收|验证|回归|测试).{0,32}(?:用例|条件|步骤|标准|场景)/u.test(body);
  const structuredReview = recommendationHeader && acceptancePlan;
  return hasAction && (labeled || ordered && (message.mode === 'plan' || source.mode === 'plan') || structuredReview);
}

function findPlanProposal(messages = [], reference) {
  if (!reference && messages.findLast(item => ['user', 'assistant'].includes(item?.role) && !item.contextAction)?.steering) return null;
  const history = planHistory(messages);
  const index = reference ? history.findIndex(item => item.id === reference.messageId) : history.length - 1;
  if (index < 1 || history[index]?.role !== 'assistant') return null;
  // A referenced proposal cannot replay effects already completed after it.
  if (history.slice(index + 1).some(item => item.role === 'assistant' && changed(item))) return null;
  function locate(position) {
    const answer = history[position];
    const sourceIndex = history.findLastIndex((item, at) => at < position && item.role === 'user');
    if (sourceIndex < 0 || !answer || changed(answer)) return null;
    const source = history[sourceIndex], text = String(source.content || '').trim();
    const prior = sourceIndex - 1;
    const approves = isPlanExecutionRequest(text) || shortAgreement.test(text);
    const refines = refinement.test(text) || source.mode === 'plan' && source.replyTo?.messageId === history[prior]?.id;
    const lookup = /^(?:(?:请|麻烦|帮我|我|我们)\s*)*(?:(?:先|再|只|仅)\s*)*(?:查看|查询|检查|核对|解释|说明|进度|状态)/u.test(text);
    // An unexecuted confirmation keeps the approved proposal, even if the reply repeats a plan.
    if (approves || lookup) return prior > 0 ? locate(prior) : null;
    if (CONTINUE_PROMPT.test(text)) {
      if (!isProposal(answer, source) || prior < 1) return null;
      let originalIndex = sourceIndex - 2;
      while (originalIndex >= 2 && CONTINUE_PROMPT.test(String(history[originalIndex].content || '').trim())) originalIndex -= 2;
      return { proposal: answer, sourceIndex: originalIndex, continued: true };
    }
    if (!isProposal(answer, source)) return null;
    const earlier = refines && prior > 0 ? locate(prior) : null;
    return { proposal: answer, sourceIndex: earlier?.sourceIndex ?? sourceIndex, continued: earlier?.continued || false };
  }
  const found = locate(index);
  if (!found) return null;
  const { proposal, sourceIndex, continued } = found;
  const source = history[sourceIndex];
  const supplements = messages.slice(messages.indexOf(source) + 1, messages.indexOf(proposal))
    .filter(item => item?.role === 'user' && !item.contextAction && !item.resumeCommand && (!item.steering || item.steering.status === 'accepted'));
  if (proposal !== history[index]) supplements.push(...history.slice(history.indexOf(proposal) + 1, index).filter(item => item.role === 'user'));
  const completedOperations = continued ? history.slice(sourceIndex + 1, index)
    .filter(item => item?.role === 'assistant').flatMap(item => item.operations || []).filter(hasExecuted)
    .map(operation => ({ name: operation.name, path: typeof operation.path === 'string' ? operation.path : '' })) : [];
  return { proposal, source, supplements, continued, completedOperations };
}

function asksToStart(content) {
  const last = String(content || '').trim().replace(/\*\*/gu, '').split(/[。.!！\n]/u).at(-1)?.trim() || '';
  return /^(?:请问[，,\s]*)?(?:我|我们|你)?(?:(?:现在|接下来|可以|是否|要不要|要|确认|按此方案|按这版方案)\s*)*(?:开始(?:实施|执行|修改|修复|写入|动手)|开工|动手|按(?:此|这版|上面|上述)(?:方案|计划)(?:实施|执行|修改))(?:(?:这版|当前|这个)?(?:方案|计划|任务|文件))?(?:可以|行不行)?(?:吗|么|呢)?[？?]$/u.test(last);
}

function resolvePlanTurn(prompt, mode, messages, replyTo, { queued = false, explicitPlanMode = mode === 'plan' } = {}) {
  const text = String(prompt || '').trim();
  if (explicitPlanMode || waitsForImplementationApproval(text) || isPlanDraftRequest(text)) return { kind: 'plan' };
  if (!text || plansBeforeExecuting(text)) return null;
  const agrees = shortAgreement.test(text);
  const confirms = isPlanExecutionRequest(text);
  if (mode === 'plan' && !confirms && !agrees) return { kind: 'plan' };
  const clarifies = refinement.test(text);
  const reviewQuestion = /[？?]$/u.test(text);
  if (!(agrees || confirms || clarifies || reviewQuestion)) return null;
  const plan = findPlanProposal(messages, replyTo);
  const latestProposal = replyTo && agrees ? findPlanProposal(messages)?.proposal : plan?.proposal;
  const answersStartQuestion = agrees && plan?.proposal === latestProposal && asksToStart(latestProposal?.content);
  if (confirms || answersStartQuestion) {
    const title = normalizedPlanTitle(text.match(namedRecommendation)?.[1]);
    const matches = !title || normalizedPlanTitle(plan?.proposal?.content).includes(title);
    return plan && !queued && matches ? { kind: 'confirmed', ...plan, scope: explicitApproval(text)?.scope || '' } : { kind: 'clarify' };
  }
  if (plan) return { kind: 'plan', proposal: plan.proposal };
  return agrees ? { kind: 'read-only' } : null;
}

function checkpointReplyReference(reference, messages) {
  if (typeof reference?.excerpt !== 'string' || !Array.isArray(messages)) return reference;
  const quoted = messages.find(message => message?.id === reference.messageId && message.role === reference.role);
  if (typeof quoted?.content !== 'string') return reference;
  // The renderer truncates after trimming, while storage also trims the
  // truncated excerpt. Recover its original form only from the same quote.
  const excerpt = quoted.content.replace(/\s+/gu, ' ').trim().slice(0, 180);
  return excerpt !== reference.excerpt && excerpt.trimEnd() === reference.excerpt ? { ...reference, excerpt } : reference;
}

function continuationSource(prompt, messages, resumeMessageId) {
  const explicit = resumeMessageId !== undefined;
  if (!Array.isArray(messages) || (!explicit && !CONTINUE_PROMPT.test(String(prompt || '').trim()))) return null;
  const interrupted = messages.at(-1);
  if (interrupted?.role !== 'assistant' || interrupted.pending || interrupted.contextAction) return null;
  const permissionHandoffContinuation = !explicit && !interruptedAssistant(interrupted) && permissionHandoff(interrupted);
  if (!interruptedAssistant(interrupted) && !permissionHandoffContinuation) return null;
  if (explicit && (typeof resumeMessageId !== 'string' || !resumeMessageId || resumeMessageId !== interrupted.id || !interruptedAssistant(interrupted))) return null;
  const sourceIndex = messages.findLastIndex((item, index) => index < messages.length - 1 && item?.role === 'user'
    && !item.steering && !item.contextAction && !item.resumeCommand && !CONTINUE_PROMPT.test(String(item.content || '').trim()));
  const source = messages[sourceIndex];
  const task = String(source?.content || '').trim() || (hasVideoAttachments(source?.attachments) ? DEFAULT_VIDEO_PROMPT
    : source?.images?.length ? '请描述这些图片。' : source?.attachments?.length || source?.fileContext ? '请查看这些附件。' : '');
  const implementationRequest = isImplementationRequest(task);
  if (!task || permissionHandoffContinuation && !implementationRequest) return null;
  const mode = permissionHandoffContinuation ? (source.mode === 'office' ? 'office' : 'code')
    : [interrupted.mode, source.mode].find(value => WORK_MODES.has(value)) || 'answer';
  return { source, interrupted, task, mode, interruptions: messages.slice(sourceIndex + 1).filter(interruptedAssistant),
    ...(permissionHandoffContinuation ? { permissionHandoff: true } : {}) };
}

module.exports = { checkpointReplyReference, continuationSource, findPlanProposal, isContinuationCommand, isImplementationRequest, isPlanExecutionRequest, isReadOnlyIntent, isTextOnlyIntent, resolvePlanTurn, waitsForImplementationApproval };
