import { useEffect, useRef } from 'react';
import { CloudUpload } from 'lucide-react';

interface FastConsentDialogProps {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * One-line confirmation shown the first time a user selects Fast mode per session.
 */
export function FastConsentDialog({ open, onConfirm, onCancel }: FastConsentDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      aria-labelledby="fast-consent-title"
      className="fn-dialog m-auto w-[min(92vw,440px)] rounded-2xl border border-[#1F2937] bg-[#111827] p-6 text-left text-[#F3F4F6] shadow-2xl"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#1E3A8A]/45 text-[#60A5FA]">
          <CloudUpload className="h-4.5 w-4.5" aria-hidden="true" />
        </div>
        <div>
          <h2 id="fast-consent-title" className="text-[15.5px] font-semibold text-[#F3F4F6]">
            Switch to Fast mode?
          </h2>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#CBD5E1]">
            This sends your audio to our server to transcribe, then deletes it. Your video stays on your device.
          </p>
        </div>
      </div>

      <div className="mt-5 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-[#334155] bg-[#161F30] px-3.5 py-2 text-[13px] font-medium text-[#E2E8F0] transition hover:bg-[#1E293B]"
        >
          Stay Private
        </button>
        <button
          type="button"
          onClick={onConfirm}
          autoFocus
          className="rounded-lg bg-[#2563EB] px-3.5 py-2 text-[13px] font-medium text-white transition hover:bg-[#1D4ED8]"
        >
          Use Fast mode
        </button>
      </div>
    </dialog>
  );
}
