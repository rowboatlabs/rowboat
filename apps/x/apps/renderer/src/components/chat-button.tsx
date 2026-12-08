import { useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'

interface ChatInputBarProps {
  onSubmit: (message: string) => void
  onOpen: () => void
}

export function ChatInputBar({ onSubmit, onOpen }: ChatInputBarProps) {
  const [message, setMessage] = useState('')

  const handleSubmit = () => {
    const trimmed = message.trim()
    if (trimmed) {
      onSubmit(trimmed)
      setMessage('')
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }

  const handleFocus = () => {
    onOpen()
  }

  return (
    <div className="fixed bottom-6 right-6 z-50">
      <div className="flex items-center gap-2 bg-background border border-border rounded-lg shadow-none px-4 py-2.5 w-80">
        <Input
          variant="bare"
          type="text"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={handleFocus}
          placeholder="Ask anything..."
          className="flex-1 text-base"
        />
        <IconButton
          label="Send"
          variant={message.trim() ? 'default' : 'secondary'}
          round
          onClick={handleSubmit}
          disabled={!message.trim()}
        >
          <ArrowUp />
        </IconButton>
      </div>
    </div>
  )
}
