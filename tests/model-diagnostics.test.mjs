import assert from 'node:assert/strict';
import test from 'node:test';
import { diagnoseModelFailure } from '../src/lib/model-diagnostics.js';

test('model diagnostics distinguish explicit route and model 404 responses', () => {
  assert.equal(diagnoseModelFailure('HTTP 404: Cannot POST /api/v1/chat', '对话').category, '接口路径');
  assert.equal(diagnoseModelFailure('请求失败（HTTP 404）: model_not_found', '对话').category, '模型配置');
  assert.equal(diagnoseModelFailure('HTTP 404', '对话').category, '接口或模型未找到');
  assert.equal(diagnoseModelFailure('HTTP 404', '上下文压缩').category, '压缩接口');
});

test('model diagnostics identify auth, rate limiting and timeout independently', () => {
  for (const [message, expected] of [
    ['HTTP 401', '服务授权'], ['HTTP 403', '服务授权'], ['HTTP 429', '配额或限流'], ['响应超时', '响应超时'],
  ]) assert.equal(diagnoseModelFailure(message, '对话').category, expected);
});
