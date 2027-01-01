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

  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();

  const prompt = `Kamu adalah guru bahasa Jepang untuk pelajar Indonesia.
Tugas: ekstrak maksimal ${maxCards} kosakata atau frasa berguna dari transkrip video YouTube berikut (judul: "${title || '-'}").
Target level: ${level}.

Aturan:
1. Prioritaskan kosakata/ungkapan penting yang benar-benar muncul dalam transkrip. Jika transkrip berbahasa non-Jepang, tetap ekstrak kata/ungkapan inti dalam bentuk Jepang yang alami sesuai konteks.
2. Untuk kata kerja dan kata sifat, utamakan bentuk kamus/dasar yang mudah dipelajari (misal 食べる, 暑い, 便利).
3. Hindari kata duplikat dan partikel tunggal dasar kecuali membentuk ungkapan penting.
4. "reading" wajib hiragana atau katakana saja (tanpa kanji).
5. "id" adalah arti bahasa Indonesia yang ringkas, natural, dan akurat.
6. "pos" gunakan salah satu: "kata benda", "kata kerja", "kata sifat-i", "kata sifat-na", "keterangan", "ungkapan", "partikel".
7. "exampleJp" utamakan kalimat asli singkat dari transkrip, disertai "exampleReading" (hiragana/katakana) dan "exampleId" (terjemahan Indonesia).
8. Jika baris transkrip memiliki penanda waktu [mm:ss], isi "timestamp" dalam detik (integer). Jika tidak ada, isi null.
9. Balas HANYA JSON valid dengan struktur:
{
  "title": "judul singkat opsional",
  "cards": [
    {
      "jp": "食べる",
      "reading": "たべる",
      "romaji": "taberu",
      "id": "makan",
      "pos": "kata kerja",
      "level": "N5",
      "exampleJp": "毎日ごはんを食べます。",
      "exampleReading": "まいにち ごはんを たべます。",
      "exampleId": "Setiap hari makan nasi.",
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
          temperature: 0.25,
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

      cards.push({
        jp,
        reading: String(item?.reading || jp).trim(),
        romaji: String(item?.romaji || '').trim(),
        id: meaning,
        pos: String(item?.pos || 'ungkapan').trim().toLowerCase(),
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