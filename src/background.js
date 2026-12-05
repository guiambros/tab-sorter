import { normalizeOptions, sortTabs } from './sorter.js';

const STORAGE_KEYS = {
  OPTIONS: 'tabSorterOptions',
  UNDO_SNAPSHOTS: 'tabSorterUndoSnapshots',
};

async function loadOptions() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.OPTIONS);
  return normalizeOptions(stored[STORAGE_KEYS.OPTIONS] ?? {});
}

async function saveUndoSnapshots(snapshots) {
  const storageArea = chrome.storage.session ?? chrome.storage.local;
  await storageArea.set({ [STORAGE_KEYS.UNDO_SNAPSHOTS]: snapshots });
}

chrome.commands.onCommand.addListener(async (command) => {
  let mode = null;
  if (command === 'sort-by-title') {
    mode = 'title';
  } else if (command === 'sort-by-domain') {
    mode = 'domain';
  }
  if (!mode) return;

  try {
    const options = await loadOptions();
    const result = await sortTabs({ ...options, mode });
    if (result.snapshots.length > 0) {
      await saveUndoSnapshots(result.snapshots);
    }
  } catch (error) {
    console.error('Tab Sorter command failed:', error);
  }
});
