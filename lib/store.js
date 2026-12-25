'use strict';

const fs = require('node:fs');
const path = require('node:path');

function setAsideCorrupt(filePath) {
  const backupPath = `${filePath}.bak`;
  try {
    fs.renameSync(filePath, backupPath);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  return backupPath;
}

function loadState(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    setAsideCorrupt(filePath);
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.teams)) {
    setAsideCorrupt(filePath);
    return null;
  }
  return parsed;
}

function saveState(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function createStore(filePath) {
  return {
    filePath,
    load: () => loadState(filePath),
    save: (state) => saveState(filePath, state),
  };
}

module.exports = {
  loadState,
  saveState,
  createStore,
};
