import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Clock3, Lock, LockOpen, MessageSquare, Mic, Pencil, Reply, RotateCcw, Send, SmilePlus, Star, Trash2, User, UserMinus, Users, X } from "lucide-react";
import { matchLabels, readinessLabels } from "../lib/roomLabels";
import { clock } from "../lib/movieTime";

const messageTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function MemberName({ name, own, role }) {
  return (
    <span className="min-w-0 font-semibold">
      <bdi>{name}</bdi>{own && <span className="text-ice-blue"> (you)</span>}
      {role === "host" && <span className="ml-1 inline-flex items-center gap-1 text-ice-blue"><Star size={12} fill="currentColor" />Host</span>}
    </span>
  );
}

const emojis = ["👍", "❤️", "😂", "😮", "😢"];

function availableTime(movie, time) {
  return movie && movie.mediaId === time.mediaId && time.seconds < movie.timeLimit;
}

function Quote({ parent }) {
  return (
    <blockquote className="min-w-0 truncate border-l-2 border-ice-blue pl-2 text-xs text-zinc-300">
      {!parent || parent.deleted ? "Message unavailable" : <><bdi className="font-semibold">{parent.name}</bdi> · <bdi>{parent.text}</bdi></>}
    </blockquote>
  );
}

function MessageActions({ chat, message, userId, connected, canReply, input, isHost, movie }) {
  const [mode, setMode] = useState("");
  const [draft, setDraft] = useState("");
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const trigger = useRef(null);
  const editor = useRef(null);
  const cancel = useRef(null);
  const disabled = busy || !connected;

  useLayoutEffect(() => {
    if (mode === "edit") editor.current.focus({ preventScroll: true });
    if (mode === "delete") cancel.current.focus({ preventScroll: true });
    if (!mode) trigger.current?.focus({ preventScroll: true });
  }, [mode]);

  function choose(event, action) {
    trigger.current = event.currentTarget;
    setError("");
    setVersion(message.version);
    setDraft(action === "edit" && mode !== action ? message.text : "");
    setMode(mode === action ? "" : action);
  }

  function dismiss() {
    setMode("");
    setDraft("");
    setError("");
  }

  async function apply(changes) {
    setBusy(true);
    const reason = await chat.act(message.id, changes);
    setBusy(false);
    if (reason) setError(reason);
    else dismiss();
  }

  const editing = mode === "edit";
  const time = message.movieTime;
  const canSeek = isHost && connected && time && availableTime(movie, time);
  const length = [...draft].length;
  const reactions = emojis.map((emoji) => {
    const users = message.reactions[emoji] || [];
    if (!users.length && mode !== "react") return null;
    const active = users.includes(userId);
    return <button type="button" key={emoji} aria-pressed={active} disabled={disabled}
      aria-label={`${emoji} reaction, ${users.length}`} onClick={() => apply({ action: "react", emoji, active: !active })}>
      {emoji} {users.length || ""}
    </button>;
  });
  return (
    <div onKeyDown={(event) => {
      if (event.key !== "Escape" || !mode || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      event.preventDefault();
      if (!busy) dismiss();
    }}>
      {editing ? (
        <textarea ref={editor} className="mt-1 w-full resize-none border border-ice-blue p-1" rows={3} dir="auto"
          aria-label="Edit message text" maxLength={4001} readOnly={busy} value={draft} onChange={(event) => setDraft(event.target.value)} />
      ) : <p dir="auto" className="mt-0.5 whitespace-pre-wrap">{message.text}</p>}
      <div className="message-actions">
        <button type="button" aria-label="Reply to message" disabled={!canReply || disabled} onClick={() => {
          trigger.current = null;
          dismiss();
          chat.reply(message.id);
          input.current.focus({ preventScroll: true });
        }}><Reply size={15} /></button>
        {time && <button type="button" className="movie-time" aria-label={`${canSeek ? "Seek to" : "Movie time"} ${clock(time.seconds)}`}
          disabled={!canSeek || busy || Boolean(mode)} onClick={() => {
            if (!movie.position(time)) return setError("Movie time unavailable.");
            apply({ action: "seek", mediaId: time.mediaId, hostEpoch: movie.hostEpoch, revision: movie.revision });
          }}>
          <Clock3 size={13} />{clock(time.seconds)}
        </button>}
        <button type="button" aria-label="React to message" disabled={disabled} aria-expanded={mode === "react"}
          onClick={(event) => choose(event, "react")}><SmilePlus size={15} /></button>
        {userId === message.userId && <>
          <button type="button" aria-label="Edit message" disabled={disabled} aria-expanded={editing}
            onClick={(event) => choose(event, "edit")}><Pencil size={14} /></button>
          <button type="button" aria-label="Delete message" disabled={disabled} aria-expanded={mode === "delete"}
            onClick={(event) => choose(event, "delete")}><Trash2 size={14} /></button>
        </>}
        {!mode && reactions}
      </div>
      {mode && <div className="message-actions">
        {mode === "react" ? reactions : <>
          {editing && <span className={length > 2000 ? "text-red-300" : "text-zinc-300"}>{length}/2000</span>}
          <button type="button" className="font-semibold text-ice-blue" disabled={disabled || (editing && (!draft.trim() || length > 2000))}
            onClick={() => apply(editing ? { action: "edit", version, text: draft } : { action: "delete", version })}>
            {editing ? "Save edit" : "Confirm delete"}
          </button>
        </>}
        <button type="button" ref={cancel} disabled={busy} onClick={dismiss}>Cancel</button>
      </div>}
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
    </div>
  );
}

const ChatMessage = memo(function ChatMessage({ message, parent, userId, chat, connected, canReply, input, isHost, movie }) {
  const { name, type, timestamp, role } = message;
  const time = <time className="shrink-0 text-xs tabular-nums text-zinc-300" dateTime={new Date(timestamp).toISOString()}>{messageTime.format(timestamp)}</time>;
  if (type !== "text") return (
    <p className="flex justify-between gap-2 text-xs text-zinc-300">
      <span><bdi>{name}</bdi> {type === "join" ? "joined" : "left"} the room</span>{time}
    </p>
  );
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <MemberName name={name} own={message.userId === userId} role={role} />
        {message.edited && <span className="text-zinc-300">Edited</span>}{time}
      </div>
      {message.replyTo && <Quote parent={parent} />}
      {message.deleted ? <p className="text-xs italic text-zinc-300">Message deleted</p> :
        <MessageActions chat={chat} message={message} userId={userId} connected={connected} canReply={canReply} input={input}
          isHost={isHost} movie={movie} />}
    </div>
  );
});

function Composer({ chat, userId, outgoing, connected, input, replyTo, parent, movie }) {
  const [draft, setDraft] = useState("");
  const [attached, setAttached] = useState(null);
  const [timeError, setTimeError] = useState(false);
  const time = outgoing?.movieTime ?? attached;
  const unavailable = time && !availableTime(movie, time);
  const text = outgoing?.text ?? draft;
  const length = [...text].length;
  const pending = outgoing && !outgoing.error;
  const disabled = !connected || pending || unavailable || outgoing?.expired || !text.trim() || length > 2000 ||
    (replyTo && !outgoing && (!parent || parent.deleted));

  function editDraft() {
    if (outgoing) {
      setDraft(text);
      setAttached(time);
      chat.edit();
    }
    setTimeError(false);
  }

  function cancelReply() {
    editDraft();
    chat.reply(null);
    input.current.focus({ preventScroll: true });
  }

  function submit(event) {
    event.preventDefault();
    if (disabled) return;
    const attachment = time ? movie.position(time) : undefined;
    if (time && !attachment) return setTimeError(true);
    if (!chat.send(text, userId, attachment)) return;
    setDraft("");
    setAttached(null);
    setTimeError(false);
    input.current.focus();
  }

  return (
    <form className="border-t border-accent-white/30 p-3" onSubmit={submit} onKeyDown={(event) => {
      if (event.key !== "Escape" || !replyTo || pending || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      event.preventDefault();
      cancelReply();
    }}>
      {replyTo && <div className="mb-1 flex items-center justify-between gap-1">
        <Quote parent={parent} />
        <button type="button" aria-label="Cancel reply" className="shrink-0 p-1.5 hover:text-ice-blue" disabled={Boolean(pending)}
          onClick={cancelReply}><X size={16} /></button>
      </div>}
      <div className="flex items-end gap-2">
        <textarea ref={input} rows={2} aria-label="Chat message" aria-describedby="chat-help" placeholder="Message the room…"
          className="min-w-0 flex-1 resize-none border border-accent-white/50 p-2" dir="auto" maxLength={4001}
          value={text} readOnly={Boolean(pending)} onBlur={() => chat.setTyping(false)} onChange={(event) => {
            editDraft();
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
      <button type="button" className="mt-1 flex min-h-7 items-center gap-1 text-xs text-ice-blue enabled:hover:bg-deep-navy"
        aria-label={time ? "Remove movie time" : "Attach current movie time"} disabled={pending || (!time && (!connected || !movie))}
        onClick={() => {
          const position = time ? null : movie.position();
          if (!time && !position) return setTimeError(true);
          editDraft();
          setAttached(position);
          input.current.focus({ preventScroll: true });
        }}>
        <Clock3 size={14} /> {time ? <><span className="movie-time">{clock(time.seconds)}</span><X size={14} /></> : "Attach current movie time"}
      </button>
      <div id="chat-help" className="mt-1 flex justify-between gap-2 text-xs text-zinc-300">
        <span>Shift+Enter for a new line</span>
        <span className={length > 2000 ? "text-red-300" : "tabular-nums"}>{length}/2000</span>
      </div>
      <p role="status" className="mt-1 text-xs text-ice-blue empty:hidden">
        {pending ? "Sending…" : unavailable || timeError ? "Movie time unavailable." : outgoing?.expired ? `${outgoing.error} Edit to start a new message.` :
          outgoing?.error ? `${outgoing.error} Retry or edit your message.` : length > 2000 ? "Message exceeds 2,000 characters." : ""}
      </p>
    </form>
  );
}

function ParticipantActions({ id, name, disabled, manage }) {
  const [confirming, setConfirming] = useState(false);
  const trigger = useRef(null);
  const cancel = useRef(null);

  useLayoutEffect(() => {
    if (confirming) cancel.current.focus();
  }, [confirming]);

  function cancelRemoval() {
    setConfirming(false);
    trigger.current.focus({ preventScroll: true });
  }

  return (
    <div className="message-actions" onKeyDown={(event) => {
      if (!confirming || event.key !== "Escape") return;
      event.stopPropagation();
      cancelRemoval();
    }}>
      <button type="button" aria-label={`Make ${name} host`} disabled={disabled || confirming}
        onClick={() => manage("transfer", id)}><Star size={13} />Make host</button>
      <button type="button" ref={trigger} aria-label={`Remove ${name}`} aria-expanded={confirming} disabled={disabled}
        onClick={() => setConfirming(!confirming)}><UserMinus size={14} />Remove</button>
      {confirming && <>
        <p className="w-full">Remove <bdi>{name}</bdi> from all tabs? They can’t rejoin this room.</p>
        <button type="button" aria-label={`Confirm removal of ${name}`} className="text-ice-blue" disabled={disabled}
          onClick={() => {
            setConfirming(false);
            manage("remove", id);
          }}>Confirm removal</button>
        <button type="button" ref={cancel} onClick={cancelRemoval}>Cancel</button>
      </>}
    </div>
  );
}

function Participants({ readiness, userId, chat, isHost, connected }) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const list = useRef(null);

  if (!readiness) return <p className="p-3 text-zinc-300">Waiting for room status…</p>;
  const { locked, hostEpoch, participants, reconnecting } = readiness;
  const disabled = busy || !connected;

  async function manage(action, id) {
    if (action === "remove") list.current.focus({ preventScroll: true });
    setBusy(true);
    setFeedback("");
    const error = await chat.manage(hostEpoch, action, id);
    setBusy(false);
    setFeedback(error || (action === "remove" ? "Participant removed." : ""));
  }

  return (
    <>
    <div className="message-actions mx-3 justify-between">
      <span role="status" className="flex items-center gap-1">
        {locked ? <Lock size={13} /> : <LockOpen size={13} />}{locked ? "Room locked" : "Room open"}
      </span>
      {isHost && <button type="button" className="text-ice-blue" disabled={disabled}
        onClick={() => manage(locked ? "unlock" : "lock")}>{locked ? "Unlock room" : "Lock room"}</button>}
    </div>
    <p role="status" className="px-3 text-xs text-ice-blue empty:hidden">{feedback}</p>
    <ul ref={list} className="room-scroll divide-y divide-accent-white/20" aria-label="Room participants" tabIndex={0}>
      {[...participants, ...reconnecting].map(({ id, name, role, status, match, connected: online }) => (
        <li key={id} className="py-2">
          <MemberName name={name} role={role} own={id === userId} />
          {role === "viewer" && <span className="ml-1 inline-flex items-center gap-1 text-xs text-zinc-300"><User size={12} />Viewer</span>}
          <p className="mt-1 text-xs text-zinc-300">{online ? "Connected" : "Disconnected"}
            {status && <span className="text-ice-blue"> · {readinessLabels[status]}</span>}
          </p>
          {matchLabels[match] && <p className="text-xs text-zinc-300">{matchLabels[match]}</p>}
          {isHost && online && id !== userId && role === "viewer" &&
            <ParticipantActions id={id} name={name} disabled={disabled} manage={manage} />}
        </li>
      ))}
    </ul>
    </>
  );
}

function VoiceControls({ voice, connected }) {
  const state = useSyncExternalStore(voice.subscribe, voice.getSnapshot);
  return <div className="mx-3 mt-2 border-b border-accent-white/30 pb-2 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="inline-flex items-center gap-1 font-semibold text-ice-blue"><Mic size={14} />VOICE{state.joined && ` · ${state.peers.length + 1}/6`}</span>
      <button type="button" className="min-h-8 px-2 font-semibold text-ice-blue enabled:hover:bg-deep-navy disabled:opacity-50"
        disabled={!connected && !state.joined && !state.pending} onClick={state.joined || state.pending ? voice.leave : voice.join}>
        {state.joined ? "Leave voice" : state.pending ? "Cancel voice join" : "Join voice"}
      </button>
    </div>
    <p role="status" aria-label="Voice status" className="text-zinc-300">{state.status}{state.joined && " · Microphone on"}</p>
    {state.peers.length > 0 && <ul aria-label="Voice connections" className="mt-1 max-h-24 overflow-y-auto text-zinc-300">
      {state.peers.map((peer) => <li key={peer.connectionId} className="flex justify-between gap-2">
        <bdi className="min-w-0 truncate">{peer.name}</bdi><span>{peer.status}</span>
      </li>)}
    </ul>}
    {state.error && <p role="alert" className="mt-1 text-red-300">{state.error}</p>}
    {state.blocked && <button type="button" className="mt-1 min-h-8 text-ice-blue" onClick={voice.retryPlayback}>Enable voice audio</button>}
  </div>;
}

export function RoomChat({ chat, voice, userId, readiness, isHost, movie }) {
  const state = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const { messages, connected, roomId, generation, outgoing, evictedThrough, typing, readThrough } = state;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const replyTo = outgoing?.replyTo ?? state.replyTo;
  const newest = messages.at(-1)?.sequence;
  const writers = typing.filter(({ id }) => id !== userId);
  const unread = readThrough === null ? 0 : messages.filter((item) =>
    item.type === "text" && !item.deleted && item.userId !== userId && item.sequence > readThrough).length;
  const toggleLabel = unread ? `Toggle chat, ${unread} unread ${unread === 1 ? "message" : "messages"}` : "Toggle chat";
  const [open, setOpen] = useState(false);
  const [participants, setParticipants] = useState(false);
  const toggle = useRef(null);
  const input = useRef(null);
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
  }, [open, participants, newest]);

  useLayoutEffect(() => {
    if (!open || participants || !unread) return;
    const marker = end.current;
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1).isIntersecting && !document.hidden && !document.fullscreenElement) chat.markRead(newest);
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
  }, [open, participants, newest, unread, chat]);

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
        <VoiceControls voice={voice} connected={connected} />
        <div className="flex gap-2 px-3 pt-2 text-xs text-zinc-300">
          <p role="status">{connected ? "Connected" : "Disconnected · Waiting to rejoin"}</p>
          <p role="status" aria-label="Typing indicator" className="flex min-w-0 gap-1 text-ice-blue">
            {writers.length > 0 && <>
              <bdi className="truncate">{writers[0].name}</bdi>
              <span className="shrink-0">{writers.length === 1 ? "is typing…" : `+ ${writers.length - 1} typing…`}</span>
            </>}
          </p>
        </div>
        {open && participants && <Participants key={`${generation}:${readiness?.hostEpoch}`} readiness={readiness}
          userId={userId} chat={chat} isHost={isHost} connected={connected} />}
        <div hidden={participants} className="flex min-h-0 flex-1 flex-col">
          <div className="room-scroll" ref={log} role="log" aria-label="Chat messages" tabIndex={0}
            onScroll={({ currentTarget }) => {
              nearBottom.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <= 48;
            }}>
            <div className="space-y-3">
              {evictedThrough > 0 && <p className="text-xs text-zinc-300">Older messages are no longer available.</p>}
              {!messages.length && <p className="text-zinc-300">No messages yet.</p>}
              {messages.map((message) => <ChatMessage key={message.id} message={message} parent={byId.get(message.replyTo)}
                userId={userId} chat={chat} connected={connected} canReply={!outgoing} input={input} isHost={isHost}
                movie={message.movieTime && movie} />)}
            </div>
            <div ref={end} className="h-px" />
          </div>
          <Composer key={`${roomId}:${generation}`} chat={chat} userId={userId} outgoing={outgoing} connected={connected}
            input={input} replyTo={replyTo} parent={byId.get(replyTo)} movie={movie} />
        </div>
      </aside>
    </>
  );
}
