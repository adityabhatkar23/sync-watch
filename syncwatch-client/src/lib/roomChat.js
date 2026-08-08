import { v4 as uuid } from "uuid";

const emptyChat = { connected: false, messages: [], outgoing: null, highWater: -1, evictedThrough: 0, readThrough: null, typing: [], replyTo: null };
const retryWindow = 60000;

function expiredAttempt(attempt) {
  return { ...attempt, expired: true, error: "Retry expired. Delivery could not be confirmed." };
}

export function createRoomChat() {
  let socket;
  let retryTimer;
  let typingTimer;
  let nextTypingSignal = 0;
  let membership;
  let state = emptyChat;
  const listeners = new Set();
  const earlyUpdates = new Map();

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

  function latestMessage(message, current = earlyUpdates.get(message.id)) {
    if (current?.sequence !== message.sequence) return message;
    return current.deleted || current.version >= message.version ? current : message;
  }

  function reconcile(entries, evictedThrough, highWater) {
    evictedThrough = Math.max(state.evictedThrough, evictedThrough);
    const texts = entries.filter((item) => item.type === "text" && item.sequence > evictedThrough).map((item) => {
      const latest = latestMessage(item);
      earlyUpdates.delete(item.id);
      return latest;
    });
    for (const [id, item] of earlyUpdates) {
      if (item.sequence <= evictedThrough || item.sequence <= highWater) earlyUpdates.delete(id);
    }
    const notices = entries.filter((item) => item.type !== "text").slice(-50);
    const messages = [...texts.slice(-200), ...notices].sort((a, b) => a.sequence - b.sequence);
    let { outgoing } = state;
    if (outgoing && texts.some((item) => item.userId === outgoing.userId && item.clientId === outgoing.clientId)) outgoing = null;
    if (outgoing && evictedThrough > outgoing.afterSequence) outgoing = expiredAttempt(outgoing);
    update({ ...state, messages, outgoing, evictedThrough, highWater: highWater ?? state.highWater,
      readThrough: state.readThrough ?? highWater ?? null,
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
    const retained = new Map(state.messages.map((item) => [item.id, item]));
    const history = messages.map((message) => latestMessage(message, retained.get(message.id)));
    const live = state.messages.filter((item) => (item.type !== "text" || item.sequence > highWater) && !ids.has(item.id));
    reconcile([...history, ...live], evictedThrough, highWater);
  }

  function receiveUpdate(message) {
    if (!validMessage(message) || message.type !== "text" || !Number.isSafeInteger(message.version) ||
      message.version < 1 || message.sequence <= state.evictedThrough) return;
    const index = state.messages.findIndex((item) => item.id === message.id);
    const previous = state.messages[index];
    if (!previous) {
      if (message.sequence <= state.highWater) return;
      if (state.outgoing && state.outgoing.clientId === message.clientId && state.outgoing.userId === message.userId) {
        receive(message);
        return;
      }
      earlyUpdates.set(message.id, latestMessage(message));
      if (earlyUpdates.size > 200) earlyUpdates.delete(earlyUpdates.keys().next().value);
      return;
    }
    if (previous.sequence !== message.sequence || latestMessage(message, previous) === previous) return;
    const messages = state.messages.slice();
    messages[index] = message;
    update({ ...state, messages });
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

  function markRead(sequence) {
    if (state.readThrough !== null && sequence > state.readThrough) update({ ...state, readThrough: sequence });
  }

  function receiveTyping(data) {
    if (!currentRoom(data) || !Array.isArray(data.participants) || data.participants.length > 32 ||
      !data.participants.every((item) => typeof item?.name === "string" && item.id != null)) return;
    update({ ...state, typing: data.participants });
  }

  function setTyping(active) {
    const { roomId, generation } = state;
    if (!active) {
      if (!typingTimer) return;
      clearTimeout(typingTimer);
      typingTimer = null;
      nextTypingSignal = 0;
    } else {
      if (!state.connected || !socket?.connected) return;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => setTyping(false), 2500);
      const now = performance.now();
      if (now < nextTypingSignal) return;
      nextTypingSignal = now + 1500;
    }
    if (socket?.connected) socket.emit("chat-typing", { roomId, generation, active });
  }

  function detach() {
    membership = null;
    setTyping(false);
    socket?.off("chat-message", receive);
    socket?.off("chat-update", receiveUpdate);
    socket?.off("chat-history", receiveHistory);
    socket?.off("room-typing", receiveTyping);
    socket = null;
  }

  function disconnect() {
    detach();
    const outgoing = state.outgoing && !state.outgoing.error ? { ...state.outgoing, error: "Delivery unconfirmed." } : state.outgoing;
    update({ ...state, connected: false, outgoing, typing: [] });
  }

  function clear() {
    detach();
    earlyUpdates.clear();
    update(emptyChat);
  }

  function connect(connection, { roomId, generation }) {
    detach();
    const previous = roomId === state.roomId && generation === state.generation ? state : emptyChat;
    if (previous === emptyChat) earlyUpdates.clear();
    membership = { roomId, generation };
    socket = connection;
    socket.on("chat-message", receive);
    socket.on("chat-update", receiveUpdate);
    socket.on("chat-history", receiveHistory);
    socket.on("room-typing", receiveTyping);
    update({ ...previous, roomId, generation, connected: false, typing: [] });
  }

  async function manage(hostEpoch, action, targetId) {
    if (!socket?.connected || !state.connected) return "Disconnected.";
    const scope = membership;
    const payload = { ...scope, hostEpoch, action, ...(targetId !== undefined && { targetId }) };
    const response = await socket.timeout(8000).emitWithAck("room-action", payload).catch(() => null);
    if (membership !== scope) return "Room connection changed.";
    if (response?.ok) return "";
    if (response?.error === "rate-limited") return "Too many actions. Try again shortly.";
    if (response?.error === "invalid-target") return "Participant is no longer connected.";
    return "Room action unconfirmed. Check the participant list.";
  }

  async function act(messageId, changes) {
    if (!socket?.connected || !state.connected) return "Disconnected.";
    const scope = membership;
    const response = await socket.timeout(8000).emitWithAck("chat-action", { ...scope, messageId, ...changes }).catch(() => null);
    if (membership !== scope) return "Room connection changed.";
    if (response?.ok) {
      if (response.message) receiveUpdate(response.message);
      return "";
    }
    if (response?.error === "rate-limited") return "Too many actions. Try again shortly.";
    if (changes.action === "seek") return "Movie time unavailable.";
    if (response?.error === "stale-version") return "Message changed. Reopen it to try again.";
    if (response?.error === "size-limit" || response?.error === "reaction-limit") return "Message limit reached.";
    return "Could not update this message.";
  }

  function send(text, userId, movieTime) {
    const { roomId, generation, outgoing } = state;
    if (!socket?.connected || !state.connected || !text.trim() || [...text].length > 2000) return false;
    if (outgoing && (!outgoing.error || outgoing.expired || outgoing.text !== text || outgoing.userId !== userId)) return false;
    if (outgoing && (outgoing.movieTime?.mediaId !== movieTime?.mediaId || outgoing.movieTime?.seconds !== movieTime?.seconds)) return false;
    if (outgoing && Date.now() >= outgoing.expiresAt) {
      update({ ...state, outgoing: expiredAttempt(outgoing) });
      return false;
    }
    const clientId = outgoing?.clientId ?? uuid();
    const afterSequence = outgoing?.afterSequence ?? Math.max(state.highWater, state.messages.at(-1)?.sequence ?? 0);
    const expiresAt = outgoing?.expiresAt ?? Date.now() + retryWindow;
    const replyTo = outgoing ? outgoing.replyTo : state.replyTo;
    const attempt = { userId, text, clientId, afterSequence, expiresAt, replyTo, movieTime };
    if (!outgoing) retryTimer = setTimeout(() => {
      if (state.outgoing?.clientId === clientId) update({ ...state, outgoing: expiredAttempt(state.outgoing) });
    }, retryWindow);
    setTyping(false);
    update({ ...state, outgoing: attempt, replyTo: null });
    const payload = { roomId, generation, clientId, text, afterSequence, ...(replyTo && { replyTo }), ...(movieTime && { movieTime }) };
    socket.timeout(8000).emit("chat-send", payload, (error, response) => {
      if (state.outgoing !== attempt) return;
      if (!error && response?.ok) receive({ ...response.message, evictedThrough: response.evictedThrough });
      if (state.outgoing !== attempt) return;
      if (response?.error === "retry-expired") return update({ ...state, outgoing: expiredAttempt(attempt) });
      const reason = response?.error === "movie-unavailable" ? "Movie time unavailable." :
        response?.error === "unavailable" ? "Reply target unavailable." :
        response?.error === "rate-limited" ? "Too many messages. Wait a few seconds." :
        error ? "Delivery unconfirmed." : "Message not sent.";
      update({ ...state, outgoing: { ...attempt, error: reason } });
    });
    return true;
  }

  return {
    connect, disconnect, clear, send, markRead, setTyping, act, manage,
    reply: (replyTo) => update({ ...state, replyTo }),
    edit: () => update({ ...state, replyTo: state.outgoing?.replyTo ?? null, outgoing: null }),
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
