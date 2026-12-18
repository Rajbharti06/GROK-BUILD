import { useEffect, useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { X } from 'lucide-react'
export function IconButton({
  label,
  className = '',
  children,
  ...props
}: { label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={'icon-button ' + className} aria-label={label} title={label} {...props}>
      {children}
    </button>
  )
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="modal-body">
        <header>
          <h2>{title}</h2>
          <IconButton label="Close" onClick={close}>
            <X />
          </IconButton>
        </header>
        {children}
      </div>
    </dialog>
  )
}
