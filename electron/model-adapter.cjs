const { reasoningSupport, compatibleEffort, modelCapability, protocolAllowsEffort } = require('./model-capabilities.cjs');

function reasoningAdaptation(error, requested) {
  const support = reasoningSupport(error, requested);
  if (!support) return null;
  return support.supported ? { effort: compatibleEffort(requested, support) } : { omit: true };
}

function rejectsNativeTools(error) {
  if (![400, 422].includes(error?.httpStatus)) return false;
  const detail = String(error.providerDetail || '');
  return /\b(?:does not support|doesn't support|unsupported|unrecognized|unknown)\s+(?:native\s+)?(?:parameters?\s*[:=]?\s*)?["']?(?:tools|tool_choice|parallel_tool_calls|tool calling|function calling)\b/i.test(detail)
    || /\b(?:tools|tool_choice|parallel_tool_calls|tool calling|function calling)["']?\s+(?:(?:is|are)\s+)?(?:not supported|unsupported|not available)\b/i.test(detail)
    || /\brequires\s+(?:the\s+)?Responses(?:\s+API)?\s+for\s+(?:native\s+)?tool\s+calls?\b[\s.,;:]+(?:this|the)\s+account\s+only\s+supports\s+Chat\s+Completions\b/i.test(detail);
}

// Request-local state: explicit saved choices and credentials are never mutated.
function createModelAdapter(connection, { hasTools = false } = {}) {
  const automatic = connection.toolProtocol !== 'json' && (!connection.apiProtocol || connection.apiProtocol === 'chat');
  let protocol = connection.toolProtocol === 'json' ? 'json' : 'native';
  const capability = connection.capabilities?.get(connection.endpoint, connection.model) || modelCapability(connection.endpoint, connection.model);
  const wireEffort = value => protocolAllowsEffort(connection.apiProtocol, value) ? value : '';
  let effort = wireEffort(compatibleEffort(connection.reasoning_effort || '', capability)), reasoningAdapted = false, toolsAdapted = false;
  return {
    get toolProtocol() { return hasTools ? protocol : 'none'; },
    get reasoningEffort() { return effort; },
    get reasoningAdapted() { return reasoningAdapted; },
    accepted() {
      if (!effort) return;
      const current = connection.capabilities?.get(connection.endpoint, connection.model);
      if (current && !current.complete) connection.capabilities.record(connection.endpoint, connection.model, { supported: true, efforts: [...current.efforts, effort], complete: false });
    },
    adapt(error, { allowToolFallback = false, claim = () => true } = {}) {
      const next = !reasoningAdapted && reasoningAdaptation(error, effort);
      if (next && claim('reasoning')) {
        connection.capabilities?.record(connection.endpoint, connection.model, reasoningSupport(error, effort));
        const from = effort; effort = next.omit ? '' : wireEffort(next.effort); reasoningAdapted = true;
        return { type: 'reasoning', from, to: effort };
      }
      if (automatic && hasTools && protocol === 'native' && !toolsAdapted && allowToolFallback && rejectsNativeTools(error) && claim('tools')) {
        protocol = 'json'; toolsAdapted = true;
        return { type: 'tools', from: 'native', to: 'json' };
      }
      return null;
    },
  };
}

module.exports = { createModelAdapter, reasoningAdaptation, rejectsNativeTools };
