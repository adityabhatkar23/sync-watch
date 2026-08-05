import { FolderOpen } from "lucide-react";

export function EmptyPlayer({ onOpen }) {
  return (
    <div className="empty-player absolute inset-0 flex flex-col items-center justify-center px-5 text-center">
      <svg className="mb-6 w-48 max-w-[52%]" viewBox="0 0 212 106" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="sky" x2="0" y2="1">
            <stop stopColor="#102642" /><stop offset="1" stopColor="#76c4ec" />
          </linearGradient>
          <pattern id="sprockets" width="12" height="7" patternUnits="userSpaceOnUse">
            <rect x="2" y="1" width="6" height="5" rx="1" fill="#8ed1fc" opacity=".55" />
          </pattern>
        </defs>
        <path d="M0 1h212v104H0" stroke="#8ed1fc" strokeOpacity=".35" />
        <path d="M0 4h212v7H0zM0 95h212v7H0z" fill="url(#sprockets)" />
        <path d="M0 15h41v76H0m212-76h-41v76h41" fill="#152336" />
        <path d="M0 65l25-18 16 18v26H0m212-39-15 11-26-19v47h41" fill="#0c1726" />
        <path d="M47 15h118v76H47z" fill="url(#sky)" />
        <circle cx="129" cy="40" r="12" fill="#e2f6ff" />
        <path d="M47 68l37-31 28 22 13-8 40 19v21H47" fill="#255173" />
        <path d="M65 53l19-16 15 12-11-4-3 5-4-6z" fill="#8ed1fc" />
        <path d="M47 55l37 18 28-9 13 4 40-24v47H47" fill="#0a1c2d" />
        <path d="M47 80l34-8 27 5 22-5 35-13v32H47" fill="#060c15" />
      </svg>
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Choose a video to watch</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-zinc-400">Open the same file as everyone in your room.<br />Your video stays on this device.</p>
      <button type="button" className="mt-6 flex min-h-11 items-center gap-2 rounded bg-ice-blue px-5 text-sm font-semibold text-near-black hover:bg-sky-200" onClick={onOpen}>
        <FolderOpen size={18} /> Open video
      </button>
      <span className="mt-3 hidden text-xs text-zinc-400 sm:block">or drop a file here</span>
    </div>
  );
}
