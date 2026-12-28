/**
 * An in-memory version of VS Code's Memento, which stores values as JSON.
 * Pass the same one twice to simulate a restart.
 */
function createMemento() {
  const values = new Map();
  return {
    get: (key, fallback) => (values.has(key) ? JSON.parse(values.get(key)) : fallback),
    update: async (key, value) => {
      if (value === undefined) values.delete(key);
      else values.set(key, JSON.stringify(value));
    },
  };
}

module.exports = { createMemento };
