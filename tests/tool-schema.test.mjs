import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { schemaProblem, validateToolArguments } = require('../electron/tool-schema.cjs');

test('tool arguments enforce object shape, required fields, bounds and closed schemas', () => {
  const tool = { function: { parameters: { type: 'object', additionalProperties: false, required: ['count'], properties: {
    count: { type: 'integer', minimum: 1, maximum: 3 },
    labels: { type: 'array', maxItems: 2, items: { type: 'string', maxLength: 8 } },
  } } } };
  assert.equal(validateToolArguments(tool, { count: 2, labels: ['ready'] }), null);
  assert.match(validateToolArguments(tool, { count: 4 }), /超出允许范围/);
  assert.match(validateToolArguments(tool, { count: 1, extra: true }), /不是已定义的参数/);
  assert.match(validateToolArguments(tool, {}), /count为必填项/);
  assert.match(schemaProblem({ type: 'array', maxItems: 1 }, [1, 2]), /项目数超出上限/);
});
