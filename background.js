// Background script for Cinemana Download Button
importScripts('filename.js');

// Chrome ignores the `filename` option in chrome.downloads.download() when
// the url is a data: URI, silently falling back to "download.<ext>". To
// force the correct name, we track the desired filename per download URL
// and re-assert it via onDeterminingFilename, which Chrome always respects.
const pendingFilenames = new Map();

chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
  const desired = pendingFilenames.get(downloadItem.url);
  if (desired) {
    pendingFilenames.delete(downloadItem.url);
    suggest({ filename: desired, conflictAction: 'uniquify' });
  } else {
    suggest();
  }
});

// Another extension (typically a download manager) can override our
// suggested filename: Chrome lets the most recently installed extension's
// onDeterminingFilename suggestion win, and there's no API to stop it. We
// watch each download's final name and, if it was overridden, tell the page
// so it can explain what happened. Watches live in memory and in session
// storage, since the worker may be stopped while the Save As dialog is open.
const NAME_WATCH_PREFIX = 'nameWatch:';
const nameWatches = new Map();

chrome.downloads.onChanged.addListener(delta => {
  if (nameWatches.has(delta.id)) {
    console.log('[Cinemana DL Extension] Download changed:', JSON.stringify(delta));
  }

  if (delta.filename && delta.filename.current) {
    checkDownloadName(delta.id, delta.filename.current).catch(error => {
      console.error('[Cinemana DL Extension] Filename check failed:', error);
    });
  } else if (delta.state && delta.state.current === 'interrupted') {
    forgetNameWatch(delta.id);
  }
});

function watchDownloadName(downloadId, watch) {
  nameWatches.set(downloadId, watch);
  chrome.storage.session.set({ [`${NAME_WATCH_PREFIX}${downloadId}`]: watch }).catch(() => {});
}

function forgetNameWatch(downloadId) {
  nameWatches.delete(downloadId);
  chrome.storage.session.remove(`${NAME_WATCH_PREFIX}${downloadId}`).catch(() => {});
}

async function checkDownloadName(downloadId, fullPath) {
  const key = `${NAME_WATCH_PREFIX}${downloadId}`;
  const watch = nameWatches.get(downloadId) || (await chrome.storage.session.get(key))[key];
  if (!watch) return;
  forgetNameWatch(downloadId);

  const actual = String(fullPath).split(/[\\/]/).pop();
  console.log('[Cinemana DL Extension] Saved as:', actual, '(expected:', watch.filename + ')');
  if (!isNameOverridden(watch.filename, actual)) return;

  console.warn('[Cinemana DL Extension] Download was saved under a different name:', watch.filename, '->', actual);
  if (typeof watch.tabId !== 'number') return;

  chrome.tabs.sendMessage(watch.tabId, {
    action: 'filenameConflict',
    downloadId,
    expected: watch.filename,
    actual
  }, { frameId: watch.frameId || 0 }).catch(() => {});
}

// When another extension wins with an empty name, Chrome falls back to the
// server's Content-Disposition name, the URL basename or "download", which
// we can't reliably predict - so any difference counts, except Chrome's own
// " (1)" suffix for an existing file. The notice wording covers the case
// where the user renamed the file in the Save As dialog themselves.
function isNameOverridden(expected, actual) {
  const normalize = name => String(name || '')
    .replace(/ \(\d+\)(?=\.[^.]*$|$)/, '')
    .trim()
    .toLowerCase();
  return normalize(actual) !== normalize(expected);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'download') {
    startChromeDownload(message.url, message.filename, undefined, sender);
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'openExtensionsPage') {
    chrome.tabs.create({ url: 'chrome://extensions/' });
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'showDownload') {
    chrome.downloads.show(message.downloadId);
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'downloadSubtitle') {
    handleSubtitleDownload(message, sender)
      .then(() => sendResponse({ ok: true }))
      .catch(error => {
        console.error('[Cinemana DL Extension] Subtitle download failed:', error);
        sendResponse({
          ok: false,
          error: error.message || 'Could not download subtitle.'
        });
      });
    return true;
  }

  return false;
});

function startChromeDownload(url, filename, fallbackBase = 'Cinemana_Subtitle', sender = null) {
  const safeFilename = sanitizeDownloadFilename(filename, fallbackBase);
  console.log('[Cinemana DL Extension] Starting download:', safeFilename);

  // Data: URLs don't reliably honor `filename` below, so also register it
  // here to be re-applied by the onDeterminingFilename listener above.
  pendingFilenames.set(url, safeFilename);

  chrome.downloads.download({
    url: url,
    filename: safeFilename,
    saveAs: true
  }, downloadId => {
    if (chrome.runtime.lastError) {
      console.error('Download failed:', chrome.runtime.lastError);
      pendingFilenames.delete(url);
    } else {
      console.log('Download started with ID:', downloadId);
      watchDownloadName(downloadId, {
        url: url.startsWith('data:') ? 'data:' : url,
        filename: safeFilename,
        tabId: sender && sender.tab ? sender.tab.id : null,
        frameId: sender ? sender.frameId : 0
      });
    }
  });
}

async function handleSubtitleDownload(message, sender) {
  const sourceUrl = normalizeSubtitleUrl(message.url);
  const fetched = await fetchSubtitleText(sourceUrl);
  const fallbackBase = getSubtitleFallbackBase(message, sender);

  const sourceExt = detectSubtitleTextExtension(fetched.text, fetched.url);
  const normalizedText = normalizeSubtitleTextForDownload(fetched.text, sourceExt);

  const dataUrl = makeTextDataUrl(normalizedText, 'text/vtt;charset=utf-8');

  const filename = ensureFileExtension(message.filename || `${fallbackBase}.vtt`, 'vtt');

  startChromeDownload(dataUrl, filename, fallbackBase, sender);
}

function sanitizeDownloadFilename(filename, fallbackBase = 'Cinemana_Subtitle') {
  const fallback = sanitizeFilenameBase(fallbackBase);
  const fallbackFilename = `${!/^download$/i.test(fallback) ? fallback : 'Cinemana_Subtitle'}.vtt`;
  const safe = sanitizeFilename(filename, fallbackFilename);
  return /^download(?:\.\w+)?$/i.test(safe) ? fallbackFilename : safe;
}

function ensureFileExtension(filename, ext) {
  const safeExt = ext.replace(/^\./, '');
  const base = String(filename || '').replace(/\.[a-z0-9]+$/i, '');
  return `${base || 'Cinemana_Subtitle'}.${safeExt}`;
}

function getSubtitleFallbackBase(message, sender) {
  return sanitizeFilenameBase(
    message.pageTitle ||
    (sender && sender.tab && sender.tab.title) ||
    'Cinemana_Subtitle'
  ).replace(/_vtt$/i, '');
}

function sanitizeFilenameBase(value) {
  return sanitizeFilename(String(value || '')
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/\s*[-|]\s*Cinemana.*$/i, ''), 'Cinemana_Subtitle');
}

function normalizeSubtitleUrl(url) {
  const normalized = String(url || '').replace(/&amp;/g, '&').trim();
  if (!/^https?:\/\//i.test(normalized)) {
    throw new Error('Subtitle URL is missing or invalid.');
  }
  return normalized;
}

async function fetchSubtitleText(url) {
  const response = await fetch(url, {
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'follow'
  });
  const text = await response.text();
  const finalUrl = response.url || url;

  if (!response.ok) {
    throw new Error(`Subtitle request failed: HTTP ${response.status}.`);
  }

  if (looksLikeHtml(text)) {
    const embeddedUrl = extractSubtitleUrlsFromText(text)[0];
    if (embeddedUrl && embeddedUrl !== url) {
      return fetchSubtitleText(embeddedUrl);
    }

    throw new Error('Cinemana returned an HTML page instead of the subtitle file.');
  }

  if (!looksLikeSubtitleText(text)) {
    throw new Error('The downloaded file does not look like a VTT or SRT subtitle.');
  }

  return { text, url: finalUrl };
}

function extractSubtitleUrlsFromText(text) {
  const source = String(text || '').replace(/&amp;/g, '&');
  return source.match(/https?:\/\/[^\s"'<>]+\.(?:vtt|srt)(?:\?[^\s"'<>]*)?/gi) || [];
}

function looksLikeHtml(text) {
  return /<!doctype\s+html|<html[\s>]|<body[\s>]/i.test(String(text || '').slice(0, 1000));
}

function looksLikeSubtitleText(text) {
  const source = String(text || '').trim();
  return /^WEBVTT\b/i.test(source) ||
    /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(source) ||
    /\d{1,2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}[,.]\d{1,3}/.test(source);
}

function getSubtitleExtension(url) {
  const cleanUrl = String(url || '').split('?')[0].toLowerCase();
  if (cleanUrl.endsWith('.srt')) return 'srt';
  return 'vtt';
}

function detectSubtitleTextExtension(text, url) {
  if (/^WEBVTT\b/i.test(String(text || '').trim())) return 'vtt';
  return getSubtitleExtension(url);
}

function normalizeSubtitleTextForDownload(text, sourceExt) {
  if (sourceExt === 'srt') {
    return convertSrtToVtt(text);
  }

  if (!/^WEBVTT\b/i.test(String(text || '').trim())) {
    return `WEBVTT\n\n${String(text || '').trim()}\n`;
  }

  return String(text || '').replace(/\r\n/g, '\n').trim() + '\n';
}

function convertSrtToVtt(srtText) {
  const body = String(srtText || '')
    .replace(/\uFEFF/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2')
    .trim();
  return `WEBVTT\n\n${body}\n`;
}

function makeTextDataUrl(text, mimeType) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}
