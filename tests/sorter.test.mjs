import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TAB_GROUP_ID_NONE,
  normalizeOptions,
  extractDomainInfo,
  findDuplicateTabsToClose,
  planWindowSort,
  sortTabs,
  restoreTabOrder,
} from '../src/sorter.js';

/**
 * Realistic multi-window Chrome mock enforcing Chrome's Tab & TabGroup invariants:
 * - Throws if any chrome.tabs.move splits a Tab Group into non-contiguous pieces.
 * - Tracks destroyed groups when a group becomes empty.
 * - Cross-window chrome.tabs.move resets pinned=false and groupId=-1 (matching real Chrome).
 * - Automatically closes a window when its last tab is moved out.
 * - Enforces chrome.windows.create rejecting bounds alongside maximized/minimized/fullscreen state.
 * - Supports chrome.tabGroups.get / move / update (with optional move failure to test fallback).
 */
function createChromeMock(
  initialTabs,
  {
    windows: initialWindows = null,
    groups: initialGroups = [],
    currentWindowId = 1,
    dropGroupOnBoundaryMove = false,
    failTabGroupsMove = false,
  } = {},
) {
  const state = initialTabs.map((t) => ({
    groupId: TAB_GROUP_ID_NONE,
    pinned: false,
    ...t,
  }));

  const windowsMap = new Map();
  if (Array.isArray(initialWindows)) {
    for (const w of initialWindows) {
      windowsMap.set(w.id, {
        type: 'normal',
        incognito: false,
        state: 'normal',
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
        ...w,
      });
    }
  } else {
    const winIds = new Set(state.map((t) => t.windowId));
    if (winIds.size === 0) winIds.add(currentWindowId);
    for (const id of winIds) {
      windowsMap.set(id, {
        id,
        type: 'normal',
        incognito: false,
        state: 'normal',
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
      });
    }
  }

  const groupsMap = new Map();
  for (const g of initialGroups) {
    groupsMap.set(g.id, {
      title: '',
      color: 'blue',
      collapsed: false,
      ...g,
    });
  }
  for (const tab of state) {
    if (tab.groupId >= 0 && !groupsMap.has(tab.groupId)) {
      groupsMap.set(tab.groupId, {
        id: tab.groupId,
        windowId: tab.windowId,
        title: `Group ${tab.groupId}`,
        color: 'blue',
        collapsed: false,
      });
    }
  }

  let nextWindowId = Math.max(100, ...windowsMap.keys()) + 1;
  let nextTabId = Math.max(1000, ...state.map((t) => t.id)) + 1;
  let nextGroupId = Math.max(500, ...groupsMap.keys()) + 1;
  const destroyedGroups = new Set();
  const calls = [];

  function tabsInWindow(windowId) {
    return state.filter((t) => t.windowId === windowId).sort((a, b) => a.index - b.index);
  }

  function refreshAllIndices() {
    for (const winId of [...windowsMap.keys()]) {
      const wTabs = state.filter((t) => t.windowId === winId);
      if (wTabs.length === 0) {
        windowsMap.delete(winId);
      } else {
        wTabs.forEach((tab, idx) => {
          tab.index = idx;
        });
      }
    }
  }

  function assertGroupsContiguous() {
    for (const winId of windowsMap.keys()) {
      const seen = new Set();
      let prevGroup = TAB_GROUP_ID_NONE;
      for (const tab of tabsInWindow(winId)) {
        const gid = tab.groupId ?? TAB_GROUP_ID_NONE;
        if (gid !== TAB_GROUP_ID_NONE && gid !== prevGroup) {
          if (seen.has(gid)) {
            throw new Error(`Tab group ${gid} in window ${winId} was split!`);
          }
          seen.add(gid);
        }
        prevGroup = gid;
      }
    }
  }

  function checkDestroyedGroups(prevGroups) {
    const afterGroups = new Set(
      state.filter((t) => (t.groupId ?? TAB_GROUP_ID_NONE) >= 0).map((t) => t.groupId),
    );
    for (const gid of prevGroups) {
      if (!afterGroups.has(gid)) {
        destroyedGroups.add(gid);
        groupsMap.delete(gid);
      }
    }
  }

  const chromeMock = {
    windows: {
      async getCurrent({ populate = false } = {}) {
        const win = windowsMap.get(currentWindowId);
        if (!win) throw new Error(`Current window ${currentWindowId} not found`);
        return {
          ...win,
          ...(populate ? { tabs: tabsInWindow(win.id).map((t) => ({ ...t })) } : {}),
        };
      },

      async getAll({ populate = false, windowTypes } = {}) {
        const result = [];
        for (const win of windowsMap.values()) {
          if (Array.isArray(windowTypes) && !windowTypes.includes(win.type)) continue;
          result.push({
            ...win,
            ...(populate ? { tabs: tabsInWindow(win.id).map((t) => ({ ...t })) } : {}),
          });
        }
        return result;
      },

      async create(opts = {}) {
        calls.push({ op: 'windows.create', opts: { ...opts } });
        if (
          (opts.state === 'maximized' || opts.state === 'minimized' || opts.state === 'fullscreen') &&
          (opts.left !== undefined || opts.top !== undefined || opts.width !== undefined || opts.height !== undefined)
        ) {
          throw new Error('Cannot specify bounds when state is maximized/minimized/fullscreen');
        }
        const id = nextWindowId++;
        const win = {
          id,
          type: 'normal',
          incognito: Boolean(opts.incognito),
          state: opts.state ?? 'normal',
          left: opts.left ?? 0,
          top: opts.top ?? 0,
          width: opts.width ?? 1200,
          height: opts.height ?? 800,
        };
        windowsMap.set(id, win);

        if (opts.tabId !== undefined) {
          const prevGroups = new Set(state.filter((t) => t.groupId >= 0).map((t) => t.groupId));
          const tab = state.find((t) => t.id === opts.tabId);
          if (!tab) throw new Error(`Seed tab ${opts.tabId} not found`);
          tab.windowId = id;
          tab.pinned = false;
          tab.groupId = TAB_GROUP_ID_NONE;
          tab.index = 0;
          refreshAllIndices();
          checkDestroyedGroups(prevGroups);
        } else {
          const blankTab = {
            id: nextTabId++,
            windowId: id,
            index: 0,
            pinned: false,
            groupId: TAB_GROUP_ID_NONE,
            title: 'New Tab',
            url: 'chrome://newtab/',
          };
          state.push(blankTab);
          refreshAllIndices();
        }

        return {
          ...win,
          tabs: tabsInWindow(id).map((t) => ({ ...t })),
        };
      },
    },

    tabs: {
      async query(filter = {}) {
        return state
          .filter((t) => {
            if (filter.currentWindow) return t.windowId === currentWindowId;
            if (filter.windowId !== undefined) return t.windowId === filter.windowId;
            return true;
          })
          .sort((a, b) => (a.windowId - b.windowId) || (a.index - b.index))
          .map((t) => ({ ...t }));
      },

      async update(tabId, props = {}) {
        calls.push({ op: 'tabs.update', tabId, props: { ...props } });
        const tab = state.find((t) => t.id === tabId);
        if (!tab) throw new Error(`Tab ${tabId} not found`);
        if (props.pinned !== undefined) {
          tab.pinned = Boolean(props.pinned);
          if (tab.pinned) tab.groupId = TAB_GROUP_ID_NONE;
        }
        return { ...tab };
      },

      async remove(tabIdsOrId) {
        const ids = Array.isArray(tabIdsOrId) ? tabIdsOrId : [tabIdsOrId];
        calls.push({ op: 'tabs.remove', ids: [...ids] });
        const prevGroups = new Set(state.filter((t) => t.groupId >= 0).map((t) => t.groupId));
        for (const id of ids) {
          const idx = state.findIndex((t) => t.id === id);
          if (idx !== -1) state.splice(idx, 1);
        }
        refreshAllIndices();
        checkDestroyedGroups(prevGroups);
      },

      async create({ windowId = currentWindowId, url = 'chrome://newtab/', active = true, pinned = false } = {}) {
        calls.push({ op: 'tabs.create', windowId, url, active, pinned });
        if (!windowsMap.has(windowId)) {
          throw new Error(`Window ${windowId} does not exist`);
        }
        const winTabs = tabsInWindow(windowId);
        const pinnedCount = winTabs.filter((t) => t.pinned).length;
        const newTab = {
          id: nextTabId++,
          windowId,
          index: pinned ? pinnedCount : winTabs.length,
          pinned: Boolean(pinned),
          active: Boolean(active),
          groupId: TAB_GROUP_ID_NONE,
          title: url,
          url,
        };
        const otherTabs = state.filter((t) => t.windowId !== windowId);
        winTabs.splice(newTab.index, 0, newTab);
        state.length = 0;
        state.push(...otherTabs, ...winTabs);
        refreshAllIndices();
        return { ...newTab };
      },

      async move(tabIdsOrId, { windowId: destWindowId, index }) {
        const ids = Array.isArray(tabIdsOrId) ? tabIdsOrId : [tabIdsOrId];
        calls.push({ op: 'move', ids: [...ids], windowId: destWindowId, index });

        const prevGroups = new Set(
          state.filter((t) => (t.groupId ?? TAB_GROUP_ID_NONE) >= 0).map((t) => t.groupId),
        );

        const moving = ids.map((id) => {
          const found = state.find((t) => t.id === id);
          if (!found) throw new Error(`Tab ${id} not found`);
          return found;
        });

        const targetWinId = destWindowId ?? moving[0].windowId;
        if (!windowsMap.has(targetWinId)) {
          throw new Error(`Target window ${targetWinId} does not exist`);
        }

        const idSet = new Set(ids);
        const targetWinRemaining = state
          .filter((t) => t.windowId === targetWinId && !idSet.has(t.id))
          .sort((a, b) => a.index - b.index);
        const otherWinTabs = state.filter((t) => t.windowId !== targetWinId && !idSet.has(t.id));

        const insertAt = index === -1 || index > targetWinRemaining.length
          ? targetWinRemaining.length
          : Math.max(0, index);

        for (const tab of moving) {
          const crossWindow = tab.windowId !== targetWinId;
          if (crossWindow) {
            tab.windowId = targetWinId;
            tab.pinned = false;
            tab.groupId = TAB_GROUP_ID_NONE;
          } else if (tab.groupId >= 0) {
            const left = targetWinRemaining[insertAt - 1];
            const right = targetWinRemaining[insertAt];
            const insideSameGroup =
              (left && left.groupId === tab.groupId) && (right && right.groupId === tab.groupId);
            if (!insideSameGroup && (dropGroupOnBoundaryMove || ids.length > 1)) {
              tab.groupId = TAB_GROUP_ID_NONE;
            }
          }
        }

        targetWinRemaining.splice(insertAt, 0, ...moving);
        state.length = 0;
        state.push(...otherWinTabs, ...targetWinRemaining);
        refreshAllIndices();
        checkDestroyedGroups(prevGroups);
        assertGroupsContiguous();
        return Array.isArray(tabIdsOrId) ? moving.map((t) => ({ ...t })) : { ...moving[0] };
      },

      async group({ groupId, tabIds, createProperties }) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        calls.push({ op: 'group', groupId, ids: [...ids], createProperties });

        let targetGroupId = groupId;
        if (targetGroupId === undefined) {
          targetGroupId = nextGroupId++;
          const firstTab = state.find((t) => t.id === ids[0]);
          const winId = createProperties?.windowId ?? firstTab.windowId;
          groupsMap.set(targetGroupId, {
            id: targetGroupId,
            windowId: winId,
            title: '',
            color: 'grey',
            collapsed: false,
          });
          for (const id of ids) {
            const tab = state.find((t) => t.id === id);
            if (!tab) throw new Error(`Tab ${id} not found`);
            tab.groupId = targetGroupId;
          }
          refreshAllIndices();
          assertGroupsContiguous();
          return targetGroupId;
        }

        if (destroyedGroups.has(targetGroupId)) {
          throw new Error(`Group ${targetGroupId} was destroyed because it became empty!`);
        }

        const groupMeta = groupsMap.get(targetGroupId);
        if (!groupMeta) {
          throw new Error(`Group ${targetGroupId} does not exist`);
        }

        const winTabs = tabsInWindow(groupMeta.windowId);
        let insertAt = -1;
        for (let i = winTabs.length - 1; i >= 0; i -= 1) {
          if (winTabs[i].groupId === targetGroupId) {
            insertAt = i + 1;
            break;
          }
        }
        if (insertAt === -1) {
          throw new Error(`Group ${targetGroupId} has no tabs`);
        }

        for (const id of ids) {
          const curIdx = winTabs.findIndex((t) => t.id === id);
          if (curIdx === -1) throw new Error(`Tab ${id} not in group window`);
          if (winTabs[curIdx].groupId === targetGroupId) continue;
          const [tab] = winTabs.splice(curIdx, 1);
          tab.groupId = targetGroupId;
          const targetIdx = curIdx < insertAt ? insertAt - 1 : insertAt;
          winTabs.splice(targetIdx, 0, tab);
          insertAt = targetIdx + 1;
        }

        const otherTabs = state.filter((t) => t.windowId !== groupMeta.windowId);
        state.length = 0;
        state.push(...otherTabs, ...winTabs);
        refreshAllIndices();
        assertGroupsContiguous();
        return targetGroupId;
      },

      async ungroup(tabIdsOrId) {
        const ids = Array.isArray(tabIdsOrId) ? tabIdsOrId : [tabIdsOrId];
        calls.push({ op: 'ungroup', ids: [...ids] });
        for (const id of ids) {
          const tab = state.find((t) => t.id === id);
          if (tab) tab.groupId = TAB_GROUP_ID_NONE;
        }
        assertGroupsContiguous();
      },
    },

    tabGroups: {
      async get(groupId) {
        const g = groupsMap.get(groupId);
        if (!g) throw new Error(`Group ${groupId} not found`);
        return { ...g };
      },

      async update(groupId, props = {}) {
        calls.push({ op: 'tabGroups.update', groupId, props: { ...props } });
        const g = groupsMap.get(groupId);
        if (!g) throw new Error(`Group ${groupId} not found`);
        if (props.title !== undefined) g.title = props.title;
        if (props.color !== undefined) g.color = props.color;
        if (props.collapsed !== undefined) g.collapsed = Boolean(props.collapsed);
        return { ...g };
      },

      async move(groupId, { windowId: destWindowId, index }) {
        calls.push({ op: 'tabGroups.move', groupId, windowId: destWindowId, index });
        if (failTabGroupsMove) {
          throw new Error('Simulated tabGroups.move failure');
        }
        const g = groupsMap.get(groupId);
        if (!g) throw new Error(`Group ${groupId} not found`);

        const groupTabs = state
          .filter((t) => t.groupId === groupId)
          .sort((a, b) => a.index - b.index);
        if (groupTabs.length === 0) throw new Error(`Group ${groupId} is empty`);

        const targetWinId = destWindowId ?? g.windowId;
        if (!windowsMap.has(targetWinId)) {
          throw new Error(`Target window ${targetWinId} does not exist`);
        }

        const groupTabIds = new Set(groupTabs.map((t) => t.id));
        const targetWinRemaining = state
          .filter((t) => t.windowId === targetWinId && !groupTabIds.has(t.id))
          .sort((a, b) => a.index - b.index);
        const otherTabs = state.filter((t) => t.windowId !== targetWinId && !groupTabIds.has(t.id));

        for (const t of groupTabs) {
          t.windowId = targetWinId;
        }
        g.windowId = targetWinId;

        const insertAt = index === -1 || index > targetWinRemaining.length
          ? targetWinRemaining.length
          : Math.max(0, index);
        targetWinRemaining.splice(insertAt, 0, ...groupTabs);

        state.length = 0;
        state.push(...otherTabs, ...targetWinRemaining);
        refreshAllIndices();
        assertGroupsContiguous();
        return { ...g };
      },
    },
  };

  return { state, windowsMap, groupsMap, calls, chromeMock, tabsInWindow };
}

test('normalizeOptions handles windowScope, closeDuplicates, and migrates legacy boolean flags', () => {
  assert.deepEqual(normalizeOptions(), {
    direction: 'asc',
    includePinned: false,
    closeDuplicates: false,
    windowScope: 'current',
  });
  assert.deepEqual(
    normalizeOptions({
      windowScope: 'merge',
      direction: 'desc',
      includePinned: true,
      closeDuplicates: true,
    }),
    {
      direction: 'desc',
      includePinned: true,
      closeDuplicates: true,
      windowScope: 'merge',
    },
  );
  assert.deepEqual(normalizeOptions({ allWindows: true }), {
    direction: 'asc',
    includePinned: false,
    closeDuplicates: false,
    windowScope: 'all',
  });
  assert.deepEqual(normalizeOptions({ allWindows: true, mergeWindows: true }), {
    direction: 'asc',
    includePinned: false,
    closeDuplicates: false,
    windowScope: 'merge',
  });
});

test('findDuplicateTabsToClose matches exact URI (including query params) and respects priority rules', () => {
  const tabs = [
    // Exact duplicate of pinned tab -> keep pinned (1), close unpinned (6)
    { id: 1, index: 0, pinned: true, active: false, groupId: -1, url: 'https://mail.example.com/' },
    // Two pinned duplicates -> protected when includePinned=false, deduped when includePinned=true
    { id: 2, index: 1, pinned: true, active: false, groupId: -1, url: 'https://mail.example.com/' },
    // Different query params -> NOT duplicates
    { id: 3, index: 2, pinned: false, active: false, groupId: -1, url: 'https://news.ycombinator.com/item?id=100' },
    { id: 4, index: 3, pinned: false, active: false, groupId: -1, url: 'https://news.ycombinator.com/item?id=200' },
    // Exact duplicate with active tab -> keep active (5), close inactive (3)
    { id: 5, index: 4, pinned: false, active: true, groupId: -1, url: 'https://news.ycombinator.com/item?id=100' },
    { id: 6, index: 5, pinned: false, active: false, groupId: -1, url: 'https://mail.example.com/' },
    // Ungrouped vs grouped duplicate (both inactive) -> keep grouped (8), close ungrouped (7)
    { id: 7, index: 6, pinned: false, active: false, groupId: -1, url: 'https://docs.example.com/guide?v=1' },
    { id: 8, index: 7, pinned: false, active: false, groupId: 50, url: 'https://docs.example.com/guide?v=1' },
  ];

  const closeWithoutPinned = findDuplicateTabsToClose(tabs, { includePinned: false });
  assert.deepEqual(
    closeWithoutPinned.map((t) => t.id).sort((a, b) => a - b),
    [3, 6, 7],
  );

  const closeWithPinned = findDuplicateTabsToClose(tabs, { includePinned: true });
  assert.deepEqual(
    closeWithPinned.map((t) => t.id).sort((a, b) => a - b),
    [2, 3, 6, 7],
  );
});

test('extractDomainInfo normalizes web URLs, strips www., extracts rest of URL, and groups special schemes', () => {
  assert.deepEqual(extractDomainInfo('https://www.GitHub.com/openai'), {
    group: 0,
    domain: 'github.com',
    rest: '/openai',
    url: 'https://www.github.com/openai',
  });

  assert.deepEqual(extractDomainInfo('http://docs.google.com/document/1?tab=2#top'), {
    group: 0,
    domain: 'docs.google.com',
    rest: '/document/1?tab=2#top',
    url: 'http://docs.google.com/document/1?tab=2#top',
  });

  assert.deepEqual(extractDomainInfo('chrome://extensions/'), {
    group: 1,
    domain: 'chrome://extensions',
    rest: '/',
    url: 'chrome://extensions/',
  });

  assert.deepEqual(extractDomainInfo('about:blank'), {
    group: 1,
    domain: 'about:',
    rest: 'blank',
    url: 'about:blank',
  });

  assert.deepEqual(extractDomainInfo(''), {
    group: 2,
    domain: '',
    rest: '',
    url: '',
  });
});

test('planWindowSort sorts unpinned tabs by title (case-insensitive & natural numeric) and keeps pinned tabs intact', () => {
  const tabs = [
    { id: 1, windowId: 10, index: 0, pinned: true, title: 'Zebra Pinned', url: 'https://z.example' },
    { id: 2, windowId: 10, index: 1, pinned: true, title: 'Alpha Pinned', url: 'https://a.example' },
    { id: 3, windowId: 10, index: 2, pinned: false, title: 'Issue 10', url: 'https://github.com/10' },
    { id: 4, windowId: 10, index: 3, pinned: false, title: 'apple', url: 'https://apple.com' },
    { id: 5, windowId: 10, index: 4, pinned: false, title: 'Issue 2', url: 'https://github.com/2' },
    { id: 6, windowId: 10, index: 5, pinned: false, title: 'Banana', url: 'https://banana.com' },
  ];

  const ascPlan = planWindowSort(tabs, { mode: 'title', direction: 'asc', includePinned: false });
  assert.deepEqual(ascPlan.pinnedIds, [1, 2]);
  assert.equal(ascPlan.pinnedChanged, false);
  assert.deepEqual(ascPlan.unpinnedIds, [4, 6, 5, 3]);
  assert.equal(ascPlan.unpinnedChanged, true);

  const descWithPinned = planWindowSort(tabs, {
    mode: 'title',
    direction: 'desc',
    includePinned: true,
  });
  assert.deepEqual(descWithPinned.pinnedIds, [1, 2]);
  assert.equal(descWithPinned.pinnedChanged, false);
  assert.deepEqual(descWithPinned.unpinnedIds, [3, 5, 6, 4]);

  const ascWithPinned = planWindowSort(tabs, {
    mode: 'title',
    direction: 'asc',
    includePinned: true,
  });
  assert.deepEqual(ascWithPinned.pinnedIds, [2, 1]);
  assert.equal(ascWithPinned.pinnedChanged, true);
});

test('planWindowSort sorts by domain, tie-breaks by rest of URL, and places special URLs last', () => {
  const tabs = [
    { id: 1, windowId: 1, index: 0, pinned: false, title: 'Settings', url: 'chrome://settings' },
    { id: 2, windowId: 1, index: 1, pinned: false, title: 'Alpha Title', url: 'https://www.github.com/z' },
    { id: 3, windowId: 1, index: 2, pinned: false, title: 'Zebra Title', url: 'https://github.com/a' },
    { id: 4, windowId: 1, index: 3, pinned: false, title: 'MDN', url: 'https://developer.mozilla.org/en-US/' },
    { id: 5, windowId: 1, index: 4, pinned: false, title: 'Loading...', pendingUrl: 'https://arxiv.org/abs/1' },
  ];

  const asc = planWindowSort(tabs, { mode: 'domain', direction: 'asc' });
  assert.deepEqual(asc.unpinnedIds, [5, 4, 3, 2, 1]);

  const desc = planWindowSort(tabs, { mode: 'domain', direction: 'desc' });
  assert.deepEqual(desc.unpinnedIds, [2, 3, 4, 5, 1]);
});

test('planWindowSort sorts same-domain URLs by path and query parameters regardless of title', () => {
  const tabs = [
    { id: 1, windowId: 1, index: 0, pinned: false, title: 'AAA First Story', url: 'https://news.ycombinator.com/item?id=50740863' },
    { id: 2, windowId: 1, index: 1, pinned: false, title: 'BBB Second Story', url: 'https://news.ycombinator.com/item?id=50761089' },
    { id: 3, windowId: 1, index: 2, pinned: false, title: 'ZZZ Third Story', url: 'https://news.ycombinator.com/item?id=50676390' },
  ];

  const asc = planWindowSort(tabs, { mode: 'domain', direction: 'asc' });
  assert.deepEqual(asc.unpinnedIds, [3, 1, 2]);

  const desc = planWindowSort(tabs, { mode: 'domain', direction: 'desc' });
  assert.deepEqual(desc.unpinnedIds, [2, 1, 3]);
});

test('sortTabs moves Tab Groups to the start sorted by group title, sorts within each group, and restores exact layout on Undo', async () => {
  const initialGroups = [
    { id: 100, windowId: 1, title: 'Work', color: 'blue', collapsed: false },
    { id: 200, windowId: 1, title: 'Docs', color: 'green', collapsed: true },
  ];
  const initialTabs = [
    { id: 1, windowId: 1, index: 0, pinned: true, groupId: -1, title: 'Pinned', url: 'https://p.example' },
    { id: 2, windowId: 1, index: 1, pinned: false, groupId: -1, title: 'Zebra', url: 'https://z.example' },
    { id: 3, windowId: 1, index: 2, pinned: false, groupId: -1, title: 'Mango', url: 'https://m.example' },
    { id: 4, windowId: 1, index: 3, pinned: false, groupId: 100, title: 'Work C', url: 'https://c.work' },
    { id: 5, windowId: 1, index: 4, pinned: false, groupId: 100, title: 'Work A', url: 'https://a.work' },
    { id: 6, windowId: 1, index: 5, pinned: false, groupId: 100, title: 'Work B', url: 'https://b.work' },
    { id: 7, windowId: 1, index: 6, pinned: false, groupId: -1, title: 'Apple', url: 'https://a.example' },
    { id: 8, windowId: 1, index: 7, pinned: false, groupId: 200, title: 'Docs Z', url: 'https://z.docs' },
    { id: 9, windowId: 1, index: 8, pinned: false, groupId: 200, title: 'Docs A', url: 'https://a.docs' },
    { id: 10, windowId: 1, index: 9, pinned: false, groupId: -1, title: 'Banana', url: 'https://b.example' },
  ];

  const { state, chromeMock } = createChromeMock(initialTabs, {
    groups: initialGroups,
    dropGroupOnBoundaryMove: true,
  });
  globalThis.chrome = chromeMock;

  const result = await sortTabs({ mode: 'title', direction: 'asc', includePinned: false });
  assert.equal(result.totalTabs, 9);

  // Expected: Pinned(1), Group 200 "Docs" [Docs A(9), Docs Z(8)], Group 100 "Work" [Work A(5), Work B(6), Work C(4)],
  // then all ungrouped sorted [Apple(7), Banana(10), Mango(3), Zebra(2)]
  assert.deepEqual(
    state.map((t) => ({ id: t.id, groupId: t.groupId })),
    [
      { id: 1, groupId: -1 },
      { id: 9, groupId: 200 },
      { id: 8, groupId: 200 },
      { id: 5, groupId: 100 },
      { id: 6, groupId: 100 },
      { id: 4, groupId: 100 },
      { id: 7, groupId: -1 },
      { id: 10, groupId: -1 },
      { id: 3, groupId: -1 },
      { id: 2, groupId: -1 },
    ],
  );

  // Undo restores exact original interleaved positions and original internal tab orders!
  const undoResult = await restoreTabOrder(result.snapshots);
  assert.equal(undoResult.restoredWindows, 1);
  assert.deepEqual(
    state.map((t) => ({ id: t.id, groupId: t.groupId })),
    initialTabs.map((t) => ({ id: t.id, groupId: t.groupId })),
  );
});

test('planWindowSort sorts Tab Groups naturally by title (asc/desc) and keeps unnamed groups after named groups', () => {
  const groupMetaById = new Map([
    [1, { title: 'Sprint 10', color: 'blue', collapsed: false }],
    [2, { title: '', color: 'red', collapsed: false }],
    [3, { title: 'Sprint 2', color: 'green', collapsed: false }],
    [4, { title: 'alpha', color: 'yellow', collapsed: false }],
  ]);
  const tabs = [
    { id: 10, windowId: 1, index: 0, pinned: false, groupId: -1, title: 'Ungrouped', url: 'https://u.example' },
    { id: 11, windowId: 1, index: 1, pinned: false, groupId: 1, title: 'S10', url: 'https://s10.example' },
    { id: 12, windowId: 1, index: 2, pinned: false, groupId: 2, title: 'NoName', url: 'https://nn.example' },
    { id: 13, windowId: 1, index: 3, pinned: false, groupId: 3, title: 'S2', url: 'https://s2.example' },
    { id: 14, windowId: 1, index: 4, pinned: false, groupId: 4, title: 'Alpha', url: 'https://a.example' },
  ];

  const asc = planWindowSort(tabs, { mode: 'title', direction: 'asc', groupMetaById });
  assert.deepEqual(asc.sortedGroupIds, [4, 3, 1, 2]);
  assert.deepEqual(asc.unpinnedIds, [14, 13, 11, 12, 10]);

  const desc = planWindowSort(tabs, { mode: 'title', direction: 'desc', groupMetaById });
  assert.deepEqual(desc.sortedGroupIds, [1, 3, 4, 2]);
  assert.deepEqual(desc.unpinnedIds, [11, 13, 14, 12, 10]);
});

test('sortTabs handles adjacent Tab Groups with domain sort and closed tabs on undo', async () => {
  const initialGroups = [
    { id: 10, windowId: 1, title: 'Zeta Group', color: 'blue', collapsed: false },
    { id: 20, windowId: 1, title: 'Alpha Group', color: 'red', collapsed: false },
  ];
  const initialTabs = [
    { id: 10, windowId: 1, index: 0, pinned: false, groupId: 10, title: 'GH', url: 'https://github.com' },
    { id: 11, windowId: 1, index: 1, pinned: false, groupId: 10, title: 'ArXiv', url: 'https://arxiv.org' },
    { id: 12, windowId: 1, index: 2, pinned: false, groupId: 20, title: 'YouTube', url: 'https://www.youtube.com' },
    { id: 13, windowId: 1, index: 3, pinned: false, groupId: 20, title: 'Chrome', url: 'chrome://settings' },
    { id: 14, windowId: 1, index: 4, pinned: false, groupId: 20, title: 'BBC', url: 'https://www.bbc.com' },
    { id: 15, windowId: 1, index: 5, pinned: false, groupId: -1, title: 'Z', url: 'https://z.org' },
    { id: 16, windowId: 1, index: 6, pinned: false, groupId: -1, title: 'A', url: 'https://a.org' },
  ];

  const { state, chromeMock } = createChromeMock(initialTabs, {
    groups: initialGroups,
    dropGroupOnBoundaryMove: true,
  });
  globalThis.chrome = chromeMock;

  const res = await sortTabs({ mode: 'domain', direction: 'asc' });
  // Alpha Group (20) sorts before Zeta Group (10), then ungrouped tabs [16, 15]
  assert.deepEqual(
    state.map((t) => ({ id: t.id, groupId: t.groupId })),
    [
      { id: 14, groupId: 20 },
      { id: 12, groupId: 20 },
      { id: 13, groupId: 20 },
      { id: 11, groupId: 10 },
      { id: 10, groupId: 10 },
      { id: 16, groupId: -1 },
      { id: 15, groupId: -1 },
    ],
  );

  state.splice(state.findIndex((t) => t.id === 12), 1);
  state.forEach((t, idx) => { t.index = idx; });

  await restoreTabOrder(res.snapshots);
  assert.deepEqual(
    state.map((t) => ({ id: t.id, groupId: t.groupId })),
    [
      { id: 10, groupId: 10 },
      { id: 11, groupId: 10 },
      { id: 13, groupId: 20 },
      { id: 14, groupId: 20 },
      { id: 15, groupId: -1 },
      { id: 16, groupId: -1 },
    ],
  );
});

test('mergeWindows merges normal windows, moves & sorts Tab Groups to front by title, preserves pinned tabs, skips popups/incognito, and supports Undo', async () => {
  const initialWindows = [
    { id: 1, type: 'normal', incognito: false, state: 'normal', left: 0, top: 0, width: 1000, height: 700 },
    { id: 2, type: 'normal', incognito: false, state: 'maximized' },
    { id: 3, type: 'popup', incognito: false, state: 'normal' },
    { id: 4, type: 'normal', incognito: true, state: 'normal' },
  ];
  const initialGroups = [
    { id: 100, windowId: 1, title: 'Work', color: 'blue', collapsed: false },
    { id: 200, windowId: 2, title: 'Alpha Research', color: 'purple', collapsed: true },
  ];
  const initialTabs = [
    // Window 1 (current)
    { id: 1, windowId: 1, index: 0, pinned: true, groupId: -1, title: 'Pin Z', url: 'https://z.pin' },
    { id: 2, windowId: 1, index: 1, pinned: false, groupId: -1, title: 'Zeta', url: 'https://zeta.example' },
    { id: 3, windowId: 1, index: 2, pinned: false, groupId: 100, title: 'HN High', url: 'https://news.ycombinator.com/item?id=50761089' },
    { id: 4, windowId: 1, index: 3, pinned: false, groupId: 100, title: 'HN Low', url: 'https://news.ycombinator.com/item?id=50676390' },
    // Window 2 (other normal window to merge)
    { id: 5, windowId: 2, index: 0, pinned: true, groupId: -1, title: 'Pin A', url: 'https://a.pin' },
    { id: 6, windowId: 2, index: 1, pinned: false, groupId: 200, title: 'Wiki Z', url: 'https://en.wikipedia.org/wiki/Zebra' },
    { id: 7, windowId: 2, index: 2, pinned: false, groupId: 200, title: 'Wiki A', url: 'https://en.wikipedia.org/wiki/Apple' },
    { id: 8, windowId: 2, index: 3, pinned: false, groupId: -1, title: 'Alpha', url: 'https://alpha.example' },
    // Window 3 (popup - must NOT be merged)
    { id: 9, windowId: 3, index: 0, pinned: false, groupId: -1, title: 'OAuth Popup', url: 'https://auth.example' },
    // Window 4 (incognito - must NOT be merged)
    { id: 10, windowId: 4, index: 0, pinned: false, groupId: -1, title: 'Private Tab', url: 'https://private.example' },
  ];

  const { windowsMap, groupsMap, chromeMock, tabsInWindow } = createChromeMock(initialTabs, {
    windows: initialWindows,
    groups: initialGroups,
    currentWindowId: 1,
    dropGroupOnBoundaryMove: true,
  });
  globalThis.chrome = chromeMock;

  const result = await sortTabs({
    mode: 'domain',
    direction: 'asc',
    includePinned: false,
    windowScope: 'merge',
  });

  assert.equal(result.mergedWindows, 1);
  assert.equal(result.windowCount, 2);
  assert.equal(result.changed, true);

  // Window 2 closed after emptying; Window 3 (popup) & 4 (incognito) untouched
  assert.equal(windowsMap.has(2), false);
  assert.equal(windowsMap.has(3), true);
  assert.equal(windowsMap.has(4), true);
  assert.deepEqual(tabsInWindow(3).map((t) => t.id), [9]);
  assert.deepEqual(tabsInWindow(4).map((t) => t.id), [10]);

  // Verify Group 200 metadata survived cross-window move
  const g200 = groupsMap.get(200);
  assert.equal(g200.windowId, 1);
  assert.equal(g200.title, 'Alpha Research');
  assert.equal(g200.color, 'purple');
  assert.equal(g200.collapsed, true);

  // Expected Window 1 layout after merge + domain sort:
  // Pinned: [1, 5]
  // Group 200 "Alpha Research" (comes before "Work"!): [7 (/Apple), 6 (/Zebra)]
  // Group 100 "Work": [4 (50676390), 3 (50761089)]
  // Ungrouped sorted together at the end: [8 (alpha.example), 2 (zeta.example)]
  assert.deepEqual(
    tabsInWindow(1).map((t) => ({ id: t.id, pinned: t.pinned, groupId: t.groupId })),
    [
      { id: 1, pinned: true, groupId: -1 },
      { id: 5, pinned: true, groupId: -1 },
      { id: 7, pinned: false, groupId: 200 },
      { id: 6, pinned: false, groupId: 200 },
      { id: 4, pinned: false, groupId: 100 },
      { id: 3, pinned: false, groupId: 100 },
      { id: 8, pinned: false, groupId: -1 },
      { id: 2, pinned: false, groupId: -1 },
    ],
  );

  // Undo recreates Window 2 and restores both windows' exact original layouts!
  const undoResult = await restoreTabOrder(result.snapshots);
  assert.equal(undoResult.restoredWindows, 2);

  assert.deepEqual(
    tabsInWindow(1).map((t) => ({ id: t.id, pinned: t.pinned, groupId: t.groupId })),
    [
      { id: 1, pinned: true, groupId: -1 },
      { id: 2, pinned: false, groupId: -1 },
      { id: 3, pinned: false, groupId: 100 },
      { id: 4, pinned: false, groupId: 100 },
    ],
  );

  const recreatedWin = [...windowsMap.values()].find((w) => w.id !== 1 && w.id !== 3 && w.id !== 4);
  assert.equal(recreatedWin.state, 'maximized');
  assert.deepEqual(
    tabsInWindow(recreatedWin.id).map((t) => ({ id: t.id, pinned: t.pinned, groupId: t.groupId })),
    [
      { id: 5, pinned: true, groupId: -1 },
      { id: 6, pinned: false, groupId: 200 },
      { id: 7, pinned: false, groupId: 200 },
      { id: 8, pinned: false, groupId: -1 },
    ],
  );
  assert.equal(groupsMap.get(200).title, 'Alpha Research');
  assert.equal(groupsMap.get(200).collapsed, true);
});

test('mergeWindows handles a group-only source window and tabGroups.move fallback cleanly', async () => {
  const initialWindows = [
    { id: 1, type: 'normal', incognito: false, state: 'normal' },
    { id: 2, type: 'normal', incognito: false, state: 'normal' },
  ];
  const initialGroups = [
    { id: 300, windowId: 2, title: 'Only Group', color: 'green', collapsed: true },
  ];
  const initialTabs = [
    { id: 1, windowId: 1, index: 0, pinned: false, groupId: -1, title: 'Main', url: 'https://main.example' },
    { id: 2, windowId: 2, index: 0, pinned: false, groupId: 300, title: 'Zebra', url: 'https://z.example' },
    { id: 3, windowId: 2, index: 1, pinned: false, groupId: 300, title: 'Apple', url: 'https://a.example' },
  ];

  const { windowsMap, groupsMap, chromeMock, tabsInWindow } = createChromeMock(initialTabs, {
    windows: initialWindows,
    groups: initialGroups,
    currentWindowId: 1,
    failTabGroupsMove: true,
  });
  globalThis.chrome = chromeMock;

  const result = await sortTabs({ mode: 'title', direction: 'asc', mergeWindows: true });
  assert.equal(result.mergedWindows, 1);

  // Group "Only Group" moved to front [Apple(3), Zebra(2)], followed by ungrouped [Main(1)]
  const win1Tabs = tabsInWindow(1);
  assert.deepEqual(win1Tabs.map((t) => t.id), [3, 2, 1]);
  const movedGroupId = win1Tabs[0].groupId;
  assert.equal(movedGroupId >= 0, true);
  assert.equal(win1Tabs[1].groupId, movedGroupId);
  assert.equal(win1Tabs[2].groupId, -1);
  assert.equal(groupsMap.get(movedGroupId).title, 'Only Group');
  assert.equal(groupsMap.get(movedGroupId).color, 'green');
  assert.equal(groupsMap.get(movedGroupId).collapsed, true);

  // Undo recreates the group-only window without leaving any stray blank tab
  await restoreTabOrder(result.snapshots);
  assert.deepEqual(tabsInWindow(1).map((t) => t.id), [1]);
  const recreated = [...windowsMap.values()].find((w) => w.id !== 1);
  const recreatedTabs = tabsInWindow(recreated.id);
  assert.deepEqual(recreatedTabs.map((t) => t.id), [2, 3]);
  assert.equal(recreatedTabs[0].groupId >= 0, true);
  assert.equal(recreatedTabs[0].groupId, recreatedTabs[1].groupId);
  assert.equal(groupsMap.get(recreatedTabs[0].groupId).title, 'Only Group');
});

test('sortTabs closes exact-URI duplicates while sorting and reopens them in original order & group on Undo', async () => {
  const initialGroups = [
    { id: 100, windowId: 1, title: 'Reading', color: 'blue', collapsed: false },
  ];
  const initialTabs = [
    { id: 1, windowId: 1, index: 0, pinned: false, active: false, groupId: -1, title: 'Zebra', url: 'https://z.example/page?id=1' },
    { id: 2, windowId: 1, index: 1, pinned: false, active: false, groupId: 100, title: 'HN 1', url: 'https://news.ycombinator.com/item?id=500' },
    { id: 3, windowId: 1, index: 2, pinned: false, active: false, groupId: 100, title: 'HN 1 dup', url: 'https://news.ycombinator.com/item?id=500' },
    { id: 4, windowId: 1, index: 3, pinned: false, active: false, groupId: 100, title: 'HN 2', url: 'https://news.ycombinator.com/item?id=400' },
    { id: 5, windowId: 1, index: 4, pinned: false, active: true, groupId: -1, title: 'Zebra Active', url: 'https://z.example/page?id=1' },
    { id: 6, windowId: 1, index: 5, pinned: false, active: false, groupId: -1, title: 'Zebra Diff Param', url: 'https://z.example/page?id=2' },
  ];

  const { state, chromeMock } = createChromeMock(initialTabs, {
    groups: initialGroups,
    dropGroupOnBoundaryMove: true,
  });
  globalThis.chrome = chromeMock;

  const res = await sortTabs({
    mode: 'domain',
    direction: 'asc',
    closeDuplicates: true,
  });

  assert.equal(res.closedDuplicates, 2);
  assert.equal(res.changed, true);

  // Kept: active Zebra (5), diff-param Zebra (6), HN 2 (4), first HN 1 (2)
  // Closed: inactive Zebra (1), second HN 1 (3)
  // Layout: Group 100 [4 (id=400), 2 (id=500)], Ungrouped [5 (?id=1), 6 (?id=2)]
  assert.deepEqual(
    state.map((t) => ({ id: t.id, groupId: t.groupId, url: t.url })),
    [
      { id: 4, groupId: 100, url: 'https://news.ycombinator.com/item?id=400' },
      { id: 2, groupId: 100, url: 'https://news.ycombinator.com/item?id=500' },
      { id: 5, groupId: -1, url: 'https://z.example/page?id=1' },
      { id: 6, groupId: -1, url: 'https://z.example/page?id=2' },
    ],
  );

  // Undo reopens both closed duplicates and restores exact original URL & group layout!
  await restoreTabOrder(res.snapshots);
  assert.deepEqual(
    state.map((t) => ({ groupId: t.groupId, url: t.url })),
    initialTabs.map((t) => ({ groupId: t.groupId, url: t.url })),
  );
});

test('mergeWindows with closeDuplicates deduplicates across merged windows and Undo restores both windows', async () => {
  const initialWindows = [
    { id: 1, type: 'normal', incognito: false, state: 'normal' },
    { id: 2, type: 'normal', incognito: false, state: 'normal' },
  ];
  const initialTabs = [
    { id: 1, windowId: 1, index: 0, pinned: false, active: true, groupId: -1, title: 'Docs', url: 'https://docs.example.com/a?x=1' },
    { id: 2, windowId: 1, index: 1, pinned: false, active: false, groupId: -1, title: 'Beta', url: 'https://beta.example.com/' },
    // Window 2 has an exact duplicate of Window 1's active tab + a unique tab
    { id: 3, windowId: 2, index: 0, pinned: false, active: true, groupId: -1, title: 'Docs Dup', url: 'https://docs.example.com/a?x=1' },
    { id: 4, windowId: 2, index: 1, pinned: false, active: false, groupId: -1, title: 'Alpha', url: 'https://alpha.example.com/' },
  ];

  const { windowsMap, chromeMock, tabsInWindow } = createChromeMock(initialTabs, {
    windows: initialWindows,
    currentWindowId: 1,
  });
  globalThis.chrome = chromeMock;

  const res = await sortTabs({
    mode: 'domain',
    direction: 'asc',
    windowScope: 'merge',
    closeDuplicates: true,
  });

  assert.equal(res.mergedWindows, 1);
  assert.equal(res.closedDuplicates, 1);
  // Target window's active tab (1) is preferred over source window's active duplicate (3)
  assert.deepEqual(
    tabsInWindow(1).map((t) => t.id),
    [4, 2, 1],
  );

  // Undo recreates Window 2, reopens the closed duplicate into Window 2, and restores Window 1!
  await restoreTabOrder(res.snapshots);
  assert.deepEqual(
    tabsInWindow(1).map((t) => t.url),
    ['https://docs.example.com/a?x=1', 'https://beta.example.com/'],
  );
  const recreated = [...windowsMap.values()].find((w) => w.id !== 1);
  assert.deepEqual(
    tabsInWindow(recreated.id).map((t) => t.url),
    ['https://docs.example.com/a?x=1', 'https://alpha.example.com/'],
  );
});
