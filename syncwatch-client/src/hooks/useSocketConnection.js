import { useCallback, useEffect, useRef } from "react";
import { io } from "socket.io-client";

export function useSocketConnection() {
  const socketRef = useRef(null);

  useEffect(() => {
    const socket = io(import.meta.env.VITE_BACKEND_URL, {
      withCredentials: true,
      autoConnect: false,
      transports: ["websocket"],
    });
    socketRef.current = socket;

    return () => {
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  const connectSocket = useCallback(() => {
    const socket = socketRef.current;
    if (socket && !socket.active) socket.connect();
  }, []);

  const disconnectSocket = useCallback(() => {
    socketRef.current?.disconnect();
  }, []);

  return { socketRef, connectSocket, disconnectSocket };
}
