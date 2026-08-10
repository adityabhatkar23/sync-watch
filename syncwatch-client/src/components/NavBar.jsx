import React, { useState } from "react";
import { Star, User } from "lucide-react";
import { Logo, PixelIcon } from "./PixelChrome";

const Navbar = ({ roomId, isHost, mediaName, unread = 0, onLeave, onChooseFile, videoOpen, onToggleVideo, chatOpen, onToggleChat }) => {
  const [statusMsg, setStatusMsg] = useState("");

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}?room=${roomId}`);
      setStatusMsg("Invite link copied");
    } catch {
      setStatusMsg(`Room code: ${roomId}`);
    }
    setTimeout(() => setStatusMsg(""), 3000);
  };

  const chatLabel = unread ? `Toggle chat, ${unread} unread ${unread === 1 ? "message" : "messages"}` : "Toggle chat";

  return (
    <>
      <header className="room-top">
        <div className="room-brand">
          <Logo className="room-logo" />
          <div className="code-plate">
            <span className="sync-sq" aria-hidden="true" />
            <span className="mono">{roomId}</span>
          </div>
          <span className="role-badge" title={isHost ? "You are the host" : "You are a viewer"}>
            {isHost ? <Star size={11} fill="currentColor" /> : <User size={11} />}
            {isHost ? "Host" : "Viewer"}
          </span>
          {mediaName && <span className="room-media" title={mediaName}>{mediaName}</span>}
        </div>
        <div className="room-actions">
          <button type="button" onClick={onChooseFile}>
            <PixelIcon name="folder" /><span>{mediaName ? "Change media" : "Load media"}</span>
          </button>
          <button type="button" onClick={copyLink}>
            <PixelIcon name="invite" /><span>Invite</span>
          </button>
          <button type="button" aria-controls="room-video" aria-expanded={videoOpen} aria-pressed={videoOpen}
            onClick={onToggleVideo}>
            <PixelIcon name="cam" /><span>Video</span>
          </button>
          <button type="button" id="room-panel-toggle" aria-label={chatLabel} aria-controls="room-panel"
            aria-expanded={chatOpen} aria-pressed={chatOpen} onClick={onToggleChat}>
            <PixelIcon name="chat" /><span>Chat</span>
            {unread > 0 && <span className="unread-count">{unread > 99 ? "99+" : unread}</span>}
          </button>
          <button type="button" className="quiet" onClick={onLeave}>Leave</button>
        </div>
      </header>
      <div className="room-status" role="status">{statusMsg}</div>
    </>
  );
};

export default Navbar;
