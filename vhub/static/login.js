'use strict';
document.querySelector('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector('button'), error = document.querySelector('#login-error');
  button.disabled = true;
  error.hidden = true;
  try {
    const response = await fetch('/api/login', {method:'POST', headers:{'Content-Type':'application/json','X-VHub-Request':'1'}, body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    if (!response.ok) throw new Error((await response.json()).error || 'Sign-in failed.');
    location.replace('/' + location.hash);
  } catch (e) {
    error.textContent = e.message;
    error.hidden = false;
    form.elements.password.select();
  } finally { button.disabled = false; }
});
