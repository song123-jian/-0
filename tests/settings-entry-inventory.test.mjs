import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import contract from './settings-entry-inventory.cjs';
import { SHORTCUT_COMMANDS } from '../electron/shortcut-commands.mjs';

const source = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const ids = (text, start, end) => [...text.slice(text.indexOf(start), text.indexOf(end)).matchAll(/\{ id: '([^']+)'/g)].map(match => match[1]);

test('settings and workbench routes, menu results and keyboard catalog are registered', () => {
  contract.validateExpected();
  contract.inventory(ids(source('src/components/settings-panel.jsx'), 'const CATEGORIES = [', 'const ACCENT_PRESETS'), Object.keys(contract.settings), 'settings');
  contract.inventory(ids(source('src/workbench.jsx'), 'const NAVIGATION = [', 'const IMAGE_FILTERS'), Object.keys(contract.views), 'workbench');
  contract.inventory(SHORTCUT_COMMANDS.map(command => command.id), contract.shortcuts, 'keyboard');
  const menu = source('src/components/app-menu-bar.jsx');
  const groups = [...menu.matchAll(/\{ id: '(\w+)', label: '[^']+', items: \[([\s\S]+?)\n  \] \}/g)];
  const menuIds = text => [...text.matchAll(/\['([\w-]+)',/g)].map(match => match[1]);
  contract.inventory(groups.map(group => group[1]), Object.keys(contract.menus).filter(id => id !== 'browser'), 'application menus');
  for (const [, group, body] of groups) contract.inventory(menuIds(body), contract.menus[group].split(' '), group);
  contract.inventory(menuIds(menu.slice(menu.indexOf('const BROWSER_ITEMS'), menu.indexOf('const browserMenuId'))), contract.menus.browser.split(' '), 'browser submenu');
  assert.throws(() => contract.inventory(['new-unregistered'], Object.keys(contract.settings), 'fixture'), /未登记/);
  assert.throws(() => contract.inventory(['general', 'general'], Object.keys(contract.settings), 'fixture'), /重复标识/);
});
