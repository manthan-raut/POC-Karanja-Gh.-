// js/auth.js
//
// Demo session guard for the POC: index.html logs in, app.html requires a session.
// The credentials are in js/config.js. This is NOT real security - anyone can read
// them in the browser. Replace with server-side authentication before going live.

(function () {
  const { sessionKey, demoUser } = APP_CONFIG;
  const onAppPage = /app\.html$/i.test(window.location.pathname);
  const hasSession = () => sessionStorage.getItem(sessionKey) === 'true';

  // Route guard: app.html needs a session; the login page skips ahead when one exists.
  if (onAppPage && !hasSession()) {
    window.location.replace('index.html');
    return;
  }
  if (!onAppPage && hasSession()) {
    window.location.replace('app.html');
    return;
  }

  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('login-form');
    if (form) {
      form.addEventListener('submit', e => {
        e.preventDefault();
        const email = document.getElementById('email').value.trim();
        const pass = document.getElementById('password').value;
        const errorEl = document.getElementById('login-error');
        const fields = [document.getElementById('email'), document.getElementById('password')];
        const submit = form.querySelector('[type="submit"]');
        const fail = msg => {
          errorEl.textContent = msg;
          errorEl.classList.add('show');
          fields.forEach(f => f.setAttribute('aria-invalid', 'true'));
        };
        if (!email || !pass) { fail('Enter your email and password.'); return; }
        if (email === demoUser.email && pass === demoUser.password) {
          errorEl.classList.remove('show');
          if (submit) { submit.classList.add('is-loading'); submit.querySelector('.label') && (submit.querySelector('.label').textContent = 'Signing in…'); }
          sessionStorage.setItem(sessionKey, 'true');
          setTimeout(() => { window.location.href = 'app.html'; }, 350);
        } else {
          fail('The email or password is not correct. Please try again.');
        }
      });
      // The error stays until the user changes a field
      form.addEventListener('input', () => {
        document.getElementById('login-error').classList.remove('show');
        form.querySelectorAll('[aria-invalid]').forEach(f => f.removeAttribute('aria-invalid'));
      });
    }

    const logout = document.getElementById('btn-logout');
    if (logout) {
      logout.addEventListener('click', () => {
        sessionStorage.removeItem(sessionKey);
        window.location.href = 'index.html';
      });
    }
  });
})();
