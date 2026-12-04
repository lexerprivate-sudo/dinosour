/* Smart related / mix track selection.
 *
 * The old implementation searched "<artist> songs" and friends, which makes
 * YouTube return that same artist from a dozen lyric channels. This module
 * instead derives the VIBE (genre / mood / topic) from the user's search and
 * the seed video's own metadata, searches artist-neutral queries that surface
 * individual tracks, removes anything performed by the seed artist, and throws
 * out hour-long compilations. The result is a queue of single songs from
 * different artists that share the same musical style and mood.
 */

import { videoInfo } from './yt.js';
import { store } from './store.js';

const NOISE = /\b(lyrics?|lyric|official|video|audio|music|slowed|reverb|sped|up|nightcore|remix|cover|karaoke|visualizer|visualiser|live|acoustic|full|album|hd|hq|4k|1080p|720p|cc|sub|español|english|version|by|the|from|with|feat|ft)\b/gi;

/* Genre words we use to steer searches away from a single performer. */
const GENRE_WORDS = [
  'pop', 'rock', 'indie', 'alternative', 'country', 'hip hop', 'rap', 'r&b',
  'soul', 'jazz', 'classical', 'electronic', 'edm', 'dance', 'folk', 'metal',
  'punk', 'latin', 'reggaeton', 'k-pop', 'lofi', 'lo-fi', 'blues', 'gospel',
  'funk', 'disco', 'techno', 'house', 'ambient', 'soundtrack',
];

/* Mood / texture words. These let a mellow, sparse seed produce mellow,
 * sparse recommendations instead of generic chart music. */
const MOOD_WORDS = [
  'acoustic', 'unplugged', 'stripped', 'piano', 'ballad', 'slow', 'soft',
  'mellow', 'chill', 'calm', 'quiet', 'intimate', 'sad', 'melancholy',
  'emotional', 'heartbreak', 'lonely', 'dreamy', 'gentle', 'tender', 'lofi',
  'lo-fi', 'raw', 'bare', 'minimal', 'sparse', 'delicate', 'sweet', 'romantic',
  'hopeful', 'upbeat', 'energetic', 'dark', 'moody', 'soulful', 'raspy',
  'husky', 'low voice', 'soft voice', 'quiet vocals', 'sparse instrumentation',
  'low energy', 'slow tempo', 'female version', 'male version',
];

/* Videos that are collections of many songs, not a single track. */
// Anchor collection phrases to the title's start so real songs like
// "Foo Fighters - Best of You" or "... (Remix)" aren't discarded; duration
// (>600s) handles the rest.
const COMPILATION_RE = /^\s*(playlist|full album|compilation|greatest hits|best of|top\s*\d+|top hits|top songs|top music|most popular|billboard top|100 songs|50 songs|30 songs|20 songs|best songs|vol\.?\s*\d+)\b|\b(jukebox|nonstop|back to back|mixed by|dj set|1 hour|2 hours)\b/i;
const SONG_MARKER_RE = /\b(lyrics?|audio|official|visualizer|live|acoustic|cover|remix|stripped|unplugged|piano|version|feat|ft)\b/i;

/* Lightweight hints for well-known artists: YouTube keywords frequently list
 * only the artist and song, with no genre, so these keep the mix in style. */
const ARTIST_GENRES = {
  taylorswift: 'pop country', billieeilish: 'pop alternative', oliviarodrigo: 'pop',
  duaipa: 'pop dance', theweeknd: 'pop r&b', arianagrande: 'pop', justinbieber: 'pop',
  edsheeran: 'pop acoustic', brunomars: 'pop r&b', ladygaga: 'pop dance',
  katyperry: 'pop', rihanna: 'pop r&b', beyonce: 'r&b pop', shakira: 'latin pop',
  drake: 'hip hop rap', kendricklamar: 'hip hop rap', travisscott: 'hip hop rap',
  lilwayne: 'hip hop rap', eminem: 'hip hop rap', snoopdogg: 'hip hop rap',
  postmalone: 'hip hop pop', morganwallen: 'country', lukecombs: 'country',
  zacbryan: 'country', carrieunderwood: 'country', keithurban: 'country',
  bonjovi: 'rock', queen: 'rock', nirvana: 'rock', metallica: 'metal rock',
  acdc: 'rock', linkinpark: 'rock', coldplay: 'rock pop', radiohead: 'indie rock',
  thebeatles: 'rock', elvispresley: 'rock', michaeljackson: 'pop soul',
};

/* Language markers. YouTube returns whatever language dominates the user's
 * region for generic queries; these let us keep a mix in the SEED's language
 * instead of drifting into Tagalog/OPM (or any other language) songs. */
const TAGALOG_RE = /\b(opm|tagalog|pilipino|filipino|pinoy|kundiman)\b/i;
const LANGUAGE_HINTS = {
  tagalog: TAGALOG_RE,
  // "Latin" is a genre (Latin jazz/pop), not a language marker — don't force
  // Spanish queries on those seeds.
  spanish: /\b(español|spanish|reggaeton|corrido|bachata)\b/i,
  korean: /\b(k-pop|korean)\b/i,
  japanese: /\b(j-pop|japanese)\b/i,
};

export function languageOf(video, extra = '') {
  const text = `${video?.title || ''} ${video?.channel || ''} ${extra || ''}`;
  for (const [name, re] of Object.entries(LANGUAGE_HINTS)) {
    if (re.test(text)) return name;
  }
  // Unmarked text is unknown, not English — an unmarked Spanish/other seed
  // must not silently force English-only queries.
  return 'unknown';
}

export function cleanTitle(title = '') {
  return String(title || '')
    .split(/\s*\|\s*/)[0]
    .replace(/[([][^\])]*[\])]/g, ' ')
    .replace(/\s*[-–—]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(title) {
  return cleanTitle(title)
    .toLowerCase()
    .replace(NOISE, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && w.length < 18);
}

/** Sorted token set identity: "Ramz - Barking" == "Barking by Ramz Lyrics". */
export function trackKey(title = '') {
  return tokens(title).sort().join(' ');
}

function jaccard(a, b) {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let shared = 0;
  for (const t of setA) if (setB.has(t)) shared++;
  return shared / (setA.size + setB.size - shared);
}

/** True when two titles are the same track (different upload/lyric channel). */
export function isSameSong(a = '', b = '') {
  const ka = tokens(a);
  const kb = tokens(b);
  if (!ka.length || !kb.length) return false;
  if (jaccard(ka, kb) >= 0.55) return true;
  const short = ka.length <= kb.length ? ka : kb;
  const long = ka.length <= kb.length ? kb : ka;
  if (short.every((t) => long.includes(t)) && short.length >= 2) return true;
  return false;
}

/** Artist / track guess from a typical "Artist - Title" video title. */
export function artistAndTrack(title = '') {
  const clean = cleanTitle(title);
  const parts = clean.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    return { artist: parts[0].trim(), track: parts.slice(1).join(' ').trim() };
  }
  const by = clean.match(/^(.+?)\s+by\s+(.+)$/i);
  if (by) return { artist: by[2].trim(), track: by[1].trim() };
  return { artist: '', track: clean };
}

function normName(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\b(vevo|official|lyrics?|music|channel|records)\b/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function artistTokens(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['the', 'and', 'of'].includes(w));
}

function hasArtistToken(text, artistTokens) {
  const hay = normName(text);
  return artistTokens.some((t) => t.length > 2 && hay.includes(t));
}

function hasWord(text, word) {
  // Punctuation/newlines shouldn't hide a mood: "mellow," "(sad)" "soft\n".
  const norm = (s) => String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ` ${norm(text)} `.includes(` ${norm(word)} `);
}

function hasGenre(text) {
  return GENRE_WORDS.some((g) => hasWord(text, g));
}

/** Duration in seconds from the normalized API fields or the display label. */
export function songSeconds(video) {
  const direct = Number(video?.lengthSeconds);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const label = String(video?.length || '').split(':').map(Number);
  if (label.some((n) => !Number.isFinite(n))) return 0;
  if (label.length === 2) return label[0] * 60 + label[1];
  if (label.length === 3) return label[0] * 3600 + label[1] * 60 + label[2];
  return 0;
}

/**
 * True when a video looks like ONE song rather than an hour-long playlist,
 * compilation or album. Typical tracks are 45s–10m; anything longer (or with
 * a compilation title) is dropped so Up Next never queues a 2-hour mix.
 */
export function isSingleSong(video) {
  if (!video?.id || video.isShort) return false;
  const title = String(video.title || '');
  if (COMPILATION_RE.test(title)) return false;
  const seconds = songSeconds(video);
  if (seconds && (seconds < 45 || seconds > 600)) return false;
  if (!seconds && !SONG_MARKER_RE.test(title) && !/\s[-–—]\s/.test(title)) return false;
  return true;
}

function isNoiseWord(word) {
  NOISE.lastIndex = 0;
  return NOISE.test(word) || /\d/.test(word);
}

/**
 * Two-word heads for every segment of a title. Covers put the song name in a
 * different place ("Artist - Song (cover)" vs "Song - Artist (cover)"), so
 * comparing every segment catches repeated versions of the same song.
 */
function songHeads(title) {
  const parts = String(title || '')
    .replace(/[([][^\])]*[\])]/g, ' ')
    .split(/\s+[-–—/|]+\s+/);
  const heads = new Set();
  for (const part of parts) {
    const words = part
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1 && !isNoiseWord(w));
    if (words.length >= 2) heads.add(words.slice(0, 2).join(' '));
  }
  return heads;
}

/** Lower is better: ordinary 2–6 minute tracks with clear song titles first. */
function songScore(video) {
  const seconds = songSeconds(video);
  let score = 0;
  if (seconds >= 90 && seconds <= 360) score -= 2;
  else if (seconds) score -= 1;
  if (/\s[-–—]\s/.test(String(video.title || ''))) score -= 1;
  if (/\b(lyrics?|audio|official|visualizer)\b/i.test(String(video.title || ''))) score -= 1;
  return score;
}

function isCover(title) {
  return /\b(cover|tribute|karaoke|instrumental|remix|version|live)\b/i.test(String(title || ''));
}

/** Rank a candidate by how well its texture matches the SEED's own moods. */
function vibeScore(video, seedMoods = []) {
  const text = String(video?.title || '');
  let score = 0;
  for (const mood of seedMoods) {
    if (hasWord(text, mood)) score += 2;
  }
  // Generic texture terms are a weaker, secondary signal.
  const generic = text.match(/\b(acoustic|ballad|mellow|slow|soft|stripped|piano|chill|calm|gentle|instrumental)\b/gi);
  return score + Math.min(1, generic ? generic.length : 0);
}

function moodsFrom(text) {
  return MOOD_WORDS.filter((m) => hasWord(text, m));
}

/** Performing artist identity for a video, used to keep the seed artist out. */
export function artistOf(video) {
  return normName(artistAndTrack(video?.title || '').artist || video?.channel || '');
}

/**
 * True when a candidate is performed by the seed artist. Also catches the
 * common "Track - Artist" upload format and "Track (Artist Lyrics)" titles,
 * while still keeping covers *by other artists* (whose titles mention the
 * original artist in parentheses).
 */
export function isSameArtist(video, seed) {
  // Let normName strip VEVO/Official/Music/etc suffixes itself — filtering
  // those names out first left no identity at all for "Queen Official" seeds.
  const names = [artistAndTrack(seed?.title || '').artist, seed?.channel]
    .filter(Boolean)
    .map(normName)
    .filter((n) => n.length > 2 && n !== 'topic' && n !== 'auto-generated');
  if (!names.length) return false;

  const title = String(video?.title || '');
  const channel = String(video?.channel || '');
  const parts = title.split(/\s+[-–—]\s+/);

  // Split into words BEFORE normalizing so multi-word artists remain a
  // sequence ("taylor swift"), not a single concatenated blob "taylorswift".
  const wordsOf = (value) =>
    String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
  const nameWords = names.map(wordsOf).filter((w) => w.length);
  const matches = (value) => {
    const words = wordsOf(value);
    if (!words.length) return false;
    return nameWords.some(
      (nw) =>
        nw.length === words.length && nw.every((w, i) => w === words[i])
    ) || names.includes(words.join(''));
  };

  // ALWAYS check the uploader channel. Lyric/topic channels and the artist's
  // own channel must be excluded even when the title has dashes — that is the
  // main cause of a queue filling up with one artist.
  if (matches(channel)) return true;
  // "Artist - Track" or "Track - Artist": check both ends. A trailing mention
  // of the seed artist is ignored when the title says it is a cover/tribute.
  for (let i = 0; i < parts.length; i++) {
    if (i === parts.length - 1 && /\b(cover|tribute|remix|karaoke|version)\b/i.test(parts[i])) continue;
    if (matches(parts[i])) return true;
  }
  // No dash: "Taylor Swift being the MAIN CHARACTER…" or "…(Artist Lyrics)".
  // Covers by other artists legitimately mention the seed artist in parentheses.
  const coverCredit = /\b(cover|tribute|remix|karaoke|version)\b/i.test(title);
  // Compare whole normalized words before stripping spaces, so "King" never
  // matches "Kingdom Music" and "Queen" never matches "Queens of the Stone Age".
  const words = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (!coverCredit && nameWords.some(
    (nw) => nw.length >= 1 && nw.length <= words.length &&
      // Single-word artists (Queen, Drake, Eminem) must be excluded too, but
      // require a substantive token so common short words don't false-match.
      (nw.length > 1 || nw[0].length >= 3) &&
      words.some((_, i) => nw.every((w, j) => words[i + j] === w))
  )) {
    return true;
  }
  return false;
}

/**
 * Remove duplicate uploads, keep one track per performing artist, drop
 * compilations, and (when a seed is given) keep the seed artist out entirely.
 */
export function dedupeTracks(videos, seedTitle = '', limit = 12, perArtist = 2, seed = null, coverCap = Infinity, seedLanguageOverride = null) {
  const out = [];
  const seedLanguage = seedLanguageOverride || (seed ? languageOf(seed) : 'english');
  const artists = new Map();
  const channels = new Map();
  const usedHeads = new Set();
  let covers = 0;
  const seedTrack = seedTitle ? artistAndTrack(seedTitle).track : '';
  const seedHead = seedTrack ? [...songHeads(seedTrack)][0] || '' : '';
  const channelLimit = Math.max(3, perArtist * 3);
  for (const v of videos || []) {
    if (!v || !v.id) continue;
    if (!isSingleSong(v)) continue;
    // Keep the mix in the seed's language. A Taylor Swift mix must not drift
    // into Tagalog/OPM uploads just because YouTube's regional search favours
    // them; a Tagalog seed keeps Tagalog songs. Mismatches are dropped only
    // when an explicit marker exists, so unmarked songs are not lost.
    const candidateLanguage = languageOf(v);
    // Only drop a conflicting language when we actually know the seed's
    // language. An unmarked seed must keep explicitly-tagged candidates.
    // An unmarked seed is treated as English: drop foreign-tagged candidates
    // so an English mix doesn't drift into Tagalog/Spanish uploads.
    const effectiveSeed = seedLanguage === 'unknown' ? 'english' : seedLanguage;
    if (seedLanguage === 'unknown') {
      if (candidateLanguage !== 'unknown' && candidateLanguage !== 'english') continue;
    } else if (candidateLanguage !== 'unknown' && candidateLanguage !== effectiveSeed) continue;
    const heads = songHeads(v.title);
    if (seedTitle && isSameSong(v.title, seedTitle)) continue;
    if (seedHead && heads.has(seedHead)) continue;
    if ([...heads].some((h) => usedHeads.has(h))) continue;
    if (seed && isSameArtist(v, seed)) continue;
    if (out.some((keep) => isSameSong(keep.title, v.title))) continue;
    const cover = isCover(v.title);
    if (cover && covers >= coverCap) continue;
    const artist = artistOf(v);
    if (artist && (artists.get(artist) || 0) >= perArtist) continue;
    const channel = normName(v.channel || '');
    if (channels.get(channel) >= channelLimit) continue;
    if (artist) artists.set(artist, (artists.get(artist) || 0) + 1);
    channels.set(channel, (channels.get(channel) || 0) + 1);
    for (const h of heads) usedHeads.add(h);
    if (cover) covers++;
    out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}

/** A queue-track object for the seed video (the song the mix is based on). */
export function mixSeedTrack(seed) {
  if (!seed?.id) return null;
  return {
    id: seed.id,
    title: seed.title || 'YouTube video',
    channel: seed.channel || 'YouTube',
    thumb: seed.thumb || `https://i.ytimg.com/vi/${encodeURIComponent(seed.id)}/mqdefault.jpg`,
    length: seed.length || '',
  };
}

/** Put the seed song first in the mix so the playlist includes the song itself. */
export function withSeedTrack(tracks, seed) {
  const list = [...(tracks || [])];
  const first = mixSeedTrack(seed);
  if (!first) return list;
  // A seed hidden by a channel/keyword filter must not be force-added back.
  if (store.isFiltered(seed)) return list.filter((v) => v?.id !== first.id);
  const at = list.findIndex((v) => v && v.id === first.id);
  if (at >= 0) list.splice(at, 1);
  return [first, ...list].slice(0, 30);
}

/** Remove the artist's own words from a search phrase, keeping the vibe. */
export function withoutArtist(text, artist, channel = '') {
  let out = String(text || '');
  for (const name of [artist, channel].filter(Boolean)) {
    for (const token of name.split(/\s+/).filter((w) => w.length > 2)) {
      out = out.replace(new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'ig'), ' ');
    }
  }
  return out
    .replace(/\b(songs?|music|video|official|lyrics?|audio|mix|playlist|the|a)\b/gi, ' ')
    .replace(/[^a-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferGenres(text) {
  return GENRE_WORDS.filter((g) => hasWord(text, g));
}

/**
 * Build a mix around the VIBE/TOPIC the user searched, not the seed artist.
 * Genre/mood terms come from the search query, the seed's own keywords and a
 * small hint table. Searches are phrased to return individual songs (covers,
 * acoustic versions, singer-songwriter tracks), never hour-long playlists.
 */
export async function buildMix(seed, search, { count = 12, topic = '' } = {}) {
  const title = seed?.title || '';
  const { artist, track } = artistAndTrack(title);
  const seedTokens = artistTokens(artist || seed?.channel || '');

  const info = await videoInfo(seed?.id).catch(() => null);
  const keywords = (info?.keywords || []).map((k) => String(k).trim());
  const hint = ARTIST_GENRES[normName(artist)] || ARTIST_GENRES[normName(seed?.channel || '')] || '';
  const seedText = `${title} ${topic} ${keywords.join(' ')} ${(info?.description || '').slice(0, 1200)}`;
  const genres = [...new Set(inferGenres(`${hint} ${seedText}`))].slice(0, 3);
  let moods = [...new Set(moodsFrom(seedText))].slice(0, 4);
  if (!moods.length) {
    // Derive the texture from the inferred genre/energy instead of always
    // falling back to an acoustic ballad — an unmooded rock/metal/EDM seed
    // should produce a rock/energy-driven mix, not "sad acoustic indie".
    const genreMood = (g = '') => ({
      rock: 'energetic', metal: 'dark', punk: 'energetic', edm: 'energetic', electronic: 'energetic',
      techno: 'energetic', house: 'energetic', ambient: 'calm', jazz: 'mellow', classical: 'mellow',
      folk: 'mellow', blues: 'mellow', soul: 'mellow', 'r&b': 'soulful', disco: 'dance', pop: 'upbeat',
      'hip hop': 'energetic', rap: 'energetic', country: 'mellow', dance: 'upbeat', gospel: 'soulful',
      funk: 'dance', indie: 'mellow', alternative: 'energetic', lofi: 'chill', latin: 'romantic',
    }[String(g).toLowerCase()] || 'mellow');
    moods = [genreMood(genres[0])];
  }

  const vibe = withoutArtist(topic, artist, seed?.channel);
  const vibeTerms = vibe
    .split(/\s+/)
    .filter((w) => w.length > 2 && !hasGenre(w) && !MOOD_WORDS.includes(w))
    .slice(0, 3);

  const cleanKeywords = keywords
    .filter((k) => k.length > 2 && !hasArtistToken(k, seedTokens) && !hasGenre(k))
    .slice(0, 4);

  const queries = [];
  // Infer the seed language from its title/channel AND metadata, so an
  // unmarked Spanish/Tagalog seed does not drift into English songs.
  const detectedLanguage = languageOf(seed, keywords.join(' '));
  const languageHint = detectedLanguage === 'unknown' ? '' : detectedLanguage;
  const add = (value) => {
    const q = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    if (q && !queries.includes(q)) queries.push(q);
  };

  // Mood/texture queries are PRIMARY — they are what make a mellow, sparse
  // seed produce mellow, sparse songs instead of generic chart music.
  // Generic genre queries are a small secondary pool, never the majority.
  for (const mood of moods.slice(0, 3)) {
    if (genres.length) add(`${languageHint} ${mood} ${genres[0]} songs`);
    add(`${languageHint} ${mood} songs lyric video`);
  }
  if (moods.length >= 2) add(`${languageHint} ${moods[0]} ${moods[1]} songs`);
  for (const genre of genres.slice(0, 2)) {
    add(`${languageHint} ${genre} songs lyric video`);
  }
  for (const term of vibeTerms) add(`${languageHint} ${term} songs`);
  add(`${languageHint} singer songwriter songs`);
  add(`${languageHint} acoustic indie songs`);
  for (const keyword of cleanKeywords.slice(0, 1)) add(`${languageHint} ${keyword} songs`);

  // Only non-English seeds need track-cover queries to stay in language;
  // languageOf() now returns 'unknown' for unmarked seeds, so use the hint.
  if (track && detectedLanguage !== 'unknown' && detectedLanguage !== 'english') {
    add(`${languageHint} ${track} acoustic cover`);
    add(`${languageHint} ${track} cover`);
  }
  if (!queries.length) {
    add(`${languageHint} indie pop songs`);
    add(`${languageHint} sad indie songs`);
  }

  const settled = await Promise.allSettled(queries.map((q) => search(q)));
  const pool = [];
  for (const result of settled) {
    if (result.status !== 'fulfilled') continue;
    for (const v of (result.value?.videos || [])) pool.push(v);
  }
  // Rank by how closely each candidate matches the seed's own mood/texture.
  pool.sort(
    (a, b) =>
      songScore(a) - vibeScore(a, moods) - (songScore(b) - vibeScore(b, moods))
  );
  // Pass the metadata-derived language so dedupe doesn't re-detect from the
  // title alone and then discard the very on-language results we just sought.
  return dedupeTracks(
    pool, title, count, 1, seed, Math.max(2, Math.floor(count / 5)), detectedLanguage
  );
}
