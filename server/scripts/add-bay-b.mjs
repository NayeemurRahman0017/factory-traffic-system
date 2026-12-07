import { makeClient } from "./db-client.mjs";
const c = makeClient();
await c.connect();
const r = await c.query(`
  INSERT INTO bay_interlocks (junction_id, bay_name, locked_by, locked_at)
  SELECT id,
         CASE WHEN name LIKE '%Bay B%' THEN 'Bay B'
              WHEN name LIKE '%Bay A%' THEN 'Bay A'
              ELSE name END,
         NULL, NULL
  FROM "Junction" j
  WHERE NOT EXISTS (
    SELECT 1 FROM bay_interlocks b
    WHERE b.junction_id = j.id AND b.bay_name =
      CASE WHEN j.name LIKE '%Bay B%' THEN 'Bay B'
           WHEN j.name LIKE '%Bay A%' THEN 'Bay A'
           ELSE j.name END
  )
  RETURNING bay_name, junction_id
`);
console.log("inserted:", r.rowCount, JSON.stringify(r.rows));
const all = await c.query(`SELECT b.id, b.bay_name, j.name AS junction FROM bay_interlocks b JOIN "Junction" j ON j.id = b.junction_id ORDER BY b.id`);
console.table(all.rows);
await c.end();
