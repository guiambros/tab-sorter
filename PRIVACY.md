# Privacy Policy: Tab Sorter++

**Effective Date:** December 6, 2026

**Tab Sorter++** is designed with privacy first. The extension runs **100% locally** inside your browser and does **not** collect, transmit, store remotely, or sell any personal or browsing data.

---

## 1. Data Collection & Transmission

- **No Data Collected:** Tab Sorter++ does not collect, log, or transmit your browsing history, tab titles, URLs, Tab Group names, or any personally identifiable information.
- **No Network Requests:** The extension makes zero outbound network requests and contains no analytics, telemetry, ads, or third-party tracking scripts.
- **No Remote Code:** All code is bundled directly inside the extension package.

---

## 2. How Permissions Are Used

Tab Sorter++ requests only the minimum Chrome permissions necessary to perform its features locally on your device:

| Permission | Purpose |
| --- | --- |
| `tabs` | Reads open tab titles, URLs, pinned status, and Tab Group IDs solely in memory to sort tabs, close exact-URI duplicates, merge windows, reopen closed duplicates on Undo, and open `chrome://extensions/shortcuts` when requested by the user. |
| `tabGroups` | Reads Tab Group titles and metadata (`title`, `color`, `collapsed`) to sort Tab Groups alphabetically by title at the start of a window and move Tab Groups intact across windows when merging. |
| `storage` | Saves your local sorting preferences (sort direction, window scope, pinned-tab preference, duplicate-closing preference) in `chrome.storage.local`, and stores temporary Undo snapshots in `chrome.storage.session` (cleared automatically when Chrome closes). |

All data accessed via these permissions stays strictly on your device and is never shared with the developer or any third party.

---

## 3. Data Retention & Deletion

- Preferences stored in `chrome.storage.local` remain on your device until you change them or uninstall the extension.
- Undo snapshots stored in `chrome.storage.session` are cleared automatically after clicking **Undo** or when your browser session ends.
- Uninstalling Tab Sorter++ removes all locally stored extension data.

---

## 4. Changes to This Policy

If future updates change how Tab Sorter++ handles data or permissions, this privacy policy will be updated accordingly along with its effective date.

---

## 5. Contact

If you have questions about this privacy policy, please open an issue on the project's GitHub repository:  
https://github.com/guiambros/tab-sorter
