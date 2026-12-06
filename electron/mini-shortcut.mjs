export const DEFAULT_MINI_SHORTCUT = 'Alt+Win+P';

const modifiers = ['Ctrl', 'Alt', 'Shift', 'Win'];
const namedKeys = {
  ' ': 'Space', Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete',
  Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right',
};

function hotkey(key) {
  if (/^[a-z0-9]$/i.test(key) || /^F(?:[1-9]|1[0-9]|2[0-4])$/i.test(key)) return key.toUpperCase();
  return Object.hasOwn(namedKeys, key) ? namedKeys[key] : null;
}

export function normalizeMiniShortcut(value) {
  if (value === '') return '';
  if (typeof value !== 'string' || value.length > 64) return null;
  const parts = value.split('+');
  const key = hotkey(parts.pop());
  if (!key || !parts.some(modifier => modifier !== 'Shift') || new Set(parts).size !== parts.length || parts.some(part => !modifiers.includes(part))) return null;
  return [...modifiers.filter(modifier => parts.includes(modifier)), key].join('+');
}

export function miniShortcutFromEvent(event) {
  if (event.isComposing || event.repeat || event.getModifierState('AltGraph')) return '';
  const key = hotkey(event.key);
  if (!key) return '';
  const flags = [event.ctrlKey, event.altKey, event.shiftKey, event.metaKey];
  return normalizeMiniShortcut([...modifiers.filter((_, index) => flags[index]), key].join('+')) || '';
}

// Keep the old OS registration until the new one and its settings write both succeed.
export function createMiniShortcutRegistration(api, onTrigger) {
  const registrations = new Set();
  const accelerator = value => value.split('+').map(part => part === 'Win' ? 'Super' : part).join('+');
  let active = '', closed = false, queue = Promise.resolve();
  const release = value => {
    if (registrations.delete(value)) api.unregister(accelerator(value));
  };
  return {
    status: value => ({ value, active: Boolean(value && value === active) }),
    change(value, persist = async () => {}) {
      const next = normalizeMiniShortcut(value);
      if (next === null) return Promise.reject(Error('请输入包含 Ctrl、Alt 或 Win 的有效组合键。'));
      const operation = queue.then(async () => {
        if (closed) throw Error('工作台正在退出。');
        const previous = active;
        if (next && next !== previous) {
          let registered = false;
          try {
            registered = api.register(accelerator(next), () => { if (active === next && !closed) onTrigger(); });
          } catch {}
          if (!registered) throw Error('无法注册 ' + next + '，可能已被 Windows 或其他应用使用。');
          registrations.add(next);
        }
        try { await persist(next); }
        catch (error) { if (next !== previous) release(next); throw error; }
        if (closed) return;
        active = next;
        if (previous !== next) release(previous);
      });
      queue = operation.catch(() => {});
      return operation;
    },
    dispose() {
      closed = true;
      active = '';
      for (const value of registrations) release(value);
    },
  };
}
