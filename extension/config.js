// Single source of truth for the collection server the extension talks to.
//
// Participants no longer run a local server and no longer type a URL — the
// study server lives on the VPS and is baked in here. Loaded by popup.html and
// editor.html via <script>, and by the service worker via importScripts().
//
// SERVER_URL_VERSION exists because background.js seeds chrome.storage.local
// with the server URL only once, at install. Bumping this number forces every
// existing install to adopt the new URL on update — without it, anyone who ran
// an earlier build keeps posting to their stale (usually localhost) address and
// silently loses their session.
const UI_RATER_SERVER = 'https://vps-58eb87c1.vps.ovh.us';
const UI_RATER_SERVER_URL_VERSION = 2;
