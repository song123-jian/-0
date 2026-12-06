'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

const MODEL = 'opus-mt-en-zh';
const MAX_SOURCE_CHARS = 1600;

function englishToChineseSource(prompt) {
  const [, command, body] = /^\s*([^\r\n:：]+?)\s*[:：\r\n]\s*([\s\S]+?)\s*$/u.exec(String(prompt || '')) || [];
  if (!command || body.length > MAX_SOURCE_CHARS || !/[a-zA-Z]{2}/u.test(body) || /\p{Script=Han}/u.test(body)) return null;
  const chinese = /^(?:(?:请|帮我|只|仅)\s*)*翻译\s*(?:以下|下列|下面(?:的)?|这段)?\s*(?:英文|英语)?\s*(?:文字|文本|内容|段落|句子)?\s*(?:(?:为|成)\s*(?:简体中文|中文|汉语))?$/u;
  const english = /^(?:please\s+)?translate(?: this| the following)?(?: (?:text|sentence|paragraph))? (?:to|into) (?:simplified )?chinese$/iu;
  return chinese.test(command) || english.test(command) ? body : null;
}

function createLocalTranslationRuntime(directory, environment, dllDirectory) {
  const data = path.join(directory, 'weights');
  const launcher = path.join(directory, 'translate.py');
  const connection = () => ({ model: MODEL, localModel: MODEL, endpoint: 'http://127.0.0.1', apiProtocol: 'local-process', toolProtocol: 'none' });
  async function available() {
    return (await fs.stat(launcher).catch(() => null))?.isFile() === true
      && (await fs.stat(path.join(data, 'onnx', 'decoder_model_quantized.onnx')).catch(() => null))?.isFile() === true
      && Boolean((await environment()).SCODEX_PYTHON);
  }
  async function run({ source, signal, messages, onContext, emit = () => {}, waitIfPaused = () => {}, tools }) {
    if (tools?.length || typeof source !== 'string' || !source.trim() || source.length > MAX_SOURCE_CHARS) throw Error('随附翻译模型需要一段英文原文。');
    const python = (await environment()).SCODEX_PYTHON;
    if (!python) throw Error('随附的翻译运行时不可用。');
    await waitIfPaused();
    signal?.throwIfAborted();
    await onContext?.(messages);
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    let status = 'failed';
    let firstVisibleTextMs = null;
    try {
      const stdout = await new Promise((resolve, reject) => {
        const child = execFile(python, ['-I', launcher, data, path.join(directory, 'python'), dllDirectory], {
          cwd: directory, windowsHide: true, signal, encoding: 'utf8', maxBuffer: 64 * 1024, timeout: 60000,
        }, (error, value) => error ? reject(error) : resolve(value));
        child.stdin.on('error', () => {});
        child.stdin.end(source, 'utf8');
      });
      const { text, modelType } = JSON.parse(stdout);
      if (modelType !== 'marian' || typeof text !== 'string' || !text.trim()) throw Error('随附翻译模型没有输出。');
      await waitIfPaused();
      signal?.throwIfAborted();
      firstVisibleTextMs = elapsed();
      emit({ type: 'delta', text });
      status = 'succeeded';
      return { text, operations: 0, rounds: 1 };
    } catch (error) {
      signal?.throwIfAborted();
      throw Error('随附的英译中模型未能完成本次翻译，请缩短原文或检查安装。', { cause: error });
    } finally {
      emit({ type: 'request-metrics', model: MODEL, requestKind: 'model', delivery: 'buffered',
        executionRoute: 'encoder-decoder', status: signal?.aborted ? 'cancelled' : status,
        firstVisibleTextMs, firstTextMs: firstVisibleTextMs, durationMs: elapsed() });
    }
  }
  return { available, connection, run };
}

module.exports = { LOCAL_TRANSLATION_MODEL: MODEL, createLocalTranslationRuntime, englishToChineseSource };
