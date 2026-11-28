# Shift Desk

A call-center shift dashboard. It shows a live clock and date, lets you log calls with one tap, and keeps your **End of Shift Summary** up to date by itself, in the exact format you send at the end of the day.

## Run it

1. Unzip the folder.
2. Double-click `index.html`. It opens in your browser. No install, no server.

The page loads its fonts from Google Fonts. Offline it still works and falls back to your system fonts.

## How to use it

- **+** adds a call of that type to the log. **−** removes the latest call of that type.
- **Entered in SF / Not entered yet** decides how new calls are counted. Tap the **In SF** chip on any log row to flip a single call.
- The **Entered in SF** counter has its own **+ / −**. The **+** marks one more call as entered, the **−** marks one as not entered.
- **Mark all as entered in SF** flips every call at once.
- **Edit name, ext & shift** changes your name, extension, shift start and shift end. The report and the shift progress bar update right away.
- **Copy report** puts the summary on your clipboard, ready to paste.
- **Previous / Next** lets you open earlier days. Every day is stored separately.
- Total calls answered is calculated from every call in the log.

## Where your data is stored

In your browser's `localStorage`, on the computer you use. Notes:

- The data stays on that browser and that device. It does not sync to other devices.
- Clearing browser data or site data erases it.
- Using a private/incognito window starts empty and forgets everything when closed.

## Files

| File | What it holds |
| --- | --- |
| `index.html` | Page structure |
| `styles.css` | Colors, layout, light and dark theme |
| `app.js` | Clock, call log, report text, saving |

## Easy changes

All in `app.js`, near the top:

- `DEFAULT_PROFILE` is the name, extension and shift times used the first time the page opens.
- `CATS` lists the call types that count as SF entries. Each has a button label and the heading used in the report.
- `SIMPLE` lists the call types that never go into SF (Disconnected, Successful non priority).
- `reportText()` builds the report. Change a line there to change the format.

## Put it online (optional)

Any static host works: GitHub Pages, Netlify, Cloudflare Pages. Upload the three files together. Remember that data is still stored per browser.

## Ideas for next features

- Download the day's report as a `.txt` file.
- Weekly totals across days.
- Export and import a backup file.
- Call timer per call.
- Notes on each call.
