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

function stripJsonFence(text) {
  const s = String(text || '').trim();
  const fenced = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1].trim() : s;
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

  const prompt = `Kamu adalah guru bahasa Jepang untuk pelajar Indonesia.
Tugas: ekstrak maksimal ${maxCards} kosakata atau frasa berguna dari transkrip video YouTube berikut (judul: "${title || '-'}").
Target level: ${level}.

Aturan:
1. Prioritaskan kosakata/ungkapan penting yang benar-benar muncul dalam transkrip.
2. Field "jp" wajib berupa bentuk kamus/dasar (tanpa な di akhir untuk kata sifat-na, misal 食べる, 帰る, 勉強する, 暑い, 便利).
3. Field "surface": jika di transkrip kata tersebut muncul dalam bentuk perubahan/konjugasi (misal 食べちゃった, 飲めない, 寒かった, 帰りました, 便利だった), tulis bentuk persisnya dari transkrip. Jika sama persis dengan "jp", isi "".
4. Field "surfaceNote": penjelasan sangat singkat bentuk "surface" dalam bahasa Indonesia (misal "bentuk kasual lampau dari てしまう", "bentuk potensial negatif", "bentuk sopan lampau"). Jika "surface" kosong, isi "".
5. Field "reading" wajib hiragana atau katakana murni dari bentuk "jp" (tanpa kanji, tanpa spasi, tanpa tanda baca).
6. Field "id" adalah arti bahasa Indonesia yang ringkas, natural, dan akurat.
7. Field "pos" gunakan salah satu: "kata benda", "kata kerja", "kata sifat-i", "kata sifat-na", "keterangan", "ungkapan", "partikel".
8. Field "group" WAJIB diisi salah satu nilai persis ini agar tabel perubahan/konjugasi dihitung akurat:
   - "godan": kata kerja grup 1 / 五段 (mis. 飲む, 買う, 帰る, 知る, 走る, 入る, 切る, 話す, 待つ, 泳ぐ, 書く, 死ぬ, 遊ぶ)
   - "ichidan": kata kerja grup 2 / 一段 (mis. 食べる, 見る, 起きる, 寝る, 疲れる, 教える, 開ける, 借りる)
   - "suru": kata kerja する dan gabungan 〜する (mis. する, 勉強する, 確認する, 予約する)
   - "kuru": kata kerja 来る/くる dan gabungan 〜て来る/〜てくる (mis. 来る, 持ってくる) — BUKAN kata godan berakhiran くる seperti 作る/送る
   - "iku": 行く/いく dan gabungan 〜て行く/〜ていく (karena bentuk て-nya 行って)
   - "aru": khusus ある / 有る / 在る (karena negatifnya ない)
   - "keigo-aru": いらっしゃる, おっしゃる, くださる, なさる, ござる
   - "i-adj": kata sifat-i biasa (mis. 暑い, 美味しい, 高い, 可愛い)
   - "i-adj-ii": khusus いい dan gabungan 〜いい yang berubah jadi よ- (mis. いい, かっこいい, 頭がいい) — BUKAN 可愛い
   - "na-adj": kata sifat-na (mis. 便利, 大丈夫, 静か, 綺麗, 嫌い, 有名)
   - "none": kata benda, keterangan, partikel, ungkapan
9. Hindari kata duplikat dan partikel tunggal dasar kecuali membentuk ungkapan penting.
10. "exampleJp" utamakan kalimat asli singkat dari transkrip, disertai "exampleReading" (hiragana/katakana) dan "exampleId" (terjemahan Indonesia).
11. Jika baris transkrip memiliki penanda waktu [mm:ss], isi "timestamp" dalam detik (integer). Jika tidak ada, isi null.
12. Balas HANYA JSON valid dengan struktur:
{
  "title": "judul singkat opsional",
  "cards": [
    {
      "jp": "食べる",
      "reading": "たべる",
      "romaji": "taberu",
      "id": "makan",
      "pos": "kata kerja",
      "group": "ichidan",
      "surface": "食べちゃった",
      "surfaceNote": "bentuk kasual lampau dari てしまう (sudah terlanjur makan)",
      "level": "N5",
      "exampleJp": "全部食べちゃった。",
      "exampleReading": "ぜんぶ たべちゃった。",
      "exampleId": "Sudah terlanjur kumakan semua.",
      "timestamp": 12
    }
  ]
}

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

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts
      .filter((p) => typeof p?.text === 'string' && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();

    if (!text) {
      return res.status(502).json({
        ok: false,
        error: 'Gemini tidak mengembalikan teks JSON. Coba kurangi panjang transkrip atau ulangi.'
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(stripJsonFence(text));
    } catch {
      return res.status(502).json({
        ok: false,
        error: 'Format JSON dari AI tidak terbaca. Silakan coba klik buat flashcard lagi.'
      });
    }

    const rawCards = Array.isArray(parsed?.cards) ? parsed.cards : Array.isArray(parsed) ? parsed : [];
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
      title: String(parsed?.title || title || '').trim(),
      model,
      cards
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: `Terjadi kendala server saat membuat flashcard: ${err?.message || 'Unknown error'}`
    });
  }
}
