export const DEFAULT_OPTIONS = Object.freeze({
  direction: 'asc',
  includePinned: false,
  closeDuplicates: false,
  windowScope: 'current',
});

export const TAB_GROUP_ID_NONE = -1;

/**
 * Normalizes sorting options and migrates legacy `allWindows`/`mergeWindows` booleans
 * to `windowScope` (`'current' | 'all' | 'merge'`).
 *
 * @param {object} [raw={}]
 * @returns {{ direction: 'asc' | 'desc', includePinned: boolean, closeDuplicates: boolean, windowScope: 'current' | 'all' | 'merge' }}
 */
export function normalizeOptions(raw = {}) {
  const direction = raw.direction === 'desc' ? 'desc' : 'asc';
  const includePinned = Boolean(raw.includePinned);
  const closeDuplicates = Boolean(raw.closeDuplicates);

  let windowScope = DEFAULT_OPTIONS.windowScope;
  if (raw.windowScope === 'current' || raw.windowScope === 'all' || raw.windowScope === 'merge') {
    windowScope = raw.windowScope;
  } else if (raw.mergeWindows) {
    windowScope = 'merge';
  } else if (raw.allWindows) {
    windowScope = 'all';
  }

  return { direction, includePinned, closeDuplicates, windowScope };
}

const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

function getGroupId(tab) {
  return typeof tab.groupId === 'number' && tab.groupId >= 0
    ? tab.groupId
    : TAB_GROUP_ID_NONE;
}

function lookupGroupMeta(groupMetaById, groupId) {
  if (!groupMetaById) return null;
  if (groupMetaById instanceof Map) {
    return groupMetaById.get(groupId) ?? null;
  }
  return groupMetaById[groupId] ?? groupMetaById[String(groupId)] ?? null;
}

/**
 * Extracts normalized domain sorting metadata from a tab URL.
 * Web URLs (http/https) sort first by hostname (with leading "www." stripped),
 * followed by special browser/local schemes (chrome://, file://, about:),
 * followed by empty or malformed URLs.
 *
 * @param {string} rawUrl
 * @returns {{ group: number, domain: string, rest: string, url: string }}
 */
export function extractDomainInfo(rawUrl) {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { group: 2, domain: '', rest: '', url: '' };
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const portPart = parsed.port ? `:${parsed.port}` : '';
    const rest = `${portPart}${parsed.pathname}${parsed.search}${parsed.hash}`.toLowerCase();

    if (protocol === 'http:' || protocol === 'https:') {
      const hostname = parsed.hostname.toLowerCase();
      const domain = hostname.replace(/^www\./, '');
      return {
        group: 0,
        domain,
        rest,
        url: trimmed.toLowerCase(),
      };
    }

    const host = parsed.hostname ? parsed.hostname.toLowerCase() : '';
    const domain = host ? `${protocol}//${host}` : protocol;
    return {
      group: 1,
      domain,
      rest,
      url: trimmed.toLowerCase(),
    };
  } catch {
    return {
      group: 2,
      domain: trimmed.toLowerCase(),
      rest: '',
      url: trimmed.toLowerCase(),
    };
  }
}

function getTabUrl(tab) {
  return (tab.url || tab.pendingUrl || '').trim();
}

function getTabTitle(tab) {
  return (tab.title || '').trim();
}

/**
 * Creates a comparator function for Chrome tab objects.
 *
 * @param {'title' | 'domain'} mode
 * @param {'asc' | 'desc'} [direction='asc']
 * @returns {(a: chrome.tabs.Tab, b: chrome.tabs.Tab) => number}
 */
export function createTabComparator(mode, direction = 'asc') {
  if (mode !== 'title' && mode !== 'domain') {
    throw new Error(`Unsupported sort mode: ${mode}`);
  }
  const dir = direction === 'desc' ? -1 : 1;

  if (mode === 'title') {
    return (a, b) => {
      const titleA = getTabTitle(a) || getTabUrl(a);
      const titleB = getTabTitle(b) || getTabUrl(b);
      const titleCmp = collator.compare(titleA, titleB);
      if (titleCmp !== 0) {
        return titleCmp * dir;
      }

      const urlCmp = collator.compare(getTabUrl(a), getTabUrl(b));
      if (urlCmp !== 0) {
        return urlCmp * dir;
      }

      return (a.index ?? 0) - (b.index ?? 0);
    };
  }

  return (a, b) => {
    const infoA = extractDomainInfo(getTabUrl(a));
    const infoB = extractDomainInfo(getTabUrl(b));

    if (infoA.group !== infoB.group) {
      return infoA.group - infoB.group;
    }

    const domainCmp = collator.compare(infoA.domain, infoB.domain);
    if (domainCmp !== 0) {
      return domainCmp * dir;
    }

    const restCmp = collator.compare(infoA.rest, infoB.rest);
    if (restCmp !== 0) {
      return restCmp * dir;
    }

    const urlCmp = collator.compare(infoA.url, infoB.url);
    if (urlCmp !== 0) {
      return urlCmp * dir;
    }

    const titleCmp = collator.compare(getTabTitle(a), getTabTitle(b));
    if (titleCmp !== 0) {
      return titleCmp * dir;
    }

    return (a.index ?? 0) - (b.index ?? 0);
  };
}

/**
 * Compares two Tab Group IDs by their group title (natural, case-insensitive).
 * Named groups always precede unnamed groups; ties break by color, then original position.
 */
function compareTabGroupIds(gidA, gidB, groupMetaById, originalOrder, direction = 'asc') {
  const dir = direction === 'desc' ? -1 : 1;
  const metaA = lookupGroupMeta(groupMetaById, gidA);
  const metaB = lookupGroupMeta(groupMetaById, gidB);

  const titleA = (metaA?.title || '').trim();
  const titleB = (metaB?.title || '').trim();

  const hasTitleA = titleA.length > 0;
  const hasTitleB = titleB.length > 0;
  if (hasTitleA !== hasTitleB) {
    return hasTitleA ? -1 : 1;
  }

  if (hasTitleA && hasTitleB) {
    const titleCmp = collator.compare(titleA, titleB);
    if (titleCmp !== 0) {
      return titleCmp * dir;
    }
  }

  const colorA = (metaA?.color || '').toLowerCase();
  const colorB = (metaB?.color || '').toLowerCase();
  if (colorA !== colorB) {
    return collator.compare(colorA, colorB) * dir;
  }

  return (originalOrder.get(gidA) ?? 0) - (originalOrder.get(gidB) ?? 0);
}

function countPositionChanges(beforeIds, afterIds) {
  let changes = 0;
  for (let i = 0; i < beforeIds.length; i += 1) {
    if (beforeIds[i] !== afterIds[i]) {
      changes += 1;
    }
  }
  return changes;
}

/**
 * Splits an ordered array of unpinned tabs into contiguous runs sharing the same groupId.
 *
 * @param {chrome.tabs.Tab[]} unpinnedTabs
 * @returns {Array<{ groupId: number, tabIds: number[] }>}
 */
function buildContiguousRuns(unpinnedTabs) {
  const runs = [];
  for (const tab of unpinnedTabs) {
    if (tab.id === undefined) continue;
    const groupId = getGroupId(tab);
    const last = runs[runs.length - 1];
    if (last && last.groupId === groupId) {
      last.tabIds.push(tab.id);
    } else {
      runs.push({ groupId, tabIds: [tab.id] });
    }
  }
  return runs;
}

/**
 * Computes the sorted tab plan for a single window without mutating Chrome state.
 * - Respects Chrome's invariant that pinned tabs always precede unpinned tabs.
 * - Places all Tab Groups at the start of the unpinned section, sorted by Tab Group title.
 * - Preserves Tab Groups: tabs inside each group are sorted individually within their group.
 * - Places all ungrouped tabs after the Tab Groups, sorted together.
 *
 * @param {chrome.tabs.Tab[]} tabs
 * @param {{ mode: 'title' | 'domain', direction?: 'asc' | 'desc', includePinned?: boolean, groupMetaById?: Map<number, object> | Record<string, object> }} options
 */
export function planWindowSort(
  tabs,
  { mode, direction = 'asc', includePinned = false, groupMetaById = null },
) {
  const ordered = [...tabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const pinnedTabs = ordered.filter((tab) => Boolean(tab.pinned));
  const unpinnedTabs = ordered.filter((tab) => !tab.pinned);

  const comparator = createTabComparator(mode, direction);

  const originalPinnedIds = pinnedTabs.map((tab) => tab.id);
  const originalUnpinnedIds = unpinnedTabs.map((tab) => tab.id);

  const sortedPinnedIds = includePinned
    ? [...pinnedTabs].sort(comparator).map((tab) => tab.id)
    : [...originalPinnedIds];

  // Partition unpinned tabs by groupId (TAB_GROUP_ID_NONE for ungrouped tabs)
  const tabsByGroup = new Map();
  const originalGroupOrderIndex = new Map();
  const realGroupIds = [];

  for (const tab of unpinnedTabs) {
    const groupId = getGroupId(tab);
    if (groupId !== TAB_GROUP_ID_NONE && !originalGroupOrderIndex.has(groupId)) {
      originalGroupOrderIndex.set(groupId, realGroupIds.length);
      realGroupIds.push(groupId);
    }
    const list = tabsByGroup.get(groupId) ?? [];
    list.push(tab);
    tabsByGroup.set(groupId, list);
  }

  const originalGroupOrders = [];
  const sortedIdsByGroup = new Map();

  for (const [groupId, groupTabs] of tabsByGroup.entries()) {
    const entry = {
      groupId,
      tabIds: groupTabs.map((t) => t.id),
    };
    if (groupId !== TAB_GROUP_ID_NONE) {
      const meta = lookupGroupMeta(groupMetaById, groupId);
      if (meta) entry.meta = meta;
    }
    originalGroupOrders.push(entry);
    sortedIdsByGroup.set(
      groupId,
      [...groupTabs].sort(comparator).map((t) => t.id),
    );
  }

  // Sort real Tab Groups by group title (named first, then unnamed)
  const sortedGroupIds = [...realGroupIds].sort((a, b) =>
    compareTabGroupIds(a, b, groupMetaById, originalGroupOrderIndex, direction),
  );

  // Target unpinned strip: all Tab Groups first (in title order), then all ungrouped tabs
  const sortedUnpinnedIds = [];
  for (const gid of sortedGroupIds) {
    sortedUnpinnedIds.push(...sortedIdsByGroup.get(gid));
  }
  if (sortedIdsByGroup.has(TAB_GROUP_ID_NONE)) {
    sortedUnpinnedIds.push(...sortedIdsByGroup.get(TAB_GROUP_ID_NONE));
  }

  const pinnedChanges = countPositionChanges(originalPinnedIds, sortedPinnedIds);
  const unpinnedChanges = countPositionChanges(originalUnpinnedIds, sortedUnpinnedIds);

  return {
    pinnedCount: pinnedTabs.length,
    pinnedIds: sortedPinnedIds,
    unpinnedIds: sortedUnpinnedIds,
    sortedGroupIds,
    targetGroupOrders: [...sortedIdsByGroup.entries()].map(([groupId, tabIds]) => ({
      groupId,
      tabIds,
    })),
    pinnedChanged: pinnedChanges > 0,
    unpinnedChanged: unpinnedChanges > 0,
    movedTabs: pinnedChanges + unpinnedChanges,
    sortableTabs: (includePinned ? pinnedTabs.length : 0) + unpinnedTabs.length,
    snapshot: {
      windowId: ordered[0]?.windowId,
      pinnedIds: originalPinnedIds,
      unpinnedIds: originalUnpinnedIds,
      groupOrders: originalGroupOrders,
      unpinnedRuns: buildContiguousRuns(unpinnedTabs),
    },
  };
}

function simulateMove(list, fromIndex, toIndex) {
  if (fromIndex === toIndex) return;
  const [item] = list.splice(fromIndex, 1);
  list.splice(toIndex, 0, item);
}

function simulateGroupMoveLeft(list, groupId, targetOffset) {
  const groupItems = list.filter((t) => t.groupId === groupId);
  const remaining = list.filter((t) => t.groupId !== groupId);
  remaining.splice(targetOffset, 0, ...groupItems);
  list.length = 0;
  list.push(...remaining);
}

function findFirstGroupIndex(list, groupId) {
  return list.findIndex((t) => t.groupId === groupId);
}

function findLastGroupIndex(list, groupId) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].groupId === groupId) return i;
  }
  return -1;
}

async function getGroupMetadata(groupId) {
  if (!chrome.tabGroups || typeof chrome.tabGroups.get !== 'function') {
    return null;
  }
  try {
    const group = await chrome.tabGroups.get(groupId);
    return {
      title: group.title ?? '',
      color: group.color,
      collapsed: Boolean(group.collapsed),
    };
  } catch {
    return null;
  }
}

async function fetchGroupMetadataMap(tabs) {
  const metaMap = new Map();
  const groupIds = new Set();
  for (const tab of tabs) {
    const gid = getGroupId(tab);
    if (gid !== TAB_GROUP_ID_NONE) {
      groupIds.add(gid);
    }
  }
  await Promise.all(
    [...groupIds].map(async (gid) => {
      const meta = await getGroupMetadata(gid);
      if (meta) metaMap.set(gid, meta);
    }),
  );
  return metaMap;
}

/**
 * Moves a Tab Group intact to `targetIndex` within the same window (or to another window).
 * Uses `chrome.tabGroups.move` when available, falling back to `tabs.move` + `tabs.group` + `tabGroups.update`.
 */
async function moveGroupIntact(groupId, tabIds, { windowId, index }, fallbackMeta = null) {
  if (chrome.tabGroups && typeof chrome.tabGroups.move === 'function') {
    try {
      const moveProps = windowId !== undefined ? { windowId, index } : { index };
      const movedGroup = await chrome.tabGroups.move(groupId, moveProps);
      return movedGroup?.id ?? groupId;
    } catch {
      // Fall back to recreating the group if tabGroups.move is unsupported or fails
    }
  }

  const meta = fallbackMeta ?? (await getGroupMetadata(groupId));
  const moveProps = windowId !== undefined ? { windowId, index } : { index };
  await chrome.tabs.move(tabIds, moveProps);
  const groupOpts =
    windowId !== undefined ? { tabIds, createProperties: { windowId } } : { tabIds };
  const newGroupId = await chrome.tabs.group(groupOpts);
  if (meta && chrome.tabGroups && typeof chrome.tabGroups.update === 'function') {
    const updateProps = {};
    if (meta.title !== undefined) updateProps.title = meta.title;
    if (meta.color !== undefined) updateProps.color = meta.color;
    if (meta.collapsed !== undefined) updateProps.collapsed = meta.collapsed;
    await chrome.tabGroups.update(newGroupId, updateProps);
  }
  return newGroupId;
}

/**
 * Sorts tabs inside each real Tab Group individually in-place.
 * Moving one tab at a time to the group's right edge guarantees at least (k - 1) >= 1
 * tabs stay inside the group at every step, so Chrome never destroys the group.
 */
async function sortGroupsInternally(live, pinnedCount, targetMap) {
  const seenGroupIds = [];
  for (const item of live) {
    if (item.groupId !== TAB_GROUP_ID_NONE && !seenGroupIds.includes(item.groupId)) {
      seenGroupIds.push(item.groupId);
    }
  }

  for (const groupId of seenGroupIds) {
    const currentGroupItems = live.filter((t) => t.groupId === groupId);
    if (currentGroupItems.length <= 1) continue;

    const currentIds = currentGroupItems.map((t) => t.id);
    const requested = targetMap.get(groupId);
    if (!requested) continue;

    const currentIdSet = new Set(currentIds);
    const requestedSet = new Set(requested);
    const fullTarget = [
      ...requested.filter((id) => currentIdSet.has(id)),
      ...currentIds.filter((id) => !requestedSet.has(id)),
    ];

    if (countPositionChanges(currentIds, fullTarget) === 0) continue;

    const endOffset = findLastGroupIndex(live, groupId);
    const endChromeIndex = pinnedCount + endOffset;

    for (const tabId of fullTarget) {
      const curOffset = live.findIndex((t) => t.id === tabId);
      if (curOffset !== endOffset) {
        const moved = await chrome.tabs.move(tabId, { index: endChromeIndex });
        const movedTab = Array.isArray(moved) ? moved[0] : moved;
        if (movedTab && getGroupId(movedTab) !== groupId && typeof chrome.tabs.group === 'function') {
          await chrome.tabs.group({ groupId, tabIds: [tabId] });
        }
        simulateMove(live, curOffset, endOffset);
      }
    }
  }
}

/**
 * Executes a window's sorted unpinned plan:
 * 1. Moves all Tab Groups to the start of the unpinned section in `sortedGroupIds` order
 *    (always moving left so Chrome's index is unambiguous and never splits another group).
 * 2. Sorts tabs within each Tab Group individually in-place.
 * 3. Sorts all ungrouped tabs contiguously right after the last Tab Group.
 */
async function applyGroupFirstUnpinnedSort(
  unpinnedTabs,
  pinnedCount,
  sortedGroupIds,
  targetGroupOrders,
  groupMetaById = null,
  snapshot = null,
) {
  if (unpinnedTabs.length <= 1) return;

  const targetMap = new Map(targetGroupOrders.map((entry) => [entry.groupId, entry.tabIds]));
  const live = unpinnedTabs.map((tab) => ({
    id: tab.id,
    groupId: getGroupId(tab),
  }));

  const hasGroups = live.some((t) => t.groupId !== TAB_GROUP_ID_NONE);

  // Fast path: no Tab Groups in this window
  if (!hasGroups) {
    const desired = targetMap.get(TAB_GROUP_ID_NONE);
    if (!desired) return;
    const currentIds = live.map((t) => t.id);
    const desiredSet = new Set(desired);
    const fullTarget = [
      ...desired.filter((id) => currentIds.includes(id)),
      ...currentIds.filter((id) => !desiredSet.has(id)),
    ];
    if (countPositionChanges(currentIds, fullTarget) > 0) {
      await chrome.tabs.move(fullTarget, { index: pinnedCount });
    }
    return;
  }

  // Phase 1: Move all Tab Groups to the start of the unpinned section in title-sorted order.
  // Processing left-to-right ensures curOffset >= nextOffset, so groups only ever move LEFT.
  let nextOffset = 0;
  for (const groupId of sortedGroupIds) {
    const groupItems = live.filter((t) => t.groupId === groupId);
    if (groupItems.length === 0) continue;

    const curOffset = findFirstGroupIndex(live, groupId);
    if (curOffset > nextOffset) {
      const groupTabIds = groupItems.map((t) => t.id);
      const resultingGroupId = await moveGroupIntact(
        groupId,
        groupTabIds,
        { index: pinnedCount + nextOffset },
        lookupGroupMeta(groupMetaById, groupId),
      );
      if (resultingGroupId !== groupId) {
        for (const item of groupItems) item.groupId = resultingGroupId;
        if (targetMap.has(groupId)) {
          targetMap.set(resultingGroupId, targetMap.get(groupId));
        }
        if (snapshot) {
          for (const g of snapshot.groupOrders ?? []) {
            if (g.groupId === groupId) g.groupId = resultingGroupId;
          }
          for (const r of snapshot.unpinnedRuns ?? []) {
            if (r.groupId === groupId) r.groupId = resultingGroupId;
          }
        }
      }
      simulateGroupMoveLeft(live, resultingGroupId, nextOffset);
    }
    nextOffset += groupItems.length;
  }

  // Phase 2: Sort tabs inside each Tab Group individually in-place.
  await sortGroupsInternally(live, pinnedCount, targetMap);

  // Phase 3: Sort all ungrouped tabs contiguously right after the last Tab Group.
  const ungroupedStartOffset = nextOffset;
  const currentUngroupedIds = live
    .slice(ungroupedStartOffset)
    .filter((t) => t.groupId === TAB_GROUP_ID_NONE)
    .map((t) => t.id);

  if (currentUngroupedIds.length <= 1) return;

  const requestedUngrouped = targetMap.get(TAB_GROUP_ID_NONE);
  if (!requestedUngrouped) return;

  const ungroupedSet = new Set(currentUngroupedIds);
  const requestedSet = new Set(requestedUngrouped);
  const fullUngroupedTarget = [
    ...requestedUngrouped.filter((id) => ungroupedSet.has(id)),
    ...currentUngroupedIds.filter((id) => !requestedSet.has(id)),
  ];

  if (countPositionChanges(currentUngroupedIds, fullUngroupedTarget) > 0) {
    const moved = await chrome.tabs.move(fullUngroupedTarget, {
      index: pinnedCount + ungroupedStartOffset,
    });
    const movedList = Array.isArray(moved) ? moved : [moved];
    const accidentallyGrouped = movedList
      .filter((t) => t && getGroupId(t) !== TAB_GROUP_ID_NONE)
      .map((t) => t.id);
    if (accidentallyGrouped.length > 0 && typeof chrome.tabs.ungroup === 'function') {
      await chrome.tabs.ungroup(accidentallyGrouped);
    }
  }
}

/**
 * Restores a window's exact original run structure (both Tab Group positions relative to
 * ungrouped tabs AND the exact internal tab order inside each group).
 * Walks original `unpinnedRuns` left-to-right so groups only ever move LEFT.
 */
async function restoreWindowRunsAndGroups(currentUnpinned, pinnedCount, snapshot) {
  if (currentUnpinned.length <= 1) return;

  const live = currentUnpinned.map((tab) => ({
    id: tab.id,
    groupId: getGroupId(tab),
  }));

  const targetMap = new Map(
    (snapshot.groupOrders ?? []).map((entry) => [entry.groupId, entry.tabIds]),
  );
  const metaByGroupId = new Map(
    (snapshot.groupOrders ?? [])
      .filter((g) => g.groupId !== TAB_GROUP_ID_NONE && g.meta)
      .map((g) => [g.groupId, g.meta]),
  );

  const hasGroups = live.some((t) => t.groupId !== TAB_GROUP_ID_NONE);
  if (!hasGroups || !Array.isArray(snapshot.unpinnedRuns) || snapshot.unpinnedRuns.length === 0) {
    const desired =
      targetMap.get(TAB_GROUP_ID_NONE) ?? snapshot.unpinnedIds ?? [];
    const currentIds = live.map((t) => t.id);
    const desiredSet = new Set(desired);
    const fullTarget = [
      ...desired.filter((id) => currentIds.includes(id)),
      ...currentIds.filter((id) => !desiredSet.has(id)),
    ];
    if (countPositionChanges(currentIds, fullTarget) > 0) {
      await chrome.tabs.move(fullTarget, { index: pinnedCount });
    }
    return;
  }

  // Phase 1: Reconstruct original left-to-right run order (groups & ungrouped runs)
  const liveUngroupedSet = new Set(
    live.filter((t) => t.groupId === TAB_GROUP_ID_NONE).map((t) => t.id),
  );
  let nextOffset = 0;

  for (const run of snapshot.unpinnedRuns) {
    if (run.groupId === TAB_GROUP_ID_NONE) {
      const existingIds = run.tabIds.filter((id) => liveUngroupedSet.has(id));
      for (const tabId of existingIds) {
        const curOffset = live.findIndex((t) => t.id === tabId);
        if (curOffset !== -1 && curOffset !== nextOffset) {
          const moved = await chrome.tabs.move(tabId, { index: pinnedCount + nextOffset });
          const movedTab = Array.isArray(moved) ? moved[0] : moved;
          if (
            movedTab &&
            getGroupId(movedTab) !== TAB_GROUP_ID_NONE &&
            typeof chrome.tabs.ungroup === 'function'
          ) {
            await chrome.tabs.ungroup(tabId);
          }
          simulateMove(live, curOffset, nextOffset);
        }
        nextOffset += 1;
      }
    } else {
      const groupItems = live.filter((t) => t.groupId === run.groupId);
      if (groupItems.length === 0) continue;

      const curOffset = findFirstGroupIndex(live, run.groupId);
      if (curOffset > nextOffset) {
        const resultingGroupId = await moveGroupIntact(
          run.groupId,
          groupItems.map((t) => t.id),
          { index: pinnedCount + nextOffset },
          metaByGroupId.get(run.groupId) ?? null,
        );
        if (resultingGroupId !== run.groupId) {
          for (const item of groupItems) item.groupId = resultingGroupId;
          if (targetMap.has(run.groupId)) {
            targetMap.set(resultingGroupId, targetMap.get(run.groupId));
          }
        }
        simulateGroupMoveLeft(live, resultingGroupId, nextOffset);
      }
      nextOffset += groupItems.length;
    }
  }

  // Phase 2: Restore exact internal tab order inside each Tab Group
  await sortGroupsInternally(live, pinnedCount, targetMap);
}

/**
 * Identifies duplicate tabs sharing the exact same URI (including path, query parameters, and hash).
 * Keeps one tab per unique URI, preferring:
 *   1. Pinned tabs over unpinned tabs
 *   2. The preferred active tab (e.g., active tab of the target window during merge)
 *   3. Any active tab over inactive tabs
 *   4. Tabs inside a Tab Group over ungrouped tabs
 *   5. Earliest (leftmost) tab index
 *
 * When `includePinned` is false, pinned duplicates are never closed (though unpinned duplicates
 * of a pinned tab ARE closed since the pinned tab is already kept).
 *
 * @param {chrome.tabs.Tab[]} tabs
 * @param {{ includePinned?: boolean, preferredActiveTabId?: number | null }} [options]
 * @returns {chrome.tabs.Tab[]} Tabs to close
 */
export function findDuplicateTabsToClose(
  tabs,
  { includePinned = false, preferredActiveTabId = null } = {},
) {
  const byUri = new Map();
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const uri = getTabUrl(tab);
    if (!uri) continue;
    const list = byUri.get(uri) ?? [];
    list.push(tab);
    byUri.set(uri, list);
  }

  const toClose = [];
  for (const group of byUri.values()) {
    if (group.length <= 1) continue;

    const ranked = [...group].sort((a, b) => {
      const pinnedDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinnedDiff !== 0) return pinnedDiff;

      if (preferredActiveTabId !== null) {
        const prefDiff =
          Number(b.id === preferredActiveTabId) - Number(a.id === preferredActiveTabId);
        if (prefDiff !== 0) return prefDiff;
      }

      const activeDiff = Number(Boolean(b.active)) - Number(Boolean(a.active));
      if (activeDiff !== 0) return activeDiff;

      const groupedDiff =
        Number(getGroupId(b) !== TAB_GROUP_ID_NONE) - Number(getGroupId(a) !== TAB_GROUP_ID_NONE);
      if (groupedDiff !== 0) return groupedDiff;

      return (a.index ?? 0) - (b.index ?? 0);
    });

    // Keep ranked[0]; close remaining duplicates unless protected pinned tab
    for (const candidate of ranked.slice(1)) {
      if (candidate.pinned && !includePinned) continue;
      toClose.push(candidate);
    }
  }

  return toClose;
}

function buildWindowCreateOptions(bounds) {
  const opts = { focused: false };
  if (!bounds) return opts;
  if (bounds.incognito) {
    opts.incognito = true;
  }
  const state = bounds.state;
  if (state === 'maximized' || state === 'minimized' || state === 'fullscreen') {
    opts.state = state;
  } else {
    if (typeof bounds.left === 'number') opts.left = bounds.left;
    if (typeof bounds.top === 'number') opts.top = bounds.top;
    if (typeof bounds.width === 'number') opts.width = bounds.width;
    if (typeof bounds.height === 'number') opts.height = bounds.height;
  }
  return opts;
}

async function captureWindowSnapshot(win, isMergeTarget) {
  const ordered = [...(win.tabs ?? [])]
    .filter((t) => t.id !== undefined)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const pinnedTabs = ordered.filter((t) => Boolean(t.pinned));
  const unpinnedTabs = ordered.filter((t) => !t.pinned);

  const tabsByGroup = new Map();
  for (const tab of unpinnedTabs) {
    const gid = getGroupId(tab);
    const list = tabsByGroup.get(gid) ?? [];
    list.push(tab.id);
    tabsByGroup.set(gid, list);
  }

  const groupOrders = [];
  for (const [groupId, tabIds] of tabsByGroup.entries()) {
    const entry = { groupId, tabIds };
    if (groupId !== TAB_GROUP_ID_NONE) {
      const meta = await getGroupMetadata(groupId);
      if (meta) entry.meta = meta;
    }
    groupOrders.push(entry);
  }

  return {
    windowId: win.id,
    isMergeTarget,
    bounds: {
      left: win.left,
      top: win.top,
      width: win.width,
      height: win.height,
      state: win.state,
      incognito: Boolean(win.incognito),
    },
    pinnedIds: pinnedTabs.map((t) => t.id),
    unpinnedIds: unpinnedTabs.map((t) => t.id),
    groupOrders,
    unpinnedRuns: buildContiguousRuns(unpinnedTabs),
  };
}

/**
 * Merges all other normal windows (matching the current window's incognito mode) into the
 * current window, preserving pinned tabs and Tab Groups (with their title, color, and collapsed state),
 * and then sorts the merged window with Tab Groups moved to the front and sorted by group title.
 */
async function mergeAndSortWindows({ mode, direction, includePinned, closeDuplicates }) {
  const targetWindow = await chrome.windows.getCurrent({ populate: true });
  const allNormalWindows = await chrome.windows.getAll({
    populate: true,
    windowTypes: ['normal'],
  });

  const sourceWindows =
    targetWindow.type === 'normal'
      ? allNormalWindows.filter(
          (win) =>
            win.id !== targetWindow.id &&
            Boolean(win.incognito) === Boolean(targetWindow.incognito) &&
            Array.isArray(win.tabs) &&
            win.tabs.length > 0,
        )
      : [];

  if (sourceWindows.length === 0) {
    let currentTabs = [...(targetWindow.tabs ?? [])]
      .filter((t) => t.id !== undefined)
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const initialGroupMeta = await fetchGroupMetadataMap(currentTabs);
    const initialPlan = planWindowSort(currentTabs, {
      mode,
      direction,
      includePinned,
      groupMetaById: initialGroupMeta,
    });

    let closedDuplicates = 0;
    const preSnapshot = initialPlan.snapshot;

    if (closeDuplicates) {
      const targetActive = currentTabs.find((t) => t.active);
      const duplicates = findDuplicateTabsToClose(currentTabs, {
        includePinned,
        preferredActiveTabId: targetActive?.id ?? null,
      });
      if (duplicates.length > 0) {
        preSnapshot.closedTabs = duplicates.map((t) => ({
          oldId: t.id,
          url: getTabUrl(t),
          pinned: Boolean(t.pinned),
          groupId: getGroupId(t),
        }));
        await chrome.tabs.remove(duplicates.map((t) => t.id));
        closedDuplicates = duplicates.length;
        currentTabs = (await chrome.tabs.query({ windowId: targetWindow.id }))
          .filter((t) => t.id !== undefined)
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      }
    }

    const groupMetaById =
      closedDuplicates > 0 ? await fetchGroupMetadataMap(currentTabs) : initialGroupMeta;
    const plan =
      closedDuplicates > 0
        ? planWindowSort(currentTabs, { mode, direction, includePinned, groupMetaById })
        : initialPlan;

    if (plan.pinnedChanged && plan.pinnedIds.length > 0) {
      await chrome.tabs.move(plan.pinnedIds, { index: 0 });
    }
    if (plan.unpinnedChanged) {
      const unpinnedTabs = currentTabs.filter((t) => !t.pinned);
      await applyGroupFirstUnpinnedSort(
        unpinnedTabs,
        plan.pinnedCount,
        plan.sortedGroupIds,
        plan.targetGroupOrders,
        groupMetaById,
        preSnapshot,
      );
    }

    const changed = plan.pinnedChanged || plan.unpinnedChanged || closedDuplicates > 0;
    return {
      totalTabs: plan.sortableTabs,
      movedTabs: plan.movedTabs,
      closedDuplicates,
      windowCount: 1,
      mergedWindows: 0,
      changed,
      snapshots: changed ? [preSnapshot] : [],
    };
  }

  // Capture undo snapshots for every participating window BEFORE moving anything.
  const snapshots = [await captureWindowSnapshot(targetWindow, true)];
  for (const srcWin of sourceWindows) {
    snapshots.push(await captureWindowSnapshot(srcWin, false));
  }

  const targetActiveTabId = (targetWindow.tabs ?? []).find((t) => t.active)?.id ?? null;

  // Track each tab's original owner snapshot & groupId so closed duplicates can be restored accurately
  const tabOwnerSnapshot = new Map();
  const tabOriginalGroupId = new Map();
  for (let i = 0; i < snapshots.length; i += 1) {
    const win = i === 0 ? targetWindow : sourceWindows[i - 1];
    const snap = snapshots[i];
    for (const tab of win.tabs ?? []) {
      if (tab.id !== undefined) {
        tabOwnerSnapshot.set(tab.id, snap);
        tabOriginalGroupId.set(tab.id, getGroupId(tab));
      }
    }
  }

  let targetPinnedCount = (targetWindow.tabs ?? []).filter((t) => Boolean(t.pinned)).length;

  // Move tabs and Tab Groups from each source window into targetWindow.
  for (let sIdx = 0; sIdx < sourceWindows.length; sIdx += 1) {
    const srcWin = sourceWindows[sIdx];
    const srcSnapshot = snapshots[sIdx + 1];
    const ordered = [...(srcWin.tabs ?? [])]
      .filter((t) => t.id !== undefined)
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

    const srcPinned = ordered.filter((t) => Boolean(t.pinned));
    const srcUnpinned = ordered.filter((t) => !t.pinned);

    // 1. Move pinned tabs and restore their pinned state (Chrome unpins tabs on cross-window move).
    for (const pinnedTab of srcPinned) {
      await chrome.tabs.move(pinnedTab.id, {
        windowId: targetWindow.id,
        index: targetPinnedCount,
      });
      await chrome.tabs.update(pinnedTab.id, { pinned: true });
      targetPinnedCount += 1;
    }

    // 2. Move unpinned tabs and Tab Groups in their original visual runs.
    const runs = buildContiguousRuns(srcUnpinned);
    const metaByGroupId = new Map(
      srcSnapshot.groupOrders
        .filter((g) => g.groupId !== TAB_GROUP_ID_NONE && g.meta)
        .map((g) => [g.groupId, g.meta]),
    );

    for (const run of runs) {
      if (run.groupId === TAB_GROUP_ID_NONE) {
        const moved = await chrome.tabs.move(run.tabIds, {
          windowId: targetWindow.id,
          index: -1,
        });
        const movedList = Array.isArray(moved) ? moved : [moved];
        const accidentallyGrouped = movedList
          .filter((t) => t && getGroupId(t) !== TAB_GROUP_ID_NONE)
          .map((t) => t.id);
        if (accidentallyGrouped.length > 0 && typeof chrome.tabs.ungroup === 'function') {
          await chrome.tabs.ungroup(accidentallyGrouped);
        }
      } else {
        const resultingGroupId = await moveGroupIntact(
          run.groupId,
          run.tabIds,
          { windowId: targetWindow.id, index: -1 },
          metaByGroupId.get(run.groupId) ?? null,
        );
        if (resultingGroupId !== run.groupId) {
          for (const g of srcSnapshot.groupOrders) {
            if (g.groupId === run.groupId) g.groupId = resultingGroupId;
          }
          for (const r of srcSnapshot.unpinnedRuns) {
            if (r.groupId === run.groupId) r.groupId = resultingGroupId;
          }
          for (const tid of run.tabIds) {
            tabOriginalGroupId.set(tid, resultingGroupId);
          }
        }
      }
    }
  }

  // Re-query the merged target window.
  let mergedTabs = (await chrome.tabs.query({ windowId: targetWindow.id }))
    .filter((t) => t.id !== undefined)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  let closedDuplicates = 0;
  if (closeDuplicates) {
    const duplicates = findDuplicateTabsToClose(mergedTabs, {
      includePinned,
      preferredActiveTabId: targetActiveTabId,
    });
    if (duplicates.length > 0) {
      for (const dup of duplicates) {
        const ownerSnap = tabOwnerSnapshot.get(dup.id) ?? snapshots[0];
        ownerSnap.closedTabs = ownerSnap.closedTabs ?? [];
        ownerSnap.closedTabs.push({
          oldId: dup.id,
          url: getTabUrl(dup),
          pinned: Boolean(dup.pinned),
          groupId: tabOriginalGroupId.get(dup.id) ?? getGroupId(dup),
        });
      }
      await chrome.tabs.remove(duplicates.map((t) => t.id));
      closedDuplicates = duplicates.length;
      mergedTabs = (await chrome.tabs.query({ windowId: targetWindow.id }))
        .filter((t) => t.id !== undefined)
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    }
  }

  const groupMetaById = await fetchGroupMetadataMap(mergedTabs);
  const plan = planWindowSort(mergedTabs, { mode, direction, includePinned, groupMetaById });

  if (plan.pinnedChanged && plan.pinnedIds.length > 0) {
    await chrome.tabs.move(plan.pinnedIds, { index: 0 });
  }
  if (plan.unpinnedChanged) {
    const unpinnedTabs = mergedTabs.filter((t) => !t.pinned);
    await applyGroupFirstUnpinnedSort(
      unpinnedTabs,
      plan.pinnedCount,
      plan.sortedGroupIds,
      plan.targetGroupOrders,
      groupMetaById,
      snapshots[0],
    );
  }

  return {
    totalTabs: plan.sortableTabs,
    movedTabs: plan.movedTabs,
    closedDuplicates,
    windowCount: sourceWindows.length + 1,
    mergedWindows: sourceWindows.length,
    changed: true,
    snapshots,
  };
}

/**
 * Sorts tabs in Chrome according to the given options.
 * - Moves Tab Groups to the start of the unpinned section, sorted alphabetically by group title.
 * - Preserves Tab Groups by sorting each group's tabs within their group.
 * - Optionally closes exact-URI duplicate tabs (keeping 1 copy per unique URI).
 * - Supports `windowScope`: `'current'` (active window), `'all'` (each window independently),
 *   or `'merge'` (merge all matching normal windows into the current window while preserving Tab Groups).
 *
 * @param {{ mode: 'title' | 'domain', direction?: 'asc' | 'desc', includePinned?: boolean, closeDuplicates?: boolean, windowScope?: 'current' | 'all' | 'merge', allWindows?: boolean, mergeWindows?: boolean }} options
 */
export async function sortTabs(options) {
  const { mode } = options;
  const { direction, includePinned, closeDuplicates, windowScope } = normalizeOptions(options);

  if (windowScope === 'merge') {
    return mergeAndSortWindows({ mode, direction, includePinned, closeDuplicates });
  }

  const query = windowScope === 'all' ? {} : { currentWindow: true };
  const tabs = await chrome.tabs.query(query);

  const tabsByWindow = new Map();
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    const list = tabsByWindow.get(tab.windowId) ?? [];
    list.push(tab);
    tabsByWindow.set(tab.windowId, list);
  }

  let totalTabs = 0;
  let movedTabs = 0;
  let closedDuplicates = 0;
  const snapshots = [];

  for (const [windowId, windowTabs] of tabsByWindow.entries()) {
    let ordered = [...windowTabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const initialGroupMeta = await fetchGroupMetadataMap(ordered);
    const initialPlan = planWindowSort(ordered, {
      mode,
      direction,
      includePinned,
      groupMetaById: initialGroupMeta,
    });
    const preSnapshot = initialPlan.snapshot;

    let windowClosed = 0;
    if (closeDuplicates) {
      const activeTab = ordered.find((t) => t.active);
      const duplicates = findDuplicateTabsToClose(ordered, {
        includePinned,
        preferredActiveTabId: activeTab?.id ?? null,
      });
      if (duplicates.length > 0) {
        preSnapshot.closedTabs = duplicates.map((t) => ({
          oldId: t.id,
          url: getTabUrl(t),
          pinned: Boolean(t.pinned),
          groupId: getGroupId(t),
        }));
        await chrome.tabs.remove(duplicates.map((t) => t.id));
        windowClosed = duplicates.length;
        closedDuplicates += windowClosed;
        ordered = (await chrome.tabs.query({ windowId }))
          .filter((t) => t.id !== undefined)
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      }
    }

    const groupMetaById =
      windowClosed > 0 ? await fetchGroupMetadataMap(ordered) : initialGroupMeta;
    const plan =
      windowClosed > 0
        ? planWindowSort(ordered, { mode, direction, includePinned, groupMetaById })
        : initialPlan;

    totalTabs += plan.sortableTabs;
    movedTabs += plan.movedTabs;

    if (plan.pinnedChanged && plan.pinnedIds.length > 0) {
      await chrome.tabs.move(plan.pinnedIds, { index: 0 });
    }
    if (plan.unpinnedChanged) {
      const unpinnedTabs = ordered.filter((t) => !t.pinned);
      await applyGroupFirstUnpinnedSort(
        unpinnedTabs,
        plan.pinnedCount,
        plan.sortedGroupIds,
        plan.targetGroupOrders,
        groupMetaById,
        preSnapshot,
      );
    }

    if (plan.pinnedChanged || plan.unpinnedChanged || windowClosed > 0) {
      snapshots.push(preSnapshot);
    }
  }

  return {
    totalTabs,
    movedTabs,
    closedDuplicates,
    windowCount: tabsByWindow.size,
    mergedWindows: 0,
    changed: snapshots.length > 0,
    snapshots,
  };
}

/**
 * Reopens any duplicate tabs that were closed during a sort, remapping their old IDs
 * in the snapshot to the newly created tab IDs and re-attaching grouped tabs to their Tab Groups.
 */
async function reopenClosedTabsForSnapshot(snapshot, windowId) {
  const closedTabs = snapshot.closedTabs;
  if (!Array.isArray(closedTabs) || closedTabs.length === 0) return;
  if (typeof chrome.tabs.create !== 'function') return;

  const idMap = new Map();
  const reopenedByGroup = new Map();

  for (const entry of closedTabs) {
    if (!entry.url) continue;
    try {
      const created = await chrome.tabs.create({
        windowId,
        url: entry.url,
        active: false,
        pinned: Boolean(entry.pinned),
      });
      if (created && created.id !== undefined) {
        idMap.set(entry.oldId, created.id);
        if (!entry.pinned && typeof entry.groupId === 'number' && entry.groupId >= 0) {
          const list = reopenedByGroup.get(entry.groupId) ?? [];
          list.push(created.id);
          reopenedByGroup.set(entry.groupId, list);
        }
      }
    } catch {
      // Skip tabs that cannot be reopened (e.g. restricted URLs)
    }
  }

  if (idMap.size === 0) return;

  const remapList = (ids) => (ids ?? []).map((id) => idMap.get(id) ?? id);
  snapshot.pinnedIds = remapList(snapshot.pinnedIds);
  snapshot.unpinnedIds = remapList(snapshot.unpinnedIds);
  for (const g of snapshot.groupOrders ?? []) {
    g.tabIds = remapList(g.tabIds);
  }
  for (const r of snapshot.unpinnedRuns ?? []) {
    r.tabIds = remapList(r.tabIds);
  }

  if (reopenedByGroup.size === 0 || typeof chrome.tabs.group !== 'function') return;

  const liveWindowTabs = await chrome.tabs.query({ windowId });
  const existingGroupIds = new Set(
    liveWindowTabs.map((t) => getGroupId(t)).filter((gid) => gid !== TAB_GROUP_ID_NONE),
  );
  const metaByGroupId = new Map(
    (snapshot.groupOrders ?? [])
      .filter((g) => g.groupId !== TAB_GROUP_ID_NONE && g.meta)
      .map((g) => [g.groupId, g.meta]),
  );

  for (const [groupId, newTabIds] of reopenedByGroup.entries()) {
    if (existingGroupIds.has(groupId)) {
      await chrome.tabs.group({ groupId, tabIds: newTabIds });
    } else {
      const newGroupId = await chrome.tabs.group({
        tabIds: newTabIds,
        createProperties: { windowId },
      });
      const meta = metaByGroupId.get(groupId);
      if (meta && chrome.tabGroups && typeof chrome.tabGroups.update === 'function') {
        const updateProps = {};
        if (meta.title !== undefined) updateProps.title = meta.title;
        if (meta.color !== undefined) updateProps.color = meta.color;
        if (meta.collapsed !== undefined) updateProps.collapsed = meta.collapsed;
        await chrome.tabGroups.update(newGroupId, updateProps);
      }
      for (const g of snapshot.groupOrders ?? []) {
        if (g.groupId === groupId) g.groupId = newGroupId;
      }
      for (const r of snapshot.unpinnedRuns ?? []) {
        if (r.groupId === groupId) r.groupId = newGroupId;
      }
    }
  }
}

async function restoreMergedSourceWindow(snapshot, allCurrentTabsById) {
  const existingPinnedIds = (snapshot.pinnedIds ?? []).filter((id) => allCurrentTabsById.has(id));
  const runs = Array.isArray(snapshot.unpinnedRuns)
    ? snapshot.unpinnedRuns
        .map((run) => ({
          groupId: run.groupId,
          tabIds: run.tabIds.filter((id) => allCurrentTabsById.has(id)),
        }))
        .filter((run) => run.tabIds.length > 0)
    : [];

  const closedCount = Array.isArray(snapshot.closedTabs) ? snapshot.closedTabs.length : 0;
  const totalExisting =
    existingPinnedIds.length + runs.reduce((sum, run) => sum + run.tabIds.length, 0);
  if (totalExisting === 0 && closedCount === 0) return false;

  const metaByGroupId = new Map(
    (snapshot.groupOrders ?? [])
      .filter((g) => g.groupId !== TAB_GROUP_ID_NONE && g.meta)
      .map((g) => [g.groupId, g.meta]),
  );

  let seedTabId = null;
  if (existingPinnedIds.length > 0) {
    seedTabId = existingPinnedIds[0];
  } else if (runs.length > 0 && runs[0].groupId === TAB_GROUP_ID_NONE) {
    seedTabId = runs[0].tabIds[0];
  }

  const createOpts = buildWindowCreateOptions(snapshot.bounds);
  let tempTabId = null;
  if (seedTabId !== null) {
    createOpts.tabId = seedTabId;
  }

  const createdWin = await chrome.windows.create(createOpts);
  const newWindowId = createdWin.id;

  if (seedTabId === null && Array.isArray(createdWin.tabs) && createdWin.tabs.length > 0) {
    tempTabId = createdWin.tabs[0].id;
  }

  // Restore pinned tabs into the recreated window
  let pinnedIdx = 0;
  for (const pinnedId of existingPinnedIds) {
    if (pinnedId !== seedTabId) {
      await chrome.tabs.move(pinnedId, { windowId: newWindowId, index: pinnedIdx });
    }
    await chrome.tabs.update(pinnedId, { pinned: true });
    pinnedIdx += 1;
  }

  // Move unpinned runs (ungrouped tabs & Tab Groups) into the recreated window in original order
  for (const run of runs) {
    if (run.groupId === TAB_GROUP_ID_NONE) {
      const idsToMove = run.tabIds.filter((id) => id !== seedTabId);
      if (idsToMove.length > 0) {
        await chrome.tabs.move(idsToMove, { windowId: newWindowId, index: -1 });
      }
    } else {
      const liveTab = allCurrentTabsById.get(run.tabIds[0]);
      const liveGroupId = liveTab ? getGroupId(liveTab) : TAB_GROUP_ID_NONE;
      const allInSameLiveGroup =
        liveGroupId !== TAB_GROUP_ID_NONE &&
        run.tabIds.every((id) => getGroupId(allCurrentTabsById.get(id)) === liveGroupId);

      if (allInSameLiveGroup) {
        await moveGroupIntact(
          liveGroupId,
          run.tabIds,
          { windowId: newWindowId, index: -1 },
          metaByGroupId.get(run.groupId) ?? null,
        );
      } else {
        await chrome.tabs.move(run.tabIds, { windowId: newWindowId, index: -1 });
        if (typeof chrome.tabs.group === 'function') {
          const newGid = await chrome.tabs.group({
            tabIds: run.tabIds,
            createProperties: { windowId: newWindowId },
          });
          const meta = metaByGroupId.get(run.groupId);
          if (meta && chrome.tabGroups && typeof chrome.tabGroups.update === 'function') {
            await chrome.tabGroups.update(newGid, meta);
          }
        }
      }
    }
  }

  // Reopen any duplicate tabs that originally belonged to this source window
  await reopenClosedTabsForSnapshot(snapshot, newWindowId);

  if (tempTabId !== null) {
    try {
      await chrome.tabs.remove(tempTabId);
    } catch {
      // Ignore if already closed
    }
  }

  // Restore exact original order inside each group & run
  const restoredTabs = (await chrome.tabs.query({ windowId: newWindowId }))
    .filter((t) => t.id !== undefined)
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const restoredPinned = restoredTabs.filter((t) => t.pinned);
  const restoredUnpinned = restoredTabs.filter((t) => !t.pinned);

  const orderedPinnedIds = (snapshot.pinnedIds ?? []).filter((id) =>
    restoredPinned.some((t) => t.id === id),
  );
  if (orderedPinnedIds.length > 1) {
    await chrome.tabs.move(orderedPinnedIds, { index: 0 });
  }

  if (restoredUnpinned.length > 1) {
    await restoreWindowRunsAndGroups(restoredUnpinned, restoredPinned.length, snapshot);
  }

  return true;
}

/**
 * Restores a previous tab ordering (and any merged source windows / closed duplicate tabs)
 * from snapshots returned by `sortTabs`.
 * Preserves Tab Groups and restores original group positions, internal tab orders, and ungrouped positions.
 */
export async function restoreTabOrder(snapshots) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return { restoredWindows: 0 };
  }

  const hasMergedSources = snapshots.some((s) => s.isMergeTarget === false);
  let restoredWindows = 0;

  if (hasMergedSources) {
    const allTabs = await chrome.tabs.query({});
    const allCurrentTabsById = new Map(
      allTabs.filter((t) => t.id !== undefined).map((t) => [t.id, t]),
    );

    // 1. Recreate and repopulate each merged source window first.
    for (const snapshot of snapshots) {
      if (snapshot.isMergeTarget === false) {
        const restored = await restoreMergedSourceWindow(snapshot, allCurrentTabsById);
        if (restored) {
          restoredWindows += 1;
        }
      }
    }
  }

  // 2. Restore original order in each existing (non-merged-source) window.
  for (const snapshot of snapshots) {
    if (snapshot.isMergeTarget === false) continue;
    if (snapshot.windowId === undefined) continue;

    // Reopen any closed duplicates belonging to this window before restoring positions
    await reopenClosedTabsForSnapshot(snapshot, snapshot.windowId);

    let currentTabs;
    try {
      currentTabs = await chrome.tabs.query({ windowId: snapshot.windowId });
    } catch {
      continue;
    }

    const ordered = [...currentTabs].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const currentPinned = ordered.filter((t) => t.pinned && t.id !== undefined);
    const currentUnpinned = ordered.filter((t) => !t.pinned && t.id !== undefined);

    const currentPinnedSet = new Set(currentPinned.map((t) => t.id));
    const pinnedToRestore = (snapshot.pinnedIds ?? []).filter((id) => currentPinnedSet.has(id));

    if (pinnedToRestore.length > 0) {
      await chrome.tabs.move(pinnedToRestore, { index: 0 });
    }

    if (currentUnpinned.length > 0) {
      await restoreWindowRunsAndGroups(currentUnpinned, currentPinned.length, snapshot);
    }

    if (pinnedToRestore.length > 0 || currentUnpinned.length > 0) {
      restoredWindows += 1;
    }
  }

  return { restoredWindows };
}
