(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n) => Number(n || 0).toLocaleString('tr-TR');
  const dt = (s) => (s ? new Date(s).toLocaleString('tr-TR') : '—');
  const pct = (x) => (x * 100).toFixed(1).replace('.', ',') + '%';
  const nullInt = (v) => (v === '' || v == null ? null : parseInt(v, 10));
  const root = $('#app');
  let user = null;

  const tokens = {
    get access() { return localStorage.getItem('at'); },
    get refresh() { return localStorage.getItem('rt'); },
    set(t) { localStorage.setItem('at', t.accessToken); localStorage.setItem('rt', t.refreshToken); },
    clear() { localStorage.removeItem('at'); localStorage.removeItem('rt'); },
  };

  function toast(msg, bad) {
    const el = document.createElement('div');
    el.className = 'toast' + (bad ? ' bad' : '');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), 4500);
  }

  let refreshing = null;
  function refreshTokens() {
    if (!tokens.refresh) return Promise.resolve(false);
    if (!refreshing) {
      refreshing = fetch('/api/v1/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: tokens.refresh }) })
        .then(async (r) => { if (!r.ok) return false; tokens.set(await r.json()); return true; })
        .catch(() => false)
        .finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function api(path, opts) {
    const o = opts || {};
    const res = await fetch('/api/v1' + path, {
      method: o.method || 'GET',
      headers: Object.assign({}, o.body ? { 'Content-Type': 'application/json' } : {}, tokens.access ? { Authorization: 'Bearer ' + tokens.access } : {}),
      body: o.body ? JSON.stringify(o.body) : undefined,
    });
    if (res.status === 401 && !o.noRetry && !path.startsWith('/auth/')) {
      if (await refreshTokens()) return api(path, Object.assign({}, o, { noRetry: true }));
      signOut(); throw new Error('Oturum süresi doldu');
    }
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const e = new Error((data && data.error && data.error.message) || res.statusText);
      e.details = data && data.error && data.error.details;
      throw e;
    }
    return data;
  }

  const errText = (e) => e.message + (e.details ? ': ' + e.details.map((d) => (d.path ? d.path + ' ' : '') + d.message).join('; ') : '');
  const act = (fn) => async (ev) => { ev.preventDefault(); try { await fn(ev); } catch (e) { toast(errText(e), true); } };

  function signOut() {
    const rt = tokens.refresh;
    if (rt) fetch('/api/v1/auth/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: rt }) }).catch(() => {});
    tokens.clear(); user = null; location.hash = '#/'; route();
  }

  function shell(inner) {
    root.innerHTML = `<header class="top"><a class="brand" href="#/">API Console</a>
      <nav><a href="/docs" target="_blank" rel="noopener">Platform API</a><span>${esc(user && user.email)}</span><button class="ghost small" id="out">Çıkış yap</button></nav></header>
      <main>${inner}</main>`;
    $('#out').onclick = signOut;
  }

  // ---------- auth ----------
  function authView(mode) {
    const reg = mode === 'register';
    root.innerHTML = `<div class="auth"><h1>${reg ? 'Hesap oluştur' : 'Giriş yap'}</h1>
      <p class="sub">API'lerini yayınla, anahtarları ve limitleri yönet.</p>
      <form id="f" class="panel">
        ${reg ? '<div class="field"><label for="n">Ad</label><input id="n" required maxlength="80" autocomplete="name"></div>' : ''}
        <div class="field"><label for="e">E-posta</label><input id="e" type="email" required autocomplete="email"></div>
        <div class="field"><label for="p">Parola${reg ? ' (en az 8 karakter)' : ''}</label><input id="p" type="password" required minlength="${reg ? 8 : 1}" autocomplete="${reg ? 'new-password' : 'current-password'}"></div>
        <p class="err" id="er"></p>
        <button style="width:100%">${reg ? 'Hesap oluştur' : 'Giriş yap'}</button>
      </form>
      <p class="sub" style="margin-top:14px">${reg ? 'Hesabın var mı? <a href="#/login">Giriş yap</a>' : 'Hesabın yok mu? <a href="#/register">Hesap oluştur</a>'}</p></div>`;
    $('#f').onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        const body = { email: $('#e').value, password: $('#p').value };
        if (reg) body.name = $('#n').value;
        const r = await api(reg ? '/auth/register' : '/auth/login', { method: 'POST', body, noRetry: true });
        tokens.set(r); user = r.user; location.hash = '#/'; route();
      } catch (e) { $('#er').textContent = errText(e); }
    };
  }

  // ---------- API list ----------
  async function listView() {
    shell('<p class="sub">Yükleniyor…</p>');
    const [list, ov] = await Promise.all([api('/apis'), api('/stats/overview?range=24h')]);
    const usage = Object.fromEntries(ov.apis.map((a) => [a.id, a]));
    shell(`<div class="row spread"><div><h1>API'lerin</h1><p class="sub">Son 24 saat: ${fmt(ov.totals.requests)} istek, hata oranı ${pct(ov.totals.errorRate)}</p></div></div>
      <div class="panel scroll">${list.data.length ? `<table><thead><tr><th>Ad</th><th>Durum</th><th class="num">İstek (24s)</th><th class="num">Hata</th><th class="num">Ort. gecikme</th><th class="num">Aktif anahtar</th></tr></thead><tbody>
        ${list.data.map((a) => { const u = usage[a.id] || {}; return `<tr><td><a href="#/api/${a.id}"><b>${esc(a.name)}</b></a><br><span class="mono" style="color:var(--muted)">/gateway/${esc(a.slug)}</span></td>
          <td><span class="pill ${a.status}">${a.status === 'active' ? 'aktif' : 'durdu'}</span></td><td class="num">${fmt(u.requests)}</td><td class="num">${fmt(u.errors)}</td><td class="num">${fmt(u.avgLatencyMs)} ms</td><td class="num">${a.keyCount}</td></tr>`; }).join('')}
        </tbody></table>` : '<div class="empty">Henüz API yok. Aşağıdan ilkini oluştur.</div>'}</div>
      <h2>Yeni API</h2><form id="f" class="panel">${apiFields({})}<button>API oluştur</button></form>`);
    $('#f').onsubmit = act(async () => {
      const a = await api('/apis', { method: 'POST', body: readApi() });
      toast('API oluşturuldu'); location.hash = '#/api/' + a.id;
    });
  }

  function apiFields(a) {
    const v = (x, d) => esc(x == null ? (d == null ? '' : d) : x);
    return `<div class="grid">
      <div class="field"><label for="a-name">Ad</label><input id="a-name" required minlength="2" value="${v(a.name)}"></div>
      <div class="field"><label for="a-up">Upstream URL</label><input id="a-up" required placeholder="https://api.example.com/v1" value="${v(a.upstreamUrl)}"></div>
      <div class="field"><label for="a-ver">Sürüm</label><input id="a-ver" value="${v(a.version, '1.0.0')}"></div>
      <div class="field"><label for="a-rl">İstek limiti (dakika başına)</label><input id="a-rl" type="number" min="1" required value="${v(a.rateLimitPerMinute, 60)}"></div>
      <div class="field"><label for="a-dq">Günlük kota (boş = sınırsız)</label><input id="a-dq" type="number" min="1" value="${v(a.dailyQuota)}"></div>
      <div class="field"><label for="a-mq">Aylık kota (boş = sınırsız)</label><input id="a-mq" type="number" min="1" value="${v(a.monthlyQuota)}"></div>
      <div class="field"><label for="a-to">Upstream zaman aşımı (ms)</label><input id="a-to" type="number" min="500" max="60000" value="${v(a.timeoutMs, 15000)}"></div>
      <div class="field"><label for="a-pub">Dokümantasyon</label><select id="a-pub"><option value="1" ${a.isDocsPublic === false ? '' : 'selected'}>Herkese açık</option><option value="0" ${a.isDocsPublic === false ? 'selected' : ''}>Gizli</option></select></div>
    </div><div class="field"><label for="a-desc">Açıklama</label><textarea id="a-desc" style="font-family:var(--sans)">${v(a.description)}</textarea></div>`;
  }
  const readApi = () => ({
    name: $('#a-name').value, upstreamUrl: $('#a-up').value, version: $('#a-ver').value || '1.0.0',
    rateLimitPerMinute: parseInt($('#a-rl').value, 10), dailyQuota: nullInt($('#a-dq').value), monthlyQuota: nullInt($('#a-mq').value),
    timeoutMs: parseInt($('#a-to').value, 10), isDocsPublic: $('#a-pub').value === '1', description: $('#a-desc').value,
  });

  // ---------- API detail ----------
  const TABS = [['overview', 'Genel bakış'], ['keys', 'Anahtarlar'], ['endpoints', 'Dokümantasyon'], ['logs', 'İstek logları'], ['errors', 'Hatalar'], ['settings', 'Ayarlar']];

  async function apiView(id, tab) {
    shell('<p class="sub">Yükleniyor…</p>');
    const a = await api('/apis/' + id);
    const head = `<div class="row spread"><div><h1>${esc(a.name)} <span class="pill ${a.status}">${a.status === 'active' ? 'aktif' : 'durdu'}</span></h1>
      <p class="sub">Gateway: <code>${esc(a.gatewayUrl)}</code></p></div>
      <div class="row">${a.docsUrl ? `<a class="btn ghost small" href="${esc(a.docsUrl)}" target="_blank" rel="noopener">Dokümantasyonu aç</a>` : ''}
      <button class="ghost small" id="toggle">${a.status === 'active' ? 'Duraklat' : 'Etkinleştir'}</button></div></div>
      <nav class="tabs">${TABS.map(([k, l]) => `<a href="#/api/${id}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav><div id="tab"></div>`;
    shell(head);
    $('#toggle').onclick = act(async () => {
      await api('/apis/' + id, { method: 'PATCH', body: { status: a.status === 'active' ? 'paused' : 'active' } });
      apiView(id, tab);
    });
    const views = { overview, keys, endpoints, logs, errors, settings };
    await (views[tab] || overview)(a);
  }

  async function overview(a, range) {
    range = range || window.__range || '24h';
    const s = await api(`/apis/${a.id}/stats?range=${range}`);
    const m = s.summary;
    $('#tab').innerHTML = `<div class="row spread" style="margin-bottom:12px"><span class="sub" style="margin:0">Limit: ${fmt(a.rateLimitPerMinute)}/dk${a.dailyQuota ? ', ' + fmt(a.dailyQuota) + '/gün' : ''}${a.monthlyQuota ? ', ' + fmt(a.monthlyQuota) + '/ay' : ''}</span>
      <select id="range" style="width:auto">${[['1h', 'Son 1 saat'], ['24h', 'Son 24 saat'], ['7d', 'Son 7 gün'], ['30d', 'Son 30 gün']].map(([k, l]) => `<option value="${k}" ${k === range ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="stats"><div class="stat"><b>${fmt(m.total)}</b><span>istek</span></div><div class="stat"><b>${pct(m.errorRate)}</b><span>hata oranı</span></div>
      <div class="stat"><b>${fmt(m.avgLatencyMs)} ms</b><span>ort. gecikme</span></div><div class="stat"><b>${fmt(m.p95LatencyMs)} ms</b><span>p95 gecikme</span></div>
      <div class="stat"><b>${fmt(m.rateLimited)}</b><span>limite takılan (429)</span></div></div>
      <div class="panel" style="margin-top:14px">${chart(s.timeseries, s.bucket)}</div>
      <div class="grid" style="margin-top:14px;align-items:start">
        <div class="panel scroll"><b>En çok kullanılan endpoint'ler</b>${s.topEndpoints.length ? `<table><tbody>${s.topEndpoints.map((e) => `<tr><td><span class="m-${esc(e.method)} mono">${esc(e.method)}</span> <span class="mono">${esc(e.path)}</span></td><td class="num">${fmt(e.requests)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Veri yok</div>'}</div>
        <div class="panel scroll"><b>Durum kodları</b>${s.statusCodes.length ? `<table><tbody>${s.statusCodes.map((c) => `<tr><td><span class="pill s${String(c.statusCode)[0]}">${c.statusCode}</span></td><td class="num">${fmt(c.count)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Veri yok</div>'}</div>
        <div class="panel scroll"><b>En aktif anahtarlar</b>${s.topKeys.length ? `<table><tbody>${s.topKeys.map((k) => `<tr><td>${esc(k.name)} <span class="mono" style="color:var(--muted)">${esc(k.prefix)}</span></td><td class="num">${fmt(k.requests)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Veri yok</div>'}</div>
      </div>`;
    $('#range').onchange = (e) => { window.__range = e.target.value; overview(a, e.target.value).catch((x) => toast(errText(x), true)); };
  }

  function chart(points, bucket) {
    if (!points.length) return '<div class="empty">Veri yok</div>';
    const W = 800, H = 190, pad = 22, max = Math.max(1, ...points.map((p) => p.requests));
    const bw = (W - pad) / points.length;
    const bars = points.map((p, i) => {
      const x = pad + i * bw, h = (p.requests / max) * (H - pad - 8), eh = (p.errors / max) * (H - pad - 8);
      const label = new Date(p.bucket).toLocaleString('tr-TR') + '\n' + p.requests + ' istek, ' + p.errors + ' hata, ' + p.avgLatencyMs + ' ms';
      return `<g><title>${esc(label)}</title><rect class="bar" x="${x + .5}" y="${H - pad - h}" width="${Math.max(1, bw - 1)}" height="${h}"/>${eh ? `<rect class="bar err" x="${x + .5}" y="${H - pad - eh}" width="${Math.max(1, bw - 1)}" height="${eh}"/>` : ''}</g>`;
    }).join('');
    const unit = bucket === 'minute' ? 'dakika' : bucket === 'hour' ? 'saat' : 'gün';
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Zaman içinde istekler"><text x="0" y="10">${max}</text>${bars}
      <text x="${pad}" y="${H - 4}">Her çubuk 1 ${unit}. Kırmızı: hatalı istekler</text></svg>`;
  }

  async function keys(a) {
    const { data } = await api(`/apis/${a.id}/keys`);
    $('#tab').innerHTML = `<div id="secret"></div><div class="panel scroll">${data.length ? `<table><thead><tr><th>Ad</th><th>Durum</th><th class="num">Limit/dk</th><th class="num">Günlük</th><th class="num">Aylık</th><th>Son kullanım</th><th></th></tr></thead><tbody>
      ${data.map((k) => `<tr><td><b>${esc(k.name)}</b><br><span class="mono" style="color:var(--muted)">${esc(k.prefix)}…</span></td><td><span class="pill ${k.status}">${{ active: 'aktif', revoked: 'iptal', expired: 'süresi doldu' }[k.status]}</span></td>
      <td class="num">${k.rateLimitPerMinute || '<span title="API varsayılanı">varsayılan</span>'}</td><td class="num">${k.dailyQuota ? fmt(k.dailyQuota) : '—'}</td><td class="num">${k.monthlyQuota ? fmt(k.monthlyQuota) : '—'}</td><td>${dt(k.lastUsedAt)}</td>
      <td class="row" style="flex-wrap:nowrap">${k.status === 'active' ? `<button class="ghost small" data-rot="${k.id}">Yenile</button><button class="danger small" data-rev="${k.id}">İptal et</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Henüz anahtar yok.</div>'}</div>
      <h2>Yeni anahtar</h2><form id="f" class="panel"><div class="grid">
        <div class="field"><label for="k-n">Ad</label><input id="k-n" required placeholder="mobil-uygulama"></div>
        <div class="field"><label for="k-r">İstek limiti/dk (boş = API varsayılanı)</label><input id="k-r" type="number" min="1"></div>
        <div class="field"><label for="k-d">Günlük kota</label><input id="k-d" type="number" min="1"></div>
        <div class="field"><label for="k-m">Aylık kota</label><input id="k-m" type="number" min="1"></div>
        <div class="field"><label for="k-e">Son kullanma tarihi</label><input id="k-e" type="datetime-local"></div></div><button>Anahtar oluştur</button></form>`;
    const showSecret = (r) => {
      $('#secret').innerHTML = `<div class="panel"><b>Bu anahtarı şimdi kopyala. Bir daha gösterilmeyecek.</b><div class="secret" id="sv">${esc(r.secret)}</div>
        <button class="small" id="cp">Kopyala</button> <span class="sub">Kullanım: <code>curl -H "x-api-key: …" ${esc(a.gatewayUrl)}/</code></span></div>`;
      $('#cp').onclick = () => navigator.clipboard.writeText(r.secret).then(() => toast('Kopyalandı'));
    };
    $('#f').onsubmit = act(async () => {
      const e = $('#k-e').value;
      const r = await api(`/apis/${a.id}/keys`, { method: 'POST', body: { name: $('#k-n').value, rateLimitPerMinute: nullInt($('#k-r').value), dailyQuota: nullInt($('#k-d').value), monthlyQuota: nullInt($('#k-m').value), expiresAt: e ? new Date(e).toISOString() : null } });
      await keys(a); showSecret(r);
    });
    document.querySelectorAll('[data-rev]').forEach((b) => { b.onclick = act(async () => { if (!confirm('Bu anahtar iptal edilsin mi? Kullanan istemciler hemen erişimi kaybeder.')) return; await api('/keys/' + b.dataset.rev, { method: 'DELETE' }); toast('Anahtar iptal edildi'); keys(a); }); });
    document.querySelectorAll('[data-rot]').forEach((b) => { b.onclick = act(async () => { if (!confirm('Anahtar yenilensin mi? Eski anahtar iptal edilir.')) return; const r = await api(`/keys/${b.dataset.rot}/rotate`, { method: 'POST' }); await keys(a); showSecret(r); }); });
  }

  async function endpoints(a) {
    const { data } = await api(`/apis/${a.id}/endpoints`);
    $('#tab').innerHTML = `<p class="sub">Burada tanımladığın endpoint'ler ${a.docsUrl ? `<a href="${esc(a.docsUrl)}" target="_blank" rel="noopener">herkese açık dokümantasyonda</a>` : 'dokümantasyonda'} OpenAPI olarak yayınlanır.</p>
      <div class="panel scroll">${data.length ? `<table><tbody>${data.map((e) => `<tr><td><span class="m-${esc(e.method)} mono"><b>${esc(e.method)}</b></span> <span class="mono">${esc(e.path)}</span><br><span style="color:var(--muted)">${esc(e.summary)}</span></td><td class="num"><button class="danger small" data-del="${e.id}">Sil</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Henüz endpoint tanımlanmadı.</div>'}</div>
      <h2>Endpoint ekle</h2><form id="f" class="panel"><div class="grid">
        <div class="field"><label for="e-m">Metot</label><select id="e-m">${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => `<option>${m}</option>`).join('')}</select></div>
        <div class="field"><label for="e-p">Yol</label><input id="e-p" required placeholder="/users/{id}"></div>
        <div class="field"><label for="e-s">Özet</label><input id="e-s" placeholder="Kullanıcıyı getirir"></div></div>
        <div class="field"><label for="e-b">İstek gövdesi şeması (JSON Schema, isteğe bağlı)</label><textarea id="e-b" placeholder='{"type":"object","properties":{"name":{"type":"string"}}}'></textarea></div>
        <div class="field"><label for="e-r">Yanıtlar (isteğe bağlı)</label><textarea id="e-r" placeholder='{"200":{"description":"Başarılı"},"404":{"description":"Bulunamadı"}}'></textarea></div>
        <button>Endpoint ekle</button></form>`;
    $('#f').onsubmit = act(async () => {
      const j = (id, name) => { const v = $(id).value.trim(); if (!v) return null; try { return JSON.parse(v); } catch { throw new Error(name + ' geçerli JSON değil'); } };
      await api(`/apis/${a.id}/endpoints`, { method: 'POST', body: { method: $('#e-m').value, path: $('#e-p').value, summary: $('#e-s').value, requestBody: j('#e-b', 'İstek gövdesi'), responses: j('#e-r', 'Yanıtlar') || {} } });
      toast('Endpoint eklendi'); endpoints(a);
    });
    document.querySelectorAll('[data-del]').forEach((b) => { b.onclick = act(async () => { await api(`/apis/${a.id}/endpoints/${b.dataset.del}`, { method: 'DELETE' }); endpoints(a); }); });
  }

  async function logs(a, cursor, append) {
    const f = window.__logf || {};
    const qs = new URLSearchParams({ limit: 50 });
    if (f.status) qs.set('status', f.status);
    if (f.method) qs.set('method', f.method);
    if (f.path) qs.set('path', f.path);
    if (cursor) qs.set('cursor', cursor);
    const r = await api(`/apis/${a.id}/logs?${qs}`);
    const rows = r.data.map((l) => `<tr><td>${dt(l.createdAt)}</td><td><span class="m-${esc(l.method)} mono">${esc(l.method)}</span></td><td class="mono">${esc(l.path)}</td><td><span class="pill s${String(l.statusCode)[0]}">${l.statusCode}</span></td><td class="num">${l.latencyMs} ms</td><td>${esc(l.keyName || '—')}</td><td class="mono">${esc(l.ip || '')}</td><td>${esc(l.error || '')}</td></tr>`).join('');
    if (append) { $('#lb').insertAdjacentHTML('beforeend', rows); }
    else {
      $('#tab').innerHTML = `<form id="ff" class="row" style="margin-bottom:12px"><select id="f-s" style="width:auto"><option value="">Tüm durumlar</option>${['2xx', '3xx', '4xx', '5xx'].map((s) => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <select id="f-m" style="width:auto"><option value="">Tüm metotlar</option>${['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((s) => `<option ${f.method === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <input id="f-p" placeholder="Yolda ara" style="width:200px" value="${esc(f.path || '')}"><button class="ghost small">Filtrele</button></form>
        <div class="panel scroll">${r.data.length ? `<table><thead><tr><th>Zaman</th><th>Metot</th><th>Yol</th><th>Durum</th><th class="num">Süre</th><th>Anahtar</th><th>IP</th><th>Hata</th></tr></thead><tbody id="lb">${rows}</tbody></table>` : '<div class="empty">Kayıt yok.</div>'}</div><div id="more" style="margin-top:12px"></div>`;
      $('#ff').onsubmit = (e) => { e.preventDefault(); window.__logf = { status: $('#f-s').value, method: $('#f-m').value, path: $('#f-p').value }; logs(a).catch((x) => toast(errText(x), true)); };
    }
    $('#more').innerHTML = r.nextCursor ? '<button class="ghost small" id="mb">Daha eski kayıtlar</button>' : '';
    if (r.nextCursor) $('#mb').onclick = () => logs(a, r.nextCursor, true).catch((x) => toast(errText(x), true));
  }

  async function errors(a) {
    const r = await api(`/apis/${a.id}/errors?limit=100`);
    $('#tab').innerHTML = `<p class="sub">Gateway hataları ve upstream'in döndürdüğü 5xx yanıtları.</p><div class="panel scroll">${r.data.length ? `<table><thead><tr><th>Zaman</th><th>Kaynak</th><th>Durum</th><th>Mesaj</th><th>Bağlam</th></tr></thead><tbody>
      ${r.data.map((e) => `<tr><td>${dt(e.createdAt)}</td><td><span class="pill">${esc(e.source)}</span></td><td>${e.statusCode || ''}</td><td>${esc(e.message)}</td><td class="mono">${esc(e.context ? JSON.stringify(e.context) : '')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Hata kaydı yok.</div>'}</div>`;
  }

  async function settings(a) {
    $('#tab').innerHTML = `<form id="f" class="panel">${apiFields(a)}<button>Değişiklikleri kaydet</button></form>
      <h2>Bağlantı bilgileri</h2><dl class="panel kv"><dt>Gateway</dt><dd class="mono">${esc(a.gatewayUrl)}</dd><dt>Slug</dt><dd class="mono">${esc(a.slug)}</dd><dt>Dokümantasyon</dt><dd class="mono">${esc(a.docsUrl || 'gizli')}</dd></dl>
      <h2>Tehlikeli bölge</h2><div class="panel"><p class="sub">API silinirse anahtarları, endpoint tanımları ve logları da silinir.</p><button class="danger" id="del">API'yi sil</button></div>`;
    $('#f').onsubmit = act(async () => { await api('/apis/' + a.id, { method: 'PATCH', body: readApi() }); toast('Kaydedildi'); apiView(a.id, 'settings'); });
    $('#del').onclick = act(async () => { if (!confirm(`"${a.name}" kalıcı olarak silinsin mi?`)) return; await api('/apis/' + a.id, { method: 'DELETE' }); toast('API silindi'); location.hash = '#/'; });
  }

  // ---------- router ----------
  async function route() {
    const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    try {
      if (!tokens.access && !tokens.refresh) return authView(parts[0] === 'register' ? 'register' : 'login');
      if (!user) user = (await api('/auth/me')).user;
      if (parts[0] === 'api' && parts[1]) return await apiView(parts[1], parts[2] || 'overview');
      return await listView();
    } catch (e) {
      if (!tokens.access) return authView('login');
      toast(errText(e), true);
    }
  }
  window.addEventListener('hashchange', route);
  route();
})();
