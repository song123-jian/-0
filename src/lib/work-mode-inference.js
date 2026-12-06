import chatContinuation from '../../electron/chat-continuation.cjs';
const { isPlanExecutionRequest, isReadOnlyIntent, isTextOnlyIntent, waitsForImplementationApproval } = chatContinuation;

export function inferWorkMode(content, hasAttachment = false) {
  const value = String(content || '').toLocaleLowerCase();
  if (isTextOnlyIntent(value)) return 'answer';
  if (waitsForImplementationApproval(value)) return 'plan';
  if (isReadOnlyIntent(value)) return /(?:计划|规划|方案|步骤)/u.test(value) ? 'plan' : 'answer';
  if (isPlanExecutionRequest(value)) return 'code';
  if (/^(?:请)?(?:给出|制定|设计|列出).{0,30}(?:方案|计划|步骤)/u.test(value) && !/按.{0,40}(?:方案|计划|建议).{0,16}(?:实施|执行|落实)/u.test(value)) return 'plan';
  if (/按.{0,40}(?:方案|计划|建议).{0,16}(?:实施|执行|落实)|(?:请|直接|开始|继续|现在)(?:立即|直接|继续)?(?:实施|执行|落实|修复)|(?:修复|修改|开发|实现|优化).{0,40}(?:程序|代码|项目|文件|功能|界面|异常)/u.test(value)) return 'code';
  const questionOnly = /^(?:为什么|为何|怎么|如何|是否|能否|是什么)[^。!?？]*(?:[?？]|$)/u.test(value);
  if (!questionOnly && /(?:增加|添加|补充|移动|移到|放置|放在|放到|配置|接入).{0,40}(?:程序|代码|项目|文件|功能|界面|主题|颜色|配色|图标|菜单|按钮|布局|页面|模块|源码|单据|工作流)/u.test(value)) return 'code';
  if (/(代码|编程|程序|脚本|函数|接口|bug|报错|重构|typescript|javascript|python|css|html|code)/i.test(value)) return 'code';
  if (/(表格|电子表格|excel|xlsx|csv|数据透视|单元格|统计|公式)/i.test(value)) return 'office';
  if (/(计划|规划|方案|步骤|排期|拆解|路线图|里程碑)/i.test(value)) return 'plan';
  return hasAttachment ? 'answer' : 'answer';
}
