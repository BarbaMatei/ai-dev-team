#!/usr/bin/env node
import fs from 'node:fs';

const list = fs.readFileSync(process.argv[2], 'utf8').split(/\r?\n/)
  .filter((l) => l.startsWith('release '))
  .map((l) => {
    const [, name, version, tag] = l.split(' ');
    return { name, version, tag };
  });
console.log(`released=${JSON.stringify(list)}`);
