#!/usr/bin/env node
import { main } from '../src/cli.js';

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`tribunal: ${err.message}\n`);
    process.exit(typeof err.code === 'number' ? err.code : 2);
  },
);
