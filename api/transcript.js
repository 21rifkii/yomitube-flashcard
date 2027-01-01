function extractVideoId(input) {
  if (!input || typeof input !== 'string') return null;
  const raw = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;

  try {
    const normalized = raw.startsWith('http') ? raw : `https://${raw}`;
    const url = new URL(normalized);
    const host = url.hostname.replace(/^www\./, '').replace(/^m\./, '');

    if (host === 'youtu.be') {
      const seg = url.pathname.split('/').filter(Boolean)[0];
      if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) return seg;
    }

    if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;

      const parts = url.pathname.split('/').filter(Boolean);
      const markerIdx = parts.findIndex((p) => ['shorts', 'embed', 'live', 'v'].includes(p));
      if (markerIdx !== -1 && parts[markerIdx + 1] && /^[a-zA-Z0-9_-]{11}$/.test(parts[markerIdx + 1])) {
        return parts[markerIdx + 1];
      }
    }
  } catch {
    // fallback regex below
  }

  const match = raw.match(/(?:v=|youtu\.be\/|shorts\/|embed\/|live\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function decodeEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(parseInt(num, 10)));
}

function extractPlayerResponse(html) {
  const markers = [
    'var ytInitialPlayerResponse = ',
    'ytInitialPlayerResponse = ',
    'window["ytInitialPlayerResponse"] = '
  ];

  for (const marker of markers) {
    const idx = html.indexOf(marker);
    if (idx === -1) continue;
    const start = html.indexOf('{', idx + marker.length);
    if (start === -1) continue;

    let depth = 0;
    let inStr = false;
    let quote = '';
    let escaped = false;

    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === quote) {
          inStr = false;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        inStr = true;
        quote = ch;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            return JSON.parse(html.slice(start, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

function pickCaptionTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const isJa = (t) => /^ja(\b|-)/i.test(t.languageCode || '');
  return (
    tracks.find((t) => isJa(t) && t.kind !== 'asr') ||
    tracks.find((t) => isJa(t)) ||
    tracks.find((t) => t.kind !== 'asr') ||
    tracks[0]
  );
}

function parseCaptionPayload(raw) {
  const segments = [];
  const trimmed = String(raw || '').trim();
  if (!trimmed) return segments;

  try {
    const data = JSON.parse(trimmed);
    if (Array.isArray(data.events)) {
      let lastText = '';
      for (const ev of data.events) {
        if (!Array.isArray(ev.segs)) continue;
        const text = ev.segs
          .map((s) => s.utf8 || '')
          .join('')
          .replace(/\s+/g, ' ')
          .trim();
        if (!text || text === lastText) continue;
        lastText = text;
        segments.push({
          start: Math.max(0, Math.floor((ev.tStartMs || 0) / 1000)),
          text
        });
      }
      return segments;
    }
  } catch {
    // parse as XML
  }

  let lastText = '';
  const textRegex = /<text[^>]*start="([^"]+)"[^>]*>([\s\S]*?)<\/text>/g;
  let match;
  while ((match = textRegex.exec(trimmed)) !== null) {
    const text = decodeEntities(match[2]).replace(/\s+/g, ' ').trim();
    if (!text || text === lastText) continue;
    lastText = text;
    segments.push({
      start: Math.max(0, Math.floor(parseFloat(match[1]) || 0)),
      text
    });
  }
  if (segments.length > 0) return segments;

  const pRegex = /<p[^>]*t="(\d+)"[^>]*>([\s\S]*?)<\/p>/g;
  while ((match = pRegex.exec(trimmed)) !== null) {
    const stripped = match[2].replace(/<[^>]+>/g, '');
    const text = decodeEntities(stripped).replace(/\s+/g, ' ').trim();
    if (!text || text === lastText) continue;
    lastText = text;
    segments.push({
      start: Math.max(0, Math.floor((parseInt(match[1], 10) || 0) / 1000)),
      text
    });
  }
  return segments;
}

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

async function fetchOembed(videoId) {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetchWithTimeout(url, {}, 5000);
    if (!res.ok) return { title: '', author: '' };
    const data = await res.json();
    return {
      title: data.title || '',
      author: data.author_name || ''
    };
  } catch {
    return { title: '', author: '' };
  }
}

async function getPlayerDataViaInnertube(videoId) {
  try {
    const res = await fetchWithTimeout(
      'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip'
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'ANDROID',
              clientVersion: '20.10.38',
              hl: 'ja',
              gl: 'JP'
            }
          },
          videoId
        })
      },
      8000
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getPlayerDataViaWatchPage(videoId) {
  try {
    const res = await fetchWithTimeout(
      `https://www.youtube.com/watch?v=${videoId}&hl=ja`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
        }
      },
      8000
    );
    if (!res.ok) return null;
    const html = await res.text();
    return extractPlayerResponse(html);
  } catch {
    return null;
  }
}

async function downloadCaptionTrack(baseUrl) {
  const candidates = [];
  try {
    const u = new URL(baseUrl);
    u.searchParams.set('fmt', 'json3');
    candidates.push(u.toString());
  } catch {
    // ignore URL parse error
  }
  candidates.push(baseUrl);

  for (const url of candidates) {
    try {
      const res = await fetchWithTimeout(
        url,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        },
        8000
      );
      if (!res.ok) continue;
      const raw = await res.text();
      const segs = parseCaptionPayload(raw);
      if (segs.length > 0) return segs;
    } catch {
      // try next candidate
    }
  }
  return [];
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method tidak diizinkan.' });
  }

  let rawUrl = '';
  if (req.method === 'GET') {
    rawUrl = String(req.query?.url || '');
  } else {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = {};
      }
    }
    rawUrl = String(body?.url || '');
  }

  const videoId = extractVideoId(rawUrl);
  if (!videoId) {
    return res.status(400).json({
      ok: false,
      error: 'Link YouTube tidak valid. Pastikan memakai URL video atau Shorts YouTube.'
    });
  }

  const oembed = await fetchOembed(videoId);
  let title = oembed.title;
  let author = oembed.author;

  const sources = [getPlayerDataViaInnertube, getPlayerDataViaWatchPage];
  for (const loadSource of sources) {
    const player = await loadSource(videoId);
    if (!player) continue;

    if (!title && player.videoDetails?.title) title = player.videoDetails.title;
    if (!author && player.videoDetails?.author) author = player.videoDetails.author;

    const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const track = pickCaptionTrack(tracks);
    if (!track || !track.baseUrl) continue;

    const segments = await downloadCaptionTrack(track.baseUrl);
    if (segments.length > 0) {
      let transcript = segments.map((s) => `[${formatTime(s.start)}] ${s.text}`).join('\n');
      if (transcript.length > 40000) {
        transcript = transcript.slice(0, 40000);
      }
      return res.status(200).json({
        ok: true,
        videoId,
        title: title || `Video ${videoId}`,
        author: author || '',
        trackLang: track.languageCode || 'ja',
        isAuto: track.kind === 'asr',
        segmentCount: segments.length,
        transcript
      });
    }
  }

  return res.status(200).json({
    ok: false,
    needsManual: true,
    videoId,
    title: title || `Video ${videoId}`,
    author: author || '',
    error:
      'Subtitle otomatis tidak bisa ditarik dari server cloud atau video belum memiliki subtitle. Silakan salin transkrip manual dari YouTube lalu tempel di kolom bawah.'
  });
}