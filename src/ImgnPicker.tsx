import { useRef, useState } from 'react'
import { Check, ChevronDown, Film, Image as ImageIcon, MessageCircle, Search } from 'lucide-react'
import type { Kind, Model } from '../imgn'
import './imgn.css'
export const labels = { image: 'Image', video: 'Video', text: 'Chat' }
export const icons = { image: ImageIcon, video: Film, text: MessageCircle }
export function Picker({
  kind,
  rows,
  value,
  choose,
  disabled,
  label,
}: {
  kind: Kind
  rows: Model[]
  value: string
  choose: (m: Model) => void
  disabled: boolean
  label: string
}) {
  const [open, toggle] = useState(false),
    [search, filter] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const matching = rows.filter(
    (x) =>
      x.kind === kind &&
      (x.name + ' ' + x.id + ' ' + (x.description || '')).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const selected = rows.find((x) => x.kind === kind && x.id === value)
  const Icon = icons[kind]
  function close() {
    toggle(false)
    filter('')
    trigger.current?.focus()
  }
  return (
    <div
      className="igPicker"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="igSelect"
        disabled={disabled}
        aria-label={label + ' · ' + (selected?.name || value || 'Choose model')}
        aria-expanded={open}
        onClick={() => (open ? close() : toggle(true))}
      >
        <Icon />
        <span>{selected?.name || value || 'Choose model'}</span>
        <ChevronDown />
      </button>
      {open && !disabled && (
        <div className="igChoices">
          <label className="igSearch">
            <Search />
            <input
              type="search"
              autoFocus
              aria-label={'Search ' + labels[kind].toLowerCase() + ' models'}
              placeholder="Search models"
              value={search}
              onChange={(e) => filter(e.target.value)}
            />
          </label>
          <div>
            {matching.map((m) => (
              <button
                key={m.id}
                type="button"
                disabled={!!m.disabledReason}
                aria-pressed={m.id === value}
                onClick={() => {
                  choose(m)
                  close()
                }}
              >
                <span>
                  {m.name}
                  {m.premium ? ' · Premium' : ''}
                  <small>
                    {m.disabledReason ||
                      [
                        m.price,
                        m.videoReference
                          ? 'Video required'
                          : m.requiresReference
                            ? 'Image required'
                            : m.reference
                              ? 'Supports images'
                              : '',
                        m.description,
                      ]
                        .filter(Boolean)
                        .join(' · ') ||
                      m.id}
                  </small>
                </span>
                {m.id === value && <Check />}
              </button>
            ))}
            {!matching.length && <small>No matches. Try another model name.</small>}
          </div>
        </div>
      )}
    </div>
  )
}
