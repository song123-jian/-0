import modeDefinitions from '../../electron/model-modes.cjs';

const { MODEL_MODES, modeField, credentialField, modeRoutingError, singleModeDirectMode, effectiveModelMode } = modeDefinitions;
export { MODEL_MODES, modeRoutingError, singleModeDirectMode, effectiveModelMode };

export function chatModelMode(value) {
  return MODEL_MODES.some((mode) => mode.id === value) ? value : 'main';
}

export function configuredConnectionModels(state, mode = 'main') {
  const field = modeField(mode, 'models');
  if (state?.connection) return Array.isArray(state.connection[field]) ? state.connection[field] : [];
  return mode === 'main' && state?.model ? [state.model] : [];
}

export function connectionModels(state, mode = 'main') {
  const models = configuredConnectionModels(state, mode);
  const connection = state?.connection;
  if (connection?.directory || mode !== 'main' || !connection?.baseUrl || connection.subagentBaseUrl !== connection.baseUrl || !connection.subagentModel || connection.subagentModel === connection.model) return models;
  return models.filter((model) => model !== connection.subagentModel);
}

// Old chats could store the actual selection on user turns only.
function previousSelection(chat) {
  if (chat?.model || chat?.modelSelection) return null;
  return chat?.messages?.findLast(item => item.role === 'user' && item.model && item.modelMode);
}

export function chatModel(state, chat, mode = chatModelMode(chat?.modelMode)) {
  const models = connectionModels(state, mode);
  const field = modeField(mode, 'model');
  const last = previousSelection(chat);
  const candidates = [chatModelMode(chat?.modelMode) === mode && chat?.model, chat?.modelSelections?.[mode],
    last?.modelMode === mode && last.model, state?.connection?.[field]];
  return candidates.find((model) => models.includes(model)) || models[0] || '';
}

export function modelModeError(state, mode) {
  const label = MODEL_MODES.find((item) => item.id === mode)?.label || '所选模型';
  const routeError = modeRoutingError(state?.connection, mode);
  if (routeError) return routeError;
  const credential = credentialField(mode), model = state?.connection?.[modeField(mode, 'model')];
  if (!configuredConnectionModels(state, mode).length || state?.connection?.[credential] === false || mode !== 'main' && !model) return `${label}尚未配置完整，请在“模型与连接”中配置对应模型和 API Key。`;
  return '';
}

export function preferredModelMode(state, chat, preserve = false) {
  const fallback = state?.connection?.directory?.defaultMode;
  if (fallback && !preserve && !chat?.modelSelection && !chat?.messages?.length && !chat?.model) return fallback;
  return chatModelMode(previousSelection(chat)?.modelMode || chat?.modelMode);
}

export function availableModelMode(state, preferred, automatic) {
  const mode = effectiveModelMode(state?.connection, preferred);
  if (!automatic || !modelModeError(state, mode)) return mode;
  return MODEL_MODES.find(item => !modelModeError(state, item.id))?.id || mode;
}

export function resolveChatModel(state, selection, { preserve = false, chat = selection } = {}) {
  const automatic = selection?.modelSelection === 'auto' || (!selection?.modelSelection && !!state?.connection?.architectureRoutingEnabled);
  const mode = availableModelMode(state, preferredModelMode(state, selection, preserve), automatic);
  const models = connectionModels(state, mode);
  const model = selection?.modelMode === mode && models.includes(selection.model) ? selection.model : chatModel(state, chat, mode);
  const error = modelModeError(state, mode) || (!models.includes(model) ? '所选模型已不在当前连接中，请重新选择。' : '');
  return { mode, model, automatic, error };
}

export function replaceModelList(connection, fetched, mode = 'main') {
  const models = [...new Set(fetched)];
  if (!models.length) throw new Error('服务返回的模型列表为空。');
  if (mode !== 'main') {
    const modelField = modeField(mode, 'model'), modelsField = modeField(mode, 'models');
    const endpointField = modeField(mode, 'baseUrl');
    const separate = connection[endpointField] && connection.baseUrl && connection[endpointField] !== connection.baseUrl;
    const current = connection[modelField] || (mode === 'subagent' && !separate ? connection.model : '');
    return { ...connection, [modelsField]: models, [modelField]: models.includes(current) ? current : models[0] };
  }
  const model = models.includes(connection.model) ? connection.model : models[0];
  const separate = connection.subagentBaseUrl && connection.baseUrl && connection.subagentBaseUrl !== connection.baseUrl;
  const childModels = Array.isArray(connection.subagentModels) ? connection.subagentModels : models;
  const subagentModel = !connection.subagentModel ? '' : separate ? (childModels.includes(connection.subagentModel) ? connection.subagentModel : childModels[0] || '') : (models.includes(connection.subagentModel) ? connection.subagentModel : model);
  return { models, model, subagentModel, ...(Array.isArray(connection.subagentModels) ? { subagentModels: childModels } : {}) };
}
