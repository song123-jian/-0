const QUESTION_TOOL = {
  type: 'function',
  function: {
    name: 'request_user_input',
    description: 'Ask the user 1 to 3 focused questions to resolve decisions needed in the current turn. Offer 2 to 3 distinct choices with the recommended choice first. The workbench provides a free-text Other choice. If the user skips, continue using reasonable assumptions or explain what remains unclear.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['questions'],
      properties: { questions: {
        type: 'array', minItems: 1, maxItems: 3,
        items: { type: 'object', additionalProperties: false, required: ['id', 'header', 'question', 'options'], properties: {
          id: { type: 'string', description: 'Unique short ID containing letters, digits, underscores or hyphens.' },
          header: { type: 'string', description: 'Short heading in the language of the conversation.' },
          question: { type: 'string' },
          options: { type: 'array', minItems: 2, maxItems: 3, items: {
            type: 'object', additionalProperties: false, required: ['label', 'description'],
            properties: { label: { type: 'string' }, description: { type: 'string' } },
          } },
        } },
      } },
    },
  },
};

function boundedText(value, limit) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0') || !value.trim()) throw Error('提问或答复中的文本无效。');
  return value.trim();
}

function normalizeInputQuestions(input) {
  if (!Array.isArray(input?.questions) || input.questions.length < 1 || input.questions.length > 3) throw Error('每次可以提出 1 至 3 个问题。');
  const ids = new Set();
  return input.questions.map(item => {
    const id = item?.id;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(id) || ids.has(id)) throw Error('问题标识无效或重复。');
    ids.add(id);
    if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 3) throw Error('每个问题需要 2 至 3 个选项。');
    const options = item.options.map(option => ({ label: boundedText(option?.label, 160), description: boundedText(option?.description, 1000) }));
    if (new Set(options.map(option => option.label)).size !== options.length) throw Error('同一个问题的选项不能重复。');
    return { id, header: boundedText(item.header, 80), question: boundedText(item.question, 2000), options };
  });
}

function normalizeQuestionAnswers(questions, answers) {
  if (answers === null) return null;
  if (!Array.isArray(answers) || answers.length !== questions.length) throw Error('请回答所有问题，或跳过本次提问。');
  return Array.from(answers, answer => boundedText(answer, 4000));
}

module.exports = { QUESTION_TOOL, normalizeInputQuestions, normalizeQuestionAnswers };
