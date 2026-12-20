import React, { useRef, useSyncExternalStore } from 'react';
import { MessageSquare } from 'lucide-react';
import './input-question.css';

import { createQuestionDrafts, questionDraftKey } from '../lib/question-drafts.js';
export { createQuestionDrafts } from '../lib/question-drafts.js';

export function InputQuestion({ request, onAnswer, drafts, draftKey = request.id }) {
  const fallback = useRef(null);
  if (!fallback.current) fallback.current = createQuestionDrafts();
  const store = drafts || fallback.current;
  const state = useSyncExternalStore(store.subscribe, () => store.get(draftKey));
  const change = update => {
    store.set(draftKey, { ...store.get(draftKey), ...update });
  };
  const { choices, custom, busy, error } = state;
  const { id, questions } = request;
  const answers = questions.map(({ options = [] }, index) => !options.length || choices[index] === options.length ? custom[index]?.trim() : options[choices[index]]?.label);
  const ready = answers.every(Boolean);
  const submit = async values => {
    if (store.get(draftKey).busy) return;
    change({ error: '', busy: true });
    try { await onAnswer(id, values); store.delete(draftKey); }
    catch (cause) {
      if (store.has(draftKey)) change({ error: String(cause?.message || '答复未能提交。'), busy: false });
    }
  };
  return <form className="input-question" aria-label="对话提问" onSubmit={event => { event.preventDefault(); if (ready) submit(answers); }}>
    <div className="input-question-title" role="status"><MessageSquare size={15} aria-hidden="true" />等待你的回答</div>
    {questions.map(({ id: key, header, question, options = [] }, index) => <fieldset key={key} disabled={busy}>
      <legend>{header}</legend>
      <p id={`${id}-${index}-prompt`}>{question}</p>
      {(options.length ? [...options, { label: '其他' }] : []).map((option, optionIndex) => <label key={optionIndex} className="input-question-choice">
        <input type="radio" name={`${id}-${index}`} aria-describedby={`${id}-${index}-prompt`} checked={choices[index] === optionIndex}
          onChange={() => change({ choices: { ...store.get(draftKey).choices, [index]: optionIndex } })} />
        <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
      </label>)}
      {(!options.length || choices[index] === options.length) && <textarea aria-label={`${header}的其他答案`} rows={2} maxLength={4000} value={custom[index] || ''}
        onChange={event => change({ custom: { ...store.get(draftKey).custom, [index]: event.target.value } })} />}
    </fieldset>)}
    {error && <p className="message-error" role="alert">{error}</p>}
    <div className="input-question-actions">
      <button type="button" className="secondary-button" disabled={busy} onClick={() => submit(null)}>跳过提问</button>
      <button type="submit" className="primary-button" disabled={busy || !ready}>{busy ? '正在提交…' : '提交回答'}</button>
    </div>
  </form>;
}

export function ComposerQuestionDock({ conversationId, messages = [], drafts, onAnswer }) {
  const localDrafts = useRef(null);
  if (!localDrafts.current) localDrafts.current = createQuestionDrafts();
  const pending = messages.filter(message => message.pending && message.inputQuestion);
  if (!pending.length) return null;
  return <div className="composer-question-dock" aria-label="待回答的提问">
    {pending.map(message => {
      const key = questionDraftKey(conversationId, message.id, message.inputQuestion.id);
      return <InputQuestion key={key} request={message.inputQuestion} drafts={drafts || localDrafts.current} draftKey={key}
        onAnswer={(questionId, answers) => onAnswer(message.id, questionId, answers)} />;
    })}
  </div>;
}
