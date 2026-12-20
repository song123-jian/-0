export const callFailureLabels = {
  credentials: '服务授权', 'rate-limit': '配额或限流', endpoint: '接口或模型未找到', proxy: '独立代理',
  connection: '连接未建立', 'unknown-delivery': '送达或完成状态未知', rejected: '服务拒绝请求', 'response-format': '兼容响应格式无效', request: '请求未完成',
};

export const diagnosticProbes = ['对话', '工具调用', '上下文压缩', '图片识别'];

export function diagnoseModelFailure(message, label) {
  const text = String(message || '');
  if (/\bHTTP\s+(401|403)\b/i.test(text)) {
    return { category: '服务授权', advice: '核对绑定的服务账号、密钥及当前接口权限。' };
  }
  if (/\bHTTP\s+(404|405)\b/i.test(text)) {
    if (/model_not_found|no (?:such )?model|model.{0,80}(?:not found|does not exist|not supported)|模型.{0,35}(?:不存在|未找到|不支持)/i.test(text)) {
      return { category: '模型配置', advice: '从此服务重新获取模型列表，核对模型标识及账号可用范围。' };
    }
    if (label === '上下文压缩') {
      return { category: '压缩接口', advice: '核对服务是否开放当前协议的压缩接口及自动压缩策略。' };
    }
    if (/\b405\b|cannot (?:get|post)|route_not_found|endpoint_not_found|unsupported path|路由.{0,20}不存在/i.test(text)) {
      return { category: '接口路径', advice: '核对服务地址的接口前缀以及模型所用的 API 协议。' };
    }
    return { category: '接口或模型未找到', advice: '先核对服务地址与 API 协议，再核对模型标识。' };
  }
  if (/\bHTTP\s+429\b/i.test(text)) return { category: '配额或限流', advice: '核对服务配额和请求速率，稍后重试此项。' };
  if (/超时|timeout|timed out|ETIMEDOUT/i.test(text)) return { category: '响应超时', advice: '核对网络连通性、代理和接口响应时限。' };
  if (/context|token|上下文/i.test(text)) return { category: '请求容量', advice: '核对上下文窗口和输出预算，然后重测此项。' };
  return { category: '检测失败', advice: '依据当前检测项的服务返回信息核对配置。' };
}
