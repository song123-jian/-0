function unsentComposerDraft(chat) {
  if (!chat?.draft?.trim() && !chat?.goal?.trim()) return undefined;
  const { draft, goal, projectId, mode, planMode, reasoningEffort, model, modelMode, modelSelection,
    modelArchitecture, draftOutputKind, teamTask } = chat;
  return { text: draft || '', goal, projectId, mode, planMode, reasoningEffort, model, modelMode,
    modelSelection, modelArchitecture, draftOutputKind, teamTask };
}

// All local history writes must use the live editor, even when an earlier draft was loaded from disk.
export function libraryWithComposerDraft(library, chat) {
  return library && { ...library, composerDraft: unsentComposerDraft(chat) };
}

// Keep project drafts transient while their composer materials remain in memory.
export function switchWorkspaceDraft(drafts, current, projectId, hasMaterials = false) {
  if (current && (current.draft?.trim() || current.goal?.trim() || current.teamTask || hasMaterials)) drafts.set(current.projectId || '', current);
  const key = projectId || '';
  const next = drafts.get(key) || null;
  drafts.delete(key);
  return next;
}
