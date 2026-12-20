const chinese = value => {
  const text = String(value || '').normalize('NFKC').replace(/https?:\/\/[^\s，。；]+|[A-Za-z][A-Za-z0-9_.:/+-]*/gu, '')
    .replace(/[\x00-\x1f\x7f]/gu, ' ').replace(/\s+/gu, ' ').replace(/^[、，。:：　]+|[、，。:：　]+$/gu, '').trim();
  return /\p{Script=Han}/u.test(text) ? text : '';
};
export const skillDisplayName = skill => (chinese(skill?.displayName) || chinese(skill?.name) || chinese(String(skill?.description || '').split(/[。；\n]/u, 1)[0]) || '未提供中文名称的技能').slice(0, 38);
export const skillDisplayDescription = skill => chinese(skill?.shortDescription) || chinese(skill?.description) || '本机技能说明';
