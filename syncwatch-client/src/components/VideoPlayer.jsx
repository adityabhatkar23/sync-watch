import Navbar from "./NavBar";


export const VideoPlayer = ({ videoRef, roomId, isHost, playbackError, onLeave, onEvent, onReady }) => {
  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file && videoRef.current) {
      videoRef.current.src = URL.createObjectURL(file);
    }
  };
  return (
    <div className="flex- flex flex-col items-center p-4 min-h-screen w-screen bg-near-black">
      <Navbar
        roomId={roomId}
        isHost={isHost}
        onLeave={onLeave}
        onFileChange={handleFileChange}
      />
      {playbackError && (
        <p role="alert" className="text-red-400 text-sm mb-4">
          {playbackError}
        </p>
      )}
      <video
        className="md:h-[500px] w-full max-w-4xl rounded-2xl"
        ref={videoRef}
        controls
        onLoadedMetadata={() => onReady("metadata")}
        onCanPlay={() => onReady("canplay")}
        onPlaying={() => onReady("playing")}
        onWaiting={() => onReady("waiting")}
        onStalled={() => onReady("stalled")}
        onEmptied={() => onReady("emptied")}
        onError={() => onReady("error")}
        onPlay={() => onEvent("play")}
        onPause={() => onEvent("pause")}
        onSeeked={() => onEvent("seek")}
        onRateChange={() => onEvent("rate")}
      />
    </div>
  );
};
