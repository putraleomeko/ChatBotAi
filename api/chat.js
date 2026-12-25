module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-custom-api-key');
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method tidak diizinkan. Gunakan POST.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json({ error: 'Format JSON tidak valid.' });
    }
  }

  const customKey = String(req.headers['x-custom-api-key'] || '').trim();
  const apiKey = customKey || String(process.env.COARENA_API_KEY || '').trim();

  if (!apiKey) {
    return res.status(401).json({
      error:
        'COARENA_API_KEY belum diatur. Tambahkan di Vercel > Settings > Environment Variables, atau isi API Key di menu Pengaturan web.'
    });
  }

  const {
    model = 'gpt-6-1-sol',
    messages,
    stream = true
  } = body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'Pesan (messages) tidak boleh kosong.' });
  }

  const cleanModel = String(model).trim() || 'gpt-6-1-sol';
  const controller = new AbortController();

  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const upstream = await fetch('https://coarena.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: cleanModel,
        messages,
        stream: Boolean(stream)
      }),
      signal: controller.signal
    });

    if (!upstream.ok) {
      const errText = await upstream.text();
      let message = errText || `Error dari Coarena (HTTP ${upstream.status})`;
      try {
        const parsed = JSON.parse(errText);
        message = parsed.error?.message || parsed.message || message;
      } catch {}
      return res.status(upstream.status).json({ error: message });
    }

    const contentType = upstream.headers.get('content-type') || '';

    if (stream && contentType.includes('text/event-stream') && upstream.body) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();

      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.writableEnded) {
            res.write(Buffer.from(value));
          }
        }
      } catch (err) {
        if (err.name !== 'AbortError') {
          if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ error: { message: err.message } })}\n\n`);
          }
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    const dataText = await upstream.text();
    res.setHeader('Content-Type', contentType || 'application/json; charset=utf-8');
    return res.status(200).send(dataText);
  } catch (err) {
    if (err.name === 'AbortError') {
      if (!res.writableEnded) return res.end();
      return;
    }
    return res.status(500).json({
      error: `Gagal terhubung ke Coarena API: ${err.message}`
    });
  }
};
