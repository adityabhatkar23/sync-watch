const { randomInt } = require("crypto");

function generateRoomCode(rooms, length = 6, saved = false) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const ephemeral = chars.replace("S", "");
  let code;
  do {
    code = (saved ? "S" : ephemeral.charAt(randomInt(ephemeral.length))) +
      Array.from({ length: length - 1 }, () => chars.charAt(randomInt(chars.length))).join("");
  } while (rooms[code]);
  return code;
}

function isValidRoomId(roomId) {
  return typeof roomId === "string" && /^[A-HJ-NP-Z2-9]{6}$/.test(roomId);
}

module.exports = { generateRoomCode, isValidRoomId };
