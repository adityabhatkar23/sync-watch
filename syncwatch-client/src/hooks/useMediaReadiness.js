import { useEffect, useState } from "react";
import { autoplayBlockedMessage } from "../lib/playbackSync";

export function useMediaReadiness(videoRef, { file, loading, error }, playbackError) {
  const [status, setStatus] = useState("loading");
  const blocked = playbackError === autoplayBlockedMessage || error === autoplayBlockedMessage;

  useEffect(() => {
    const video = videoRef.current;
    if (!file || !video) return;
    let playable = false;
    let needsGesture = blocked;
    function update(event) {
      if (event?.type === "emptied") playable = false;
      if (event?.type === "playing") needsGesture = false;
      if (video.error || event?.type === "error") setStatus("error");
      else if (needsGesture) setStatus("blocked");
      else if (video.seeking || video.readyState < 3 || event?.type === "waiting") {
        setStatus(playable ? "buffering" : "loading");
      } else {
        playable = true;
        setStatus("ready");
      }
    }
    const events = ["loadedmetadata", "canplay", "playing", "waiting", "stalled", "seeking", "seeked", "emptied", "error"];
    update();
    for (const name of events) video.addEventListener(name, update);
    return () => {
      for (const name of events) video.removeEventListener(name, update);
    };
  }, [videoRef, file, blocked]);

  if (!file) return null;
  if (loading) return "loading";
  if ((playbackError && playbackError !== autoplayBlockedMessage) || (error && status === "loading")) return "error";
  return status;
}
