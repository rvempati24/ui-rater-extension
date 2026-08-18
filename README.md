# UI Rater — Task Tracker Chrome Extension

Chrome extension that tracks user interactions and records video while participants complete tasks on real production websites.

## Requirements

- Google Chrome (version 116 or later)

That's it — there is no server to install and nothing to build. The study server
is hosted by the research team.

## Setup

### 1. Download the extension

Download this repository as a ZIP (**Code → Download ZIP** on GitHub) and unzip
it somewhere you'll remember, or clone it:

```bash
git clone https://github.com/rvempati24/ui-rater-extension.git
```

### 2. Install it in Chrome

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked** and select the `ui-rater-extension` folder (the root
   of the repo, not the `extension/` subfolder)
4. Pin the extension icon in the toolbar for easy access

## Completing the Study

1. Click the extension icon in the Chrome toolbar
2. Enter your assigned **Participant ID** (e.g., `P001-7f3a9c2e`) — use it
   exactly as the research team sent it, including the part after the dash
3. Click **Load Tasks**

For each task:

1. Read the task prompt displayed in the popup
2. Click **Begin Task** — Chrome navigates to the target website and starts recording
3. Complete the task as described (or get as far as you can)
4. Click the extension icon again and click **Done** to submit
5. You'll see a feedback screen — note any usability problems you encountered (optional), then click **Continue** or **Skip**
6. To skip a task entirely, click **Skip** instead of **Done**

To start over at any time, click the **Reset** link in the top-right corner of the popup header.

Repeat until all 10 tasks are complete.

## Tasks

| # | Website | Task |
|---|---------|------|
| 1 | United Airlines | Search for a one-way flight from NYC to LA on Jan 15 for 1 adult in economy |
| 2 | Booking.com | Search for hotels in Paris for 2 adults, Jan 10–15 |
| 3 | Amazon | Search for wireless noise-canceling headphones under $100 with 4+ star rating |
| 4 | Target | Search for a queen-size bed frame under $300, filter by 4+ star rating |
| 5 | OpenTable | Find Italian restaurants in SF for 4 people this Saturday at 7 PM |
| 6 | AllTrails | Find best-rated moderate difficulty hiking trails near Denver, CO |
| 7 | Zillow | Search for houses in Austin, TX with 3+ bedrooms under $500K |
| 8 | Indeed | Search for remote software engineer jobs with salary above $120K |
| 9 | ESPN | Find the current NBA standings for the Western Conference |
| 10 | Coursera | Search for free machine learning courses from Stanford University |

Tasks are sourced from the [Mind2Web](https://github.com/OSU-NLP-Group/Mind2Web) benchmark. Participants interact with actual production websites. The extension does not modify or interfere with any website's functionality.

## Returning Your Data

Nothing to return — your data is saved to the study server as you go, task by
task. If you lose your connection mid-task, the extension keeps buffering and
resends once you're back online.

If you need to stop partway through, just close Chrome. Reopen the extension
later, enter the same participant ID, and you'll resume at the next unfinished
task.

## What Is Collected

### Interaction Events

| Event | Data Recorded |
|-------|---------------|
| Click | Timestamp, coordinates, element tag/class, visible text (first 80 chars), link URL |
| Right-click | Timestamp, coordinates, element tag |
| Scroll | Timestamp, scroll position — throttled to 200ms |
| Mouse movement | Timestamp, coordinates — throttled to 100ms |
| Keyboard input | Timestamp, key pressed, modifier keys (Ctrl/Shift/Alt/Cmd) |
| Text input | Timestamp, field value (first 200 chars), input type |
| Form focus | Timestamp, element tag, input type |
| Form submission | Timestamp, form action URL, method |
| Copy/Paste | Timestamp only — clipboard contents are NOT recorded |
| Window resize | Timestamp, new dimensions |
| Page navigation | Timestamp, destination URL, navigation method |
| Page load | Timestamp, URL, page title |

All timestamps are relative to task start (timestamp 0 = clicked "Begin Task").

### Video Recording

Each task is recorded as a `.webm` video capturing the browser tab contents. The
video uploads to the study server when you finish the task. Video is recorded at
1.5 Mbps.

### What Is NOT Collected

- Clipboard contents (only the act of copying/pasting is logged)
- Passwords or authentication credentials
- Cookies, session tokens, or browser storage
- Browser history outside of study tasks
- Data from other tabs or windows
- Any personally identifiable information beyond the assigned Participant ID

## Data Format

The server stores one file per participant, each holding an array of trials:

```json
{
  "P001-7f3a9c2e": {
    "trials": [
      {
        "index": 1,
        "slug": "united",
        "task_prompt": "Search for a one-way flight from New York to Los Angeles on January 15th for 1 adult in economy class",
        "completed": true,
        "timestamp": "2026-07-03T14:32:01.000Z",
        "view_start": "2026-07-03T14:30:15.000Z",
        "duration_ms": 106000,
        "feedback": "Finding the date took a lot of clicks",
        "interactions": [
          {
            "kind": "click",
            "ts": 5300,
            "url": "https://www.united.com/",
            "tag": "button.submit-btn",
            "text": "Search flights",
            "x": 340,
            "y": 512
          }
        ]
      }
    ]
  }
}
```

## Architecture

```
ui-rater-extension/
├── manifest.json          Manifest V3 config
├── content.js             Injected into each page, captures DOM events
│                          Persists tracking state in chrome.storage.local
│                          Flushes events to background worker every 10s
├── background.js          Accumulates interactions across page navigations
│                          Manages tab capture and offscreen recording
│                          Sends data to local server on task completion
│                          Downloads recorded video via chrome.downloads
├── offscreen.html/js      Records tab MediaStream using MediaRecorder API
│                          Produces WebM video blobs
├── popup.html/js          Participant-facing UI for task management
│
└── config.js              The study server URL, compiled into the extension

└── server/                Collection server (Next.js) — runs on the study VPS,
    │                      not on your machine
    └── app/api/               REST endpoints for receiving data
        ├── tasks/             GET — returns task list for participant
        ├── complete-task/     POST — saves completed task data
        ├── partial-save/      POST — incremental saves during a task
        └── upload-recording/  POST — receives video recordings
```

Your browser talks to two things during the study: the websites you're given
tasks on, and the study server that stores your traces and recordings.

## Estimated Time

10 tasks, approximately 2–5 minutes each. Total session: 25–50 minutes.
