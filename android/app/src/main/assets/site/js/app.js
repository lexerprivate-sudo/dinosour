/* App bootstrap: router, header, search, sidebar, hover previews. */

import { channelById, loadCatalog, relatedFor, searchChannels, searchVideos, videoById } from './data.js';
import { store } from './store.js';
import { $, $$, APP_MODE, compact, debounce, esc, icon, prefersReducedMotion } from './util.js';
import { closeMenu, closePrompt, navigate, openMenu, openPrompt, toast } from './ui.js';
import { attachStream, detachStream } from './stream.js';
import { suggestYouTube } from './yt.js';
import { closeMini, openMini } from './mini.js';
import { onMediaCommand, setAppVisible, stopMedia } from './media.js';
import { renderMix, mountMix, renderMixes, mountMixes } from './mix-pages.js';
import {
  mountAccount,
  mountChannel,
  mountHome,
  mountLibrary,
  mountRemoteWatch,
  mountResults,
  mountTrending,
  mountWatch,
  renderAccount,
  renderChannel,
  renderChips,
  renderHome,
  renderLibrary,
  renderNotFound,
  renderRemoteWatch,
  renderResults,
  renderSettings,
  renderTrending,
  renderWatch,
  settingsFiltersHtml,
  settingsTopicsHtml,
} from './views.js';

const SITE_NAME = 'dinosour';

/* Notification and lock-screen buttons call into the app through this hook. */
window.__dinosourMediaCommand = onMediaCommand;

/* MainActivity reports foreground/background so hidden embeds can be kept
   playing without fighting the user's own pause in the foreground. */
window.__dinosourAppVisible = setAppVisible;

/* Web build fallback: a hidden tab behaves like a backgrounded app. */
document.addEventListener('visibilitychange', () => {
  setAppVisible(document.visibilityState !== 'hidden');
  if (document.visibilityState === 'hidden') store.flush();
});
window.addEventListener('pagehide', () => store.flush());

const view = $('#view');
const searchForm = $('#searchForm');
const searchInput = $('#searchInput');
const searchClear = $('#searchClear');
const suggestions = $('#suggestions');
const scrim = $('#scrim');
const menuBtn = $('#menuBtn');
const themeBtn = $('#themeBtn');

let currentWatch = null;
let stopPreview = null;

/* ------------------------------------------------------------ theme */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = theme === 'dark' ? '#0f0f0f' : '#ffffff';
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  themeBtn.innerHTML = icon(theme === 'dark' ? 'sun' : 'moon');
  themeBtn.title = label;
  themeBtn.setAttribute('aria-label', label);
}

themeBtn.addEventListener('click', () => {
  const next = store.state.theme === 'dark' ? 'light' : 'dark';
  store.set('theme', next);
  applyTheme(next);
  // Keep the Settings picker in sync when the header toggle is used.
  // `view` is the router's content root; `root` is only a mount parameter.
  view.querySelectorAll('[data-theme-pick]').forEach((b) => {
    const active = b.dataset.themePick === next;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
});

/* ------------------------------------------------------------ sidebar */

const NAV = [
  { key: 'home', href: '/', label: 'Home', icon: 'home' },
  { key: 'trending', href: '/feed/trending', label: 'Trending', icon: 'flame' },
  { divider: true },
  { key: 'history', href: '/feed/history', label: 'History', icon: 'history' },
  { key: 'watch-later', href: '/feed/watch-later', label: 'Watch later', icon: 'clock' },
  { key: 'liked', href: '/feed/liked', label: 'Liked videos', icon: 'thumb-up' },
  { key: 'playlists', href: '/feed/playlists', label: 'Playlists', icon: 'music' },
  { key: 'mixes', href: '/feed/mixes', label: 'Music mixes', icon: 'shuffle' },
  { divider: true },
  { key: 'settings', href: '/settings', label: 'Settings', icon: 'sliders' },
];

function buildSidebar() {
  const html = NAV.map((item) => {
    if (item.divider) return '<div class="nav-divider"></div>';
    return `<a class="nav-item" href="${item.href}" data-link data-nav="${item.key}">${icon(item.icon)}<span>${item.label}</span></a>`;
  }).join('');
  $('#sidebarInner').innerHTML = html;
}

/* The standalone app uses the same library destinations now that they read
   YouTube data. On the mobile bar, History and Watch later both live behind
   Library, so swap History for Settings to keep five tabs. */
function pruneAppNav() {
  if (!APP_MODE) return;

  const mobile = document.querySelector('.mobile-nav');
  mobile?.querySelector('[data-nav="history"]')?.remove();
  const library = mobile?.querySelector('[data-nav="watch-later"]');
  if (library) {
    library.href = '/feed/watch-later';
    const label = library.querySelector('span');
    if (label) label.textContent = 'Library';
  }
  if (mobile && !mobile.querySelector('[data-nav="settings"]')) {
    mobile.insertAdjacentHTML(
      'beforeend',
      `<a href="/settings" data-link class="mobile-nav-item" data-nav="settings">${icon('sliders')}<span>Settings</span></a>`
    );
  }

  const sidebar = $('#sidebarInner');
  if (sidebar && !sidebar.querySelector('[data-nav="settings"]')) {
    sidebar.insertAdjacentHTML(
      'beforeend',
      `<div class="nav-divider"></div><a class="nav-item" href="/settings" data-link data-nav="settings">${icon(
        'sliders'
      )}<span>Settings</span></a>`
    );
  }

  const credit = document.querySelector('.sidebar-credit');
  // Keep the required CC-BY attribution visible; append the YouTube note
  // instead of replacing the licence credit in the app.
  if (credit) {
    if (!credit.textContent.includes('Powered by YouTube')) {
      credit.textContent = `${credit.textContent.trim()} · Powered by YouTube`.trim();
    }
  }
}

function setMini(mini) {
  const useMini = mini && window.innerWidth > 1024;
  document.body.classList.toggle('mini', useMini);
  menuBtn.setAttribute('aria-label', useMini ? 'Expand sidebar' : 'Collapse sidebar');
  menuBtn.setAttribute('aria-expanded', String(!useMini));
  menuBtn.setAttribute('aria-controls', 'sidebar');
}

menuBtn.addEventListener('click', () => {
  if (window.innerWidth <= 1024) {
    const open = document.body.classList.toggle('drawer');
    scrim.hidden = !open;
    menuBtn.setAttribute('aria-expanded', String(open));
  } else {
    const mini = !document.body.classList.contains('mini');
    store.set('mini', mini);
    setMini(mini);
  }
});

function closeDrawer() {
  document.body.classList.remove('drawer');
  scrim.hidden = true;
  menuBtn.setAttribute('aria-expanded', 'false');
}
scrim.addEventListener('click', closeDrawer);

/* ------------------------------------------------------------ search */

let activeIndex = -1;
let suggestionRows = [];
let suggestionToken = 0;

function hideSuggestions() {
  suggestionToken += 1;
  suggestions.hidden = true;
  searchInput.setAttribute('aria-expanded', 'false');
  searchInput.removeAttribute('aria-activedescendant');
  activeIndex = -1;
  suggestionRows = [];
}

function paintSuggestions(rows) {
  suggestionRows = rows;
  if (!rows.length) return hideSuggestions();

  suggestions.innerHTML = rows
    .map(
      (r, i) =>
        `<button type="button" class="suggestion" id="suggestion-${i}" data-index="${i}" role="option" aria-selected="false" tabindex="-1">
          ${icon(r.icon)}<span class="sug-label">${esc(r.label)}</span><span class="sug-chan">${esc(r.meta)}</span>
        </button>`
    )
    .join('');
  suggestions.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');
  // Keep the keyboard highlight across async repaints (e.g. when YouTube
  // suggestions arrive after the local ones) instead of dropping the cursor.
  if (activeIndex >= rows.length) activeIndex = -1;
  $$('.suggestion', suggestions).forEach((el, i) => {
    const active = i === activeIndex;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
  });
  if (activeIndex >= 0) searchInput.setAttribute('aria-activedescendant', `suggestion-${activeIndex}`);
  else searchInput.removeAttribute('aria-activedescendant');
}

function localSuggestionRows(q) {
  const vids = searchVideos(q, 4);
  const chans = searchChannels(q, 2);
  return [
    ...vids.map((v) => ({ type: 'video', id: v.id, label: v.title, meta: v.channelData.name, icon: 'play' })),
    ...chans.map((c) => ({ type: 'channel', id: c.id, label: c.name, meta: `${compact(c.videoCount)} videos`, icon: 'film' })),
  ];
}

function showSuggestions() {
  suggestionToken += 1;
  const q = searchInput.value.trim();
  searchClear.hidden = !q;
  if (!q) {
    const recent = store.recentSearches().slice(0, 6);
    if (!recent.length) return hideSuggestions();
    paintSuggestions([
      ...recent.map((label) => ({ type: 'recent', label, meta: 'Recent search', icon: 'history' })),
      { type: 'clearRecent', label: 'Clear recent searches', meta: '', icon: 'trash' },
    ]);
    return;
  }

  const localRows = APP_MODE ? localSuggestionRows(q) : [];
  paintSuggestions(localRows);
  // paintSuggestions() hides and bumps the token when there are no rows yet.
  const token = suggestionToken;

  suggestYouTube(q)
    .then((list) => {
      if (token !== suggestionToken) return;
      const seen = new Set(localRows.map((r) => r.label.toLowerCase()));
      const ytRows = list
        .filter((s) => !seen.has(s.toLowerCase()))
        .slice(0, 6)
        .map((s) => ({ type: 'query', label: s, meta: 'Search YouTube', icon: 'search' }));
      paintSuggestions([...localRows, ...ytRows]);
    })
    .catch(() => {
      /* suggestions are optional */
    });
}

function activateSuggestion(index) {
  const row = suggestionRows[index];
  if (!row) return;
  if (row.type === 'clearRecent') {
    store.clearSearchHistory();
    hideSuggestions();
    searchInput.focus();
    return;
  }
  hideSuggestions();
  searchInput.blur();
  if (row.type === 'video') navigate(`/watch/${row.id}`);
  else if (row.type === 'channel') navigate(`/channel/${row.id}`);
  else {
    store.addSearch(row.label);
    searchInput.value = row.label;
    navigate(`/results?search_query=${encodeURIComponent(row.label)}`);
  }
}

function moveSuggestion(delta) {
  if (suggestions.hidden || !suggestionRows.length) return;
  activeIndex = (activeIndex + delta + suggestionRows.length) % suggestionRows.length;
  $$('.suggestion', suggestions).forEach((el, i) => {
    const active = i === activeIndex;
    el.classList.toggle('active', active);
    el.setAttribute('aria-selected', String(active));
  });
  searchInput.setAttribute('aria-activedescendant', `suggestion-${activeIndex}`);
  $('.suggestion.active', suggestions)?.scrollIntoView({ block: 'nearest' });
}

const debouncedSuggestions = debounce(showSuggestions, 70);
searchInput.addEventListener('input', () => {
  // Reset the highlight synchronously: Enter before the debounce fires would
  // otherwise activate a suggestion from the previous query.
  activeIndex = -1;
  debouncedSuggestions();
});
let suppressFocusSuggestions = false;
searchInput.addEventListener('focus', () => {
  if (suppressFocusSuggestions) return;
  showSuggestions();
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    moveSuggestion(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    moveSuggestion(-1);
  } else if (e.key === 'Enter') {
    if (activeIndex >= 0) {
      e.preventDefault();
      activateSuggestion(activeIndex);
    }
  } else if (e.key === 'Escape') {
    hideSuggestions();
    searchInput.blur();
  }
});

searchForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (!q) {
    suppressFocusSuggestions = true;
    searchInput.focus();
    suppressFocusSuggestions = false;
    return;
  }
  store.addSearch(q);
  hideSuggestions();
  searchInput.blur();
  navigate(`/results?search_query=${encodeURIComponent(q)}`);
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.hidden = true;
  hideSuggestions();
  suppressFocusSuggestions = true;
  searchInput.focus();
  suppressFocusSuggestions = false;
});

suggestions.addEventListener('pointerdown', (e) => {
  const row = e.target.closest('.suggestion');
  if (!row) return;
  e.preventDefault();
  activateSuggestion(Number(row.dataset.index));
});
// Tab/Enter on a focused suggestion must work like a pointer click. Pointer
// clicks are already handled above on pointerdown, so only handle keyboard
// activation (detail === 0) here to avoid firing twice.
suggestions.addEventListener('click', (e) => {
  if (e.detail !== 0) return;
  const row = e.target.closest('.suggestion');
  if (row) activateSuggestion(Number(row.dataset.index));
});

document.addEventListener('pointerdown', (e) => {
  if (!searchForm.contains(e.target)) hideSuggestions();
});

/* ------------------------------------------------------------ links + menus */

/* Channel links inside result cards are spans (an <a> cannot nest inside the
   card's outer <a>), so route them from the capture phase before the card's
   own link handler navigates to the video. */
document.addEventListener('click', (e) => {
  const ch = e.target.closest?.('[data-channel-href]');
  if (!ch) return;
  e.preventDefault();
  e.stopPropagation();
  navigate(ch.dataset.channelHref);
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const ch = e.target.closest?.('[data-channel-href]');
  if (!ch) return;
  e.preventDefault();
  e.stopPropagation();
  navigate(ch.dataset.channelHref);
}, true);

document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-link]');
  if (link) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const href = link.getAttribute('href');
    if (!href || href.startsWith('http')) return;
    e.preventDefault();
    closeDrawer();
    hideSuggestions();
    // Opening a video is the user gesture that should start it; mark the
    // route so the watch page starts playback without a second play tap.
    const target = new URL(href, location.href);
    if (target.origin === location.origin && target.pathname.startsWith('/watch/yt/')) {
      // Some older queue/history entries stored an array of video objects as
      // the id. Recover the real 11-character id before navigating so the
      // watch route never breaks with "[object Object]" in the URL.
      const idMatch = target.pathname.match(/^\/watch\/yt\/([A-Za-z0-9_-]{11})/);
      if (idMatch) target.pathname = `/watch/yt/${idMatch[1]}`;
      target.searchParams.set('autoplay', '1');
    }
    navigate(`${target.pathname}${target.search}${target.hash}`);
    return;
  }

  const clearResume = e.target.closest('[data-clear-resume]');
  if (clearResume) {
    store.clearResume();
    view.querySelector('.resume-rail')?.remove();
    toast('Continue watching cleared');
    return;
  }

  const addTopic = e.target.closest('[data-topic-add]');
  if (addTopic) {
    e.preventDefault();
    openTopics();
    return;
  }

  const hideChannel = e.target.closest('[data-yt-hide-channel]');
  if (hideChannel) {
    e.preventDefault();
    const channel = hideChannel.dataset.ytHideChannel;
    store.addHiddenChannel(channel);
    toast(`Hidden ${channel}`);
    // Remove already-rendered cards for that channel; the filter only applies
    // to future results otherwise, so hidden videos stay on screen.
    view.querySelectorAll('[data-yt-hide-channel]').forEach((btn) => {
      if (btn.dataset.ytHideChannel === channel) btn.closest('.card')?.remove();
    });
    return;
  }

  const chip = e.target.closest('[data-chip]');
  if (chip) {
    const cat = chip.dataset.chip;
    const onTrending = location.pathname === '/feed/trending';
    const base = onTrending ? '/feed/trending' : '/';
    navigate(cat === 'All' ? base : `${base}?c=${encodeURIComponent(cat)}`);
    return;
  }

  const cardMenu = e.target.closest('[data-menu="card"]');
  if (cardMenu) {
    const video = videoById(cardMenu.dataset.id);
    if (!video) return;
    const saved = store.isSaved(video.id);
    openMenu(cardMenu, [
      {
        key: 'save',
        icon: saved ? 'check' : 'save',
        label: saved ? 'Remove from Watch later' : 'Save to Watch later',
        onClick: () => {
          const now = store.toggleSave(video.id);
          toast(now ? 'Saved to Watch later' : 'Removed from Watch later');
        },
      },
      { key: 'copy', icon: 'link', label: 'Copy link', onClick: () => copyText(`${location.origin}/watch/${video.id}`) },
      { sep: true },
      { key: 'channel', icon: 'film', label: `Go to ${video.channelData.name}`, onClick: () => navigate(`/channel/${video.channel}`) },
    ]);
  }
});

function copyText(text) {
  const done = () => toast('Link copied to clipboard');
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => legacyCopy(text, done));
  else legacyCopy(text, done);
}

function legacyCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0';
  document.body.append(ta);
  ta.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { /* noop */ }
  ta.remove();
  if (copied) done();
  else toast('Could not copy the link');
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeDrawer();
    hideSuggestions();
  }
  if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isFormField(e.target)) {
    e.preventDefault();
    searchInput.focus();
  }
});

function isFormField(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

/* ------------------------------------------------------------ hover previews */

function initPreviews() {
  if (prefersReducedMotion() && !location.search.includes('previews')) return;

  let timer = null;
  let currentCard = null;
  let preview = null;
  let previewHls = null;
  let startAt = 0;

  const stop = () => {
    clearTimeout(timer);
    timer = null;
    if (preview) {
      preview.pause();
      detachStream(previewHls);
      previewHls = null;
      preview.removeAttribute('src');
      preview.load();
      preview.remove();
      preview = null;
    }
    currentCard?.querySelector('.thumb')?.classList.remove('previewing');
    currentCard = null;
  };
  stopPreview = stop;

  document.addEventListener('mouseover', (e) => {
    const card = e.target.closest('.card');
    if (!card || card === currentCard) return;
    stop();
    currentCard = card;
    const src = card.dataset.src;
    if (!src) return;

    timer = setTimeout(async () => {
      if (!currentCard || !document.contains(currentCard)) return;
      const thumb = currentCard.querySelector('.thumb');
      if (!thumb) return;
      const cardAtStart = currentCard;
      preview = document.createElement('video');
      preview.muted = true;
      preview.defaultMuted = true;
      preview.playsInline = true;
      preview.preload = 'auto';
      preview.addEventListener('loadedmetadata', () => {
        if (!preview) return;
        startAt = Math.min(6, Math.max(0, preview.duration * 0.15));
        preview.currentTime = startAt;
        preview.play().catch(() => {});
      }, { once: true });
      preview.addEventListener('timeupdate', () => {
        if (!preview) return;
        if (preview.currentTime > startAt + 5) preview.currentTime = startAt;
        if (preview.currentTime < startAt - 0.5) preview.currentTime = startAt;
      });
      thumb.append(preview);
      thumb.classList.add('previewing');

      const hls = await attachStream(preview, src);
      if (!preview || currentCard !== cardAtStart) {
        detachStream(hls);
        return;
      }
      previewHls = hls;
    }, 650);
  });

  document.addEventListener('mouseout', (e) => {
    const card = e.target.closest('.card');
    if (!card || card !== currentCard) return;
    if (e.relatedTarget && card.contains(e.relatedTarget)) return;
    stop();
  });

  window.addEventListener('scroll', stop, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
  });
}

/* --------------------------------------------------------- topics sheet */

const TOPIC_IDEAS = ['Gaming', 'Football', 'Cooking', 'News', 'Comedy', 'Science', 'Movies', 'Workout'];

let sheetEl = null;
let sheetReturnFocus = null;
let sheetChanged = false;
let topicsChangedHook = null;

function topicPillsHtml() {
  const topics = store.customTopics();
  if (!topics.length) return '<p class="topic-empty">No topics yet — add your first one above.</p>';
  return topics
    .map(
      (t) =>
        `<span class="topic-pill">${esc(t)}<button type="button" data-topic-remove="${esc(t)}" aria-label="Remove ${esc(t)}">${icon(
          'x'
        )}</button></span>`
    )
    .join('');
}

function ideasHtml() {
  const topics = store.customTopics();
  const ideas = TOPIC_IDEAS.filter((i) => !topics.some((t) => t.toLowerCase() === i.toLowerCase()));
  return ideas.map((i) => `<button type="button" class="idea-chip" data-topic-idea="${esc(i)}">${esc(i)}</button>`).join('');
}

function topicsSheetHtml() {
  return `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="topicsTitle">
    <div class="sheet-handle"></div>
    <div class="sheet-head">
      <div>
        <h2 id="topicsTitle">Your topics</h2>
        <p>Add anything you like. Each one becomes a button above your feed.</p>
      </div>
      <button type="button" class="icon-btn sheet-close" data-sheet-close aria-label="Close">${icon('x')}</button>
    </div>
    <form class="topic-form" data-topic-form>
      <input class="topic-input" data-topic-input maxlength="40" placeholder="football, cooking, lofi…" autocomplete="off" enterkeyhint="done" aria-label="New topic">
      <button class="btn-primary topic-submit" type="submit" disabled>Add</button>
    </form>
    <div class="topic-ideas" data-topic-ideas-wrap>
      <span class="sheet-label">Need an idea?</span>
      <div class="idea-row" data-topic-ideas>${ideasHtml()}</div>
    </div>
    <div class="topic-list-wrap">
      <span class="sheet-label" data-topic-count>Your topics · 0/12</span>
      <div class="topic-list" data-topic-list>${topicPillsHtml()}</div>
    </div>
    <p class="topic-hint">Tap a topic on the home screen to switch your feed.</p>
  </div>`;
}

function openTopics() {
  closeTopics(true);
  sheetReturnFocus = document.activeElement;
  sheetChanged = false;
  sheetEl = document.createElement('div');
  sheetEl.className = 'sheet-scrim';
  sheetEl.innerHTML = topicsSheetHtml();
  document.body.appendChild(sheetEl);
  document.body.classList.add('sheet-open');

  const input = sheetEl.querySelector('[data-topic-input]');
  const submit = sheetEl.querySelector('.topic-submit');

  const paint = () => {
    const topics = store.customTopics();
    const list = sheetEl?.querySelector('[data-topic-list]');
    const count = sheetEl?.querySelector('[data-topic-count]');
    const ideas = sheetEl?.querySelector('[data-topic-ideas]');
    const ideasWrap = sheetEl?.querySelector('[data-topic-ideas-wrap]');
    if (list) list.innerHTML = topicPillsHtml();
    if (count) count.textContent = `Your topics · ${topics.length}/12`;
    if (ideas) ideas.innerHTML = ideasHtml();
    if (ideasWrap) ideasWrap.hidden = topics.length >= TOPIC_IDEAS.length + 4;
    if (submit) submit.disabled = !input?.value.trim() || topics.length >= 12;
  };
  sheetEl.__paint = paint;

  input.addEventListener('input', paint);

  sheetEl.querySelector('[data-topic-form]').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    if (store.customTopics().length >= 12) {
      toast('You can add up to 12 topics');
      return;
    }
    if (store.customTopics().some((t) => t.toLowerCase() === name.toLowerCase())) {
      toast('That topic is already there');
      input.select();
      return;
    }
    const added = store.addTopic(name);
    if (!added) {
      toast('Could not add that topic');
      return;
    }
    input.value = '';
    sheetChanged = true;
    paint();
    toast(`Added “${added}”`);
  });

  sheetEl.addEventListener('click', (event) => {
    if (event.target === sheetEl || event.target.closest('[data-sheet-close]')) {
      closeTopics();
      return;
    }
    const idea = event.target.closest('[data-topic-idea]');
    if (idea) {
      const added = store.addTopic(idea.dataset.topicIdea);
      if (!added) {
        toast('You can add up to 12 topics');
        return;
      }
      sheetChanged = true;
      sheetEl?.__paint?.();
      toast(`Added “${added}”`);
      return;
    }
    const remove = event.target.closest('[data-topic-remove]');
    if (remove) {
      store.removeTopic(remove.dataset.topicRemove);
      sheetChanged = true;
      sheetEl?.__paint?.();
    }
  });

  document.addEventListener('keydown', onSheetKey);
  paint();
  setTimeout(() => input.focus(), 80);
}

function onSheetKey(event) {
  if (event.key === 'Escape') closeTopics();
  if (event.key !== 'Tab' || !sheetEl) return;
  const focusables = [...sheetEl.querySelectorAll('button:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
    .filter((n) => !n.hidden && n.offsetParent !== null);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  } else if (!sheetEl.contains(document.activeElement)) {
    event.preventDefault();
    first.focus();
  }
}

function closeTopics(silent = false) {
  if (!sheetEl) return;
  document.removeEventListener('keydown', onSheetKey);
  sheetEl.remove();
  sheetEl = null;
  document.body.classList.remove('sheet-open');
  const back = sheetReturnFocus;
  sheetReturnFocus = null;
  if (back?.isConnected && typeof back.focus === 'function') back.focus();

  if (!silent && sheetChanged) {
    const wrap = view.querySelector('.chips-wrap');
    if (wrap) {
      const active = wrap.querySelector('.chip.active')?.dataset.chip || 'All';
      const still = active === 'All' || store.customTopics().some((t) => t.toLowerCase() === active.toLowerCase());
      if (!still) {
        navigate(location.pathname === '/feed/trending' ? '/feed/trending' : '/');
        topicsChangedHook?.();
        return;
      }
      wrap.outerHTML = renderChips(active);
    }
    topicsChangedHook?.();
  }
  sheetChanged = false;
}

/* Keeps the chips bar in sync after settings edits. */
function refreshChipsInPlace() {
  const wrap = view.querySelector('.chips-wrap');
  if (!wrap) return;
  const active = wrap.querySelector('.chip.active')?.dataset.chip || 'All';
  const still = active === 'All' || store.customTopics().some((t) => t.toLowerCase() === active.toLowerCase());
  wrap.outerHTML = renderChips(still ? active : 'All');
}

/* ------------------------------------------------------------- settings */

function setUpdateStatus(text, tone = '') {
  const el = view.querySelector('[data-update-status]');
  if (!el) return;
  el.textContent = text;
  el.dataset.tone = tone;
}

function mountSettings(root) {
  const bridge = window.Dinosour;
  const versionEl = root.querySelector('[data-app-version]');
  const install = root.querySelector('[data-install-update]');
  const check = root.querySelector('[data-check-update]');

  if (versionEl) versionEl.textContent = bridge?.appVersion?.() || (APP_MODE ? '—' : 'Web');

  const paintTopics = () => {
    const list = root.querySelector('[data-settings-topics]');
    const count = root.querySelector('[data-topic-count]');
    if (list) list.innerHTML = settingsTopicsHtml();
    if (count) count.textContent = `${store.customTopics().length} / 12`;
  };
  paintTopics();
  topicsChangedHook = paintTopics;

  const paintFilters = () => {
    const list = root.querySelector('.settings-filters');
    const badge = root.querySelector('[data-filter-count]');
    const status = root.querySelector('[data-filter-status]');
    if (list) list.innerHTML = settingsFiltersHtml();
    if (badge) badge.textContent = `${store.hiddenKeywords().length + store.hiddenChannels().length} hidden`;
    if (status) status.textContent = '';
  };
  paintFilters();

  const showReady = (version) => {
    if (!install || !version) return;
    install.hidden = false;
    install.dataset.version = version;
    setUpdateStatus(`dinosour ${version} is downloaded and ready to install.`, 'ok');
  };

  const ready = bridge?.readyVersion?.();
  if (ready) showReady(ready);
  else if (APP_MODE) setUpdateStatus('Updates are checked automatically. You can also check now.', '');

  window.__dinosourNative = {
    update(state, message) {
      if (!root.isConnected) return;
      if (state === 'checking') setUpdateStatus(message || 'Checking for updates…');
      else if (state === 'downloading') setUpdateStatus(message || 'Downloading update…');
      else if (state === 'uptodate') {
        setUpdateStatus(message || 'You are on the latest version.', 'ok');
        if (install) install.hidden = true;
      } else if (state === 'ready') {
        if (install) install.hidden = false;
        setUpdateStatus(message || 'Update ready to install.', 'ok');
      } else if (state === 'installing') setUpdateStatus('Opening the installer…');
      else if (state === 'error') setUpdateStatus(message || 'Could not check for updates.', 'err');
    },
  };

  check?.addEventListener('click', () => {
    if (!bridge?.checkNow) {
      setUpdateStatus('Update checks are only available in the Android app.');
      return;
    }
    setUpdateStatus('Checking for updates…');
    bridge.checkNow();
  });

  install?.addEventListener('click', () => {
    if (!bridge?.installNow) return;
    setUpdateStatus('Opening the installer…');
    bridge.installNow();
  });

  root.querySelector('[data-manage-topics]')?.addEventListener('click', openTopics);

  const onFilterClick = (event) => {
    if (event.target.closest('[data-manage-keyword]')) {
      openPrompt({
        title: 'Add keyword filter',
        label: 'Keyword',
        placeholder: 'e.g. vlog, reaction, trailer…',
        confirmText: 'Hide videos',
        onSubmit: (value) => {
          const added = store.addHiddenKeyword(value);
          if (!added) {
            toast('That keyword is already hidden');
            return;
          }
          paintFilters();
          toast(`Hiding videos with “${added}”.`);
        },
      });
      return;
    }
    if (event.target.closest('[data-manage-channel]')) {
      openPrompt({
        title: 'Add channel filter',
        label: 'Channel name',
        placeholder: 'e.g. MrBeast',
        confirmText: 'Hide channel',
        onSubmit: (value) => {
          const added = store.addHiddenChannel(value);
          if (!added) {
            toast('That channel is already hidden');
            return;
          }
          paintFilters();
          toast(`Hiding videos from “${added}”.`);
        },
      });
      return;
    }
    const removeKeyword = event.target.closest('[data-remove-keyword]');
    if (removeKeyword) {
      store.removeHiddenKeyword(removeKeyword.dataset.removeKeyword);
      paintFilters();
      toast('Keyword filter removed');
      return;
    }
    const removeChannel = event.target.closest('[data-remove-channel]');
    if (removeChannel) {
      store.removeHiddenChannel(removeChannel.dataset.removeChannel);
      paintFilters();
      toast('Channel filter removed');
    }
  };
  root.addEventListener('click', onFilterClick);
  root.__feedCleanup = () => root.removeEventListener('click', onFilterClick);

  root.querySelector('[data-settings-topics]')?.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-topic-remove]');
    if (!remove) return;
    store.removeTopic(remove.dataset.topicRemove);
    paintTopics();
    refreshChipsInPlace();
    toast('Topic removed');
  });

  const syncThemePickers = () => {
    root.querySelectorAll('[data-theme-pick]').forEach((b) => {
      const active = b.dataset.themePick === store.state.theme;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  };
  syncThemePickers();
  root.querySelectorAll('[data-theme-pick]').forEach((button) => {
    button.addEventListener('click', () => {
      store.set('theme', button.dataset.themePick);
      applyTheme(store.state.theme);
      syncThemePickers();
    });
  });

  root.querySelector('[data-clear-watch-history]')?.addEventListener('click', () => {
    store.clearYtHistory();
    store.clearHistory();
    store.clearResume();
    const count = root.querySelector('[data-history-count]');
    if (count) count.textContent = '0 watched';
    const status = root.querySelector('[data-clear-status]');
    if (status) {
      status.textContent = 'Watch history cleared. Likes, Watch later and playlists are still here.';
      status.dataset.tone = 'ok';
    }
    toast('Watch history cleared');
  });

  const batteryBtn = root.querySelector('[data-battery-opt]');
  const batteryStatus = root.querySelector('[data-battery-status]');
  const batteryBadge = root.querySelector('[data-battery-badge]');
  const setBatteryStatus = (text, tone = '') => {
    if (batteryStatus) {
      batteryStatus.textContent = text;
      batteryStatus.dataset.tone = tone;
    }
  };
  const refreshBattery = () => {
    const bridge = window.Dinosour;
    if (!bridge?.isIgnoringBatteryOptimizations) {
      if (batteryBadge) batteryBadge.textContent = APP_MODE ? 'Unavailable' : 'App only';
      return;
    }
    const ignored = !!bridge.isIgnoringBatteryOptimizations();
    if (batteryBadge) batteryBadge.textContent = ignored ? 'Allowed' : 'Restricted';
    if (batteryBtn) batteryBtn.hidden = ignored;
    setBatteryStatus(ignored ? 'Background playback is allowed.' : 'Battery optimization is on. Tap the button to allow background playback.', ignored ? 'ok' : '');
  };
  refreshBattery();
  batteryBtn?.addEventListener('click', () => {
    const bridge = window.Dinosour;
    if (!bridge?.requestIgnoreBatteryOptimizations) {
      setBatteryStatus('Only available in the Android app.', 'err');
      return;
    }
    bridge.requestIgnoreBatteryOptimizations();
    // Re-check after the user returns from the system dialog.
    setTimeout(refreshBattery, 1500);
  });

  // One-time automatic prompt the first time the app is used on a restricted device.
  if (APP_MODE && window.Dinosour?.requestIgnoreBatteryOptimizations) {
    try {
      if (!window.Dinosour.isIgnoringBatteryOptimizations?.() && !localStorage.getItem('dinosour.batteryPrompted')) {
        localStorage.setItem('dinosour.batteryPrompted', '1');
        setTimeout(() => {
          try { window.Dinosour.requestIgnoreBatteryOptimizations(); } catch {}
        }, 1200);
      }
    } catch {}
  }

  root.querySelector('[data-clear-cache]')?.addEventListener('click', async () => {
    let cleared = false;
    try {
      if (window.Dinosour?.clearCache) {
        window.Dinosour.clearCache();
        cleared = true;
      }
    } catch {
      /* bridge unavailable */
    }
    try {
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => caches.delete(key)));
        if (keys.length) cleared = true;
      }
    } catch {
      /* Cache Storage may be blocked */
    }
    const status = root.querySelector('[data-clear-status]');
    if (status) {
      status.textContent = cleared
        ? 'Cache cleared. Your library, settings and history were kept.'
        : 'There is no cached data to clear.';
      status.dataset.tone = 'ok';
    }
    toast(cleared ? 'Cache cleared' : 'Nothing to clear');
  });

  /* Diagnostics: surface the native crash report saved on the device. */
  const crashStatus = root.querySelector('[data-crash-status]');
  const crashBadge = root.querySelector('[data-crash-badge]');
  const readCrash = () => {
    try {
      return window.Dinosour?.crashLog?.() || '';
    } catch {
      return '';
    }
  };
  const paintCrash = () => {
    const log = readCrash();
    if (crashBadge) {
      crashBadge.textContent = log ? 'Report saved' : 'No crashes';
      crashBadge.dataset.tone = log ? 'err' : 'ok';
    }
  };
  paintCrash();
  root.querySelector('[data-copy-crash]')?.addEventListener('click', async () => {
    const log = readCrash();
    if (!log) {
      if (crashStatus) {
        crashStatus.textContent = 'No crash report has been recorded.';
        crashStatus.dataset.tone = '';
      }
      return;
    }
    let copied = false;
    try {
      await navigator.clipboard.writeText(log);
      copied = true;
    } catch {
      /* WebView may not expose the async clipboard API */
    }
    if (!copied) {
      try {
        const area = document.createElement('textarea');
        area.value = log;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        copied = document.execCommand('copy');
        area.remove();
      } catch {
        copied = false;
      }
    }
    if (crashStatus) {
      crashStatus.textContent = copied
        ? 'Crash log copied — paste it anywhere to send it.'
        : log.slice(0, 600);
      crashStatus.dataset.tone = copied ? 'ok' : 'err';
    }
  });
  root.querySelector('[data-clear-crash]')?.addEventListener('click', () => {
    try {
      window.Dinosour?.clearCrashLog?.();
    } catch {
      /* bridge unavailable */
    }
    paintCrash();
    if (crashStatus) {
      crashStatus.textContent = 'Crash report cleared.';
      crashStatus.dataset.tone = 'ok';
    }
  });

  refreshChipsInPlace();
}



const TITLES = {
  history: 'Watch history',
  'watch-later': 'Watch later',
  liked: 'Liked videos',
  playlists: 'Playlists',
  mixes: 'Music mixes',
};

let isPop = false;
let scrollRestore = 0;
window.addEventListener('scroll', () => { scrollRestore = window.scrollY; }, { passive: true });

function renderRoute() {
  const pushed = !!history.state?.__dinosourPush;
  view.__feedCleanup?.();
  view.__feedCleanup = null;
  closeTopics(true);
  closePrompt();
  topicsChangedHook = null;
  window.__dinosourNative = null;
  closeMenu();
  stopPreview?.();

  // A watch page takes over from the mini player; any other route keeps it.
  const takingOver = location.pathname.split('/').filter(Boolean)[0] === 'watch';
  const watch = currentWatch;
  const handoff = watch?.handOff?.() || null;
  const usedNative = !!watch?.usedNative?.();
  const willAutoplay = new URLSearchParams(location.search).get('autoplay') === '1' && store.state.autoplay;
  if (takingOver) closeMini();

  watch?.destroy();
  currentWatch = null;
  // A paused video that is not handing over to a mini or another watch page
  // has nothing left to control, so end the session.
  if (watch && !handoff && !takingOver) stopMedia();
  // Native playback lives in PlayerService and survives a watch→watch route;
  // stop it when the incoming page will not auto-start, so audio never keeps
  // playing behind a paused UI.
  if (watch && takingOver && usedNative && !willAutoplay && window.Dinosour?.stopPlayer) {
    window.Dinosour.stopPlayer();
  }
  document.body.classList.remove('theater');
  closeDrawer();
  hideSuggestions();

  const url = new URL(location.href);
  const path = url.pathname;
  const seg = path.split('/').filter(Boolean);
  let html = '';
  let mount = null;
  let title = '';

  if (seg.length === 0) {
    const topics = store.customTopics();
    const requested = url.searchParams.get('c') || 'All';
    const match =
      requested === 'All'
        ? 'All'
        : topics.find((t) => t.toLowerCase() === requested.toLowerCase());
    const topic = match || 'All';
    html = renderHome({ topic });
    mount = () => {
      mountHome(view, topic);
    };
    title = topic === 'All' ? '' : topic;
    searchInput.value = '';
    searchClear.hidden = true;
  } else if (seg[0] === 'settings') {
    html = renderSettings();
    mount = () => {
      mountSettings(view);
    };
    title = 'Settings';
    searchInput.value = '';
    searchClear.hidden = true;
  } else if (seg[0] === 'mix' && seg[1]) {
    html = renderMix(seg[1]);
    mount = () => {
      mountMix(view, seg[1]);
    };
    title = 'Mix';
  } else if (seg[0] === 'watch' && seg[1] === 'yt') {
    // Recover from malformed links (e.g. a list of video objects used as an id)
    // by taking the first valid YouTube id from the segment.
    const recovered = String(seg[2] || '').match(/^[A-Za-z0-9_-]{11}/)?.[0];
    if (recovered && recovered !== seg[2]) {
      const suffix = `${url.search}${url.hash}`;
      history.replaceState(history.state, '', `/watch/yt/${recovered}${suffix}`);
    }
    const id = recovered || '';
    if (/^[\w-]{11}$/.test(id)) {
      html = renderRemoteWatch(id);
      mount = () => {
        currentWatch = mountRemoteWatch(view, id);
      };
      title = 'YouTube';
      searchInput.value = '';
      searchClear.hidden = true;
    } else {
      html = renderNotFound();
      title = 'Not found';
    }
  } else if (seg[0] === 'watch' && seg[1]) {
    const video = videoById(seg[1]);
    if (video) {
      const next = relatedFor(video, 1)[0] || null;
      html = renderWatch(video, next);
      mount = () => {
        currentWatch = mountWatch(view, video, next);
      };
      title = video.title;
    } else {
      html = renderNotFound();
      title = 'Not found';
    }
  } else if (seg[0] === 'results') {
    const q = url.searchParams.get('search_query') || '';
    const sort = url.searchParams.get('sort') || 'relevance';
    html = renderResults({ query: q, sort });
    mount = () => {
      mountResults(view, q, sort);
    };
    title = q ? `${q}` : 'Search';
    if (document.activeElement !== searchInput) {
      searchInput.value = q;
      searchClear.hidden = !q;
    }
  } else if (seg[0] === 'feed' && seg[1] === 'mixes') {
    html = renderMixes();
    mount = () => {
      mountMixes(view);
    };
    title = 'Music mixes';
  } else if (seg[0] === 'feed' && seg[1] === 'playlists') {
    html = renderLibrary('playlists');
    mount = () => {
      mountLibrary(view, 'playlists');
    };
    title = 'Playlists';
  } else if (seg[0] === 'feed' && seg[1] === 'playlist' && seg[2]) {
    html = renderLibrary('playlist', seg[2]);
    mount = () => {
      mountLibrary(view, 'playlist', seg[2]);
    };
    title = store.playlistById(seg[2])?.name || 'Playlist';
  } else if (seg[0] === 'feed' && seg[1] && TITLES[seg[1]]) {
    html = renderLibrary(seg[1]);
    mount = () => {
      mountLibrary(view, seg[1]);
    };
    title = TITLES[seg[1]];
  } else if (seg[0] === 'feed' && seg[1] === 'trending') {
    const prefs = store.trendingPref();
    const period = url.searchParams.get('period') || prefs.period;
    const sort = url.searchParams.get('sort') || prefs.sort;
    const category = url.searchParams.get('cat') || prefs.category;
    html = renderTrending({ period, sort, category });
    mount = () => {
      mountTrending(view, { period, sort, category });
    };
    title = category === 'All' ? 'Trending' : `${category} — Trending`;
  } else if (seg[0] === 'channel' && seg[1] && url.searchParams.get('yt') === '1') {
    let id = seg[1];
    try {
      id = decodeURIComponent(seg[1]);
    } catch {
      /* malformed escape — keep the raw segment */
    }
    const name = url.searchParams.get('name') || id;
    html = renderAccount({ id, name });
    mount = () => {
      mountAccount(view, { id, name });
    };
    title = `${name} — Account`;
  } else if (seg[0] === 'channel' && seg[1]) {
    const ch = channelById(seg[1]);
    html = renderChannel(seg[1]);
    if (ch) mount = () => {
      mountChannel(view, seg[1]);
    };
    title = ch ? ch.name : 'Channel';
  } else {
    html = renderNotFound();
    title = 'Not found';
  }

  view.innerHTML = html;
  try {
    mount?.();
  } catch (err) {
    console.error(err);
    view.innerHTML = `<div class="page"><div class="empty"><div class="empty-icon">${icon('film')}</div><h2>Something went wrong</h2><p>${esc(err.message || 'Unexpected error')}</p><a class="btn-primary" href="/" data-link>Back to home</a></div></div>`;
  }
  // Navigation replaced #view; move focus there so keyboard/screen-reader
  // users aren't dropped back to <body>.
  view.tabIndex = -1;
  view.focus({ preventScroll: true });

  document.title = title ? `${title} — ${SITE_NAME}` : SITE_NAME;
  // Restore a previous entry's scroll only on genuine Back/Forward. A push
  // (including navigate()'s synthetic popstate) must start at the top.
  const popped = isPop && !pushed;
  const restored = popped ? Number(history.state?.__dinosourScroll) || 0 : 0;
  window.scrollTo(0, restored);
  scrollRestore = 0;
  updateActiveNav(seg);

  // Keep the video going in the corner when you leave the watch page.
  if (handoff && !takingOver) openMini(handoff);
}

function updateActiveNav(seg) {
  let key = '';
  if (seg.length === 0) key = 'home';
  else if (seg[0] === 'settings') key = 'settings';
  else if (seg[0] === 'results') key = 'search';
  else if (seg[0] === 'feed') {
    key = seg[1] === 'trending' ? 'trending' : seg[1] === 'playlist' ? 'playlists' : seg[1];
  }
  $$('[data-nav]').forEach((el) => el.classList.toggle('active', el.dataset.nav === key));
  // The phone bar has one Library tab covering all /feed library pages.
  const libraryPage = ['history', 'watch-later', 'liked', 'playlists'].includes(key);
  if (libraryPage) {
    document.querySelector('.mobile-nav [data-nav="watch-later"]')?.classList.add('active');
  }
}

// The bottom bar's Search tab brings the (already visible) search field into focus.
$$('[data-mobile-search]').forEach((btn) => {
  btn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    searchInput.focus();
    searchInput.select();
  });
});

window.addEventListener('popstate', () => { isPop = true; renderRoute(); isPop = false; });
window.addEventListener('resize', debounce(() => {
  if (window.innerWidth > 1024) closeDrawer();
}, 120));

/* ------------------------------------------------------------ boot */

async function boot() {
  applyTheme(store.state.theme);
  setMini(store.state.mini);
  initPreviews();

  // skeleton while the catalog loads (it's local, so this is a blink)
  view.innerHTML = `${renderChips('All')}
    <div class="skeleton-grid">${Array.from({ length: 8 }).map(() => `<div><div class="skel skel-thumb"></div><div style="display:flex;gap:12px;margin-top:12px"><div class="skel" style="width:36px;height:36px;border-radius:50%"></div><div style="flex:1"><div class="skel skel-line" style="width:92%"></div><div class="skel skel-line" style="width:50%"></div></div></div></div>`).join('')}</div>`;

  // A missing/blocked catalog must not brick YouTube search and playback —
  // those features need no local library.
  try {
    await loadCatalog();
  } catch (err) {
    console.warn('Local catalog unavailable; continuing with YouTube features.', err);
    // Keep YouTube search/playback usable offline, but give the user an
    // explicit retry instead of silently showing empty local views.
    toast('Local catalog unavailable', { action: 'Try again', onAction: () => location.reload() });
  }
  buildSidebar();
  pruneAppNav();
  updateActiveNav([]);
  renderRoute();
}

boot().catch((err) => {
  console.error(err);
  view.innerHTML = `<div class="page"><div class="empty">
    <div class="empty-icon">${icon('film')}</div>
    <h2>The catalog could not be loaded</h2>
    <p>${esc(err.message || 'Unknown error')}. Make sure the local server is running and the <code>data/catalog.json</code> file exists.</p>
    <button class="btn-primary" type="button" data-boot-retry>Try again</button>
  </div></div>`;
  view.querySelector('[data-boot-retry]')?.addEventListener('click', () => location.reload());
});
