import type { ReactNode } from 'react'

import { css } from '@emotion/react'
import { useId } from 'react'

import { dialogError, dialogField } from '../shared/dialog'

export const fieldsStyle = css`
  display: grid;
  gap: 12px;
  min-height: 110px;
  margin: -4px -12px 0;
  padding: 4px 12px 16px;
  overflow-y: auto;
  scroll-padding-block: 20px;
`

const labelStyle = css`
  display: grid;
  gap: 4px;
  color: var(--muted);
  font-size: 13px;

  select {
    font: inherit;
    font-size: 14px;
    color: var(--text);
  }
`

const checkStyle = css`
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;

  input {
    width: 16px;
    height: 16px;
    margin: 0;
  }
`

export const noteStyle = css`
  margin: -4px 0 0;
  color: var(--muted);
  font-size: 13px;
`

type Problem = { field: string, message: string } | null

/** The line under the first field that cannot be used. */
export const ProblemLine = ({ field, problem }: { field: string, problem: Problem }) =>
  (problem?.field === field ? <p id={`${field}-problem`} role="alert" css={dialogError}>{problem.message}</p> : null)

type Props = {
  label: string
  field: string
  value: string
  problem: Problem
  onInput: (value: string) => void
  /** An address, a key or a secret: no autocomplete, spellcheck or capitals. */
  verbatim?: boolean
  type?: 'text' | 'password'
  placeholder?: string
}

export const TextField = ({ label, field, value, problem, onInput, verbatim = true, type = 'text', placeholder }: Props) => {
  const id = useId()
  const invalid = problem?.field === field
  return (
    <div>
      <div css={labelStyle}>
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          css={dialogField}
          type={type}
          name={field}
          value={value}
          placeholder={placeholder}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${field}-problem` : undefined}
          {...(verbatim ? { autoComplete: 'off', spellCheck: 'false', autoCapitalize: 'off' } as const : {})}
          onInput={event => onInput(event.currentTarget.value)}
        />
      </div>
      <ProblemLine field={field} problem={problem} />
    </div>
  )
}

export const Check = ({ label, checked, disabled, onChange }: {
  label: ReactNode
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) => (
  <label css={checkStyle}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.currentTarget.checked)} />
    {label}
  </label>
)

type Option<T extends string> = { value: T, label: string }

export const SelectField = <T extends string>({ label, value, options, disabled, onChange }: {
  label: string
  value: T
  options: Array<Option<T>>
  disabled?: boolean
  onChange: (value: T) => void
}) => {
  const id = useId()
  return (
    <div css={labelStyle}>
      <label htmlFor={id}>{label}</label>
      <select id={id} css={dialogField} value={value} disabled={disabled} onChange={event => onChange(event.currentTarget.value as T)}>
        {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </div>
  )
}
