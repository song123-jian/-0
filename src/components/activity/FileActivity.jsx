import React from 'react';
import { BookOpen, FolderOpen, Globe, Image, LoaderCircle } from 'lucide-react';

const readIcons = { 目录: FolderOpen, 网页: Globe, 图片: Image };

export function FileActivity({ operation, read, active, onOpenFile }) {
  const { caption, targets, subject } = read;
  const running = active && operation.status === 'running';
  const Icon = running ? LoaderCircle : readIcons[subject] || BookOpen;
  return <div className={'activity-files ' + operation.status} data-operation-name={operation.name}>
    {(targets.length ? targets : [null]).map((target, index) =>
      <div className="activity-line" key={index}>
        <Icon size={14} className={running ? 'spin' : undefined} aria-hidden="true" />
        <span className="activity-label">{caption}</span>
        {target?.path && onOpenFile
          ? <button className="activity-file-link" type="button" title={target.text} onClick={() => onOpenFile(target.path)}>{target.text}</button>
          : target && <span className="activity-target" title={target.text}>{target.text}</span>}
      </div>)}
    {operation.incompleteRead && <div className="activity-line activity-warning">部分文件读取未完成</div>}
  </div>;
}
