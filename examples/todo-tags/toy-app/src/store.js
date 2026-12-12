import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const FILE = process.env.TODO_FILE || 'todos.json';

export function load() {
  return existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : [];
}

export function save(todos) {
  writeFileSync(FILE, JSON.stringify(todos, null, 2));
}

export function add(text) {
  const todos = load();
  const id = todos.length + 1;
  todos.push({ id, text, done: false });
  save(todos);
  return id;
}

export function complete(id) {
  const todos = load();
  const t = todos.find((x) => x.id === id);
  if (!t) throw new Error(`no todo ${id}`);
  t.done = true;
  save(todos);
}

export function remove(id) {
  save(load().filter((x) => x.id !== id));
}
