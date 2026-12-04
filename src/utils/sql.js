// Builds "col = $n, ..." from an object, skipping undefined. Column names must come from code, never from user input.
function buildSet(fields, offset = 0) {
  const cols = [];
  const values = [];
  for (const [col, val] of Object.entries(fields)) {
    if (val === undefined) continue;
    values.push(val);
    cols.push(`${col} = $${offset + values.length}`);
  }
  return { sql: cols.join(', '), values };
}

module.exports = { buildSet };
