import { useEffect, useRef, useState } from "react";
import { Activity, Check, FolderOpen, LogOut, Share2, Star, User } from "lucide-react";

export default function Navbar({ roomId, isHost, onLeave, onOpen, hasFile }) {
  const [message, setMessage] = useState("");
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}?room=${roomId}`);
      setMessage("Link copied");
    } catch {
      setMessage(`Share the room code ${roomId}`);
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(""), 3000);
  };

  return (
    <nav aria-label="Watch room" className="relative flex w-full max-w-6xl items-center gap-3 py-4 sm:gap-5 sm:py-6">
      <div className="flex items-center gap-2.5">
        <span className="bg-ice-blue p-1.5 text-near-black"><Activity size={20} strokeWidth={3} /></span>
        <span className="hidden font-jetbrains text-lg font-extrabold tracking-tight md:block">SYNC<span className="text-ice-blue">WATCH</span></span>
      </div>
      <div className="flex flex-col items-start gap-0.5 font-jetbrains sm:flex-row sm:items-center sm:gap-4 md:border-l md:border-white/20 md:pl-5">
        <span className="text-sm font-semibold tracking-wider"><span className="hidden text-xs font-normal text-zinc-400 sm:inline">Room </span>{roomId}</span>
        <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-ice-blue sm:text-xs">
          {isHost ? <Star size={12} fill="currentColor" /> : <User size={12} />}{isHost ? "Host" : "Viewer"}
        </span>
      </div>
      <div className="ml-auto flex items-center gap-1 text-sm font-medium sm:gap-3">
        {hasFile && <button type="button" aria-label="Open video" title="Open video" className="room-action" onClick={onOpen}>
          <FolderOpen size={18} /><span className="hidden sm:inline">Open video</span>
        </button>}
        <button type="button" aria-label="Invite" title="Copy invite link" onClick={copyLink} className="room-action bg-ice-blue text-near-black hover:bg-sky-200">
          {message === "Link copied" ? <Check size={17} /> : <Share2 size={17} />} Invite
        </button>
        <button type="button" aria-label="Leave" title="Leave room" onClick={onLeave} className="room-action text-zinc-300 hover:text-[#ff8585]">
          <LogOut size={18} /><span className="hidden sm:inline">Leave</span>
        </button>
      </div>
      {message && <p role="status" className="absolute right-12 top-full z-40 rounded bg-zinc-800 px-4 py-2 text-sm">{message}</p>}
    </nav>
  );
}
