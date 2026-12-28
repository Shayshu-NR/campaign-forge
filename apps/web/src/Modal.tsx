import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A window over the page for a job that would otherwise crowd it. The browser's own dialog keeps
 * the keyboard inside it, closes on Escape, and hands focus back to whatever opened it.
 */
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    if (!d.open) d.showModal();
    return () => {
      d.close();
      // By now the window has left the page, so focus is handed back by hand.
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog ref={ref} className="modal" aria-label={title}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      // A press on the dimmed page around the window lands on the dialog element itself.
      onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <header className="modal-head">
        <h2>{title}</h2>
        <button type="button" onClick={onClose}>Close</button>
      </header>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}
