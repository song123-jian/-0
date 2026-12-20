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
