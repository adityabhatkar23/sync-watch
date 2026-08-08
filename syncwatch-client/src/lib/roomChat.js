import { v4 as uuid } from "uuid";

const emptyChat = { connected: false, messages: [], outgoing: null, highWater: -1, evictedThrough: 0 };
const retryWindow = 60000;

function expiredAttempt(attempt) {
  return { ...attempt, expired: true, error: "Retry expired. Delivery could not be confirmed." };
}

export function createRoomChat() {
  let socket;
  let retryTimer;
  let state = emptyChat;
  const listeners = new Set();

  function update(next) {
    if (!next.outgoing || next.outgoing.expired) clearTimeout(retryTimer);
    state = next;
    for (const listener of listeners) listener();
  }

  function currentRoom(data) {
    return socket && data?.roomId === state.roomId && data.generation === state.generation;
  }

  function validMessage(message) {
    return currentRoom(message) && Number.isSafeInteger(message.sequence) && message.sequence > 0 &&
      typeof message.id === "string" && Number.isSafeInteger(message.timestamp) && typeof message.name === "string" &&
      (message.type === "join" || message.type === "leave" || (message.type === "text" && typeof message.text === "string"));
  }

  function reconcile(entries, evictedThrough, highWater) {
    evictedThrough = Math.max(state.evictedThrough, evictedThrough);
    const texts = entries.filter((item) => item.type === "text" && item.sequence > evictedThrough);
    const notices = entries.filter((item) => item.type !== "text").slice(-50);
    const messages = [...texts.slice(-200), ...notices].sort((a, b) => a.sequence - b.sequence);
    let { outgoing } = state;
    if (outgoing && texts.some((item) => item.userId === outgoing.userId && item.clientId === outgoing.clientId &&
      item.text === outgoing.text)) outgoing = null;
    if (outgoing && evictedThrough > outgoing.afterSequence) outgoing = expiredAttempt(outgoing);
    update({ ...state, messages, outgoing, evictedThrough, highWater: highWater ?? state.highWater,
      connected: highWater !== undefined || state.connected });
  }

  function receiveHistory(snapshot) {
    if (!currentRoom(snapshot)) return;
    const { highWater, evictedThrough, messages } = snapshot;
    if (!Number.isSafeInteger(highWater) || highWater < 0 || highWater < state.highWater ||
      !Number.isSafeInteger(evictedThrough) || evictedThrough < 0 || evictedThrough > highWater ||
      !Array.isArray(messages) || messages.length > 200) return;
    const ids = new Set();
    let previous = evictedThrough;
    for (const message of messages) {
      if (!validMessage(message) || message.type !== "text" || message.sequence <= previous ||
        message.sequence > highWater || ids.has(message.id)) return;
      ids.add(message.id);
      previous = message.sequence;
    }
    const live = state.messages.filter((item) => (item.type !== "text" || item.sequence > highWater) && !ids.has(item.id));
    reconcile([...messages, ...live], evictedThrough, highWater);
  }

  function receive(message) {
    if (!validMessage(message) || message.sequence <= state.highWater ||
      state.messages.some((item) => item.id === message.id || item.sequence === message.sequence)) return;
    const { evictedThrough = 0 } = message;
    if (!Number.isSafeInteger(evictedThrough) || evictedThrough < 0 || evictedThrough >= message.sequence) return;
    const entries = [...state.messages, message];
    if (message.sequence < state.messages.at(-1)?.sequence) entries.sort((a, b) => a.sequence - b.sequence);
    reconcile(entries, evictedThrough);
  }

  function detach() {
    socket?.off("chat-message", receive);
    socket?.off("chat-history", receiveHistory);
    socket = null;
  }

  function disconnect() {
    detach();
    const outgoing = state.outgoing && !state.outgoing.error ? { ...state.outgoing, error: "Delivery unconfirmed." } : state.outgoing;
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
    socket.on("chat-history", receiveHistory);
    update({ ...previous, roomId, generation, connected: false });
  }

  function send(text, userId) {
    const { roomId, generation, outgoing } = state;
    if (!socket?.connected || !state.connected || !text.trim() || [...text].length > 2000) return false;
    if (outgoing && (!outgoing.error || outgoing.expired || outgoing.text !== text || outgoing.userId !== userId)) return false;
    if (outgoing && Date.now() >= outgoing.expiresAt) {
      update({ ...state, outgoing: expiredAttempt(outgoing) });
      return false;
    }
    const clientId = outgoing?.clientId ?? uuid();
    const afterSequence = outgoing?.afterSequence ?? Math.max(state.highWater, state.messages.at(-1)?.sequence ?? 0);
    const expiresAt = outgoing?.expiresAt ?? Date.now() + retryWindow;
    const attempt = { userId, text, clientId, afterSequence, expiresAt };
    if (!outgoing) retryTimer = setTimeout(() => {
      if (state.outgoing?.clientId === clientId) update({ ...state, outgoing: expiredAttempt(state.outgoing) });
    }, retryWindow);
    update({ ...state, outgoing: attempt });
    socket.timeout(8000).emit("chat-send", { roomId, generation, clientId, text, afterSequence }, (error, response) => {
      if (state.outgoing !== attempt) return;
      if (!error && response?.ok) receive({ ...response.message, evictedThrough: response.evictedThrough });
      if (state.outgoing !== attempt) return;
      if (response?.error === "retry-expired") return update({ ...state, outgoing: expiredAttempt(attempt) });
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
