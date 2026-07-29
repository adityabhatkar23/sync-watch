const { Pool } = require("pg");

function createPool(database) {
  return new Pool(database);
}

module.exports = { createPool };
