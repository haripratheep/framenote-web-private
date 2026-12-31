import { ShieldCheck } from 'lucide-react';

export function Header() {
  return (
    <header className="sticky top-0 z-20 border-b border-[#1F2937] bg-[#0B0F17]/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <div
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2563EB] text-white"
          >
            <svg viewBox="0 0 24 24" className="h-4.5 w-4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 7v10" />
              <path d="M8 4v16" />
              <path d="M12 8v8" />
              <path d="M16 5v14" />
              <path d="M20 9v6" />
            </svg>
          </div>
          <div className="leading-tight">
            <h1 className="text-[15px] font-semibold tracking-tight text-[#F3F4F6]">
              FrameNote Web <span className="font-normal text-[#94A3B8]">— Private</span>
            </h1>
            <p className="text-[11px] text-[#94A3B8]">
              Free · Works offline after setup · No account
            </p>
          </div>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#065F46] bg-[#064E3B]/40 px-2.5 py-1 text-[12px] font-medium text-[#6EE7B7]">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          100% on your device, nothing uploaded
        </span>
      </div>
    </header>
  );
}
