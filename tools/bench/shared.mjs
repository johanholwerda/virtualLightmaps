// Shared by meshBench.mjs and appBench.mjs: Chrome with WebGPU, and the source trees to compare.
// A source is `work` (the working tree), a git ref (HEAD, HEAD~1, a branch, a commit) or a folder.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const outDir = path.join(repo, 'tools/bench/out');
fs.mkdirSync(outDir, { recursive: true });

export const getArgs = () => {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  return { args, option, flag: (name) => args.includes(`--${name}`) };
};

const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const isRef = (ref) => {
  try { git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`); return true; } catch { return false; }
};
export const safeName = (name) => name.replace(/[^A-Za-z0-9_.-]/g, '_');

// files of the source at their repo paths, into a folder: the working tree, a folder as it is, or a ref by git show
export const getFiles = (source, files) => {
  if (source == 'work') return Object.fromEntries(files.map(f => [f, path.join(repo, f)]));
  if (fs.existsSync(source) && fs.statSync(source).isDirectory()) {
    return Object.fromEntries(files.map(f => [f, path.resolve(source, path.basename(f))]));
  }
  if (!isRef(source)) throw new Error(`${source}: not "work", a folder or a git ref`);
  const dir = path.join(outDir, 'refs', safeName(source));
  fs.mkdirSync(dir, { recursive: true });
  return Object.fromEntries(files.map(f => {
    const file = path.join(dir, path.basename(f));
    fs.writeFileSync(file, execFileSync('git', ['show', `${source}:${f}`], { cwd: repo }));
    return [f, file];
  }));
};

// a whole source tree: the repo for `work`, else a git worktree of the ref (removed by removeTrees). No node_modules in
// it: src has no npm imports, the dev server of this repo serves it
const trees = [];
export const getTree = (source) => {
  if (source == 'work') return repo;
  if (!isRef(source)) throw new Error(`${source}: not "work" or a git ref`);
  const dir = path.join(outDir, 'worktrees', safeName(source));
  if (fs.existsSync(dir)) git('worktree', 'remove', '--force', dir);
  git('worktree', 'add', '--detach', dir, source);
  trees.push(dir);
  return dir;
};
export const removeTrees = () => {
  for (const dir of trees) {
    try { git('worktree', 'remove', '--force', dir); } catch (e) { console.log('could not remove worktree', dir, e.message); }
  }
};

// --chrome path, or CHROME_PATH, else the installed stable Chrome. --headful shows the window
export const launchChrome = (option, flag, extraArgs = [], viewport = null) => {
  const executablePath = option('chrome', process.env.CHROME_PATH);
  return puppeteer.launch({
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    headless: !flag('headful'),
    args: ['--enable-unsafe-webgpu', '--no-first-run', '--no-default-browser-check', '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', ...extraArgs],
    protocolTimeout: 0,
    defaultViewport: viewport,
  });
};
