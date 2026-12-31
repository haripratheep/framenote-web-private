import { ShieldCheck, Zap } from 'lucide-react';

export type AppMode = 'private' | 'fast';

interface ModeToggleProps {
  mode: AppMode;
  disabled?: boolean;
  onSelect: (mode: AppMode) => void;
}

export function ModeToggle({ mode, disabled = false, onSelect }: ModeToggleProps) {
  return (
    <div
      role="radiogroup"
      aria-label="Transcription mode"
      className="grid gap-2 rounded-xl border border-[#1F2937] bg-[#111827] p-1.5 sm:grid-cols-2"
    >
      <button
        type="button"
        role="radio"
        aria-checked={mode === 'private'}
        disabled={disabled}
        onClick={() => onSelect('private')}
        className={`flex items-start gap-2.5 rounded-lg px-3.5 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
          mode === 'private'
            ? 'bg-[#064E3B]/45 ring-1 ring-[#059669]'
            : 'hover:bg-[#161F30]'
        }`}
      >
        <ShieldCheck
          className={`mt-0.5 h-4 w-4 shrink-0 ${
            mode === 'private' ? 'text-[#34D399]' : 'text-[#94A3B8]'
          }`}
          aria-hidden="true"
        />
        <div className="leading-snug">
          <div className="text-[13px] font-semibold text-[#F3F4F6]">Private</div>
          <div className="mt-0.5 text-[11.5px] text-[#94A3B8]">
            Stays on your device
          </div>
        </div>
      </button>

      <button
        type="button"
        role="radio"
        aria-checked={mode === 'fast'}
        disabled={disabled}
        onClick={() => onSelect('fast')}
        className={`flex items-start gap-2.5 rounded-lg px-3.5 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-60 ${
          mode === 'fast'
            ? 'bg-[#1E3A8A]/40 ring-1 ring-[#3B82F6]'
            : 'hover:bg-[#161F30]'
        }`}
      >
        <Zap
          className={`mt-0.5 h-4 w-4 shrink-0 ${
            mode === 'fast' ? 'text-[#60A5FA]' : 'text-[#94A3B8]'
          }`}
          aria-hidden="true"
        />
        <div className="leading-snug">
          <div className="text-[13px] font-semibold text-[#F3F4F6]">Fast</div>
          <div className="mt-0.5 text-[11.5px] text-[#94A3B8]">
            Sent to our server, then deleted - faster
          </div>
        </div>
      </button>
    </div>
  );
}
