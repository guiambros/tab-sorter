<p align="center">
  <img src="assets/logo.png" alt="Tab Sorter Logo" width="140" />
</p>

<h1 align="center">Tab Sorter++</h1>

<p align="center">
  A lightweight, privacy-first Chrome extension to sort your browser tabs alphabetically by <strong>page title</strong> or grouped by <strong>website domain</strong>. Compatible with Manifest V3.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome Manifest V3" />
  <img src="https://img.shields.io/badge/Dependencies-Zero-10B981?style=flat-square" alt="Zero Dependencies" />
  <img src="https://img.shields.io/badge/Permissions-tabs%20%7C%20tabGroups%20%7C%20storage-2563EB?style=flat-square" alt="Minimal Permissions" />
</p>

---

## Features

- **Sort by Title**: Case-insensitive, natural numeric alphabetical sorting (e.g., `Issue 2` sorts before `Issue 10`). Falls back to URL for tabs still loading a title.
- **Sort by Domain**: Groups tabs by normalized hostname (strips leading `www.`) and tie-breaks tabs on the same domain by the rest of the URL (port, path, query, and hash) with natural numeric ordering.
- **Ascending & Descending (`A → Z` / `Z → A`)**: Switch ascending / descending sort direction with a single click.
- **Preserve Tab Groups**: Moves Chrome Tab Groups to the start of the window (right after pinned tabs), sorts alphabetically by group title, and sorts tabs individually within each group.
- **Preerve Pinned Tabs**: Keeps pinned tabs untouched by default, with an optional toggle to sort pinned tabs within the pinned section while respecting Chrome's pinned/unpinned boundary.
- **Current Window**, **All Windows**, or **Merge Windows**: Sort just your active browser window, sort every open window independently, or merge all normal browser windows into the current window while sorting (preserving Tab Groups and pinned tabs from other windows, while skipping popups and separate incognito profiles).
- **Close Duplicate Tabs**: Optional toggle to close tabs with the exact same URI (including path, query parameters, and hash), keeping one copy per URI (preferring pinned > active > grouped > earliest tab).
- **One-Click Undo**: Restore your previous tab order right from the extensions popup, including recreating merged windows, restoring Tab Groups, and reopening closed duplicate tabs. Gracefully skips any tabs closed manually since sorting.
- **Optional Keyboard Shortcuts**: Unassigned by default to avoid conflicts with other extensions; configure custom shortcuts anytime in Chrome Keyboard Shortcuts.
- **Light & Dark Mode**: Automatically adapts to your system theme.

---

## How Sorting Works

| Mode | Primary Key | Order | Special Cases |
| --- | --- | --- | --- |
| **Title** | Page title<br>(`Intl.Collator` with `numeric: true`, `sensitivity: 'base'`) | 1) title<br>2) full URL<br>3) original tab index | Uses `url` / `pendingUrl` if the title is empty |
| **Domain** | Normalized hostname for `http://` & `https://` (strips leading `www.`) | 1) domain<br>2) full URL<br>3) page title<br>4) original tab index | Non-web schemes (`chrome://`, `file://`, `about:`) are grouped after web domains; empty/malformed URLs last |

Pinned tabs always remain at the start of the tab strip. When ***Include pinned tabs*** is unchecked (default), pinned tabs are left in their exact order and only unpinned tabs are sorted. When checked, pinned tabs are sorted among themselves.

**Tab Groups** are always preserved: all Tab Groups are moved to the start of the unpinned section (right after pinned tabs) and ordered by Tab Group title (natural, case-insensitive, respecting `A → Z` / `Z → A`, with unnamed groups placed after named groups). Tabs inside each Tab Group are sorted individually within their own group (preserving each group's title, color, and collapsed state), followed by all ungrouped tabs sorted together. Undo restores both the original group/tab positions and any merged windows.

---

## Installation

**Recommended:** Install from the Google Web Chrome Store here.

**Alternative Installation for Local Development:**

1. Clone or download this repository:
   ```bash
   git clone https://github.com/guiambros/tab-sorter.git
   ```
2. Open Chrome (or any Chromium-based browser such as Brave, Edge, or Arc) and navigate to:
   ```
   chrome://extensions
   ```
4. Enable **Developer mode** using the toggle in the top-right corner.
5. Click **Load unpacked** and select this repository's root folder (the folder containing `manifest.json`).
6. *(Optional)* Click the puzzle-piece icon in the toolbar and pin **Tab Sorter** for one-click access.

---

## Usage & Keyboard Shortcuts

Click the **Tab Sorter** toolbar icon to open the popup, pick your sort direction and options, and click **Sort by Title** or **Sort by Domain**. Your preferences are saved automatically and shared with the keyboard shortcuts.

| Action | Default Shortcut |
| --- | --- |
| Sort tabs alphabetically by title | Unassigned (configure manually) |
| Sort tabs by domain | Unassigned (configure manually) |

Both commands are intentionally left unassigned by default so they won't conflict with other extensions. You can bind your preferred keys anytime at `chrome://extensions/shortcuts`.

---

## Permissions & Privacy

Tab Sorter runs **100% locally** in your browser with **zero network requests, analytics, or external dependencies**.

- `tabs`: Required to read tab titles/URLs, reorder tabs with `chrome.tabs.move`, and maintain group membership.
- `tabGroups`: Required to read Tab Group titles/metadata and move Tab Groups intact (both to the front of a window and across windows when merging, preserving each group's title, color, and collapsed state).
- `storage`: Required to persist your sorting preferences (`chrome.storage.local`) and temporary undo snapshots (`chrome.storage.session`).

---

## Project Structure

```text
.
├── manifest.json          # Chrome Extension Manifest V3 configuration
├── README.md              # Documentation
├── assets/
│   └── logo.png           # Extension brand logo
├── icons/
│   ├── icon16.png         # Toolbar / favicon icon (16×16)
│   ├── icon48.png         # Extensions page icon (48×48)
│   └── icon128.png        # Web Store / high-DPI icon (128×128)
├── src/
│   ├── sorter.js          # Core sorting engine & Chrome tab orchestration
│   ├── background.js      # MV3 service worker for keyboard shortcuts
│   ├── popup.html         # Extension popup markup
│   ├── popup.css          # Responsive light/dark popup styles
│   └── popup.js           # Popup UI controller, preferences & undo state
└── tests/
    └── sorter.test.mjs    # Unit tests for sorting, domain parsing & undo
```

---

## Development & Testing

Core sorting logic in `src/sorter.js` is written as standard ES modules with zero build steps -- edit files and click **Reload** on `chrome://extensions` to test changes immediately.

Run the unit test suite with Node.js (v18+):

```bash
node --test tests/sorter.test.mjs
```

**Important:** Open an Issue if you'd like to report bugs or feature requests. For security, all PRs will be rejected; open an issue instead.

---

## AI Disclaimer

This extension (code, tests, logo, and documentation) was written with **Google's Antigravity Neon v4**. The code was reviewed manually. This readme was created by AI but edited and carefully reviewed by a human.
