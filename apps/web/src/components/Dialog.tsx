import { type ReactNode, useEffect, useRef } from "react";

export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  open: boolean;
  /** For tables: a wider dialog. */
  wide?: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // Start in the first field rather than on the close button.
      d.querySelector<HTMLElement>(".dlg-body :is(input:not([type=hidden]):not([type=checkbox]), select, textarea)")?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="dlg-title" className={wide ? "wide" : undefined}>
      {open && (
        <>
          <div className="dlg-head">
            <h3 id="dlg-title">{title}</h3>
            <button type="button" onClick={onClose} aria-label="Close">
              ×
            </button>
          </div>
          <div className="dlg-body">{children}</div>
          {footer && <div className="dlg-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}
