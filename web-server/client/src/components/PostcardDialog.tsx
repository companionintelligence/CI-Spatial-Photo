import React, { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export default function PostcardDialog({ title, onClose, children }: React.PropsWithChildren<{
  title: string;
  onClose: () => void;
}>) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element?.showModal();
    return () => {
      element?.close();
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} className="postcard-dialog" aria-labelledby={id}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="postcard-dialog-inner">
        <div className="postcard-dialog-head">
          <h2 id={id}>{title}</h2>
          <button className="postcard-icon" onClick={onClose} aria-label="Close dialog"><X size={22} aria-hidden="true" /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
