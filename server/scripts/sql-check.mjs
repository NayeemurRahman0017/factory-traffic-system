import { makeClient } from "./db-client.mjs";
const c = makeClient();
await c.connect();
const r = await c.query(`SELECT b.id, b.bay_name, j.name AS junction FROM bay_interlocks b JOIN "Junction" j ON j.id = b.junction_id ORDER BY b.id`);
console.table(r.rows);
await c.end();
