import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { MessageSquare, RotateCcw, Send, Star, User, Users, X } from "lucide-react";
import { matchLabels, readinessLabels } from "../lib/roomLabels";

const messageTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function MemberName({ name, own, role }) {
  return (
    <span className="min-w-0 font-semibold">
      <bdi>{name}</bdi>{own && <span className="text-ice-blue"> (you)</span>}
      {role === "host" && <span className="ml-1 inline-flex items-center gap-1 text-ice-blue"><Star size={12} fill="currentColor" />Host</span>}
    </span>
  );
}

const ChatMessage = memo(function ChatMessage({ message, own }) {
  const { name, type, timestamp, role, text } = message;
  const time = <time className="shrink-0 text-xs tabular-nums text-zinc-300" dateTime={new Date(timestamp).toISOString()}>{messageTime.format(timestamp)}</time>;
  if (type !== "text") return (
    <p className="flex justify-between gap-2 text-xs text-zinc-300">
      <span><bdi>{name}</bdi> {type === "join" ? "joined" : "left"} the room</span>{time}
    </p>
  );
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <MemberName name={name} own={own} role={role} />{time}
      </div>
      <p dir="auto" className="mt-0.5 whitespace-pre-wrap">{text}</p>
    </div>
  );
});

function Composer({ chat, userId, outgoing, connected }) {
  const [draft, setDraft] = useState("");
  const input = useRef(null);
  const text = outgoing?.text ?? draft;
  const length = [...text].length;
  const pending = outgoing && !outgoing.error;
  const disabled = !connected || pending || outgoing?.expired || !text.trim() || length > 2000;

  function submit(event) {
    event.preventDefault();
    if (disabled || !chat.send(text, userId)) return;
    setDraft("");
    input.current.focus();
  }

  return (
    <form className="border-t border-accent-white/30 p-3" onSubmit={submit}>
      <div className="flex items-end gap-2">
        <textarea ref={input} rows={2} aria-label="Chat message" aria-describedby="chat-help" placeholder="Message the room…"
          className="min-w-0 flex-1 resize-none border border-accent-white/50 p-2" dir="auto" maxLength={4001}
          value={text} readOnly={Boolean(pending)} onBlur={() => chat.setTyping(false)} onChange={(event) => {
            if (outgoing) chat.edit();
            setDraft(event.target.value);
            chat.setTyping(Boolean(event.target.value.trim()));
          }} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) submit(event);
          }} />
        <button type="submit" className="grid size-10 shrink-0 place-items-center bg-ice-blue font-bold text-near-black enabled:hover:bg-accent-white"
          disabled={disabled} aria-label={outgoing?.error ? "Retry message" : "Send message"}>
          {outgoing?.error ? <RotateCcw size={18} /> : <Send size={18} />}
        </button>
      </div>
      <div id="chat-help" className="mt-1 flex justify-between gap-2 text-xs text-zinc-300">
        <span>Shift+Enter for a new line</span>
        <span className={length > 2000 ? "text-red-300" : "tabular-nums"}>{length}/2000</span>
      </div>
      <p role="status" className="mt-1 text-xs text-ice-blue empty:hidden">
        {pending ? "Sending…" : outgoing?.expired ? `${outgoing.error} Edit to start a new message.` :
          outgoing?.error ? `${outgoing.error} Retry or edit your message.` : length > 2000 ? "Message exceeds 2,000 characters." : ""}
      </p>
    </form>
  );
}

function Participants({ readiness, userId }) {
  if (!readiness) return <p className="p-3 text-zinc-300">Waiting for room status…</p>;
  return (
    <ul className="room-scroll divide-y divide-accent-white/20" aria-label="Room participants" tabIndex={0}>
      {readiness.participants.map(({ id, name, role, status, match }) => (
        <li key={id} className="py-2">
          <MemberName name={name} role={role} own={id === userId} />
          {role === "viewer" && <span className="ml-1 inline-flex items-center gap-1 text-xs text-zinc-300"><User size={12} />Viewer</span>}
          <p className="mt-1 text-xs text-ice-blue">{readinessLabels[status]}</p>
          {matchLabels[match] && <p className="text-xs text-zinc-300">{matchLabels[match]}</p>}
        </li>
      ))}
    </ul>
  );
}

export function RoomChat({ chat, userId, readiness }) {
  const { messages, connected, roomId, generation, outgoing, evictedThrough, typing, readThrough } = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const writers = typing.filter(({ id }) => id !== userId);
  const unread = readThrough === null ? 0 : messages.filter((item) =>
    item.type === "text" && item.userId !== userId && item.sequence > readThrough).length;
  const toggleLabel = unread ? `Toggle chat, ${unread} unread ${unread === 1 ? "message" : "messages"}` : "Toggle chat";
  const [open, setOpen] = useState(false);
  const [participants, setParticipants] = useState(false);
  const toggle = useRef(null);
  const panel = useRef(null);
  const log = useRef(null);
  const end = useRef(null);
  const nearBottom = useRef(true);

  useLayoutEffect(() => {
    if (open) panel.current.focus();
  }, [open]);

  useLayoutEffect(() => {
    nearBottom.current = true;
  }, [roomId, generation]);

  useLayoutEffect(() => {
    if (open && !participants && nearBottom.current) log.current.scrollTop = log.current.scrollHeight;
  }, [open, participants, messages]);

  useLayoutEffect(() => {
    if (!open || participants || !unread) return;
    const marker = end.current;
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1).isIntersecting && !document.hidden && !document.fullscreenElement) chat.markRead(messages.at(-1).sequence);
    });
    function observe() {
      observer.takeRecords();
      observer.disconnect();
      observer.observe(marker);
    }
    observe();
    document.addEventListener("visibilitychange", observe);
    document.addEventListener("fullscreenchange", observe);
    return () => {
      observer.takeRecords();
      observer.disconnect();
      document.removeEventListener("visibilitychange", observe);
      document.removeEventListener("fullscreenchange", observe);
    };
  }, [open, participants, messages, unread, chat]);

  function close() {
    chat.setTyping(false);
    setOpen(false);
    toggle.current.focus();
  }

  function handleKeys(event) {
    event.stopPropagation();
    if (open && event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      close();
    }
  }

  return (
    <>
      <button type="button" className="room-toggle" ref={toggle} aria-label={toggleLabel} aria-controls="room-panel"
        aria-expanded={open} onKeyDown={handleKeys} onClick={() => open ? close() : setOpen(true)}>
        <MessageSquare size={14} className={unread ? "max-sm:hidden" : undefined} /> Chat
        {unread > 0 && <span className="tabular-nums text-accent-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      <aside className="room-panel" id="room-panel" ref={panel} tabIndex={-1} hidden={!open} aria-label="Room chat and participants"
        onKeyDown={handleKeys} onKeyUp={(event) => event.stopPropagation()}>
        <div className="room-views">
          <button type="button" aria-pressed={!participants} onClick={() => setParticipants(false)}><MessageSquare size={15} />Chat</button>
          <button type="button" aria-pressed={participants} onClick={() => { chat.setTyping(false); setParticipants(true); }}>
            <Users size={15} />Participants{readiness && ` (${readiness.participants.length})`}
          </button>
          <button type="button" className="ml-auto" aria-label="Close chat" onClick={close}><X size={18} /></button>
        </div>
        <div className="flex gap-2 px-3 pt-2 text-xs text-zinc-300">
          <p role="status">{connected ? "Connected" : "Disconnected · Waiting to rejoin"}</p>
          <p role="status" aria-label="Typing indicator" className="flex min-w-0 gap-1 text-ice-blue">
            {writers.length > 0 && <>
              <bdi className="truncate">{writers[0].name}</bdi>
              <span className="shrink-0">{writers.length === 1 ? "is typing…" : `+ ${writers.length - 1} typing…`}</span>
            </>}
          </p>
        </div>
        {participants && <Participants readiness={readiness} userId={userId} />}
        <div hidden={participants} className="flex min-h-0 flex-1 flex-col">
          <div className="room-scroll" ref={log} role="log" aria-label="Chat messages" tabIndex={0}
            onScroll={({ currentTarget }) => {
              nearBottom.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <= 48;
            }}>
            <div className="space-y-3">
              {evictedThrough > 0 && <p className="text-xs text-zinc-300">Older messages are no longer available.</p>}
              {!messages.length && <p className="text-zinc-300">No messages yet.</p>}
              {messages.map((message) => <ChatMessage key={message.id} message={message} own={message.userId === userId} />)}
            </div>
            <div ref={end} className="h-px" />
          </div>
          <Composer key={`${roomId}:${generation}`} chat={chat} userId={userId} outgoing={outgoing} connected={connected} />
        </div>
      </aside>
    </>
  );
}
