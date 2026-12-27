'use strict';

// This classifies evidence. It never grants permission to execute a tool.
const READ_TOOLS = new Set([
  'list_directory', 'read_file', 'read_files', 'preview_file_moves', 'search_text', 'update_plan', 'skill_search', 'skill_open', 'skill_list', 'skill_read',
  'artifact_read', 'spreadsheet_read', 'image_read', 'desktop_list_windows', 'desktop_inspect', 'desktop_screenshot',
  'browser_tabs', 'browser_open', 'browser_search', 'browser_snapshot', 'browser_scroll', 'browser_screenshot', 'browser_close', 'browser_cdp_events', 'browser_webmcp_tools',
  'external_browser_tabs', 'external_browser_snapshot', 'external_browser_screenshot',
  'service_list', 'service_logs', 'task_list', 'task_read', 'task_wait', 'subagent_start', 'subagent_list', 'subagent_read', 'subagent_wait',
  'subagent_message', 'subagent_followup', 'subagent_resume', 'subagent_cancel', 'request_model_assistance', 'request_user_input', 'register_implementation_plan', 'goal_finish',
]);
const NON_MUTATING_OPERATIONS = new Set([
  'confirm_implementation', '识别项目源码', 'architecture_route', 'model_adapter', 'network_transport', 'context_compression',
  'skill_applied', 'skill_verified', 'skill_read_instruction', 'skill_verification_pending',
  'network_retry', 'model_failover', 'model_failover_probe', 'response_continue', 'context_compaction', 'task_resume', 'candidate_scores_reused', 'model_quality_warning',
  'executor_switch', 'skill_use', 'connection_probe', 'ownership_review', 'independent_synthesis',
]);
const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'move_files', 'artifact_write', 'artifact_patch', 'artifact_image', 'spreadsheet_edit', 'image_edit',
  'service_start', 'service_stop', 'desktop_click', 'desktop_drag', 'desktop_element', 'desktop_key', 'desktop_type',
  'browser_click', 'browser_fill', 'browser_press_key', 'external_browser_click', 'external_browser_fill',
]);
const commandOf = operation => String(operation?.command || operation?.args?.command || operation?.detail || '').trim();

function commandEffect(command) {
  if (!command || /\$\(|`|[{}<>]/u.test(command)) return 'unknown';
  // Split unquoted pipelines and compound commands. A read at the start cannot hide a write.
  const parts = command.match(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^;&|\r\n"'])+/gu);
  if (!parts?.length) return 'unknown';
  const effects = parts.map(part => {
    const value = part.trim().replace(/^&\s*/u, '');
    if (!value) return 'read';
    if (/^(?:Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content|mkdir|rmdir|rm|mv|cp|touch|tee)\b/iu.test(value)
      || /^git\s+(?:apply|am|commit|reset|checkout|switch|restore|merge|rebase|cherry-pick|clean|add|rm|mv)\b/iu.test(value)
      || /^(?:npm|pnpm|yarn)\s+(?:install|ci|add|remove|uninstall|update)\b/iu.test(value)) return 'write';
    if (/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|package|dist)(?:[\w:-]*)\b/iu.test(value)
      || /^(?:cargo|go|dotnet|mvnw?|gradlew?)\s+(?:build|publish|package|assemble)\b/iu.test(value)) return 'write';
    if (/^(?:npm|npx|pnpm|yarn|bun)\s+(?:run\s+)?(?:test[\w:-]*|verify[\w:-]*|check[\w:-]*|jest|vitest|mocha|pytest)\b/iu.test(value)
      || /^(?:node|python3?|cargo|go|dotnet|mvnw?|gradlew?|ctest)\b[^\r\n]*(?:--test\b|(?:^|[ /\\.:-])(?:tests?|verify|verification|validate|check|specs?|unittest)(?:[ /\\.:-]|$))/iu.test(value)) return 'verify';
    if (/^(?:Get-Content|Get-ChildItem|Get-Item|Get-FileHash|Get-Location|Test-Path|Resolve-Path|Select-String|Select-Object|Where-Object|Sort-Object|Format-List|Format-Table|Measure-Object|Write-Output|rg|cat|head|tail|ls|pwd|findstr|wc|echo)\b/iu.test(value)
      || /^git\s+(?:status|diff|show|log|rev-parse|ls-files)\b/iu.test(value)) return 'read';
    return 'unknown';
  });
  if (effects.includes('unknown')) return 'unknown';
  if (effects.includes('write')) return 'write';
  return effects.includes('verify') ? 'verify' : 'read';
}

function classifyOperationEffect(operation) {
  const name = String(operation?.name || '').replace(/^(?:(?:subagent\.)|takeover_|independent_)+/u, '');
  if (name === 'run_command') return commandEffect(commandOf(operation));
  if (READ_TOOLS.has(name) || NON_MUTATING_OPERATIONS.has(name)) return 'read';
  return WRITE_TOOLS.has(name) ? 'write' : 'unknown';
}

const successfulWrite = operation => operation?.status === 'succeeded' && operation?.replayed !== true
  && (operation.exitCode === undefined || operation.exitCode === 0)
  && (classifyOperationEffect(operation) === 'write' || operation.name === 'run_command' && operation.trackedWritePaths?.length > 0);

// Evidence only: this does not grant command access or change tool permissions.
function satisfiesToolAction({ name, args, result, status, replayed }, requirement = 'write', isImplementationEvidence = () => false) {
  if (status !== 'succeeded' || replayed || result?.ok === false) return false;
  const effect = classifyOperationEffect({ name, args });
  if (requirement === 'verify' || requirement === 'command') {
    return name === 'run_command' && result?.ok === true && !result.cancelled
      && !['running', 'pending', 'queued'].includes(result.status) && (result.exitCode ?? result.activity?.exitCode) === 0
      && (requirement === 'command' || effect === 'verify');
  }
  return effect === 'write' || isImplementationEvidence(name, result);
}

module.exports = { classifyOperationEffect, commandEffect, commandOf, successfulWrite, satisfiesToolAction, READ_TOOLS };
