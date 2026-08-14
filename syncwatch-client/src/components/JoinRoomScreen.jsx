import React, { useCallback, useEffect, useRef, useState } from "react";
import { Logo, SteppedButton } from "./PixelChrome";
import { sourceKindLabels } from "../lib/mediaSources";

const durations = [[0, "Close immediately"], [3600, "1 hour"], [86400, "24 hours"], [604800, "7 days"]];

function RetentionSelect({ value, onChange, zeroLabel = durations[0][1], ...props }) {
  return <select {...props} value={value} onChange={(event) => onChange(Number(event.target.value))}>
    {durations.map(([seconds, label]) => <option key={seconds} value={seconds}>{seconds === 0 ? zeroLabel : label}</option>)}
  </select>;
}

function remaining(expiresAt) {
  const minutes = Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 60000));
  if (minutes >= 1440) return `${Math.floor(minutes / 1440)}d ${Math.floor(minutes / 60) % 24}h left`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)}h ${minutes % 60}m left`;
  return minutes ? `${minutes}m left` : "Expired";
}

function position(time = 0) {
  const seconds = Math.floor(time);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part) => String(part).padStart(2, "0")).join(":");
}

export const JoinRoomScreen = ({ roomId, setRoomId, onJoin, onCreate, requestSavedRooms }) => {
  const [name, setName] = useState("");
  const [retention, setRetention] = useState(0);
  const [retainUrls, setRetainUrls] = useState(false);
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null);
  const options = useRef(null);
  const editor = useRef(null);
  const confirm = useRef(null);
  const recentTitle = useRef(null);
  const savedEntry = entries.find(entry => entry.code === editing?.code) ?? editing;
  const reload = useCallback(async () => {
    try {
      const result = await requestSavedRooms("saved-rooms");
      if (result.ok) setEntries(result.entries);
      setError(result.ok ? "" : result.error);
    } catch {
      setError("Could not load saved rooms.");
    }
  }, [requestSavedRooms]);

  useEffect(() => {
    const initial = setTimeout(reload, 0);
    const timer = setInterval(reload, 30000);
    return () => { clearTimeout(initial); clearInterval(timer); };
  }, [reload]);

  async function manage(payload) {
    setSaving(true);
    setActionError("");
    try {
      const result = await requestSavedRooms("saved-room-action", payload);
      if (!result.ok) return setActionError(result.error);
      if (confirm.current.open) confirm.current.close();
      editor.current.close();
      if (payload.action === "delete" || payload.retention === 0) recentTitle.current.focus();
      await reload();
    } catch {
      setActionError("Could not update the saved room.");
    } finally {
      setSaving(false);
    }
  }

  function preventDismissWhileSaving(event) {
    if (saving) event.preventDefault();
  }

  const handleJoin = (event) => {
    event.preventDefault();
    onJoin(roomId);
  };

  return (
    <main className="sw center lobby-screen">
      <Logo className="lobby-logo" />
      <section className="ticket-lobby" aria-labelledby="lobby-title">
        <h2 id="lobby-title">Room lobby</h2>
        <article className="room-ticket">
          <div className="ticket-face">
            <h3>Host a watch party</h3>
            <p>Create a room and share its code with your friends.</p>
            <button className="ticket-options" type="button" aria-haspopup="dialog" onClick={() => {
              setName("");
              setRetention(0);
              setRetainUrls(false);
              options.current.showModal();
            }}>Room options</button>
          </div>
          <div className="ticket-end">
            <div className="ticket-stub">
              <span>Room code</span>
              <strong className="mono ticket-code">AUTO</strong>
              <span className="ticket-perfprint" aria-hidden="true" />
            </div>
            <SteppedButton type="button" onClick={() => onCreate({ name: "", retention: 0, retainUrls: false })}>Create room</SteppedButton>
          </div>
        </article>
        <dialog ref={options} className="join-counter lobby-dialog" aria-labelledby="room-options-title">
          <form className="lobby-dialog-form" onSubmit={(event) => {
            event.preventDefault();
            options.current.close();
            onCreate({ name: retention > 0 ? name : "", retention, retainUrls: retention > 0 && retainUrls });
          }}>
            <h3 id="room-options-title">Room options</h3>
            <label htmlFor="create-room-lifetime">Room lifetime
              <RetentionSelect id="create-room-lifetime" value={retention} onChange={setRetention}
                zeroLabel="Until everyone leaves" aria-describedby={retention > 0 ? "create-room-lifetime-hint" : undefined} />
            </label>
            {retention > 0 && <>
              <p id="create-room-lifetime-hint">The room stays available for this long after everyone leaves.</p>
              <label>Room name (optional)
                <input name="roomName" value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />
              </label>
              <div className="ticket-privacy">
                <label>
                  <input type="checkbox" checked={retainUrls} aria-describedby="create-room-links-hint"
                    onChange={(event) => setRetainUrls(event.target.checked)} />
                  Remember media links
                </label>
                <p id="create-room-links-hint">Only public HTTPS links without a query string are saved.</p>
              </div>
            </>}
            <div className="dialog-actions">
              <button type="button" onClick={() => options.current.close()}>Cancel</button>
              <SteppedButton type="submit">Create room</SteppedButton>
            </div>
          </form>
        </dialog>
        <form className="join-counter" onSubmit={handleJoin}>
          <h3>Join a room</h3>
          <label htmlFor="room-entry">Room code</label>
          <div className="join-controls">
            <span className="auth-input">
              <input id="room-entry" name="room" spellCheck="false" autoComplete="off" className="mono"
                value={roomId} placeholder="Enter room code" required
                onChange={(e) => setRoomId(e.target.value)} />
            </span>
            <button type="submit">Join room</button>
          </div>
        </form>
        <section className="join-counter recent-rooms" aria-labelledby="recent-title">
          <h3 id="recent-title" ref={recentTitle} tabIndex={-1}>Recent rooms</h3>
          {error && <p role="status">{error}</p>}
          {!error && !entries.length && <p>No saved rooms yet.</p>}
          {entries.map((entry) => (
            <article key={entry.code}>
              <div>
                <strong>{entry.name || entry.code}</strong>
                <p>{[sourceKindLabels[entry.kind], entry.title,
                  position(entry.currentTime),
                  entry.active ? "Active" : `Dormant · ${remaining(entry.expiresAt)}`].filter(Boolean).join(" · ")}</p>
              </div>
              <div className="recent-actions">
                <button className="recent-rejoin" type="button" onClick={() => onJoin(entry.code)}>Rejoin</button>
                <button className="quiet" type="button" onClick={() => navigator.clipboard.writeText(`${window.location.origin}?room=${entry.code}`)
                  .catch(() => setError("Could not copy the invitation link."))}>Copy invitation</button>
                {entry.owner && <button className="quiet" type="button" aria-haspopup="dialog" onClick={() => {
                  setActionError("");
                  setEditing(entry);
                  editor.current.showModal();
                }}>Manage</button>}
              </div>
            </article>
          ))}
        </section>
        <dialog ref={editor} className="join-counter lobby-dialog" aria-labelledby="manage-room-title" onCancel={preventDismissWhileSaving}>
          <form className="lobby-dialog-form" onSubmit={(event) => {
            event.preventDefault();
            if (!editing || saving) return;
            const { code, id, name, retention } = editing;
            if (!savedEntry.active && retention === 0) {
              confirm.current.showModal();
              return;
            }
            void manage({ code, id, name, retention, action: "update" });
          }}>
            <h3 id="manage-room-title">Manage saved room</h3>
            <label>Room name<input value={editing?.name ?? ""} maxLength={64}
              onChange={(event) => setEditing({ ...editing, name: event.target.value })} /></label>
            <label>Retention<RetentionSelect value={editing?.retention ?? 0}
              onChange={(seconds) => setEditing({ ...editing, retention: seconds })} /></label>
            {actionError && <p role="alert">{actionError}</p>}
            <div className="dialog-actions">
              <button type="button" disabled={saving} aria-haspopup="dialog" onClick={() => confirm.current.showModal()}>Delete room</button>
              <button type="button" disabled={saving} onClick={() => editor.current.close()}>Cancel</button>
              <SteppedButton type="submit" disabled={saving}>Save changes</SteppedButton>
            </div>
          </form>
        </dialog>
        <dialog ref={confirm} className="join-counter lobby-dialog" aria-labelledby="delete-room-title"
          aria-describedby="delete-room-description" onCancel={preventDismissWhileSaving}>
          <form className="lobby-dialog-form" onSubmit={(event) => {
            event.preventDefault();
            if (editing && !saving) void manage({ code: editing.code, id: editing.id, action: "delete" });
          }}>
            <h3 id="delete-room-title">Permanently delete this room?</h3>
            <p id="delete-room-description">{savedEntry?.name || savedEntry?.code} will no longer be available.</p>
            {actionError && <p role="alert">{actionError}</p>}
            <div className="dialog-actions">
              <button type="button" disabled={saving} onClick={() => confirm.current.close()}>Cancel</button>
              <SteppedButton type="submit" disabled={saving}>Delete room</SteppedButton>
            </div>
          </form>
        </dialog>
      </section>
    </main>
  );
};
