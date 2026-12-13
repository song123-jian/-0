import React, { useEffect, useRef, useState } from 'react';
import './workbench-help-dialog.css';

const headings = {
  'help-docs': '工作台文档', 'help-news': '新功能', 'help-feedback': '反馈',
  'help-trace': '性能跟踪', 'help-update': '检查工作台更新',
};
const updateMessages = {
  available: '有更新可用。请从发布页获取适用的 Windows 安装包。',
  current: '本机已安装当前正式版本。',
  ahead: '本机版本高于当前公开版本。',
};

const workflowGuide = [
  {
    id: 'create',
    title: '创建任务',
    prompt: '选一个场景或直接说明成果，再添加参考资料。',
    steps: [
      '从侧栏点「新聊天」。要操作某个项目时，先在侧栏选中项目，或从「文件 → 打开文件夹」添加项目。核对输入框旁显示的任务归属。',
      '从首页选「日常办公」「代码开发」等场景。场景可能打开对应的产物流程、填入提示词或进入相关工具。也可以直接输入自然语言需求。',
      '写清目标、输入资料、交付格式和验收条件。例如「根据附件里的销售表按地区汇总，生成可编辑的 XLSX，核对各地区与总计是否一致」。',
      '通过输入框左下角的加号添加文件、图片或项目上下文，也可拖入文件。核对附件名、提取提示、模型和权限，再发送。复杂任务可在加号菜单选择计划模式。',
    ],
  },
  {
    id: 'manage',
    title: '管理任务',
    prompt: '按状态找任务，打开原对话继续。',
    steps: [
      '侧栏「最近」可直接重开任务。要浏览完整列表，点击侧栏上方铃铛图标「查看任务与未读聊天」。',
      '用「项目范围」切换当前项目或所有项目，再用「任务状态」筛选运行中、待处理、排队中、已回复、未发送或未读。常用的等待批准、待回复或可继续任务也能用「待处理」直接筛选。输入关键词可搜索标题及消息内容。',
      '点击任务标题回到原对话。按界面提示处理等待批准或等待回复的任务，暂停后点「恢复任务」，已停止且可续接时点「继续」。也可以在同一对话发送下一条需求。',
      '需要查看归档时，点「已归档聊天」。恢复后从原对话继续，已有产物也可从列表中的「查看结果」进入。',
    ],
  },
  {
    id: 'conversation',
    title: '推进对话',
    prompt: '可以追问、补充资料，或从顶栏查看已有结果。',
    steps: [
      '在原任务的输入框补充或追问，例如「保留原表，再加一张按月份汇总的图表」。运行时，「提交运行中补充」用于当前任务，「加入待发送队列」等当前回复结束后再发送。',
      '通过加号或拖放添加文件。先展开附件核对文件名和提取状态。附件随本次消息发送，发出前可移除。正文提取失败时可改用可读取的格式或粘贴相关片段。',
      '在聊天顶部点「聊天选项」打开当前对话菜单，按需选择可用的管理操作。点「聊天摘要」回看输出、来源和子智能体记录，并可跳转到对应消息。',
      '任务已有产物时点「结果」查看产物与变更。点「打开第三工作台」显示右侧网页和工具，用完后点「隐藏第三工作台」收起并回到输入框继续追问。文件和终端操作依照当前任务权限。',
    ],
  },
  {
    id: 'results',
    title: '检查和交付结果',
    steps: [
      '点聊天顶栏的「结果」，在右侧「产物」中选择文件并查看预览。按类型核对内容，表格可抽查列名、关键值和合计。',
      '点「全部文件」浏览当前工作区，检查关联文件和保存位置。回到「变更」选择一轮，查看新增、修改或删除的文件及可用的差异。',
      '从预览打开原文件或点「另存为」保存副本。需要继续使用时可把产物作为附件带回对话。导出后从目标目录重开核对。',
    ],
  },
  {
    id: 'team',
    title: '团队协作',
    steps: [
      '点击左侧「团队任务」，用管理员签发的成员凭据登录。负责人先建项目、添加成员，再填写任务并指派。',
      '成员在项目中按状态筛选和重新打开任务。点「在聊天中处理」后核对并补充草稿，再决定何时发送。执行期间会重新核对当前指派，任务在写入前被重新指派时，原执行会停止且不会写入文件。',
      '完成工作后回到原团队任务，点「提交成果」选择文件。负责人可以下载各版成果、填写意见后退回，或通过审批。退回后成员从原任务继续。',
    ],
  },
];

export function WorkflowGuidePrompt({ section, onOpen, onDismiss }) {
  const guide = workflowGuide.find(({ id }) => id === section);
  return <aside className="workflow-guide-prompt" aria-label={guide.title + '提示'}>
    <p>{guide.prompt}</p>
    <div className="workflow-guide-prompt-actions">
      <button type="button" className="secondary-button" aria-label={'查看' + guide.title + '步骤'} onClick={onOpen}>查看步骤</button>
      <button type="button" className="workflow-guide-skip" aria-label={'跳过' + guide.title + '提示'} onClick={event => onDismiss(event.currentTarget)}>跳过</button>
    </div>
  </aside>;
}

export function WorkbenchHelpDialog({ action, guideSection, version, onClose }) {
  const dialog = useRef(null);
  const [update, setUpdate] = useState(null);
  const [trace, setTrace] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (operation, apply) => {
    setBusy(true);
    setError('');
    try { const result = await operation(); apply?.(result); }
    catch (failure) { setError(String(failure.message || failure).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(false); }
  };
  const close = () => { dialog.current.close(); onClose(); };
  const refreshUpdate = () => run(window.scodex.checkWorkbenchUpdate, setUpdate);
  useEffect(() => {
    dialog.current.showModal();
    if (action === 'help-update') void refreshUpdate();
    if (action === 'help-trace') void run(window.scodex.getPerformanceTrace, setTrace);
  }, [action]);
  useEffect(() => {
    if (!trace?.recording || busy) return undefined;
    let active = true;
    const timer = setInterval(() => {
      window.scodex.getPerformanceTrace().then(result => { if (active) setTrace(result); }).catch(() => {});
    }, 1000);
    return () => { active = false; clearInterval(timer); };
  }, [trace?.recording, busy]);

  return <dialog ref={dialog} className="workbench-help-dialog" aria-labelledby="workbench-help-title" onCancel={event => { event.preventDefault(); close(); }}>
    <header><h2 id="workbench-help-title">{headings[action]}</h2><button className="secondary-button" autoFocus onClick={close}>关闭</button></header>
    {action === 'help-docs' && <div className="workbench-help-guide">
      {workflowGuide.map(({ id, title, steps }, index) => <details key={id} open={guideSection ? id === guideSection : index === 0}>
        <summary>{title}</summary>
        <ol>{steps.map(step => <li key={step}>{step}</li>)}</ol>
      </details>)}
      <details>
        <summary>权限与快捷键</summary>
        <p>在「编辑 → 设置 → 常规」核对默认权限。切换项目后，文件、终端和对话均按当前项目处理。</p>
        <p>在设置中打开「键盘快捷键」，按命令名称或组合键搜索和修改。</p>
      </details>
    </div>}
    {action === 'help-news' && <>
      <p>工作台 {version}</p>
      <ul><li>外观可分别保存浅色和深色主题、界面字体和代码字体。</li><li>摘要可生成文档、演示文稿、电子表格和站点，并核对成品归属。</li><li>浏览器可管理历史、下载记录、扩展和逐网站的工具权限。</li></ul>
      <button className="secondary-button" disabled={busy} onClick={() => run(() => window.scodex.openWorkbenchHelpLink('releases'))}>查看发布记录</button>
    </>}
    {action === 'help-feedback' && <>
      <p>在 Scodex 项目问题页报告问题。请提供工作台版本和可复现的操作步骤。</p>
      <button className="secondary-button" disabled={busy} onClick={() => run(() => window.scodex.openWorkbenchHelpLink('issues'))}>打开项目问题页</button>
    </>}
    {action === 'help-update' && <>
      <dl><dt>本机版本</dt><dd>{version}</dd><dt>公开正式版本</dt><dd>{update?.publishedVersion || '—'}</dd></dl>
      <p role="status">{busy ? '正在检查…' : update ? updateMessages[update.status] : ''}</p>
      <div className="workbench-help-actions"><button className="secondary-button" disabled={busy} onClick={refreshUpdate}>重新检查</button><button className="secondary-button" disabled={busy} onClick={() => run(() => window.scodex.openWorkbenchHelpLink('releases'))}>打开发布页</button></div>
    </>}
    {action === 'help-trace' && <>
      <p>记录工作台进程的性能事件，最长 60 秒。停止后保存到本机，可在 Perfetto 中打开。</p>
      <p role="status">{trace?.recording ? '正在跟踪' : trace?.latest ? '已保存：' + trace.latest : '尚无跟踪文件'}</p>
      <div className="workbench-help-actions">
        <button className="primary-button" disabled={busy || !trace} onClick={() => run(trace.recording ? window.scodex.stopPerformanceTrace : window.scodex.startPerformanceTrace, setTrace)}>{trace?.recording ? '停止并保存' : '开始跟踪'}</button>
        <button className="secondary-button" disabled={busy || !trace?.latest} onClick={() => run(window.scodex.openPerformanceTraces)}>打开跟踪文件夹</button>
      </div>
    </>}
    {(error || trace?.error) && <p role="alert">{error || trace.error}</p>}
  </dialog>;
}
