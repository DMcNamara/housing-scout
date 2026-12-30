import { useEffect, useId, useRef, useState } from 'react';
import { AddListingForm, type ManualPersistedResult } from './AddListingForm.js';

export interface AddListingDrawerProps {
  open: boolean;
  huntId: string;
  onClose: () => void;
  onPersisted: (result: ManualPersistedResult) => void;
}

/**
 * Native modal `<dialog>` drawer for manual URL/text listing submission.
 * An outside tap never closes it, so pasted text is not lost by accident.
 * Uses native top-layer focus handling, `Esc` dismissal, and `overscroll-behavior: contain`.
 */
export function AddListingDrawer({ open, huntId, onClose, onPersisted }: AddListingDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: busy ? 'none' : 'closerequest' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) {
          onClose();
        }
      }}
      className="ms-auto me-0 my-0 h-full max-h-screen w-full max-w-2xl overflow-y-auto border-s-2 border-stone-700 bg-white p-6 text-stone-950 shadow-2xl backdrop:bg-stone-950/60"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-stone-200 pb-4">
        <h1 id={titleId} className="text-2xl font-bold text-stone-950">
          Add a Listing
        </h1>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className="tap-target rounded-xl border-2 border-stone-700 bg-white px-5 py-2 text-lg font-semibold text-stone-950 hover:bg-stone-100 focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-blue-800 disabled:opacity-60"
        >
          Close
        </button>
      </div>

      <div className="mt-5">
        <AddListingForm
          huntId={huntId}
          onBusyChange={setBusy}
          onPersisted={(result) => {
            onPersisted(result);
            onClose();
          }}
        />
      </div>
    </dialog>
  );
}
