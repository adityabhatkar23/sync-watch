const { randomInt } = require("crypto");

function generateRoomCode(rooms, length = 6) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length }, () =>
      chars.charAt(randomInt(chars.length))
    ).join("");
  } while (rooms[code]);
  return code;
}

function isValidRoomId(roomId) {
  return typeof roomId === "string" && /^[A-HJ-NP-Z2-9]{6}$/.test(roomId);
}

module.exports = { generateRoomCode, isValidRoomId };
