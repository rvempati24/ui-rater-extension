// Review & annotation editor. Opened in a full browser tab after the participant
// clicks "Done" on a task. Loads the just-recorded video from IndexedDB, lets the
// participant drop timestamped, *structured* issue markers (where / what / expected
// / severity), then submits the markers + overall feedback and advances the study.
//
// The structured fields mirror the LLM judge's issue object so human annotations
// can be scored against the judge on the same axes. Required fields + a vagueness
// gate keep the human input specific enough to be comparable.

// UI_RATER_SERVER comes from config.js, loaded before this script.
const DEFAULT_SERVER = UI_RATER_SERVER;

const $ = (id) => document.getElementById(id);

// Each marker: { id, ts_ms, where, what, expected, severity, category }
let markers = [];
let markerSeq = 0;
let ctx = null;        // { participantId, taskIndex, promptText, total }
let videoUrl = null;

const CATEGORIES = [
  'navigation',
  'feedback / confirmation',
  'layout / formatting',
  'labeling / wording',
  'content / data',
  'other',
];

// Vague adjectives that mean nothing on their own. Allowed only when the "what"
// field carries concrete detail beyond the adjective (see tooVague()).
const BANNED = /\b(hard to (read|use|find)|confusing|unformatted|unusable|does ?n'?t work|do(es)? ?not work|didn'?t work|bad|weird|ugly|messy|broken)\b/gi;

function fmt(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function currentTimeMs() {
  const v = $('video');
  const t = v && Number.isFinite(v.currentTime) ? v.currentTime : 0;
  return Math.round(t * 1000);
}

// Return the list of field keys that fail validation for a marker (empty = valid).
function markerProblems(m) {
  const bad = [];
  if ((m.where || '').trim().length < 2) bad.push('where');
  const what = (m.what || '').trim();
  if (what.length < 15 || tooVague(what)) bad.push('what');
  if ((m.expected || '').trim().length < 5) bad.push('expected');
  if (m.severity !== 'minor' && m.severity !== 'major') bad.push('severity');
  return bad;
}

// Filler that carries no concrete detail; removed before measuring substance so
// "it was very confusing" reads as empty but "the nav bar text is hard to read"
// keeps "nav bar text".
const FILLER = new Set([
  'it', 'its', 'is', 'was', 'were', 'be', 'been', 'the', 'a', 'an', 'to', 'i',
  'and', 'or', 'of', 'this', 'that', 'these', 'those', 'very', 'really', 'just',
  'so', 'too', 'kind', 'sort', 'page', 'site', 'website', 'thing', 'things',
  'stuff', 'part', 'area', 'here', 'there', 'overall', 'all', 'not', 'quite',
]);

// True when "what" is essentially just a vague adjective with nothing concrete.
// "hard to read" -> vague;  "the nav bar text is hard to read" -> ok (anchored).
function tooVague(what) {
  const words = what.toLowerCase()
    .replace(BANNED, ' ')
    .replace(/[^a-z]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w));
  return words.join('').length < 6;
}

function fieldRow(labelText, hintText) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const label = document.createElement('div');
  label.className = 'field-label';
  label.textContent = labelText;
  wrap.appendChild(label);
  if (hintText) {
    const hint = document.createElement('div');
    hint.className = 'field-hint';
    hint.textContent = hintText;
    wrap.appendChild(hint);
  }
  return wrap;
}

function renderMarkers() {
  const list = $('markerList');
  list.innerHTML = '';
  $('markerEmpty').classList.toggle('hidden', markers.length > 0);
  syncNoIssues();

  markers.forEach((marker, i) => {
    const li = document.createElement('li');
    li.className = 'marker';
    li.dataset.id = String(marker.id);

    // --- header: timestamp + delete ---
    const top = document.createElement('div');
    top.className = 'marker-top';

    const time = document.createElement('button');
    time.className = 'marker-time';
    time.type = 'button';
    time.textContent = `⚑ ${fmt(marker.ts_ms / 1000)}`;
    time.title = 'Jump to this moment in the video';
    time.addEventListener('click', () => {
      const v = $('video');
      if (v && videoUrl) { v.currentTime = marker.ts_ms / 1000; v.play().catch(() => {}); }
    });

    const num = document.createElement('span');
    num.className = 'marker-num';
    num.textContent = `Issue ${i + 1}`;

    const del = document.createElement('button');
    del.className = 'marker-del';
    del.type = 'button';
    del.textContent = '×';
    del.title = 'Remove this issue';
    del.addEventListener('click', () => {
      markers = markers.filter((m) => m.id !== marker.id);
      renderMarkers();
    });

    top.appendChild(time);
    top.appendChild(num);
    top.appendChild(del);
    li.appendChild(top);

    // --- Where ---
    const whereRow = fieldRow('Where — which element or area?', 'Name the button/label text you were using.');
    const where = document.createElement('input');
    where.type = 'text';
    where.className = 'f-where';
    where.placeholder = "e.g. the 'Add Microsoft' button";
    where.value = marker.where;
    where.addEventListener('input', () => { marker.where = where.value; clearInvalid(li); });
    whereRow.appendChild(where);
    li.appendChild(whereRow);

    // --- What happened ---
    const whatRow = fieldRow('What happened?', 'What you did and what went wrong.');
    const what = document.createElement('textarea');
    what.className = 'f-what';
    what.placeholder = "e.g. it stayed clickable after I'd already added it, so I added the same stock twice";
    what.value = marker.what;
    what.addEventListener('input', () => { marker.what = what.value; clearInvalid(li); });
    whatRow.appendChild(what);
    li.appendChild(whatRow);

    // --- Expected ---
    const expRow = fieldRow('What did you expect instead?', '');
    const exp = document.createElement('textarea');
    exp.className = 'f-expected';
    exp.placeholder = "e.g. it should have greyed out or said 'Added'";
    exp.value = marker.expected;
    exp.addEventListener('input', () => { marker.expected = exp.value; clearInvalid(li); });
    expRow.appendChild(exp);
    li.appendChild(expRow);

    // --- Severity ---
    const sevRow = fieldRow('How bad was it?', '');
    const sev = document.createElement('div');
    sev.className = 'severity';
    for (const [val, text] of [['minor', 'Minor — annoying'], ['major', 'Major — blocked me']]) {
      const id = `sev-${marker.id}-${val}`;
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = `sev-${marker.id}`;
      radio.id = id;
      radio.value = val;
      radio.checked = marker.severity === val;
      radio.addEventListener('change', () => { marker.severity = val; clearInvalid(li); });
      const lab = document.createElement('label');
      lab.htmlFor = id;
      lab.textContent = text;
      sev.appendChild(radio);
      sev.appendChild(lab);
    }
    sevRow.appendChild(sev);
    li.appendChild(sevRow);

    // --- Category (optional) ---
    const catRow = fieldRow('Category (optional)', '');
    const cat = document.createElement('select');
    cat.className = 'f-category';
    const blank = document.createElement('option');
    blank.value = '';
    blank.textContent = '—';
    cat.appendChild(blank);
    for (const c of CATEGORIES) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      if (marker.category === c) opt.selected = true;
      cat.appendChild(opt);
    }
    cat.addEventListener('change', () => { marker.category = cat.value; });
    catRow.appendChild(cat);
    li.appendChild(catRow);

    // --- per-card validation message ---
    const err = document.createElement('div');
    err.className = 'marker-error hidden';
    li.appendChild(err);

    list.appendChild(li);
  });
}

function addMarker() {
  const ts = currentTimeMs();
  const marker = { id: ++markerSeq, ts_ms: ts, where: '', what: '', expected: '', severity: '', category: '' };
  markers.push(marker);
  markers.sort((a, b) => a.ts_ms - b.ts_ms);
  renderMarkers();
  // Focus the Where field of the marker we just added.
  const li = $('markerList').querySelector(`.marker[data-id="${marker.id}"]`);
  if (li) {
    const input = li.querySelector('.f-where');
    if (input) input.focus();
    li.scrollIntoView({ block: 'nearest' });
  }
}

function markInvalid(id, problems) {
  const li = $('markerList').querySelector(`.marker[data-id="${id}"]`);
  if (!li) return;
  const map = { where: '.f-where', what: '.f-what', expected: '.f-expected', severity: '.severity' };
  li.querySelectorAll('.invalid').forEach((e) => e.classList.remove('invalid'));
  for (const p of problems) {
    const el = li.querySelector(map[p]);
    if (el) el.classList.add('invalid');
  }
  const err = li.querySelector('.marker-error');
  if (err) {
    const wantsWhat = problems.includes('what');
    err.textContent = wantsWhat
      ? 'Add a concrete detail — say what you did and what went wrong (not just "confusing" or "hard to read").'
      : 'Fill in the highlighted fields.';
    err.classList.remove('hidden');
  }
  li.scrollIntoView({ block: 'center' });
}

function clearInvalid(li) {
  li.querySelectorAll('.invalid').forEach((e) => e.classList.remove('invalid'));
  const err = li.querySelector('.marker-error');
  if (err) err.classList.add('hidden');
}

// Keep the "no usability problems" checkbox in sync: usable only when zero issues.
function syncNoIssues() {
  const cb = $('noIssues');
  if (!cb) return;
  const none = markers.length === 0;
  cb.disabled = !none;
  if (!none) cb.checked = false;
  $('noIssuesRow').classList.toggle('dim', !none);
}

function setStatus(msg, kind) {
  const el = $('status');
  el.textContent = msg;
  el.className = `status ${kind || ''}`.trim();
  el.classList.toggle('hidden', !msg);
}

async function loadContext() {
  const data = await chrome.storage.local.get([
    'participantId', 'serverUrl', 'websiteMode', 'tasks', 'currentTaskIndex', '_viewStart', '_durationMs',
  ]);

  if (!data.participantId || !Array.isArray(data.tasks)) {
    throw new Error('No active study session found.');
  }

  const index = data.currentTaskIndex || 0;
  const task = data.tasks[index];
  ctx = {
    participantId: data.participantId,
    serverUrl: DEFAULT_SERVER,
    websiteMode: data.websiteMode === 'synthetic' ? 'synthetic' : 'real',
    taskIndex: index + 1,
    total: data.tasks.length,
    promptText: task ? task.task_prompt : '',
    viewStart: data._viewStart,
    durationMs: data._durationMs,
  };

  $('progressLabel').textContent = `Task ${ctx.taskIndex} of ${ctx.total} — review`;
  $('taskPrompt').textContent = ctx.promptText || '';
}

function markVideoMissing() {
  const video = $('video');
  video.classList.add('hidden');
  $('videoMissing').classList.remove('hidden');
  $('flagBtn').disabled = true;
  $('flagTime').textContent = '—';
}

async function loadVideo() {
  const video = $('video');

  // Fast path: the offscreen recorder may have stashed the blob locally.
  let blob = null;
  try {
    blob = await getRecording(recordingKey(ctx.participantId, ctx.taskIndex, ctx.websiteMode));
  } catch (e) {
    console.warn('Failed to read recording from IndexedDB:', e);
  }

  if (blob) {
    videoUrl = URL.createObjectURL(blob);
    video.src = videoUrl;
    return;
  }

  // Fall back to the copy the extension already uploaded to the server. If that
  // load also fails, show the "recording unavailable" notice.
  const serverSrc = `${ctx.serverUrl}/api/upload-recording`
    + `?participantId=${encodeURIComponent(ctx.participantId)}&taskIndex=${ctx.taskIndex}`
    + `&websiteMode=${ctx.websiteMode}`;
  video.addEventListener('error', markVideoMissing, { once: true });
  video.src = serverSrc;
}

// Validate everything and build the payload, or return { error }.
function collectAndValidate() {
  if (markers.length === 0) {
    if (!$('noIssues').checked) {
      return { error: 'Flag at least one issue, or check "I completed this with no usability problems".' };
    }
    return { issueMarkers: [] };
  }
  for (const m of markers) {
    const problems = markerProblems(m);
    if (problems.length) {
      markInvalid(m.id, problems);
      return { error: 'Some issues are missing required detail (highlighted below).' };
    }
  }
  const now = new Date().toISOString();
  const issueMarkers = markers.map((m) => ({
    ts_ms: m.ts_ms,
    where: m.where.trim(),
    what: m.what.trim(),
    expected: m.expected.trim(),
    severity: m.severity,
    category: (m.category || '').trim(),
    created_at: now,
  }));
  return { issueMarkers };
}

async function submit() {
  const { issueMarkers, error } = collectAndValidate();
  if (error) { setStatus(error, 'error'); return; }

  $('submitBtn').disabled = true;
  setStatus('Saving…', '');

  try {
    const result = await new Promise((resolve) => {
      chrome.runtime.sendMessage({
        type: 'COMPLETE_TASK',
        viewStart: ctx.viewStart,
        durationMs: ctx.durationMs,
        feedback: $('feedbackInput').value.trim(),
        issueMarkers,
      }, resolve);
    });

    if (!result || !result.ok) {
      throw new Error(result?.error || 'Failed to save.');
    }

    // Clean up the local recording and per-attempt timing state.
    try { await deleteRecording(recordingKey(ctx.participantId, ctx.taskIndex, ctx.websiteMode)); } catch { /* ignore */ }
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    await chrome.storage.local.remove(['_tracking', '_originTime', '_viewStart', '_durationMs']);

    showDone(result.finished);
  } catch (err) {
    setStatus(err.message || 'Failed to save.', 'error');
    $('submitBtn').disabled = false;
  }
}

function showDone(finished) {
  $('editorWrap').classList.add('hidden');
  const banner = $('doneBanner');
  banner.classList.remove('hidden');
  if (finished) {
    $('doneTitle').textContent = 'All tasks complete!';
    $('doneText').textContent = 'Thank you for participating. This window will close automatically.';
  } else {
    $('doneTitle').textContent = 'Saved.';
    $('doneText').textContent = 'Returning to the study — this window will close automatically.';
  }
  // Close the editor window; the side panel auto-advances to the next task.
  setTimeout(() => window.close(), 1600);
}

function wireEvents() {
  $('flagBtn').addEventListener('click', addMarker);
  $('submitBtn').addEventListener('click', submit);
  $('noIssues').addEventListener('change', () => setStatus('', ''));

  const video = $('video');
  const updateFlagTime = () => { $('flagTime').textContent = fmt(video.currentTime); };
  video.addEventListener('timeupdate', updateFlagTime);
  video.addEventListener('loadedmetadata', updateFlagTime);

  // "f" flags an issue at the current time (unless typing in a field).
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT') return;
    if (e.key === 'f' || e.key === 'F') { e.preventDefault(); if (!$('flagBtn').disabled) addMarker(); }
  });
}

async function init() {
  wireEvents();
  try {
    await loadContext();
    await loadVideo();
    renderMarkers();
  } catch (err) {
    setStatus(err.message || 'Could not load this task.', 'error');
    $('flagBtn').disabled = true;
    $('submitBtn').disabled = true;
  }
}

init();
