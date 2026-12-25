'use strict';

const { isImplementationRequest, isPlanExecutionRequest, isReadOnlyIntent } = require('./chat-continuation.cjs');

// Match a standalone request for a file, keeping quoted or chat-only Markdown prompts out.
const supplementaryArtifactRequest = /^(?:(?:请|帮我|麻烦)\s*)?(?:继续(?:当前|本次|这个)任务[，,、：:\s]+)?(?:再\s*)?补(?:写|充)?\s*(?:一份|一个|一张)\s*(?:Markdown|DOCX|PPTX|PDF|XLSX|CSV|TSV)\s*(?:文件|文档|说明|报告|表格|简报|演示文稿|摘要)?[。.!！]?$/iu;

function isClearlyReadOnlyRequest(prompt, mode, continuation = null, planTurn = null) {
  if (mode === 'plan') return true;
  if (planTurn) return planTurn.kind !== 'confirmed';
  const text = String(continuation?.task || prompt || '').trim();
  if (!text) return false;
  if (isReadOnlyIntent(text)) return true;
  if (isPlanExecutionRequest(text)) return false;
  if (isImplementationRequest(text) || supplementaryArtifactRequest.test(text)) return false;
  if (mode === 'answer' && /^(?:请\s*)?(?:继续\s*)?(?:查看|检查|分析|描述|总结)\s*(?:之前|此前|刚才|先前)(?:已|已经)?(?:上传|附加|选择)的(?:图片|图像|附件|文件)[。.!！]?$/u.test(text)) return true;
  const action = /(?:修改|修复|实现|实施|新增|删除|写入|保存|创建|构建|打包|安装|替换|运行|执行|部署|上传|发送|提交|接手|继续完成|优化|调整|更新|修正|改进|开发|制作|生成|完成(?:剩余|本轮|当前|这个|程序|项目|任务))/u;
  if (/^(?:为什么|为何|怎么|如何|是否|能否|是什么)/u.test(text) && !/[。!?？；;]\s*(?:请|帮我|麻烦)?[^。!?？；;]{0,16}(?:修改|修复|实施|执行|优化|更新|提交)/u.test(text)) return true;
  if (action.test(text)) return false;
  return mode === 'answer' || /(?:解释|说明|分析|评估|总结|查看|检查|审查|评审|对比|列出|建议|是什么|为什么|为何|怎么|如何|吗[？?]?|[？?])/u.test(text);
}

function requiresToolExecution(prompt, mode, planTurn = null) {
  if (isClearlyReadOnlyRequest(prompt, mode, null, planTurn)) return false;
  if (planTurn?.kind === 'confirmed') return true;
  const text = String(prompt || '').trim();
  if (isImplementationRequest(text) || supplementaryArtifactRequest.test(text)) return true;
  if (/^(?:(?:请|帮我|麻烦|现在|直接|开始|继续)\s*)*(?:运行|执行)(?:一下)?(?:命令|指令)/u.test(text)) return true;
  if (/^(?:有个|有一个|这个|这里有个)问题需要修复(?:[，。；、：:\s]|$)/u.test(text)) return true;
  return /按.{0,40}(?:计划|方案|建议).{0,16}(?:实施|执行|落实)|(?:实施|执行|落实).{0,24}(?:计划|方案|建议)|(?:请|帮我|开始|继续|直接)\s*(?:实施|执行|落实|修复|修改|写入|构建|安装)|(?:修复|修改|实现|实施|落实|新增|删除|写入|保存|创建|构建|打包|安装|替换|运行|执行|优化|调整|更新|修正|改进|开发).{0,48}(?:程序|代码|文件|配置|脚本|功能|版本|包|项目|模块|界面|工作流|测试|错误|异常)|^(?:修复|实施|执行|落实|构建|安装)(?:[。.!！]|$)/u.test(text);
}

// Execution-only requests need real command evidence, not an unrelated file mutation.
// Ambiguous or mixed requests keep the stronger write requirement.
function toolActionRequirement(prompt, mode, planTurn = null) {
  if (!requiresToolExecution(prompt, mode, planTurn) || planTurn?.kind === 'confirmed') return 'write';
  const text = String(prompt || '').trim();
  if (isPlanExecutionRequest(text)
    || /(?:修复|修改|实现|实施|落实|新增|增加|添加|补充|追加|删除|写入|保存|创建|构建|打包|安装|替换|部署|上传|发送|提交|优化|调整|更新|修正|改进|开发|制作|生成|移动|重构)/u.test(text)) return 'write';
  if (/^(?:(?:请|帮我|麻烦|现在|直接|开始|继续)\s*)*(?:运行|执行)(?:一下)?(?:命令|指令)/u.test(text)) return 'command';
  return /(?:运行|执行|重跑|复测).{0,32}(?:测试|语法检查|类型检查|回归|核验|校验|验证)/u.test(text) ? 'verify' : 'write';
}

module.exports = { isClearlyReadOnlyRequest, requiresToolExecution, toolActionRequirement };
