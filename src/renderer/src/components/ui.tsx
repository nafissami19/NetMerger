import React, { useEffect, useRef } from 'react'
import { X } from 'lucide-react'

export function IconButton({
  label,
  className = '',
  ...props
}: { label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" title={label} aria-label={label} className={`icon-btn ${className}`} {...props} />
}

export function Switch({
  checked,
  label,
  onChange
}: {
  checked: boolean
  label: string
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      onClick={() => onChange(!checked)}
      className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? 'bg-ink' : 'bg-control'}`}
    >
      <span
        className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-panel transition-transform ${checked ? 'translate-x-4' : ''}`}
      />
    </button>
  )
}

/** A modal on the native dialog element, which brings focus handling and Escape with it. */
export function Dialog({
  title,
  onClose,
  children,
  footer
}: {
  title: string
  onClose: () => void
  children: React.ReactNode
  footer: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    // The browser would pick the close button
    ;(dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog).focus()
  }, [])

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose()
      }}
      className="no-drag m-auto w-[560px] max-w-[calc(100vw-48px)] rounded-xl bg-panel p-0 text-ink shadow-2xl outline-none"
    >
      <div className="flex max-h-[calc(100vh-96px)] flex-col">
        <header className="flex items-center justify-between py-3 pl-5 pr-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X size={16} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">{children}</div>
        <footer className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</footer>
      </div>
    </dialog>
  )
}
