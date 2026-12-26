import { useId, useRef } from 'react';
import { inferAnswerInputKind } from '../lib/answerInput';

interface Props {
  expected: string[];
  values: string[];
  disabled: boolean;
  onChange: (index: number, value: string) => void;
  onConfirm: () => void;
}

export default function ListAnswerInputs({ expected, values, disabled, onChange, onConfirm }: Props) {
  const id = useId();
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  return <fieldset className="quiz-list-inputs" disabled={disabled}>
    <legend>Your answers · {expected.length} items</legend>
    {expected.map((reference, index) => {
      const kind = inferAnswerInputKind(reference);
      return <div className="quiz-list-input-row" key={index}>
        <label htmlFor={`${id}-${index}`}>{index + 1}</label>
        <input id={`${id}-${index}`} ref={element => { inputs.current[index] = element; }}
          aria-label={`Answer item ${index + 1}`} type="text" autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false}
          inputMode={kind === 'number' ? 'decimal' : kind === 'date' ? 'numeric' : 'text'}
          enterKeyHint={index + 1 < expected.length ? 'next' : 'done'}
          value={values[index] ?? ''} placeholder={`Element ${index + 1}`}
          onChange={event => onChange(index, event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (index + 1 < expected.length) inputs.current[index + 1]?.focus();
            else if (expected.every((_, item) => values[item]?.trim())) onConfirm();
          }} />
      </div>;
    })}
  </fieldset>;
}
