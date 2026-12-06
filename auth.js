(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const SCOPE = 'openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.appdata';
  let token = null, exp = 0, gsi = null;

  function configured() { return CFG.clientId && !/^YOUR_/.test(CFG.clientId); }
  function loadGsi() {
    if (window.google && window.google.accounts && window.google.accounts.oauth2) return Promise.resolve();
    if (gsi) return gsi;
    gsi = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.onload = () => res();
      s.onerror = () => { gsi = null; rej(new Error('Could not reach Google. Check your connection.')); };
      document.head.appendChild(s);
    });
    return gsi;
  }
  function request(prompt) {
    return new Promise((res, rej) => {
      const c = window.google.accounts.oauth2.initTokenClient({
        client_id: CFG.clientId, scope: SCOPE,
        callback: (r) => { if (r.error) rej(new Error(r.error)); else res(r); },
        error_callback: (e) => rej(new Error(e && e.type === 'popup_closed' ? 'Sign-in was cancelled.' : (e && (e.message || e.type)) || 'Sign-in failed.')),
      });
      c.requestAccessToken({ prompt, login_hint: CFG.allowedEmail });
    });
  }
  async function verify(tok) {
    const r = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + tok } });
    if (!r.ok) throw new Error('Could not confirm the account.');
    const u = await r.json();
    if (!u.email || String(u.email).toLowerCase() !== CFG.allowedEmail.toLowerCase() || u.email_verified === false) {
      try { window.google.accounts.oauth2.revoke(tok, () => {}); } catch (e) { /* ignore */ }
      throw new Error('This app is private. Sign in with the account it was set up for.');
    }
  }
  async function get(prompt) {
    await loadGsi();
    const r = await request(prompt);
    await verify(r.access_token);
    token = r.access_token; exp = Date.now() + Math.max(60, (+r.expires_in || 3600) - 60) * 1000;
    return token;
  }
  window.PwaAuth = {
    configured, email: CFG.allowedEmail, preload: () => loadGsi().catch(() => {}),
    signIn: () => get(''),
    token: () => (token && Date.now() < exp ? Promise.resolve(token) : get('')),
    silent: () => (token && Date.now() < exp ? Promise.resolve(token) : get('none')),
    forget() { token = null; exp = 0; },
  };
})();
