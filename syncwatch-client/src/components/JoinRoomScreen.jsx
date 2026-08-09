import React from "react";
import { Logo, SteppedButton } from "./PixelChrome";

export const JoinRoomScreen = ({ roomId, setRoomId, onJoin, onCreate }) => {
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
          </div>
          <div className="ticket-end">
            <span>Room code</span>
            <strong className="mono ticket-code">AUTO</strong>
            <span className="ticket-perfprint" aria-hidden="true" />
            <SteppedButton type="button" onClick={onCreate}>Create room</SteppedButton>
          </div>
        </article>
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
      </section>
    </main>
  );
};
