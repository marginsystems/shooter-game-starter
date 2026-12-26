#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, 'game.json');

const DEFAULTS = {
  name: 'Vector Pulse',
  tagline: 'Cyber-synth 3D arena shooter starter',
  accentColor: '#22d3ee',
  playerSpeed: 11.5,
  fireRate: 7.5,
  enemyScale: 1.0,
};

const SCHEMA = {
  name: { type: 'string', description: 'Display title on HUD and start screen' },
  tagline: { type: 'string', description: 'Short subtitle shown on the start overlay' },
  accentColor: { type: 'hex', description: 'Primary neon accent color (#rrggbb)' },
  playerSpeed: { type: 'number', min: 4, max: 24, description: 'Hover-drone movement speed (units/sec)' },
  fireRate: { type: 'number', min: 1.5, max: 20, description: 'Base weapon shots per second' },
  enemyScale: { type: 'number', min: 0.5, max: 2.5, description: 'Enemy wave count and speed scaling multiplier' },
};

function readConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    return { ...DEFAULTS };
  }
  return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) };
}

function writeConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
}

function parseAssignment(pair, cfg) {
  const eq = pair.indexOf('=');
  if (eq <= 0) {
    throw new Error(`Expected key=value, received "${pair}"`);
  }
  const key = pair.slice(0, eq).trim();
  const rawValue = pair.slice(eq + 1).trim();
  const spec = Object.hasOwn(SCHEMA, key) ? SCHEMA[key] : null;
  if (!spec) {
    throw new Error(`Unknown setting "${key}". Valid keys: ${Object.keys(SCHEMA).join(', ')}`);
  }
  if (spec.type === 'string') {
    if (!rawValue) throw new Error(`Setting "${key}" cannot be empty`);
    cfg[key] = rawValue;
  } else if (spec.type === 'hex') {
    if (!/^#[0-9a-fA-F]{6}$/.test(rawValue)) {
      throw new Error(`Setting "${key}" must be a 6-digit hex color like #22d3ee`);
    }
    cfg[key] = rawValue.toLowerCase();
  } else if (spec.type === 'number') {
    const num = Number(rawValue);
    if (!Number.isFinite(num) || num < spec.min || num > spec.max) {
      throw new Error(`Setting "${key}" must be a number between ${spec.min} and ${spec.max}`);
    }
    cfg[key] = Math.round(num * 100) / 100;
  }
}

function printHelp() {
  console.log('Usage: npm run settings [-- --set key=value ...] [--reset] [--json]');
  console.log('');
  console.log('Available settings in game.json:');
  for (const [key, spec] of Object.entries(SCHEMA)) {
    const range = spec.type === 'number' ? ` (${spec.min}..${spec.max})` : '';
    console.log(`  ${key.padEnd(13)} ${spec.type}${range} - ${spec.description}`);
  }
}

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  printHelp();
  process.exit(0);
}

let config;
try {
  config = args.includes('--reset') ? { ...DEFAULTS } : readConfig();
} catch (err) {
  console.error(`Error: could not read game.json, nothing was changed (${err.message})`);
  console.error('Fix the file, or run with --reset to go back to the defaults.');
  process.exit(1);
}
let changed = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--reset') {
    config = { ...DEFAULTS };
    changed = true;
  } else if (arg === '--set') {
    const next = args[i + 1];
    if (!next) {
      console.error('Error: --set requires a key=value argument');
      process.exit(1);
    }
    try {
      parseAssignment(next, config);
      changed = true;
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
    i += 1;
  } else if (arg.startsWith('--set=')) {
    try {
      parseAssignment(arg.slice('--set='.length), config);
      changed = true;
    } catch (err) {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    }
  } else if (arg !== '--json') {
    console.error(`Unknown argument: ${arg}`);
    printHelp();
    process.exit(1);
  }
}

if (changed) {
  writeConfig(config);
}

if (args.includes('--json')) {
  console.log(JSON.stringify(config, null, 2));
} else {
  console.log(changed ? 'Updated game.json:' : 'Current game.json settings:');
  for (const [key, spec] of Object.entries(SCHEMA)) {
    console.log(`  ${key.padEnd(13)} = ${JSON.stringify(config[key])}  (${spec.description})`);
  }
}
