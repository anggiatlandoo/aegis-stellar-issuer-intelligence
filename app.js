'use strict';
/* Stellar Asset Red-Flag Screener — read-only, Horizon public API.
   Generic heuristics written for this project: issuer powers (flags),
   supply concentration, issuer identity (home domain / stellar.toml),
   issuer age and activity, combined into one transparent risk score. */

const HORIZON = {
  testnet: 'https://horizon-testnet.stellar.org',
  mainnet: 'https://horizon.stellar.org',
};
const EXPERT = {
  testnet: 'https://stellar.expert/explorer/testnet',
  mainnet: 'https://stellar.expert/explorer/public',
};

async function getJSON(url) {
  const r = await fetch(url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('Horizon request failed: HTTP ' + r.status);
  return r.json();
}

/* Fetch everything the screener needs about one asset. */
async function fetchAssetData(network, code, issuer) {
  const base = HORIZON[network];
  const [assetPage, issuerAcct, holdersPage, issuerTxs] = await Promise.all([
    getJSON(`${base}/assets?asset_code=${encodeURIComponent(code)}&asset_issuer=${issuer}`),
    getJSON(`${base}/accounts/${issuer}`),
    getJSON(`${base}/accounts?asset=${encodeURIComponent(code)}:${issuer}&limit=200&order=desc`),
    getJSON(`${base}/accounts/${issuer}/transactions?order=desc&limit=10`),
  ]);
  const asset = assetPage && assetPage._embedded.records[0];
  const holders = holdersPage ? holdersPage._embedded.records : [];
  return { network, code, issuer, asset, issuerAcct, holders, issuerTxs };
}

/* Holder balances for this asset, largest first. */
function holderBalances(data) {
  return data.holders
    .map(h => {
      const b = h.balances.find(x => x.asset_code === data.code && x.asset_issuer === data.issuer);
      return b ? { account: h.id, balance: parseFloat(b.balance) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.balance - a.balance);
}

/* Pure scoring: data in, findings + score out. Kept separate from the DOM
   so it can be unit-tested in Node against live Horizon responses. */
function analyze(data, tomlStatus) {
  const findings = [];
  const add = (level, points, title, detail) => findings.push({ level, points, title, detail });
  const ev = EXPERT[data.network];
  const acctLink = `${ev}/account/${data.issuer}`;
  const assetLink = `${ev}/asset/${data.code}-${data.issuer}`;

  if (!data.asset) {
    add('bad', 100, 'Asset not found on this network',
      `Horizon has no asset ${data.code} issued by this account on ${data.network}. ` +
      'Check the code, the issuer, and the selected network — impersonator assets reuse popular codes with a different issuer.');
    return { score: 100, band: 'high', findings, stats: {} };
  }
  if (!data.issuerAcct) {
    add('bad', 60, 'Issuer account not found',
      'The asset exists in Horizon records but the issuer account could not be loaded, so its flags cannot be verified.');
    return { score: 60, band: 'high', findings, stats: {} };
  }

  const flags = data.issuerAcct.flags || {};
  const b = data.asset.balances || {};
  const supply = ['authorized', 'authorized_to_maintain_liabilities', 'unauthorized']
    .reduce((s, k) => s + parseFloat(b[k] || '0'), 0)
    + parseFloat(data.asset.claimable_balances_amount || '0')
    + parseFloat(data.asset.liquidity_pools_amount || '0');
  const accts = data.asset.accounts || {};
  const trustlines = data.asset.num_accounts ??
    ((accts.authorized || 0) + (accts.authorized_to_maintain_liabilities || 0) + (accts.unauthorized || 0));
  const balances = holderBalances(data);
  const top = balances[0];
  const topShare = supply > 0 && top ? (top.balance / supply) * 100 : 0;
  const top5Share = supply > 0
    ? (balances.slice(0, 5).reduce((s, b) => s + b.balance, 0) / supply) * 100 : 0;

  // --- Issuer powers (flags) ---
  if (flags.auth_clawback_enabled) {
    add('bad', 30, 'Issuer can claw back your balance',
      `AUTH_CLAWBACK_ENABLED is set: the issuer can forcibly take this asset back from any holder. Evidence: ${acctLink}`);
  }
  if (flags.auth_revocable) {
    add('bad', 20, 'Issuer can freeze your trustline',
      `AUTH_REVOCABLE is set: the issuer can revoke your trustline authorization, freezing your balance in place. Evidence: ${acctLink}`);
  }
  if (flags.auth_required) {
    add('warn', 10, 'Issuer approval required to hold',
      `AUTH_REQUIRED is set: you cannot hold this asset until the issuer approves your trustline, and approval can be withheld selectively. Evidence: ${acctLink}`);
  }
  if (flags.auth_immutable) {
    add('ok', -15, 'Issuer flags are locked forever',
      `AUTH_IMMUTABLE is set: the issuer can never change these flags, so no new freeze/clawback powers can be switched on later. Evidence: ${acctLink}`);
  } else if (!flags.auth_clawback_enabled && !flags.auth_revocable) {
    add('warn', 10, 'Issuer could still enable freeze/clawback later',
      'No freeze or clawback flag is set today, but the flags are not immutable, so the issuer could enable them at any time. ' +
      `Evidence: ${acctLink}`);
  }

  // --- Supply & concentration ---
  if (trustlines < 10) {
    add('warn', 15, `Very few holders (${trustlines} trustlines)`,
      `Almost nobody holds this asset, so there may be no real market or community behind it. Evidence: ${assetLink}`);
  } else if (trustlines < 100) {
    add('warn', 8, `Small holder base (${trustlines} trustlines)`,
      `Holder count is low; liquidity and price discovery are likely thin. Evidence: ${assetLink}`);
  } else {
    add('ok', 0, `${trustlines.toLocaleString()} trustlines`,
      `A broad holder base is a basic sign of real distribution. Evidence: ${assetLink}`);
  }
  if (topShare >= 90) {
    add('bad', 20, `One account holds ${topShare.toFixed(1)}% of supply`,
      `Supply is extremely concentrated; that account can crash any market by selling. Largest holder: ${ev}/account/${top.account}`);
  } else if (topShare >= 50) {
    add('warn', 12, `One account holds ${topShare.toFixed(1)}% of supply`,
      `A single holder controls the majority of supply. Largest holder: ${ev}/account/${top.account}`);
  } else if (trustlines > balances.length) {
    add('warn', 0, 'Holder concentration only sampled',
      `Horizon returned ${balances.length} of ${trustlines.toLocaleString()} holders unsorted by balance, ` +
      'so a definitive largest-holder share cannot be computed from this sample alone. ' +
      `Evidence: ${assetLink}`);
  } else if (top) {
    add('ok', 0, `Largest holder has ${topShare.toFixed(1)}% of supply`,
      `No single sampled holder dominates supply. Largest holder: ${ev}/account/${top.account}`);
  }

  // --- Issuer identity ---
  const domain = data.issuerAcct.home_domain;
  if (!domain) {
    add('warn', 12, 'Issuer has no home domain',
      'The issuer account does not declare a home domain, so there is no official website binding this asset to a real organization. ' +
      `Evidence: ${acctLink}`);
  } else if (tomlStatus === 'ok') {
    add('ok', -5, `Issuer domain reachable: ${domain}`,
      `The issuer declares ${domain} and https://${domain}/.well-known/stellar.toml is reachable (contents not verified), which is how legitimate issuers identify themselves.`);
  } else if (tomlStatus === 'missing') {
    add('warn', 10, `Declared domain has no stellar.toml: ${domain}`,
      `The issuer claims ${domain} but https://${domain}/.well-known/stellar.toml could not be fetched, so the claim is unproven.`);
  } else {
    add('warn', 5, `Issuer declares domain: ${domain}`,
      'A home domain is set; verify the stellar.toml at that domain lists this exact asset and issuer before trusting it.');
  }

  // --- Issuer activity ---
  const txs = data.issuerTxs ? data.issuerTxs._embedded.records : [];
  if (txs.length) {
    const last = new Date(txs[0].created_at);
    const days = Math.floor((Date.now() - last.getTime()) / 86400000);
    if (days > 365) {
      add('warn', 8, `Issuer inactive for ${days} days`,
        `Last issuer transaction was ${txs[0].created_at}. An abandoned issuer cannot fix problems or honor redemptions. Evidence: ${ev}/tx/${txs[0].hash}`);
    } else {
      add('ok', 0, `Issuer last active ${days === 0 ? 'today' : days + ' day(s) ago'}`,
        `Most recent issuer transaction: ${ev}/tx/${txs[0].hash}`);
    }
  }

  const raw = findings.reduce((s, f) => s + f.points, 0);
  const score = Math.max(0, Math.min(100, raw));
  const band = score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low';
  return {
    score, band, findings,
    stats: { supply, trustlines, topShare, top5Share, sampledHolders: balances.length,
             flags, homeDomain: domain || null },
  };
}

/* stellar.toml reachability (browser may be blocked by CORS; then 'unknown'). */
async function checkToml(domain) {
  if (!domain) return 'none';
  try {
    const r = await fetch(`https://${domain}/.well-known/stellar.toml`, { method: 'GET' });
    return r.ok ? 'ok' : 'missing';
  } catch { return 'unknown'; }
}

async function screen(network, code, issuer) {
  const data = await fetchAssetData(network, code, issuer);
  const toml = data.issuerAcct ? await checkToml(data.issuerAcct.home_domain) : 'none';
  return { data, result: analyze(data, toml) };
}

if (typeof module !== 'undefined') module.exports = { fetchAssetData, analyze, screen, HORIZON };

/* ---------------- Browser UI ---------------- */
if (typeof document !== 'undefined') {
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const linkify = s => esc(s).replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

  document.querySelectorAll('[data-demo]').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = window.DEMO_ASSETS && window.DEMO_ASSETS[btn.dataset.demo];
      if (!d) return;
      $('network').value = d.network || 'testnet';
      document.querySelectorAll('.net-btn').forEach(b =>
        b.classList.toggle('active', b.dataset.net === $('network').value));
      $('code').value = d.code;
      $('issuer').value = d.issuer;
      $('form').requestSubmit();
    });
  });

  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    const network = $('network').value;
    const code = $('code').value.trim().toUpperCase();
    const issuer = $('issuer').value.trim().toUpperCase();
    $('status').textContent = 'Querying Horizon…';
    $('result').hidden = true;
    try {
      const { result } = await screen(network, code, issuer);
      const s = result.stats;
      const CIRC = 2 * Math.PI * 62; // dial r=62 in a 148 viewBox
      $('result').innerHTML = `
        <div class="score">
          <div class="dial" role="img" aria-label="Risk score ${result.score} out of 100, ${result.band}">
            <svg viewBox="0 0 148 148" aria-hidden="true">
              <circle class="track" cx="74" cy="74" r="62"></circle>
              <circle class="arc band-${result.band}" id="dialArc" cx="74" cy="74" r="62"
                stroke-dasharray="${CIRC.toFixed(1)}" stroke-dashoffset="${CIRC.toFixed(1)}"></circle>
            </svg>
            <div class="center"><span class="num band-${result.band}" id="dialNum">0</span><span class="of">/ 100</span></div>
          </div>
          <div><h2>${esc(code)} on ${esc(network)}: <span class="band-${result.band}">${result.band.toUpperCase()} RISK</span></h2>
          <p>0 = no red flags found by these checks, 100 = severe.<br>
          Issuer <code>${esc(issuer)}</code></p></div>
        </div>
        ${s.supply !== undefined ? `<table>
          <tr><th>Total supply</th><td>${s.supply.toLocaleString()}</td></tr>
          <tr><th>Trustlines / holders</th><td>${Number(s.trustlines).toLocaleString()}</td></tr>
          <tr><th>Largest holder share</th><td>${s.topShare.toFixed(1)}% (top 5: ${s.top5Share.toFixed(1)}%, sampled ${s.sampledHolders} holders)</td></tr>
          <tr><th>Issuer flags</th><td>${Object.entries(s.flags).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none set'}</td></tr>
          <tr><th>Home domain</th><td>${esc(s.homeDomain || '— none declared —')}</td></tr>
        </table>` : ''}
        ${result.findings.map((f, i) => `
          <div class="finding ${f.level}" style="animation-delay:${(i * 0.09).toFixed(2)}s">
            <h3>${f.level === 'bad' ? '🚩' : f.level === 'warn' ? '⚠️' : '✅'} ${esc(f.title)} <small>(${f.points > 0 ? '+' : ''}${f.points} pts)</small></h3>
            <p>${linkify(f.detail)}</p>
          </div>`).join('')}`;
      $('result').hidden = false;
      animateDial(result.score, CIRC);
      updateDossier(result, code, network, issuer);
      $('status').textContent = '';
      $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      $('status').textContent = 'Could not complete the screening: ' + err.message;
    }
  });

  /* Mirror the live result into the hero dossier card (new design). */
  function updateDossier(result, code, network, issuer) {
    const card = $('dossier-card');
    if (!card) return;
    document.querySelectorAll('[data-dossier]').forEach(b => b.classList.remove('active'));
    card.className = 'dossier-card state-' + result.band;
    $('ds-title').textContent = code + ' · ' + (network === 'mainnet' ? 'Mainnet' : 'Testnet');
    $('ds-score').textContent = result.score;
    const CIRC_G = 314.16; // gauge r=50
    $('ds-arc').setAttribute('stroke-dashoffset', (CIRC_G * (1 - result.score / 100)).toFixed(1));
    const badge = $('ds-badge');
    badge.className = 'risk-badge ' + result.band;
    badge.textContent = result.band.toUpperCase() + ' RISK';
    const top = [...result.findings].sort((x, y) => Math.abs(y.points) - Math.abs(x.points));
    $('ds-headline').textContent = top.length ? top[0].title : 'Screening complete';
    const s = result.stats || {};
    $('ds-summary').textContent = s.trustlines !== undefined
      ? Number(s.trustlines).toLocaleString() + ' trustlines · largest holder ' +
        (s.topShare !== undefined ? s.topShare.toFixed(1) + '%' : 'n/a') +
        ' · domain ' + (s.homeDomain || 'none declared') + '. Full findings below.'
      : 'Full findings below.';
    const cls = { bad: 'danger', warn: 'warn', ok: 'ok' };
    $('ds-rows').innerHTML = top.slice(0, 4).map(f =>
      '<div class="t-item ' + cls[f.level] + '"><span class="t-key">' + esc(f.title) +
      '</span><span class="t-val">' + (f.points > 0 ? '+' : '') + f.points + ' pts</span></div>').join('');
    $('ds-hash').textContent = issuer.slice(0, 6) + '…' + issuer.slice(-4);
    $('ds-proof').href = EXPERT[network] + '/asset/' + code + '-' + issuer;
  }

  /* Animated score dial: sweep + count-up, like the demo video. */
  function animateDial(score, circ) {
    const num = $('dialNum'), arc = $('dialArc');
    if (!num || !arc) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finish = () => {
      num.textContent = score;
      arc.style.strokeDashoffset = (circ * (1 - score / 100)).toFixed(1);
    };
    if (reduced || score === 0) { finish(); return; }
    const t0 = performance.now(), dur = 1150;
    (function frame(t) {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3); // ease-out cubic
      num.textContent = Math.round(score * e);
      arc.style.strokeDashoffset = (circ * (1 - (score * e) / 100)).toFixed(1);
      if (p < 1) requestAnimationFrame(frame); else finish();
    })(t0);
  }

  /* Spiral galaxy hero accent (original implementation). Deliberately STATIC
     in place: the galaxy rotates very slowly around its own center only —
     no parallax, no pointer/touch/scroll input, canvas ignores touch.
     Lightweight canvas 2D for low-end phones: particle count capped
     (900 max, fewer on small screens), DPR capped at 1.5, pauses when the
     tab is hidden, single still frame under prefers-reduced-motion. */
  (function spiralGalaxy() {
    const canvas = $('sphere');
    if (!canvas || !canvas.getContext) return;
    if (document.getElementById('aegis-particles')) return; // new hero canvas owns particles
    const ctx = canvas.getContext('2d');
    const ARMS = 3, SPIN = 2.6;               // arms + how tightly they wind
    const small = Math.min(window.innerWidth || 800, 800) < 560;
    const N = small ? 1800 : 2600;            // dense arms; pre-rendered once, so phones stay light
    const STARS = small ? 70 : 120;           // faint background stars
    // deterministic pseudo-random so the galaxy looks the same every visit
    let seed = 20261216;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5; // -1..1, centered
    const pts = [];
    for (let i = 0; i < N; i++) {
      const r = Math.pow(rnd(), 0.62);        // denser toward the core
      const arm = (i % ARMS) * (Math.PI * 2 / ARMS);
      const scatter = gauss() * (0.10 + r * 0.30);   // arms widen outward
      pts.push({
        r,
        a: arm + r * SPIN + scatter,
        s: (0.5 + rnd() * 1.5 * (1 - r * 0.55)) * (small ? 1.55 : 1), // bigger near core; bolder on phones
        tw: rnd() * 6.2832,                          // twinkle phase
        warm: r < 0.22 && rnd() < 0.75               // warm core stars
      });
    }
    const bg = [];
    for (let i = 0; i < STARS; i++) bg.push({ x: rnd(), y: rnd(), s: 0.4 + rnd() * 0.9, a: 0.10 + rnd() * 0.30 });
    let size = 0, raf = null, angle = 0.4, t = 0;
    function resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      size = canvas.clientWidth;
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    // Pre-render the galaxy once to an offscreen canvas (circular space);
    // each frame only rotates + squashes that image — dense arms, near-zero
    // per-frame cost, no pointer/touch/scroll input of any kind.
    let sprite = null;
    function buildSprite() {
      const SS = 720; // sprite resolution, independent of display size
      sprite = document.createElement('canvas');
      sprite.width = SS; sprite.height = SS;
      const g = sprite.getContext('2d');
      const c = SS / 2, R = SS * 0.48, k = SS / 480; // scale particle sizes
      g.globalCompositeOperation = 'lighter';
      const glow = g.createRadialGradient(c, c, 0, c, c, R * 0.42);
      glow.addColorStop(0, 'rgba(255, 244, 214, 0.55)');
      glow.addColorStop(0.35, 'rgba(125, 211, 252, 0.20)');
      glow.addColorStop(1, 'rgba(37, 99, 235, 0)');
      g.fillStyle = glow;
      g.beginPath(); g.arc(c, c, R * 0.42, 0, 6.2832); g.fill();
      for (const p of pts) {
        const px = c + Math.cos(p.a) * p.r * R;
        const py = c + Math.sin(p.a) * p.r * R;
        const alpha = Math.max(0.05, 0.95 - p.r * 0.62);
        g.beginPath();
        g.arc(px, py, Math.max(0.6, p.s * k * 0.8), 0, 6.2832);
        g.fillStyle = p.warm
          ? `rgba(255, 238, 205, ${alpha.toFixed(3)})`
          : p.r < 0.45
            ? `rgba(186, 230, 253, ${alpha.toFixed(3)})`
            : `rgba(56, 189, 248, ${(alpha * 0.85).toFixed(3)})`;
        g.fill();
      }
    }
    function draw() {
      const c = size / 2, squash = 0.62; // tilted disc
      ctx.clearRect(0, 0, size, size);
      for (const b of bg) {
        ctx.beginPath();
        ctx.arc(b.x * size, b.y * size, b.s, 0, 6.2832);
        ctx.fillStyle = `rgba(190, 220, 255, ${b.a})`;
        ctx.fill();
      }
      if (!sprite) buildSprite();
      ctx.save();
      ctx.translate(c, c);
      ctx.scale(1, squash);
      ctx.rotate(angle);
      ctx.drawImage(sprite, -c, -c, size, size);
      ctx.restore();
    }
    function loop(now) {
      angle += 0.00055; // one full turn ≈ 3 minutes: alive, never distracting
      t = now || 0;
      draw();
      raf = requestAnimationFrame(loop);
    }
    function start() { if (raf === null && !document.hidden) raf = requestAnimationFrame(loop); }
    function stop() { if (raf !== null) { cancelAnimationFrame(raf); raf = null; } }
    resize();
    draw();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      start();
      document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
      let rt;
      window.addEventListener('resize', () => {
        clearTimeout(rt);
        rt = setTimeout(() => { resize(); draw(); }, 200);
      }, { passive: true });
    }
  })();
}
