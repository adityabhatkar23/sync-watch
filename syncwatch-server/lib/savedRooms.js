const retentions = new Set([0, 3600, 86400, 604800]);

function createSavedRooms(pool) {
  const live = "expires_at > now()";
  return {
    async create(code, owner, name, retention, snapshot) {
      const connection = await pool.connect();
      let rollbackError;
      try {
        await connection.query("BEGIN");
        await connection.query("SELECT id FROM public.users WHERE id = $1 FOR UPDATE", [owner]);
        const { rows } = await connection.query(`
          INSERT INTO public.saved_rooms (code, owner_id, name, retention_seconds, expires_at, snapshot, visitors)
          SELECT $1, $2, $3, $4::integer, now() + $4::integer * interval '1 second', $5, ARRAY[$2::uuid]
          WHERE (SELECT count(*) FROM public.saved_rooms WHERE owner_id = $2 AND ${live}) < 20
          ON CONFLICT (code) DO NOTHING RETURNING *`, [code, owner, name, retention, snapshot]);
        await connection.query("COMMIT");
        return rows[0];
      } catch (error) {
        try {
          await connection.query("ROLLBACK");
        } catch (failure) {
          rollbackError = failure;
        }
        throw error;
      } finally {
        connection.release(rollbackError);
      }
    },
    async read(code) {
      const { rows } = await pool.query(`SELECT * FROM public.saved_rooms WHERE code = $1 AND ${live}`, [code]);
      return rows[0];
    },
    async list(userId) {
      const { rows } = await pool.query(`
        SELECT * FROM public.saved_rooms WHERE ${live} AND
          (owner_id = $1 OR visitors @> ARRAY[$1::uuid])
        ORDER BY (owner_id = $1) DESC, last_activity_at DESC LIMIT 50`, [userId]);
      return rows;
    },
    async checkpoint(id, snapshot, visitors, departedAt) {
      const result = await pool.query(`
        UPDATE public.saved_rooms SET snapshot = $2, visitors = $3, checkpoint_at = now(),
          last_activity_at = $4::timestamptz, expires_at = $4::timestamptz + retention_seconds * interval '1 second'
        WHERE id = $1 AND ${live}`, [id, snapshot, visitors, departedAt]);
      if (!result.rowCount) {
        const error = new Error("Saved room expired before checkpoint");
        error.code = "SAVED_ROOM_EXPIRED";
        throw error;
      }
    },
    async update(id, owner, name, retention) {
      const { rowCount } = await pool.query(`
        UPDATE public.saved_rooms SET name = $3, retention_seconds = $4::integer,
          expires_at = last_activity_at + $4::integer * interval '1 second'
        WHERE id = $1 AND owner_id = $2 AND ${live}`, [id, owner, name, retention]);
      return rowCount > 0;
    },
    async remove(id, owner) {
      const { rowCount } = await pool.query(`
        DELETE FROM public.saved_rooms WHERE id = $1 AND owner_id = $2 AND ${live}`, [id, owner]);
      return rowCount > 0;
    },
    cleanup() {
      return pool.query(`DELETE FROM public.saved_rooms WHERE id IN (
        SELECT id FROM public.saved_rooms WHERE expires_at <= now() ORDER BY expires_at LIMIT 200
      ) AND expires_at <= now()`);
    },
  };
}

module.exports = { createSavedRooms, retentions };
