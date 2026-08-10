import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Clock3, Lock, LockOpen, Pencil, Reply, RotateCcw, SmilePlus, Star, Trash2, User, UserMinus, X } from "lucide-react";
import { VoiceControls } from "./VoiceControls";
import { PixelIcon } from "./PixelChrome";
import { matchLabels, readinessLabels } from "../lib/roomLabels";
import { clock } from "../lib/movieTime";

const messageTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function MemberName({ name, own, role }) {
  return (
    <span className="member-name">
      <bdi>{name}</bdi>{own && <span className="member-you"> (you)</span>}
      {role === "host" && <span className="member-role"><Star size={12} fill="currentColor" />Host</span>}
    </span>
  );
}

const emojis = ["👍", "❤️", "😂", "😮", "😢"];

function availableTime(movie, time) {
  return movie && movie.mediaId === time.mediaId && time.seconds < movie.timeLimit;
}

function Quote({ parent }) {
  return (
    <blockquote className="chat-quote">
      {!parent || parent.deleted ? "Message unavailable" : <><bdi className="quote-name">{parent.name}</bdi> · <bdi>{parent.text}</bdi></>}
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
    <div className="chat-message-body" onKeyDown={(event) => {
      if (event.key !== "Escape" || !mode || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      event.preventDefault();
      if (!busy) dismiss();
    }}>
      {editing ? (
        <textarea ref={editor} className="chat-edit-input" rows={3} dir="auto"
          aria-label="Edit message text" maxLength={4001} readOnly={busy} value={draft} onChange={(event) => setDraft(event.target.value)} />
      ) : <p dir="auto" className="chat-text">{message.text}</p>}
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
      {mode && <div className="message-actions message-actions-open">
        {mode === "react" ? reactions : <>
          {editing && <span className={length > 2000 ? "message-error" : "message-count"}>{length}/2000</span>}
          <button type="button" className="accent-action" disabled={disabled || (editing && (!draft.trim() || length > 2000))}
            onClick={() => apply(editing ? { action: "edit", version, text: draft } : { action: "delete", version })}>
            {editing ? "Save edit" : "Confirm delete"}
          </button>
        </>}
        <button type="button" ref={cancel} disabled={busy} onClick={dismiss}>Cancel</button>
      </div>}
      {error && <p role="alert" className="message-error">{error}</p>}
    </div>
  );
}

const ChatMessage = memo(function ChatMessage({ message, parent, userId, chat, connected, canReply, input, isHost, movie }) {
  const { name, type, timestamp, role } = message;
  const time = <time className="chat-time" dateTime={new Date(timestamp).toISOString()}>{messageTime.format(timestamp)}</time>;
  if (type !== "text") return (
    <p className="chat-system">
      <span><bdi>{name}</bdi> {type === "join" ? "joined" : "left"} the room</span>{time}
    </p>
  );
  return (
    <div className="chat-message">
      <div className="chat-message-head">
        <MemberName name={name} own={message.userId === userId} role={role} />
        {message.edited && <span className="chat-edited">Edited</span>}{time}
      </div>
      {message.replyTo && <Quote parent={parent} />}
      {message.deleted ? <p className="chat-deleted">Message deleted</p> :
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
    <form className="composer" onSubmit={submit} onKeyDown={(event) => {
      if (event.key !== "Escape" || !replyTo || pending || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      event.preventDefault();
      cancelReply();
    }}>
      {replyTo && <div className="composer-reply">
        <Quote parent={parent} />
        <button type="button" aria-label="Cancel reply" className="composer-cancel" disabled={Boolean(pending)}
          onClick={cancelReply}><X size={16} /></button>
      </div>}
      <div className="composer-row">
        <textarea ref={input} rows={2} aria-label="Chat message" aria-describedby="chat-help" placeholder="Message the room…"
          className="composer-input" dir="auto" maxLength={4001}
          value={text} readOnly={Boolean(pending)} onBlur={() => chat.setTyping(false)} onChange={(event) => {
            editDraft();
            setDraft(event.target.value);
            chat.setTyping(Boolean(event.target.value.trim()));
          }} onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) submit(event);
          }} />
        <button type="submit" className="composer-send primary-room"
          disabled={disabled} aria-label={outgoing?.error ? "Retry message" : "Send message"}>
          {outgoing?.error ? <RotateCcw size={16} /> : "Send"}
        </button>
      </div>
      <div className="composer-tools">
        <button type="button" className="composer-time"
          aria-label={time ? "Remove movie time" : "Attach current movie time"} disabled={pending || (!time && (!connected || !movie))}
          onClick={() => {
            const position = time ? null : movie.position();
            if (!time && !position) return setTimeError(true);
            editDraft();
            setAttached(position);
            input.current.focus({ preventScroll: true });
          }}>
          <Clock3 size={13} /> {time ? <><span className="movie-time">{clock(time.seconds)}</span><X size={14} /></> : "Attach movie time"}
        </button>
      </div>
      <div id="chat-help" className="composer-help">
        <span>Shift+Enter for a new line</span>
        <span className={length > 2000 ? "message-error" : "composer-count"}>{length}/2000</span>
      </div>
      <p role="status" className="composer-status">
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
    <div className="message-actions participant-actions" onKeyDown={(event) => {
      if (!confirming || event.key !== "Escape") return;
      event.stopPropagation();
      cancelRemoval();
    }}>
      <button type="button" aria-label={`Make ${name} host`} disabled={disabled || confirming}
        onClick={() => manage("transfer", id)}><Star size={13} />Make host</button>
      <button type="button" ref={trigger} aria-label={`Remove ${name}`} aria-expanded={confirming} disabled={disabled}
        onClick={() => setConfirming(!confirming)}><UserMinus size={14} />Remove</button>
      {confirming && <>
        <p className="participant-confirm">Remove <bdi>{name}</bdi> from all tabs? They can’t rejoin this room.</p>
        <button type="button" aria-label={`Confirm removal of ${name}`} className="accent-action" disabled={disabled}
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

  if (!readiness) return <p className="people-empty">Waiting for room status…</p>;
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
    <div className="people-panel">
      <div className="people-toolbar">
        <span role="status" className="people-lock">
          {locked ? <Lock size={13} /> : <LockOpen size={13} />}{locked ? "Room locked" : "Room open"}
        </span>
        {isHost && <button type="button" disabled={disabled}
          onClick={() => manage(locked ? "unlock" : "lock")}>{locked ? "Unlock room" : "Lock room"}</button>}
      </div>
      <p role="status" className="people-feedback">{feedback}</p>
      <ul ref={list} className="people-list room-scroll" aria-label="Room participants" tabIndex={0}>
        {[...participants, ...reconnecting].map(({ id, name, role, status, match, connected: online }) => (
          <li key={id} className="person-row">
            <div className="person-head">
              <MemberName name={name} role={role} own={id === userId} />
              {role === "viewer" && <span className="person-role"><User size={12} />Viewer</span>}
            </div>
            <p className="person-meta">{online ? "Connected" : "Disconnected"}
              {status && <span className="person-ready"> · {readinessLabels[status]}</span>}
            </p>
            {matchLabels[match] && <p className="person-match">{matchLabels[match]}</p>}
            {isHost && online && id !== userId && role === "viewer" &&
              <ParticipantActions id={id} name={name} disabled={disabled} manage={manage} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function RoomChat({ chat, voice, userId, readiness, isHost, movie, open, onClose }) {
  const state = useSyncExternalStore(chat.subscribe, chat.getSnapshot);
  const { messages, connected, roomId, generation, outgoing, evictedThrough, typing, readThrough } = state;
  const byId = new Map(messages.map((message) => [message.id, message]));
  const replyTo = outgoing?.replyTo ?? state.replyTo;
  const newest = messages.at(-1)?.sequence;
  const writers = typing.filter(({ id }) => id !== userId);
  const unread = readThrough === null ? 0 : messages.filter((item) =>
    item.type === "text" && !item.deleted && item.userId !== userId && item.sequence > readThrough).length;
  const [participants, setParticipants] = useState(false);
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
    onClose?.();
  }

  function handleKeys(event) {
    event.stopPropagation();
    if (open && event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      close();
    }
  }

  return (
    <aside className="side room-panel" id="room-panel" ref={panel} tabIndex={-1} hidden={!open} aria-label="Room chat and participants"
      onKeyDown={handleKeys} onKeyUp={(event) => event.stopPropagation()}>
      <div className="win-title room-panel-title">
        <span>Room</span>
        <button type="button" className="quiet" onClick={close}>Close panel</button>
      </div>
      <div className="room-views" role="group" aria-label="Room panel tabs">
        <button type="button" className={!participants ? "on" : ""} aria-pressed={!participants} onClick={() => setParticipants(false)}>
          <PixelIcon name="chat" />Chat
        </button>
        <button type="button" className={participants ? "on" : ""} aria-pressed={participants} onClick={() => { chat.setTyping(false); setParticipants(true); }}>
          <PixelIcon name="people" />People{readiness && ` (${readiness.participants.length})`}
        </button>
      </div>
      <VoiceControls voice={voice} connected={connected} />
      <div className="room-connection">
        <p role="status">{connected ? "Connected" : "Disconnected · Waiting to rejoin"}</p>
        <p role="status" aria-label="Typing indicator" className="typing-indicator">
          {writers.length > 0 && <>
            <bdi>{writers[0].name}</bdi>
            <span>{writers.length === 1 ? "is typing…" : `+ ${writers.length - 1} typing…`}</span>
          </>}
        </p>
      </div>
      {open && participants && <Participants key={`${generation}:${readiness?.hostEpoch}`} readiness={readiness}
        userId={userId} chat={chat} isHost={isHost} connected={connected} />}
      <div hidden={participants} className="chat-view">
        <div className="room-scroll chat-log" ref={log} role="log" aria-label="Chat messages" tabIndex={0}
          onScroll={({ currentTarget }) => {
            nearBottom.current = currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <= 48;
          }}>
          <div className="chat-messages">
            {evictedThrough > 0 && <p className="chat-notice">Older messages are no longer available.</p>}
            {!messages.length && <p className="chat-notice">No messages yet.</p>}
            {messages.map((message) => <ChatMessage key={message.id} message={message} parent={byId.get(message.replyTo)}
              userId={userId} chat={chat} connected={connected} canReply={!outgoing} input={input} isHost={isHost}
              movie={message.movieTime && movie} />)}
          </div>
          <div ref={end} className="chat-end" />
        </div>
        <Composer key={`${roomId}:${generation}`} chat={chat} userId={userId} outgoing={outgoing} connected={connected}
          input={input} replyTo={replyTo} parent={byId.get(replyTo)} movie={movie} />
      </div>
    </aside>
  );
}
