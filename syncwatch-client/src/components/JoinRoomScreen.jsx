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
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const options = useRef(null);
  const confirm = useRef(null);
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
    try {
      const result = await requestSavedRooms("saved-room-action", payload);
      if (!result.ok) return setError(result.error);
      setEditing(null);
      setDeleting(null);
      await reload();
    } catch {
      setError("Could not update the saved room.");
    }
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
          <h3 id="recent-title">Recent rooms</h3>
          {error && <p role="status">{error}</p>}
          {!error && !entries.length && <p>No saved rooms yet.</p>}
          {entries.map((entry) => (
            <article key={entry.code}>
              <strong>{entry.name || entry.code}</strong>
              <p>{[sourceKindLabels[entry.kind], entry.title,
                position(entry.currentTime),
                entry.active ? "Active" : `Dormant · ${remaining(entry.expiresAt)}`].filter(Boolean).join(" · ")}</p>
              <div className="recent-actions">
                <button type="button" onClick={() => onJoin(entry.code)}>Rejoin</button>
                <button type="button" onClick={() => navigator.clipboard.writeText(`${window.location.origin}?room=${entry.code}`)
                  .catch(() => setError("Could not copy the invitation link."))}>Copy invitation</button>
                {entry.owner && <>
                  <button type="button" onClick={() => setEditing(entry)}>Manage</button>
                  <button type="button" onClick={() => { setDeleting(entry); confirm.current.showModal(); }}>Delete</button>
                </>}
              </div>
              {editing?.code === entry.code && <form onSubmit={(event) => {
                event.preventDefault();
                if (!entry.active && !editing.retention) {
                  setDeleting(entry);
                  confirm.current.showModal();
                  return;
                }
                void manage({ code: entry.code, id: entry.id, action: "update", name: editing.name, retention: editing.retention });
              }}>
                <label>Room name<input value={editing.name} maxLength={64}
                  onChange={(event) => setEditing({ ...editing, name: event.target.value })} /></label>
                <label>Retention<RetentionSelect value={editing.retention}
                  onChange={(seconds) => setEditing({ ...editing, retention: seconds })} /></label>
                <div className="recent-actions">
                  <button type="submit">Save changes</button>
                  <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </form>}
            </article>
          ))}
        </section>
        <dialog ref={confirm} className="join-counter saved-room-dialog" aria-labelledby="delete-room-title">
          <form method="dialog" onSubmit={(event) => {
            if (event.nativeEvent.submitter?.value === "delete" && deleting) {
              void manage({ code: deleting.code, id: deleting.id, action: "delete" });
            }
          }}>
            <h3 id="delete-room-title">Permanently delete this room?</h3>
            <p>{deleting?.name || deleting?.code} will no longer be available.</p>
            <div className="recent-actions">
              <button value="cancel">Cancel</button>
              <button value="delete">Delete room</button>
            </div>
          </form>
        </dialog>
      </section>
    </main>
  );
};
