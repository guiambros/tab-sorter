import { DEFAULT_OPTIONS, normalizeOptions, restoreTabOrder, sortTabs } from './sorter.js';

const STORAGE_KEYS = {
  OPTIONS: 'tabSorterOptions',
  UNDO_SNAPSHOTS: 'tabSorterUndoSnapshots',
};

const elements = {
  tabCount: document.getElementById('tab-count'),
  dirAsc: document.getElementById('dir-asc'),
  dirDesc: document.getElementById('dir-desc'),
  sortTitleBtn: document.getElementById('sort-title-btn'),
  sortDomainBtn: document.getElementById('sort-domain-btn'),
  windowScopeRadios: Array.from(document.querySelectorAll('input[name="window-scope"]')),
  includePinned: document.getElementById('opt-include-pinned'),
  closeDuplicates: document.getElementById('opt-close-duplicates'),
  statusText: document.getElementById('status-text'),
  shortcutsLink: document.getElementById('shortcuts-link'),
  undoBtn: document.getElementById('undo-btn'),
};

let currentOptions = { ...DEFAULT_OPTIONS };
let undoSnapshots = null;

function getUndoStorage() {
  return chrome.storage.session ?? chrome.storage.local;
}

function setStatus(message, tone = 'neutral') {
  elements.statusText.textContent = message;
  elements.statusText.classList.remove('is-success', 'is-error');
  if (tone === 'success') {
    elements.statusText.classList.add('is-success');
  } else if (tone === 'error') {
    elements.statusText.classList.add('is-error');
  }
}

function updateDirectionUI() {
  const isAsc = currentOptions.direction === 'asc';
  elements.dirAsc.classList.toggle('is-active', isAsc);
  elements.dirAsc.setAttribute('aria-pressed', String(isAsc));
  elements.dirDesc.classList.toggle('is-active', !isAsc);
  elements.dirDesc.setAttribute('aria-pressed', String(!isAsc));
}

function updateWindowScopeUI() {
  for (const radio of elements.windowScopeRadios) {
    radio.checked = radio.value === currentOptions.windowScope;
  }
}

function updateUndoUI() {
  elements.undoBtn.hidden = !Array.isArray(undoSnapshots) || undoSnapshots.length === 0;
}

async function persistOptions() {
  await chrome.storage.local.set({ [STORAGE_KEYS.OPTIONS]: currentOptions });
}

async function persistUndoSnapshots(snapshots) {
  undoSnapshots = snapshots;
  const storage = getUndoStorage();
  if (snapshots && snapshots.length > 0) {
    await storage.set({ [STORAGE_KEYS.UNDO_SNAPSHOTS]: snapshots });
  } else {
    await storage.remove(STORAGE_KEYS.UNDO_SNAPSHOTS);
  }
  updateUndoUI();
}

async function refreshTabCount() {
  if (currentOptions.windowScope === 'merge') {
    const currentWin = await chrome.windows.getCurrent({ populate: true });
    if (currentWin.type === 'normal') {
      const normalWins = await chrome.windows.getAll({
        populate: true,
        windowTypes: ['normal'],
      });
      const matchingWins = normalWins.filter(
        (w) => Boolean(w.incognito) === Boolean(currentWin.incognito),
      );
      const count = matchingWins.reduce((sum, w) => sum + (w.tabs?.length ?? 0), 0);
      const tabLabel = `${count} ${count === 1 ? 'tab' : 'tabs'}`;
      elements.tabCount.textContent =
        matchingWins.length > 1 ? `${tabLabel} · ${matchingWins.length}w` : tabLabel;
      return;
    }
  }

  if (currentOptions.windowScope === 'all') {
    const tabs = await chrome.tabs.query({});
    const windowIds = new Set(tabs.map((t) => t.windowId));
    const tabLabel = `${tabs.length} ${tabs.length === 1 ? 'tab' : 'tabs'}`;
    elements.tabCount.textContent =
      windowIds.size > 1 ? `${tabLabel} · ${windowIds.size}w` : tabLabel;
    return;
  }

  const tabs = await chrome.tabs.query({ currentWindow: true });
  const count = tabs.length;
  elements.tabCount.textContent = `${count} ${count === 1 ? 'tab' : 'tabs'}`;
}

function setButtonsBusy(busy) {
  elements.sortTitleBtn.disabled = busy;
  elements.sortDomainBtn.disabled = busy;
  elements.undoBtn.disabled = busy;
}

async function handleSort(mode) {
  setButtonsBusy(true);
  try {
    const result = await sortTabs({ ...currentOptions, mode });
    const dirLabel = currentOptions.direction === 'asc' ? 'A–Z' : 'Z–A';
    const modeLabel = mode === 'title' ? 'title' : 'domain';

    if (!result.changed) {
      setStatus(`Already sorted by ${modeLabel} (${dirLabel})`, 'neutral');
    } else {
      await persistUndoSnapshots(result.snapshots);
      const tabWord = result.totalTabs === 1 ? 'tab' : 'tabs';
      const closed = result.closedDuplicates ?? 0;
      const dupeWord = closed === 1 ? 'duplicate' : 'duplicates';

      if (result.mergedWindows > 0) {
        const dupeSuffix = closed > 0 ? ` · -${closed} ${closed === 1 ? 'dupe' : 'dupes'}` : '';
        setStatus(
          `Merged ${result.windowCount} windows · ${result.totalTabs} ${tabWord}${dupeSuffix}`,
          'success',
        );
      } else if (closed > 0 && result.movedTabs === 0) {
        setStatus(`Closed ${closed} ${dupeWord} (already sorted)`, 'success');
      } else if (closed > 0) {
        setStatus(`Sorted ${result.totalTabs} ${tabWord} · closed ${closed} ${dupeWord}`, 'success');
      } else {
        setStatus(`Sorted ${result.totalTabs} ${tabWord} by ${modeLabel} (${dirLabel})`, 'success');
      }
    }
    await refreshTabCount();
  } catch (error) {
    console.error('Failed to sort tabs:', error);
    setStatus('Could not sort tabs. Please try again.', 'error');
  } finally {
    setButtonsBusy(false);
  }
}

async function handleUndo() {
  if (!undoSnapshots || undoSnapshots.length === 0) return;
  setButtonsBusy(true);
  try {
    await restoreTabOrder(undoSnapshots);
    await persistUndoSnapshots(null);
    setStatus('Restored previous tab order', 'success');
    await refreshTabCount();
  } catch (error) {
    console.error('Failed to undo tab sort:', error);
    setStatus('Could not restore previous order.', 'error');
  } finally {
    setButtonsBusy(false);
  }
}

async function init() {
  const [storedOptions, storedUndo] = await Promise.all([
    chrome.storage.local.get(STORAGE_KEYS.OPTIONS),
    getUndoStorage().get(STORAGE_KEYS.UNDO_SNAPSHOTS),
  ]);

  currentOptions = normalizeOptions(storedOptions[STORAGE_KEYS.OPTIONS] ?? {});
  undoSnapshots = storedUndo[STORAGE_KEYS.UNDO_SNAPSHOTS] ?? null;

  elements.includePinned.checked = Boolean(currentOptions.includePinned);
  elements.closeDuplicates.checked = Boolean(currentOptions.closeDuplicates);
  updateDirectionUI();
  updateWindowScopeUI();
  updateUndoUI();
  await refreshTabCount();

  elements.dirAsc.addEventListener('click', async () => {
    currentOptions.direction = 'asc';
    updateDirectionUI();
    await persistOptions();
  });

  elements.dirDesc.addEventListener('click', async () => {
    currentOptions.direction = 'desc';
    updateDirectionUI();
    await persistOptions();
  });

  for (const radio of elements.windowScopeRadios) {
    radio.addEventListener('change', async () => {
      if (!radio.checked) return;
      currentOptions.windowScope = radio.value;
      await persistOptions();
      await refreshTabCount();
    });
  }

  elements.includePinned.addEventListener('change', async () => {
    currentOptions.includePinned = elements.includePinned.checked;
    await persistOptions();
  });

  elements.closeDuplicates.addEventListener('change', async () => {
    currentOptions.closeDuplicates = elements.closeDuplicates.checked;
    await persistOptions();
  });

  elements.sortTitleBtn.addEventListener('click', () => handleSort('title'));
  elements.sortDomainBtn.addEventListener('click', () => handleSort('domain'));
  elements.undoBtn.addEventListener('click', handleUndo);

  if (elements.shortcutsLink) {
    elements.shortcutsLink.addEventListener('click', async (event) => {
      event.preventDefault();
      await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
      window.close();
    });
  }
}

init().catch((error) => {
  console.error('Failed to initialize popup:', error);
  setStatus('Initialization error.', 'error');
});
