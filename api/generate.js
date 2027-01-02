 const VALID_GROUPS = new Set([
  'godan',
  'ichidan',
  'suru',
  'kuru',
  'iku',
  'aru',
  'keigo-aru',
  'i-adj',
  'i-adj-ii',
  'na-adj',
  'none'
]);

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (match) return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
    const num = parseInt(value, 10);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  return null;
}

function escapeControlCharsInStrings(input) {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inStr) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      out += ch;
      if (ch === '"') inStr = true;
    }
  }
  return out;
}

function tryParseJson(candidate) {
  const s = String(candidate || '').trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    // coba versi yang sudah dibersihkan
  }
  try {
    const cleaned = escapeControlCharsInStrings(s).replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function parseAiJson(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;

  let parsed = tryParseJson(s);
  if (parsed) return parsed;

  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    parsed = tryParseJson(fenced[1]);
    if (parsed) return parsed;
  }

  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    parsed = tryParseJson(s.slice(firstBrace, lastBrace + 1));
    if (parsed) return parsed;
  }

  const firstBracket = s.indexOf('[');
  const lastBracket = s.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    parsed = tryParseJson(s.slice(firstBracket, lastBracket + 1));
    if (parsed) return parsed;
  }

  return null;
}

function salvageCardsFromPartialJson(raw) {
  const s = escapeControlCharsInStrings(String(raw || ''));
  const cardsKeyIdx = s.search(/"cards"\s*:\s*\[/);
  const arrStart = cardsKeyIdx !== -1 ? s.indexOf('[', cardsKeyIdx) : s.indexOf('[');
  if (arrStart === -1) return [];

  const results = [];
  let inStr = false;
  let escaped = false;
  let objStart = -1;
  let depth = 0;

  for (let i = arrStart + 1; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }

    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && objStart !== -1) {
          const rawChunk = s.slice(objStart, i + 1);
          try {
            const obj = JSON.parse(rawChunk);
            if (obj && typeof obj === 'object') results.push(obj);
          } catch {
            try {
              const obj = JSON.parse(rawChunk.replace(/,\s*([}\]])/g, '$1'));
              if (obj && typeof obj === 'object') results.push(obj);
            } catch {
              // lewati satu objek kartu yang rusak
            }
          }
          objStart = -1;
        }
      }
    } else if (ch === ']' && depth === 0) {
      break;
    }
  }

  return results;
}

function extractTitleFromRaw(raw) {
  const match = String(raw || '').match(/"title"\s*:\s*"([^"]*)"/);
  return match ? match[1].trim() : '';
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Gunakan method POST.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({
      ok: false,
      error:
        'GEMINI_API_KEY belum disetel di Environment Variables Vercel. Tambahkan key dulu lalu Redeploy.'
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }

  const transcript = String(body?.transcript || '').trim();
  if (transcript.length < 10) {
    return res.status(400).json({
      ok: false,
      error: 'Transkrip terlalu pendek. Tempel minimal beberapa kalimat bahasa Jepang.'
    });
  }

  const title = String(body?.title || '').trim().slice(0, 120);
  const rawMax = parseInt(body?.maxCards, 10);
  const maxCards = Number.isFinite(rawMax) ? Math.min(60, Math.max(5, rawMax)) : 30;
  const level = String(body?.level || 'Semua level').trim().slice(0, 40);
  const trimmedTranscript = transcript.slice(0, 18000);

  const model = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();

  const prompt = `Kamu guru bahasa Jepang untuk pelajar Indonesia.
Ekstrak maksimal ${maxCards} kosakata/frasa berguna dari transkrip video YouTube berikut (judul: "${title || '-'}").
Target level: ${level}.

Aturan:
1. Prioritaskan kata/ungkapan penting yang benar-benar muncul di transkrip.
2. "jp": bentuk kamus/dasar (tanpa な di akhir untuk sifat-na, mis. 食べる, 帰る, 勉強する, 暑い, 便利).
3. "surface": bentuk persis di transkrip jika terkonjugasi (mis. 食べちゃった, 飲めない). Jika sama dengan "jp", isi "".
4. "surfaceNote": penjelasan sangat singkat bentuk "surface" dalam bahasa Indonesia (maks 8 kata). Jika "surface" kosong, isi "".
5. "reading": hiragana/katakana murni dari "jp" (tanpa kanji/spasi).
6. "id": arti bahasa Indonesia ringkas dan akurat.
7. "pos": salah satu dari "kata benda", "kata kerja", "kata sifat-i", "kata sifat-na", "keterangan", "ungkapan", "partikel".
8. "group": wajib salah satu nilai persis: "godan", "ichidan", "suru", "kuru", "iku", "aru", "keigo-aru", "i-adj", "i-adj-ii", "na-adj", "none".
   - "godan": G1 (飲む, 買う, 帰る, 知る, 走る, 入る, 切る, 作る, 話す, 待つ, 書く, 泳ぐ, 遊ぶ)
   - "ichidan": G2 (食べる, 見る, 起きる, 寝る, 疲れる, 教える)
   - "suru": する / 〜する
   - "kuru": 来る / 〜て来る (bukan 作る/送る)
   - "iku": 行く / 〜て行く
   - "aru": khusus ある
   - "keigo-aru": いらっしゃる, おっしゃる, くださる, なさる, ござる
   - "i-adj": sifat-い biasa (termasuk 可愛い)
   - "i-adj-ii": khusus いい / 〜いい (jadi よ-)
   - "na-adj": sifat-な
   - "none": kata benda, keterangan, partikel, ungkapan
9. Hindari duplikat. Buat "exampleJp" sangat singkat (1 kalimat pendek dari transkrip), sertakan "exampleReading" dan "exampleId". Jangan memakai tanda kutip ganda (") di dalam isi teks.
10. "timestamp": integer detik dari penanda [mm:ss] bila ada, selain itu null.
11. Balas HANYA JSON valid yang ringkas (minified satu baris, tanpa markdown):
{"title":"judul singkat","cards":[{"jp":"食べる","reading":"たべる","romaji":"taberu","id":"makan","pos":"kata kerja","group":"ichidan","surface":"食べちゃった","surfaceNote":"kasual lampau てしまう","level":"N5","exampleJp":"全部食べちゃった。","exampleReading":"ぜんぶ たべちゃった。","exampleId":"Sudah terlanjur kumakan semua.","timestamp":12}]}

TRANSKRIP:
${trimmedTranscript}`;

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const geminiRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json'
        }
      })
    });

    const data = await geminiRes.json().catch(() => ({}));
    if (!geminiRes.ok) {
      const upstream = data?.error?.message || `HTTP ${geminiRes.status}`;
      const hint =
        geminiRes.status === 404
          ? ` (Model "${model}" tidak ditemukan. Cek nilai GEMINI_MODEL di Environment Variables Vercel.)`
          : '';
      return res.status(geminiRes.status >= 400 && geminiRes.status < 600 ? geminiRes.status : 502).json({
        ok: false,
        error: `Gagal memanggil Gemini API: ${upstream}${hint}`
      });
    }

    const candidate = data?.candidates?.[0];
    const finishReason = candidate?.finishReason || '';
    const parts = candidate?.content?.parts || [];
    const text = parts
      .filter((p) => typeof p?.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();

    if (!text) {
      return res.status(502).json({
        ok: false,
        error: `Gemini tidak mengembalikan teks JSON (${finishReason || 'KOSONG'}). Coba kurangi Maks. Kosakata atau panjang transkrip.`
      });
    }

    const parsed = parseAiJson(text);
    let rawCards = [];
    let salvaged = false;

    if (parsed) {
      rawCards = Array.isArray(parsed?.cards) ? parsed.cards : Array.isArray(parsed) ? parsed : [];
    } else {
      rawCards = salvageCardsFromPartialJson(text);
      if (rawCards.length > 0) {
        salvaged = true;
      }
    }

    if (rawCards.length === 0) {
      const snippet = text.replace(/\s+/g, ' ').slice(0, 220);
      return res.status(502).json({
        ok: false,
        error: `Format JSON dari AI tidak terbaca (${finishReason || 'NO_REASON'}). Cuplikan: ${snippet}`
      });
    }

    const seen = new Set();
    const cards = [];

    for (const item of rawCards) {
      const jp = String(item?.jp || '').trim();
      const meaning = String(item?.id || item?.meaning || '').trim();
      if (!jp || !meaning) continue;

      const key = jp.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const rawGroup = String(item?.group || '').trim().toLowerCase();
      const group = VALID_GROUPS.has(rawGroup) ? rawGroup : '';
      const rawSurface = String(item?.surface || '').trim();
      const surface = rawSurface && rawSurface !== jp ? rawSurface : '';
      const surfaceNote = surface ? String(item?.surfaceNote || '').trim() : '';

      cards.push({
        jp,
        reading: String(item?.reading || jp).trim(),
        romaji: String(item?.romaji || '').trim(),
        id: meaning,
        pos: String(item?.pos || 'ungkapan').trim().toLowerCase(),
        group,
        surface,
        surfaceNote,
        level: String(item?.level || 'Harian').trim(),
        exampleJp: String(item?.exampleJp || '').trim(),
        exampleReading: String(item?.exampleReading || '').trim(),
        exampleId: String(item?.exampleId || '').trim(),
        timestamp: parseTimestamp(item?.timestamp)
      });
    }

    if (cards.length === 0) {
      return res.status(502).json({
        ok: false,
        error: 'Tidak ada kartu kosakata valid yang berhasil diekstrak dari transkrip.'
      });
    }

    return res.status(200).json({
      ok: true,
      title: String(parsed?.title || extractTitleFromRaw(text) || title || '').trim(),
      model,
      truncated: salvaged || finishReason === 'MAX_TOKENS',
      cards
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: `Terjadi kendala server saat membuat flashcard: ${err?.message || 'Unknown error'}`
    });
  }
}
