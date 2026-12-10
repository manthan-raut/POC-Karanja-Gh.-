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
        if (email === demoUser.email && pass === demoUser.password) {
          sessionStorage.setItem(sessionKey, 'true');
          document.body.style.transition = 'opacity 400ms ease';
          document.body.style.opacity = '0';
          setTimeout(() => { window.location.href = 'app.html'; }, 400);
        } else {
          errorEl.textContent = 'Invalid credentials. Please try again.';
          errorEl.classList.add('show');
          setTimeout(() => errorEl.classList.remove('show'), 3000);
        }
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
