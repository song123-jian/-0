export function canUseSkill(preferences, skill) {
  return Boolean(skill && preferences.skillsEnabled && !preferences.disabledSkillIds?.includes(skill.id)
    && !skill.metadataIssue
    && (preferences.pluginsEnabled !== false || skill.originScope !== 'plugin'));
}
