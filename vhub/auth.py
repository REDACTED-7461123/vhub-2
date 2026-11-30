"""Server-side admin sessions; only token digests live in the persistent database."""
from collections import deque
import hashlib
import re
import secrets
from threading import Lock
import time

from flask import abort, jsonify, redirect, request, send_file
from werkzeug.security import check_password_hash


COOKIE = 'vhub_session'
LIFETIME = 7 * 24 * 3600


def session_digest():
    token = request.cookies.get(COOKIE, '')
    return hashlib.sha256(token.encode()).hexdigest() if re.fullmatch(r'[A-Za-z0-9_-]{43}', token) else ''


def install_auth(app, lib, static):
    with lib.db() as db:
        installed = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='admin'").fetchone()
        if not installed or not db.execute('SELECT 1 FROM admin WHERE id=1').fetchone():
            raise RuntimeError('Admin not configured. Run setup.sh or the vhub.admin deployment command first.')

    @app.before_request
    def require_admin():
        if request.endpoint in {'health', 'login_page', 'login'}:
            return
        if request.endpoint == 'static' and request.view_args.get('filename') in {'login.js', 'style.css', 'favicon.svg'}:
            return
        digest = session_digest()
        if digest:
            with lib.db() as db:
                if db.execute('SELECT 1 FROM sessions WHERE digest=? AND expires>?', (digest, time.time())).fetchone():
                    return
        if request.endpoint == 'index':
            return redirect('/login')
        abort(401, 'Please sign in to VHub.')

    @app.get('/login')
    def login_page():
        return send_file(static / 'login.html', max_age=0)

    # One worker serves one account. Bound failed attempts and concurrent password hashes.
    failures = deque(maxlen=10)
    lock = Lock()

    @app.post('/api/login')
    def login():
        body = request.get_json()
        with lock, lib.db() as db:
            if len(failures) == failures.maxlen and failures[0] > time.monotonic() - 60:
                abort(429, 'Too many attempts. Try again in a minute.')
            password = body.get('password') if isinstance(body, dict) else None
            password_hash = db.execute('SELECT password_hash FROM admin WHERE id=1').fetchone()[0]
            if not (isinstance(password, str) and 0 < len(password) <= 1024 and body.get('username') == 'admin'
                    and check_password_hash(password_hash, password)):
                failures.append(time.monotonic())
                abort(401, 'Incorrect username or password.')
            failures.clear()
            token = secrets.token_urlsafe(32)
            db.execute('DELETE FROM sessions WHERE expires<=? OR digest=?', (time.time(), session_digest()))
            # A concurrent password reset must not mint a session for the retired credential.
            created = db.execute('INSERT INTO sessions SELECT ?,? FROM admin WHERE id=1 AND password_hash=?',
                                 (hashlib.sha256(token.encode()).hexdigest(), int(time.time()) + LIFETIME, password_hash))
            if not created.rowcount:
                abort(401, 'Please sign in again.')
        response = jsonify(ok=True)
        response.set_cookie(COOKIE, token, max_age=LIFETIME, httponly=True, samesite='Lax',
                            secure=request.is_secure or app.config['SECURE_COOKIE'])
        return response

    @app.post('/api/logout')
    def logout():
        with lib.db() as db:
            db.execute('DELETE FROM sessions WHERE digest=?', (session_digest(),))
        response = jsonify(ok=True)
        response.delete_cookie(COOKIE)
        return response
