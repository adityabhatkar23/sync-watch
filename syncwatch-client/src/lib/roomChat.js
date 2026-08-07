import { v4 as uuid } from "uuid";

const emptyChat = { connected: false, messages: [], outgoing: null };

export function createRoomChat() {
  let socket;
  let state = emptyChat;
  const listeners = new Set();

  function update(next) {
    state = next;
    for (const listener of listeners) listener();
  }

  function receive(message) {
    if (!state.connected || message?.roomId !== state.roomId || message.generation !== state.generation ||
      !Number.isSafeInteger(message.sequence) || message.sequence < 1 || typeof message.id !== "string" ||
      !Number.isSafeInteger(message.timestamp) || typeof message.name !== "string" ||
      !["text", "join", "leave"].includes(message.type) || (message.type === "text" && typeof message.text !== "string")) return;
    const { messages, outgoing } = state;
    const delivered = outgoing && message.userId === outgoing.userId && message.clientId === outgoing.clientId;
    const late = message.sequence <= (messages.at(-1)?.sequence || 0);
    if (late && !delivered) return;
    const next = [...messages, message];
    if (late) next.sort((a, b) => a.sequence - b.sequence);
    update({ ...state, messages: next.slice(-200), outgoing: delivered ? null : outgoing });
  }

  function detach() {
    socket?.off("chat-message", receive);
    socket = null;
  }

  function disconnect() {
    detach();
    const outgoing = state.outgoing && { ...state.outgoing, error: "Delivery unconfirmed." };
    update({ ...state, connected: false, outgoing });
  }

  function clear() {
    detach();
    update(emptyChat);
  }

  function connect(connection, { roomId, generation }) {
    detach();
    const previous = roomId === state.roomId && generation === state.generation ? state : emptyChat;
    socket = connection;
    socket.on("chat-message", receive);
    update({ ...previous, roomId, generation, connected: true });
  }

  function send(text, userId) {
    const { roomId, generation, outgoing } = state;
    if (!socket?.connected || (outgoing && !outgoing.error) || !text.trim() || [...text].length > 2000) return false;
    const clientId = outgoing?.text === text ? outgoing.clientId : uuid();
    const attempt = { userId, text, clientId };
    update({ ...state, outgoing: attempt });
    socket.timeout(8000).emit("chat-send", { roomId, generation, clientId, text }, (error, response) => {
      if (state.outgoing !== attempt) return;
      if (!error && response?.ok) receive(response.message);
      if (state.outgoing !== attempt) return;
      const reason = response?.error === "rate-limited" ? "Too many messages. Wait a few seconds." :
        error ? "Delivery unconfirmed." : "Message not sent.";
      update({ ...state, outgoing: { ...attempt, error: reason } });
    });
    return true;
  }

  return {
    connect, disconnect, clear, send,
    edit: () => update({ ...state, outgoing: null }),
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
