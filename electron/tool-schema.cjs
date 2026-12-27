'use strict';

function schemaProblem(schema, value, path = '参数') {
  if (!schema || typeof schema !== 'object') return '';
  if (Array.isArray(schema.enum) && !schema.enum.some(option => Object.is(option, value))) return `${path}不在允许的选项中。`;
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return `${path}必须是对象。`;
    for (const key of schema.required || []) {
      if (!Object.hasOwn(value, key)) return `${path}.${key}为必填项。`;
    }
    for (const [key, item] of Object.entries(value)) {
      const child = schema.properties?.[key];
      if (!child && schema.additionalProperties === false) return `${path}.${key}不是已定义的参数。`;
      const problem = child && schemaProblem(child, item, `${path}.${key}`);
      if (problem) return problem;
    }
    return '';
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return `${path}必须是数组。`;
    if (Number.isInteger(schema.minItems) && value.length < schema.minItems) return `${path}项目数不足。`;
    if (Number.isInteger(schema.maxItems) && value.length > schema.maxItems) return `${path}项目数超出上限。`;
    for (let index = 0; index < value.length; index++) {
      const problem = schemaProblem(schema.items, value[index], `${path}[${index + 1}]`);
      if (problem) return problem;
    }
    return '';
  }
  const validType = schema.type === 'string' ? typeof value === 'string'
    : schema.type === 'integer' ? Number.isSafeInteger(value)
      : schema.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : schema.type === 'boolean' ? typeof value === 'boolean' : true;
  if (!validType) return `${path}的类型无效。`;
  if ((schema.type === 'integer' || schema.type === 'number')
    && (Number.isFinite(schema.minimum) && value < schema.minimum || Number.isFinite(schema.maximum) && value > schema.maximum)) {
    return `${path}超出允许范围。`;
  }
  if (schema.type === 'string' && Number.isInteger(schema.maxLength) && value.length > schema.maxLength) return `${path}长度超出上限。`;
  return '';
}

function validateToolArguments(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '工具参数必须是对象。';
  const problem = schemaProblem(tool?.function?.parameters, args);
  return problem || null;
}

module.exports = { schemaProblem, validateToolArguments };
