import { Fragment } from 'react'
import type { ChatList } from '../../chat'
import { date } from '../context'

const day = (value: number) => new Date(value).toDateString()

export function ChatHistory({
  items,
  grouped = false,
  currentId,
  onOpen,
}: {
  items: ChatList
  grouped?: boolean
  currentId: string
  onOpen: (id: string) => void
}) {
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  const group = (time: number) =>
    day(time) === day(today.getTime())
      ? 'Today'
      : day(time) === day(yesterday.getTime())
        ? 'Yesterday'
        : time > Date.now() - 7 * 86400000
          ? 'Past week'
          : 'Older'
  return (
    <>
      {items.map((item, i) => (
        <Fragment key={item.id}>
          {grouped && (i === 0 || group(items[i - 1].updated) !== group(item.updated)) && (
            <div className="llHistoryDate">{group(item.updated)}</div>
          )}
          <button
            key={item.id}
            className={'chatHistoryItem ' + (currentId === item.id ? 'selected' : '')}
            onClick={() => onOpen(item.id)}
            aria-current={currentId === item.id ? 'page' : undefined}
            title={item.title + ' · ' + date(item.updated)}
          >
            <span>{item.title}</span>
            {item.running && <i className="runningDot" />}
          </button>
        </Fragment>
      ))}
    </>
  )
}
