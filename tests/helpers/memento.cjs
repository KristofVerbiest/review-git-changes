/** An in-memory version of VS Code's Memento, which stores values as JSON. */
function createMemento() {
  const values = new Map();
  return {
    keys: () => [...values.keys()],
    get: (key, fallback) => (values.has(key) ? JSON.parse(values.get(key)) : fallback),
    update: async (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, JSON.stringify(value));
    },
  };
}

module.exports = { createMemento };
