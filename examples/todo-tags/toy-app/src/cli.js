#!/usr/bin/env node
import { load, add, complete, remove } from './store.js';

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'add') console.log(`added ${add(rest.join(' '))}`);
else if (cmd === 'done') complete(Number(rest[0]));
else if (cmd === 'rm') remove(Number(rest[0]));
else for (const t of load()) console.log(`${t.id}. [${t.done ? 'x' : ' '}] ${t.text}`);
