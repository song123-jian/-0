import React, { useState } from 'react';
import { MessageSquare } from 'lucide-react';
import './input-question.css';

export function InputQuestion({ request, onAnswer }) {
  const [choices, setChoices] = useState({});
  const [custom, setCustom] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { id, questions } = request;
  const answers = questions.map(({ options }, index) => choices[index] === options.length ? custom[index]?.trim() : options[choices[index]]?.label);
  const ready = answers.every(Boolean);
  const submit = async values => {
    if (busy) return;
    setError('');
    setBusy(true);
    try { await onAnswer(id, values); }
    catch (cause) {
      setError(String(cause?.message || '答复未能提交。'));
      setBusy(false);
    }
  };
  return <form className="input-question" aria-label="对话提问" onSubmit={event => { event.preventDefault(); if (ready) submit(answers); }}>
    <div className="input-question-title" role="status"><MessageSquare size={15} aria-hidden="true" />等待你的回答</div>
    {questions.map(({ id: key, header, question, options }, index) => <fieldset key={key} disabled={busy}>
      <legend>{header}</legend>
      <p id={`${id}-${index}-prompt`}>{question}</p>
      {[...options, { label: '其他' }].map((option, optionIndex) => <label key={optionIndex} className="input-question-choice">
        <input type="radio" name={`${id}-${index}`} aria-describedby={`${id}-${index}-prompt`} checked={choices[index] === optionIndex}
          onChange={() => setChoices(current => ({ ...current, [index]: optionIndex }))} />
        <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
      </label>)}
      {choices[index] === options.length && <textarea aria-label={`${header}：其他答案`} rows={2} maxLength={4000} value={custom[index] || ''}
        onChange={event => setCustom({ ...custom, [index]: event.target.value })} />}
    </fieldset>)}
    {error && <p className="message-error" role="alert">{error}</p>}
    <div className="input-question-actions">
      <button type="button" className="secondary-button" disabled={busy} onClick={() => submit(null)}>跳过提问</button>
      <button type="submit" className="primary-button" disabled={busy || !ready}>{busy ? '正在提交…' : '提交回答'}</button>
    </div>
  </form>;
}
