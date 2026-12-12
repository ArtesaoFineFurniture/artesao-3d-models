/**
 * The private page a client opens. It is not linked from the catalog.
 * model-viewer talks to Quick Look on iPhone (the USDZ) and to Scene Viewer
 * or WebXR on Android (the GLB).
 */
import { BRAND_CSS, brandLockup, LOGO_GOLD, STRIP_FONT_HREF } from './brand.mjs';
import { qrModules, qrSvgMarkup } from './qr-svg.mjs';

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cleanName(name) {
  const cleaned = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'Custom piece';
  return [...cleaned].slice(0, 140).join('');
}

/**
 * What to do when View in your room is tapped.
 * model-viewer 4.3 reports canActivateAR from Quick Look (iOS Safari, and
 * Chrome, Edge, Firefox, the Google app, and DuckDuckGo) or WebXR.
 * Messenger, Facebook, and Instagram on iPhone are WKWebViews: on current
 * iOS, canActivateAR is false; on older iOS it was a false positive and
 * Quick Look still would not open. Desktops without AR show a QR code for
 * this page. Android in-app browsers are left to canActivateAR, because some
 * of them really can start WebXR. When they cannot, the note offers an
 * intent link that opens this page in Chrome.
 */
export const ROOM_NOTES = {
  ios: 'Tap the ••• menu and choose Open in external browser.',
  android: 'Chrome can place this piece in your room.',
  phone: 'This browser cannot place the piece in your room. Open this page in Safari on an iPhone, or in Chrome on an Android phone.',
  desktop: 'Scan with your phone\'s camera to view this piece in your room',
};

export function chromeIntentUrl(pageUrl) {
  const url = new URL(pageUrl);
  const scheme = url.protocol.replace(/:$/, '');
  const fallback = encodeURIComponent(url.href);
  return `intent://${url.host}${url.pathname}${url.search}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
}

export function roomViewPlan(userAgent, canActivateAR, touchMac) {
  const ua = String(userAgent || '');
  const apple = /iPhone|iPad|iPod|Macintosh/i.test(ua);
  const android = /Android/i.test(ua);
  const quickLookBlocked = apple && /FBAN|FB_IAB|FBIOS|Instagram|MessengerForiOS|LinkedInApp/i.test(ua);
  const social = /FBAN|FB_IAB|FBIOS|Instagram|MessengerForiOS|LinkedInApp|TikTok|musical_ly|BytedanceWebview|Snapchat|Pinterest|MicroMessenger/i.test(ua);
  const iosShell = /iPhone|iPad|iPod/i.test(ua) && !/Safari\/|CriOS\/|EdgiOS\/|FxiOS\/|GSA\/|DuckDuckGo\//.test(ua);
  const inApp = social || iosShell;
  const phone = /iPhone|iPad|iPod|Android|Mobile/i.test(ua) || !!touchMac;
  let note = 'desktop';
  if (inApp && android) note = 'android-app';
  else if (inApp) note = 'ios-app';
  else if (phone) note = 'phone';
  return {
    activate: !quickLookBlocked && !!canActivateAR,
    note,
  };
}

export const ROOM_NOTE_CSS = `    .room-note {
      position: relative;
      width: min(640px, 100%);
      margin: 0 auto 22px;
      padding: 22px 22px 16px;
      text-align: center;
      border: 1px solid var(--brass);
      background: var(--stage);
    }
    .room-note.is-desktop { width: min(420px, 100%); }
    @supports (background: color-mix(in srgb, black 50%, white)) {
      .room-note {
        background: color-mix(in srgb, var(--brass) 14%, var(--ink));
      }
    }
    .room-note:focus { outline: none; }
    .room-note:focus-visible { outline: 2px solid var(--ivory); outline-offset: 3px; }
    .room-note p {
      margin: 0;
      color: var(--ivory);
      font-size: 22px;
      font-style: italic;
      line-height: 1.35;
    }
    .room-msg strong {
      font-style: normal;
      font-weight: 600;
      color: var(--brass);
    }
    .room-dots {
      display: inline-block;
      margin: 0 0.12em;
      padding: 0 0.42em 0.08em;
      border: 1px solid var(--brass);
      border-radius: 999px;
      color: var(--brass);
      font-style: normal;
      font-weight: 600;
      letter-spacing: 0.14em;
      line-height: 1.35;
      vertical-align: 0.08em;
    }
    .room-qr[hidden],
    .room-open[hidden] { display: none; }
    .room-qr-frame {
      display: inline-block;
      line-height: 0;
      padding: 2px;
      background: #f6f1ea;
    }
    .room-qr-frame svg {
      display: block;
      width: min(248px, 72vw);
      height: auto;
    }
    .room-qr-caption { margin: 16px auto 0; max-width: 22em; }
    .room-open {
      display: flex;
      align-items: center;
      justify-content: center;
      width: min(100%, 320px);
      margin: 16px auto 0;
      border: 0;
      background: var(--brass);
      color: var(--ink);
      min-height: 48px;
      padding: 0 28px;
      font: 600 18px/1 "Cormorant Garamond", Georgia, serif;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      text-decoration: none;
      cursor: pointer;
    }
    .room-open:focus-visible { outline: 2px solid var(--ivory); outline-offset: 3px; }
    .room-copy {
      display: inline-block;
      margin-top: 16px;
      border: 1px solid var(--brass);
      background: transparent;
      color: var(--brass);
      min-height: 44px;
      padding: 0 22px;
      font: 600 16px/1 "Cormorant Garamond", Georgia, serif;
      letter-spacing: 0.16em;
      text-transform: uppercase;
      cursor: pointer;
    }
    .room-copy.is-quiet {
      border-color: transparent;
      background: transparent;
      color: var(--muted);
      font-weight: 500;
      letter-spacing: 0.08em;
      text-decoration: underline;
      text-underline-offset: 0.28em;
    }
    @media (hover: hover) {
      .room-copy:hover { background: var(--brass); color: var(--ink); }
      .room-copy.is-quiet:hover { background: transparent; color: var(--ivory); }
      .room-open:hover { background: var(--ivory); }
    }
    .room-copy:focus-visible { outline: 2px solid var(--ivory); outline-offset: 3px; }
    .room-copy.is-copied { background: var(--brass); color: var(--ink); }
    .room-copy.is-quiet.is-copied { background: transparent; color: var(--brass); }
    .room-note .room-url {
      margin-top: 12px;
      font-style: normal;
      font-size: 16px;
      line-height: 1.4;
      color: var(--muted);
      word-break: break-all;
      user-select: all;
    }
    .room-live {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    @media (max-width: 640px) {
      .room-note { padding: 16px 14px 14px; }
      .room-note p { font-size: 18px; }
      .room-copy { width: 100%; }
      .room-copy.is-quiet { width: auto; }
      .room-open { width: 100%; }
    }`;

export function roomNoteMarkup() {
  return `    <div class="room-note" id="room-note" role="status" tabindex="-1" hidden>
      <div class="room-qr" id="room-qr" hidden>
        <div class="room-qr-frame" id="room-qr-frame" role="img" aria-label="QR code for this page"></div>
        <p class="room-qr-caption">${escapeHtml(ROOM_NOTES.desktop)}</p>
      </div>
      <p class="room-msg" data-for="ios-app" hidden>Tap the <span class="room-dots">•••</span> menu and choose <strong>Open in external browser</strong>.</p>
      <p class="room-msg" data-for="android-app" hidden>${escapeHtml(ROOM_NOTES.android)}</p>
      <p class="room-msg" data-for="phone" hidden>${escapeHtml(ROOM_NOTES.phone)}</p>
      <a class="room-open" id="room-open" hidden>Open in Chrome</a>
      <button type="button" class="room-copy" id="room-copy">Copy link</button>
      <p class="room-url" id="room-url" hidden></p>
      <span class="room-live" id="room-status"></span>
    </div>`;
}

function indentScript(text, spaces) {
  const pad = ' '.repeat(spaces);
  return text.split('\n').map((line) => (line ? pad + line : line)).join('\n');
}

export function roomViewClientScript() {
  return `(function () {
${indentScript(roomViewPlan.toString(), 2)}

${indentScript(chromeIntentUrl.toString(), 2)}

${indentScript(qrModules.toString(), 2)}

${indentScript(qrSvgMarkup.toString(), 2)}

  var viewer = document.querySelector('model-viewer');
  var button = document.getElementById('room');
  var note = document.getElementById('room-note');
  var copyButton = document.getElementById('room-copy');
  var urlLine = document.getElementById('room-url');
  var live = document.getElementById('room-status');
  var qrBlock = document.getElementById('room-qr');
  var qrFrame = document.getElementById('room-qr-frame');
  var openLink = document.getElementById('room-open');
  var messages = note ? note.querySelectorAll('[data-for]') : [];
  var settled = false;
  var waiting = false;
  var copiedTimer = 0;

  function touchMac() {
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  }

  function markSettled() { settled = true; }

  function watchAr() {
    var finish = function () { markSettled(); };
    if (!viewer || !window.customElements || !customElements.whenDefined) {
      finish();
      return;
    }
    var fallback = setTimeout(finish, 2500);
    customElements.whenDefined('model-viewer').then(function () {
      var pending = Promise.resolve(false);
      if (navigator.xr && navigator.xr.isSessionSupported) {
        pending = navigator.xr.isSessionSupported('immersive-ar').catch(function () { return false; });
      }
      pending.then(function () {
        var started = Date.now();
        var timer = setInterval(function () {
          if ((viewer && viewer.canActivateAR) || Date.now() - started > 1500) {
            clearInterval(timer);
            clearTimeout(fallback);
            finish();
          }
        }, 40);
      });
    }).catch(function () {
      clearTimeout(fallback);
      finish();
    });
  }

  function showNote() {
    var kind = roomViewPlan(navigator.userAgent, false, touchMac()).note;
    var url = location.href;
    var desktop = kind === 'desktop';
    var androidApp = kind === 'android-app';
    for (var i = 0; i < messages.length; i++) {
      messages[i].hidden = messages[i].getAttribute('data-for') !== kind;
    }
    qrBlock.hidden = !desktop;
    openLink.hidden = !androidApp;
    if (androidApp) openLink.href = chromeIntentUrl(url);
    copyButton.classList.toggle('is-quiet', kind !== 'phone');
    note.classList.toggle('is-desktop', desktop);
    if (desktop) {
      try { qrFrame.innerHTML = qrSvgMarkup(url); }
      catch (error) { showCopyFallback(url); }
    }
    note.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    if (note.focus) {
      try { note.focus({ preventScroll: true }); } catch (error) { note.focus(); }
    }
    if (note.scrollIntoView) {
      var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      note.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
    }
  }

  function copyWithCommand(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '0';
    area.style.left = '0';
    area.style.width = '1px';
    area.style.height = '1px';
    area.style.padding = '0';
    area.style.border = 'none';
    area.style.outline = 'none';
    area.style.boxShadow = 'none';
    area.style.background = 'transparent';
    area.style.fontSize = '16px';
    document.body.appendChild(area);
    area.focus();
    area.select();
    try { area.setSelectionRange(0, area.value.length); } catch (error) {}
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }

  function confirmCopied() {
    copyButton.textContent = 'Copied';
    copyButton.classList.add('is-copied');
    live.textContent = 'Link copied';
    try { copyButton.focus({ preventScroll: true }); } catch (error) { copyButton.focus(); }
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(function () {
      copyButton.textContent = 'Copy link';
      copyButton.classList.remove('is-copied');
    }, 3200);
  }

  function showCopyFallback(url) {
    urlLine.hidden = false;
    urlLine.textContent = url;
    live.textContent = 'Select the link below and copy it';
  }

  if (!button || !note || !copyButton || !urlLine || !live || !qrBlock || !qrFrame || !openLink) return;

  button.addEventListener('click', function () {
    var can = !!(viewer && viewer.canActivateAR);
    var plan = roomViewPlan(navigator.userAgent, can, touchMac());
    if (plan.activate) {
      viewer.activateAR();
      return;
    }
    var blocked = !roomViewPlan(navigator.userAgent, true, touchMac()).activate;
    if (!settled && !blocked) {
      if (waiting) return;
      waiting = true;
      var timer = setInterval(function () {
        var ready = !!(viewer && viewer.canActivateAR);
        if (ready && roomViewPlan(navigator.userAgent, true, touchMac()).activate) {
          clearInterval(timer);
          waiting = false;
          viewer.activateAR();
          return;
        }
        if (settled) {
          clearInterval(timer);
          waiting = false;
          showNote();
        }
      }, 40);
      return;
    }
    showNote();
  });

  copyButton.addEventListener('click', function () {
    var url = location.href;
    if (copyWithCommand(url)) {
      confirmCopied();
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(confirmCopied).catch(function () {
        showCopyFallback(url);
      });
      return;
    }
    showCopyFallback(url);
  });

  watchAr();
})();`;
}

export function renderSharePage({ name }) {
  const piece = cleanName(name);
  const safe = escapeHtml(piece);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="googlebot" content="noindex, nofollow">
  <title>${safe} · Artesão</title>
  <link rel="ar" href="model.usdz">
  <script type="module" src="https://ajax.googleapis.com/ajax/libs/model-viewer/4.3.1/model-viewer.min.js"></script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&display=swap" rel="stylesheet">
  <link href="${STRIP_FONT_HREF}" rel="stylesheet">
  <style>
    :root {
      --ivory: #f3ead9;
      --muted: #cbbfaa;
      --brass: ${LOGO_GOLD};
      --ink: #16110e;
      --stage: #241c17;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; min-height: 100%; }
    body {
      background: var(--ink);
      color: var(--ivory);
      font-family: "Cormorant Garamond", Georgia, "Times New Roman", serif;
      font-weight: 500;
    }
    header {
      padding: 30px 0 0;
      --brand-width: clamp(158px, 44vw, 236px);
      --brand-gap: 20px;
    }
${BRAND_CSS}
    main {
      width: min(1100px, 100%);
      margin: 0 auto;
      padding: 28px 6vw 64px;
    }
    h1 {
      margin: 8px 0 0;
      font-size: clamp(40px, 6vw, 68px);
      font-weight: 500;
      line-height: 0.98;
      letter-spacing: -0.02em;
    }
    .where {
      margin: 12px 0 22px;
      color: var(--muted);
      font-style: italic;
      font-size: 22px;
    }
    .stage {
      position: relative;
      background: radial-gradient(ellipse at 50% 38%, #4a3b32 0%, var(--stage) 70%);
      min-height: 320px;
    }
    model-viewer {
      width: 100%;
      height: min(78vh, 820px);
      min-height: 420px;
      background: transparent;
      --poster-color: transparent;
      --progress-bar-color: var(--brass);
      --progress-bar-height: 2px;
      /* Our own button calls activateAR(). Hide the built-in one. */
      --ar-button-display: none;
    }
    .room {
      display: block;
      margin: 0 auto 18px;
      border: 0;
      background: var(--brass);
      color: var(--ink);
      min-height: 48px;
      padding: 0 28px;
      font: 600 18px/1 "Cormorant Garamond", Georgia, serif;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      cursor: pointer;
      white-space: nowrap;
    }
    .room:focus-visible { outline: 2px solid var(--ivory); outline-offset: 3px; }
${ROOM_NOTE_CSS}
    .hint {
      position: absolute;
      left: 0;
      right: 0;
      bottom: 16px;
      margin: 0;
      text-align: center;
      pointer-events: none;
      color: var(--muted);
      font-size: 13px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
    }
    .quote { margin: 28px 0 0; }
    .quote a {
      color: var(--brass);
      font-size: 26px;
      letter-spacing: 0.04em;
      text-decoration: none;
      border-bottom: 1px solid var(--brass);
    }
    .quote a:hover, .quote a:focus-visible { color: var(--ivory); border-color: var(--ivory); }
    @media (max-width: 640px) {
      model-viewer { min-height: 68vh; height: 68vh; }
      .room { width: 100%; }
      .where { font-size: 18px; }
      .hint { letter-spacing: 0.08em; font-size: 11px; padding: 0 12px; }
    }
  </style>
</head>
<body>
  <header>
    ${brandLockup()}
  </header>
  <main>
    <h1>${safe}</h1>
    <p class="where">Made to order in Wetaskiwin, Alberta</p>
    <button type="button" class="room" id="room" aria-expanded="false" aria-controls="room-note">View in your room</button>
${roomNoteMarkup()}
    <div class="stage">
      <model-viewer
        src="model.glb"
        ios-src="model.usdz"
        alt="3D model of ${safe}"
        camera-controls
        touch-action="pan-y"
        interaction-prompt="auto"
        camera-orbit="35deg 75deg auto"
        min-camera-orbit="auto 15deg auto"
        max-camera-orbit="auto 95deg auto"
        field-of-view="30deg"
        environment-image="neutral"
        exposure="1.15"
        shadow-intensity="1.1"
        shadow-softness="0.9"
        tone-mapping="neutral"
        ar
        ar-modes="webxr quick-look"
        ar-scale="fixed"
        ar-placement="floor"
        loading="eager"
        reveal="auto">
      </model-viewer>
      <p class="hint">Drag to turn · Pinch or scroll to zoom</p>
    </div>
    <p class="quote"><a href="https://artesao.ca/quote">Request a quote</a></p>
  </main>
  <script>
${roomViewClientScript()}
  </script>
</body>
</html>
`;
}
