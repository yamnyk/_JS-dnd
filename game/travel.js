// The travel history graph: one row per step the hero takes, between map places ('L1') and invented places
// ('D<id>'). Written by go, detour enter, and detour leave, read by the map. Imports nothing heavy.
export const nodeOf = (slot, detourId) => (detourId === null || detourId === undefined ? slot : `D${detourId}`);

export function logTravel(db, saveId, from, to) {
  if (from === to) return;
  db.prepare('INSERT INTO travel_log (save_id, from_node, to_node, at) VALUES (?, ?, ?, ?)').run(
    saveId,
    from,
    to,
    new Date().toISOString(),
  );
}
