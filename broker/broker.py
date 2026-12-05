#!/usr/bin/env python3
"""
Frogfin broker.

Sits between the Frogfin app and Seerr so nobody ever signs in to Seerr and the Seerr API key never leaves the
server:
- Users are Jellyfin accounts. The app sends its Jellyfin access token; the broker asks Jellyfin who that is
  (GET /Users/Me), finds (or imports) the matching Seerr user, and forwards the call to Seerr with the API key
  and X-API-User set to that user, so Seerr applies that user's own permissions.
- People without an account can ask for one. Once an admin approves (from the ntfy notification or as a Jellyfin
  admin through the API), they choose a password and the broker creates the Jellyfin account with it and imports
  it into Seerr. Passwords are never stored.

Standard library only, so it runs on a stock python image. Configuration comes from a JSON file
(BROKER_CONFIG, default /config/config.json); see config.example.json.
"""

import hashlib
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = 1
log = logging.getLogger('broker')

# ---------------------------------------------------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------------------------------------------------

DEFAULTS = {
    'port': 8080,
    'db_path': '/data/broker.db',
    'jellyfin_url': '',
    'jellyfin_api_key': '',
    'seerr_url': '',
    'seerr_api_key': '',
    # Where the broker is reachable from outside (used for the approve/deny buttons in ntfy notifications)
    'public_url': '',
    'ntfy_url': '',
    'ntfy_token': '',
    'signup_enabled': True,
    'signup_per_ip_per_day': 3,
    'signup_max_pending': 25,
    'signup_expiry_days': 14,
    # Merged over Jellyfin's default policy for accounts created through signup
    'friend_policy': {
        'IsAdministrator': False,
        'EnableContentDownloading': True,
        'EnableContentDeletion': False,
        'EnableRemoteAccess': True,
    },
}

REQUIRED = ('jellyfin_url', 'jellyfin_api_key', 'seerr_url', 'seerr_api_key')


def load_config():
    path = os.environ.get('BROKER_CONFIG', '/config/config.json')
    config = dict(DEFAULTS)
    if os.path.exists(path):
        with open(path) as f:
            config.update(json.load(f))
    for key in ('jellyfin_url', 'seerr_url', 'ntfy_url', 'public_url'):
        config[key] = (config.get(key) or '').rstrip('/')
    missing = [k for k in REQUIRED if not config.get(k)]
    if missing:
        raise SystemExit(f'Missing config values: {", ".join(missing)} (config file {path})')
    return config


CONFIG = {}

# ---------------------------------------------------------------------------------------------------------------------
# Small HTTP client
# ---------------------------------------------------------------------------------------------------------------------


class UpstreamError(Exception):
    def __init__(self, message, status=502):
        super().__init__(message)
        self.status = status


def http_call(method, url, headers=None, body=None, timeout=15):
    """Returns (status, headers, bytes). Never raises for HTTP error statuses, only for connection problems."""
    data = None
    headers = dict(headers or {})
    if body is not None:
        if isinstance(body, (dict, list)):
            data = json.dumps(body).encode()
            headers.setdefault('Content-Type', 'application/json')
        else:
            data = body.encode() if isinstance(body, str) else body
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.headers, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.headers, e.read()
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise UpstreamError(f'Unable to reach {urllib.parse.urlsplit(url).netloc}: {e}')


def call_json(method, url, headers=None, body=None, what='server'):
    status, _, raw = http_call(method, url, headers, body)
    if status >= 400:
        raise UpstreamError(f'{what} returned HTTP {status}', 502)
    return json.loads(raw or b'null')


# ---------------------------------------------------------------------------------------------------------------------
# Jellyfin
# ---------------------------------------------------------------------------------------------------------------------

_auth_cache = {}
_auth_lock = threading.Lock()
AUTH_CACHE_SECONDS = 60


def jellyfin_headers(token):
    return {'Authorization': f'MediaBrowser Client="Frogfin Broker", Version="{VERSION}", Token="{token}"'}


def jellyfin_identify(token):
    """Who owns this Jellyfin token. Returns {id, name, isAdmin} or None if the token is rejected."""
    key = hashlib.sha256(token.encode()).hexdigest()
    now = time.time()
    with _auth_lock:
        cached = _auth_cache.get(key)
        if cached and now - cached[0] < AUTH_CACHE_SECONDS:
            return cached[1]
    status, _, raw = http_call('GET', f"{CONFIG['jellyfin_url']}/Users/Me", jellyfin_headers(token))
    if status in (401, 403):
        return None
    if status != 200:
        raise UpstreamError(f'Jellyfin returned HTTP {status}')
    me = json.loads(raw)
    policy = me.get('Policy') or {}
    if policy.get('IsDisabled'):
        return None
    user = {'id': me['Id'], 'name': me['Name'], 'isAdmin': bool(policy.get('IsAdministrator'))}
    with _auth_lock:
        _auth_cache[key] = (now, user)
        if len(_auth_cache) > 500:
            for k in [k for k, v in _auth_cache.items() if now - v[0] > AUTH_CACHE_SECONDS]:
                _auth_cache.pop(k, None)
    return user


def jellyfin_admin(method, path, body=None):
    return call_json(method, f"{CONFIG['jellyfin_url']}{path}", jellyfin_headers(CONFIG['jellyfin_api_key']), body,
                     'Jellyfin')


def jellyfin_username_taken(username):
    return any(u.get('Name', '').lower() == username.lower() for u in jellyfin_admin('GET', '/Users') or [])


def jellyfin_create_user(username, password):
    """Creates the account and applies friend_policy over its default policy. Returns the new user id."""
    status, _, raw = http_call('POST', f"{CONFIG['jellyfin_url']}/Users/New",
                               jellyfin_headers(CONFIG['jellyfin_api_key']), {'Name': username, 'Password': password})
    if status >= 400:
        raise UpstreamError(raw.decode('utf-8', 'replace').strip() or f'Jellyfin returned HTTP {status}',
                            400 if status == 400 else 502)
    user = json.loads(raw)
    policy = dict(user.get('Policy') or {})
    policy.update(CONFIG['friend_policy'])
    status, _, _ = http_call('POST', f"{CONFIG['jellyfin_url']}/Users/{user['Id']}/Policy",
                             jellyfin_headers(CONFIG['jellyfin_api_key']), policy)
    if status >= 400:
        log.warning('Setting the policy of new user %s failed: HTTP %s', username, status)
    return user['Id']


# ---------------------------------------------------------------------------------------------------------------------
# Seerr
# ---------------------------------------------------------------------------------------------------------------------

_seerr_ids = {}
_seerr_lock = threading.Lock()


def seerr_admin(method, path, body=None):
    # X-API-User 1 is Seerr's own default for API-key calls (the original admin); named here so the intent is visible
    headers = {'X-Api-Key': CONFIG['seerr_api_key'], 'X-Api-User': '1'}
    return call_json(method, f"{CONFIG['seerr_url']}{path}", headers, body, 'Seerr')


def normalize_guid(value):
    return (value or '').replace('-', '').lower()


def seerr_user_id(jellyfin_user):
    """The Seerr user id for a Jellyfin user, importing the user into Seerr the first time."""
    jid = normalize_guid(jellyfin_user['id'])
    with _seerr_lock:
        if jid in _seerr_ids:
            return _seerr_ids[jid]
    status, _, raw = http_call('GET', f"{CONFIG['seerr_url']}/api/v1/user/jellyfin/{jid}",
                               {'X-Api-Key': CONFIG['seerr_api_key'], 'X-Api-User': '1'})
    if status == 404:
        log.info('Importing Jellyfin user %s into Seerr', jellyfin_user['name'])
        seerr_admin('POST', '/api/v1/user/import-from-jellyfin', {'jellyfinUserIds': [jid]})
        status, _, raw = http_call('GET', f"{CONFIG['seerr_url']}/api/v1/user/jellyfin/{jid}",
                                   {'X-Api-Key': CONFIG['seerr_api_key'], 'X-Api-User': '1'})
    if status != 200:
        raise UpstreamError(f'Seerr has no user for {jellyfin_user["name"]} (HTTP {status})')
    seerr_id = int(json.loads(raw)['id'])
    if seerr_id < 1:
        raise UpstreamError('Seerr returned an invalid user id')
    with _seerr_lock:
        _seerr_ids[jid] = seerr_id
    return seerr_id


# Seerr paths the app may reach through the broker. Everything else is refused, the sign-in routes included: the
# broker is the sign-in. A 404 for /auth/jellyfin/quickconnect/* is what tells the app to fall back to the key.
SEERR_ALLOWED = re.compile(
    r'^/api/v1/('
    r'auth/me|status|settings/public|settings/discover|discover/.*|search(/.*)?|movie/.*|tv/.*|person/.*|'
    r'collection/.*|genres/.*|studio/.*|network/.*|keyword/.*|media(/.*)?|request(/.*)?|issue(/.*)?|'
    r'issueComment/.*|user/\d+(/.*)?|user/jellyfin/[0-9a-fA-F-]+|watchlist(/.*)?|blacklist(/.*)?|'
    r'regions|languages|certifications/.*|watchproviders/.*|backdrops|service/.*'
    r')$'
)
# Images go through Seerr's cache without an API key: the app loads them in image views
SEERR_PUBLIC = re.compile(r'^/(imageproxy|avatarproxy)/[\w./%-]+$')
# Response headers worth passing back. Set-Cookie never is: the app has no Seerr session.
PASS_HEADERS = ('Content-Type', 'Cache-Control', 'ETag', 'Last-Modified', 'Expires')


def strip_own_user_id(body, seerr_id):
    """Drops a request body's userId when it names the caller: the call already acts as them, and Seerr refuses any
    userId from users without MANAGE_REQUESTS, even their own."""
    if not body:
        return body
    try:
        data = json.loads(body)
    except ValueError:
        return body
    if isinstance(data, dict) and data.get('userId') is not None:
        try:
            if int(data['userId']) == seerr_id:
                data.pop('userId')
                return json.dumps(data).encode()
        except (TypeError, ValueError):
            pass
    return body


# ---------------------------------------------------------------------------------------------------------------------
# ntfy
# ---------------------------------------------------------------------------------------------------------------------


def notify(title, message, tags='tv', actions=None):
    if not CONFIG.get('ntfy_url'):
        return

    def send():
        headers = {'Title': title.encode('utf-8').decode('latin-1', 'replace'), 'Tags': tags, 'Priority': 'default'}
        if actions:
            headers['Actions'] = actions
        if CONFIG.get('ntfy_token'):
            headers['Authorization'] = f"Bearer {CONFIG['ntfy_token']}"
        try:
            status, _, _ = http_call('POST', CONFIG['ntfy_url'], headers, message, timeout=10)
            if status >= 400:
                log.warning('ntfy returned HTTP %s', status)
        except UpstreamError as e:
            log.warning('ntfy failed: %s', e)

    threading.Thread(target=send, daemon=True).start()


# ---------------------------------------------------------------------------------------------------------------------
# Database
# ---------------------------------------------------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL,          -- the requester's secret; only its hash is kept
  admin_hash TEXT NOT NULL,          -- secret in the notification's approve/deny buttons; only its hash is kept
  client_ip TEXT NOT NULL,
  status TEXT NOT NULL,              -- pending | approved | denied | completed | expired
  created_at REAL NOT NULL,
  decided_at REAL,
  decided_by TEXT
);
"""

_db_local = threading.local()


def db():
    conn = getattr(_db_local, 'conn', None)
    if conn is None:
        conn = sqlite3.connect(CONFIG['db_path'], timeout=10)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA journal_mode=WAL')
        _db_local.conn = conn
    return conn


def init_db():
    os.makedirs(os.path.dirname(CONFIG['db_path']) or '.', exist_ok=True)
    db().executescript(SCHEMA)
    db().commit()


def expire_signups():
    cutoff = time.time() - CONFIG['signup_expiry_days'] * 86400
    db().execute("UPDATE signups SET status='expired' WHERE status IN ('pending','approved') AND created_at < ?",
                 (cutoff,))
    db().commit()


def hash_token(token):
    return hashlib.sha256(token.encode()).hexdigest()


# ---------------------------------------------------------------------------------------------------------------------
# Broker API
# ---------------------------------------------------------------------------------------------------------------------


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


ROUTES = []
# Through the Cloudflare Tunnel the broker shares Jellyfin's domain under this path
PATH_PREFIX = '/frogfin'
SEERR_PREFIX = '/seerr'


def route(method, pattern):
    regex = re.compile('^' + re.sub(r'\{(\w+)\}', r'(?P<\1>[^/]+)', pattern) + '$')

    def wrap(fn):
        ROUTES.append((method, regex, fn))
        return fn
    return wrap


USERNAME_RE = re.compile(r'^[A-Za-z0-9_.-]{3,32}$')


@route('GET', '/api/info')
def info(ctx):
    return {'app': 'frogfin-broker', 'version': VERSION, 'signup': bool(CONFIG['signup_enabled'])}


@route('GET', '/api/me')
def me(ctx):
    user = ctx.require_user()
    return {**user, 'seerrUserId': seerr_user_id(user)}


@route('POST', '/api/signup')
def signup(ctx):
    if not CONFIG['signup_enabled']:
        raise ApiError(403, 'Account requests are turned off')
    expire_signups()
    body = ctx.json()
    username = str(body.get('username') or '').strip()
    display_name = str(body.get('displayName') or '').strip()[:60]
    note = str(body.get('note') or '').strip()[:300]
    if not USERNAME_RE.match(username):
        raise ApiError(400, 'Usernames are 3-32 letters, numbers, dots, dashes or underscores')

    day_ago = time.time() - 86400
    recent = db().execute('SELECT COUNT(*) FROM signups WHERE client_ip=? AND created_at > ?',
                          (ctx.client_ip, day_ago)).fetchone()[0]
    if recent >= CONFIG['signup_per_ip_per_day']:
        raise ApiError(429, 'Too many account requests from this device today, try again tomorrow')
    waiting = db().execute("SELECT COUNT(*) FROM signups WHERE status='pending'").fetchone()[0]
    if waiting >= CONFIG['signup_max_pending']:
        raise ApiError(429, 'Too many account requests are waiting for approval right now')
    taken = db().execute("SELECT 1 FROM signups WHERE lower(username)=lower(?) AND status IN ('pending','approved')",
                         (username,)).fetchone()
    if taken or jellyfin_username_taken(username):
        raise ApiError(409, 'That username is already taken')

    token = secrets.token_urlsafe(24)
    admin_secret = secrets.token_urlsafe(24)
    cur = db().execute("""INSERT INTO signups (username, display_name, note, token_hash, admin_hash, client_ip, status,
                          created_at) VALUES (?,?,?,?,?,?, 'pending', ?)""",
                       (username, display_name, note, hash_token(token), hash_token(admin_secret), ctx.client_ip,
                        time.time()))
    db().commit()
    signup_id = cur.lastrowid
    actions = None
    if CONFIG.get('public_url'):
        base = f"{CONFIG['public_url']}/api/signups/{signup_id}"
        actions = (f'http, Approve, {base}/approve?key={admin_secret}, method=POST, clear=true; '
                   f'http, Deny, {base}/deny?key={admin_secret}, method=POST, clear=true')
    notify(f'Frogfin account request: {username}',
           (display_name + (f' - {note}' if note else '')) or 'No note', 'bust_in_silhouette', actions)
    return {'id': signup_id, 'token': token, 'status': 'pending'}


def get_signup_for_requester(signup_id, token):
    row = db().execute('SELECT * FROM signups WHERE id=?', (signup_id,)).fetchone()
    if not row or not token or not secrets.compare_digest(row['token_hash'], hash_token(token)):
        raise ApiError(404, 'Account request not found')
    return row


@route('GET', '/api/signup/{id}')
def signup_status(ctx, id):
    expire_signups()
    row = get_signup_for_requester(id, ctx.query.get('token', [''])[0])
    return {'status': row['status'], 'username': row['username']}


@route('POST', '/api/signup/{id}/complete')
def signup_complete(ctx, id):
    body = ctx.json()
    row = get_signup_for_requester(id, str(body.get('token') or ''))
    if row['status'] != 'approved':
        raise ApiError(409, f"Account request is {row['status']}")
    password = str(body.get('password') or '')
    if len(password) < 8:
        raise ApiError(400, 'Passwords need at least 8 characters')
    # The password goes straight to Jellyfin and is never stored here
    user_id = jellyfin_create_user(row['username'], password)
    db().execute("UPDATE signups SET status='completed' WHERE id=?", (row['id'],))
    db().commit()
    try:
        seerr_user_id({'id': user_id, 'name': row['username']})
    except UpstreamError as e:
        # Not fatal: the first Discover call imports them again
        log.warning('Seerr import of %s failed: %s', row['username'], e)
    notify(f'New Frogfin account ready: {row["username"]}',
           f'{row["username"]} set their password and can sign in now.', 'white_check_mark')
    return {'status': 'completed', 'username': row['username']}


def decide_signup(ctx, signup_id, status):
    row = db().execute('SELECT * FROM signups WHERE id=?', (signup_id,)).fetchone()
    if not row:
        raise ApiError(404, 'Account request not found')
    # Either the one-off key from the notification, or a Jellyfin admin
    key = ctx.query.get('key', [''])[0]
    if key and secrets.compare_digest(row['admin_hash'], hash_token(key)):
        decided_by = 'ntfy'
    else:
        decided_by = ctx.require_admin()['name']
    if row['status'] != 'pending':
        raise ApiError(409, f"Account request is already {row['status']}")
    db().execute('UPDATE signups SET status=?, decided_at=?, decided_by=? WHERE id=?',
                 (status, time.time(), decided_by, row['id']))
    db().commit()
    return {'status': status}


@route('POST', '/api/signups/{id}/approve')
def approve_signup(ctx, id):
    return decide_signup(ctx, id, 'approved')


@route('POST', '/api/signups/{id}/deny')
def deny_signup(ctx, id):
    return decide_signup(ctx, id, 'denied')


@route('GET', '/api/signups')
def list_signups(ctx):
    ctx.require_admin()
    expire_signups()
    rows = db().execute("SELECT * FROM signups WHERE status='pending' ORDER BY created_at").fetchall()
    return {'signups': [{'id': r['id'], 'username': r['username'], 'displayName': r['display_name'],
                         'note': r['note'], 'createdAt': int(r['created_at'] * 1000)} for r in rows]}


# ---------------------------------------------------------------------------------------------------------------------
# HTTP handling
# ---------------------------------------------------------------------------------------------------------------------


class Handler(BaseHTTPRequestHandler):
    server_version = 'frogfin-broker'
    protocol_version = 'HTTP/1.1'

    @property
    def client_ip(self):
        # Behind the Cloudflare Tunnel every request comes from cloudflared; Cloudflare names the real client
        return self.headers.get('CF-Connecting-IP') or self.client_address[0]

    def read_body(self, limit=256 * 1024):
        length = int(self.headers.get('Content-Length') or 0)
        if length > limit:
            raise ApiError(413, 'Request too large')
        return self.rfile.read(length) if length else b''

    def json(self):
        raw = self.read_body(64 * 1024)
        try:
            data = json.loads(raw or b'{}')
        except ValueError:
            raise ApiError(400, 'Invalid JSON')
        if not isinstance(data, dict):
            raise ApiError(400, 'Expected a JSON object')
        return data

    def token(self):
        # The app sends its Jellyfin token in X-Api-Key (it uses Seerr's API-key mode) or as a bearer token
        auth = self.headers.get('Authorization', '')
        if auth.startswith('Bearer '):
            return auth[7:].strip()
        return (self.headers.get('X-Api-Key') or '').strip()

    def require_user(self):
        token = self.token()
        if len(token) < 16:
            raise ApiError(401, 'Sign in to Jellyfin first')
        user = jellyfin_identify(token)
        if not user:
            raise ApiError(401, 'Jellyfin session expired')
        return user

    def require_admin(self):
        user = self.require_user()
        if not user['isAdmin']:
            raise ApiError(403, 'Only admins can do that')
        return user

    def send_json(self, status, payload):
        self.send_raw(status, json.dumps(payload).encode(), {'Content-Type': 'application/json'})

    def send_raw(self, status, body, headers):
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def do_GET(self):
        self.dispatch('GET')

    def do_POST(self):
        self.dispatch('POST')

    def do_PUT(self):
        self.dispatch('PUT')

    def do_DELETE(self):
        self.dispatch('DELETE')

    def proxy_seerr(self, method, path, query):
        public = method == 'GET' and SEERR_PUBLIC.match(path)
        if not public and not SEERR_ALLOWED.match(path):
            raise ApiError(404, 'Not found')
        headers = {'Accept': self.headers.get('Accept', 'application/json')}
        body = None
        if public:
            # No key at all: Seerr serves its image cache to anyone
            pass
        else:
            user = self.require_user()
            lookup = re.match(r'^/api/v1/user/jellyfin/([0-9a-fA-F-]+)$', path)
            if lookup and normalize_guid(lookup.group(1)) != normalize_guid(user['id']):
                # Only your own account: the app looks itself up, and nobody needs to look up anyone else
                raise ApiError(403, 'Only your own account')
            seerr_id = seerr_user_id(user)
            # Never without X-API-User: an API-key call that names nobody acts as Seerr's admin
            headers.update({'X-Api-Key': CONFIG['seerr_api_key'], 'X-Api-User': str(seerr_id)})
            if method in ('POST', 'PUT'):
                body = self.read_body()
                if path.startswith('/api/v1/request'):
                    body = strip_own_user_id(body, seerr_id)
                headers['Content-Type'] = self.headers.get('Content-Type', 'application/json')
            elif method == 'DELETE':
                self.read_body()
        url = f"{CONFIG['seerr_url']}{path}" + (f'?{query}' if query else '')
        status, resp_headers, data = http_call(method, url, headers, body, timeout=30)
        out = {k: resp_headers[k] for k in PASS_HEADERS if resp_headers and resp_headers.get(k)}
        self.send_raw(status, data, out)

    def dispatch(self, method):
        parsed = urllib.parse.urlsplit(self.path)
        self.query = urllib.parse.parse_qs(parsed.query)
        path = parsed.path
        if path == PATH_PREFIX or path.startswith(PATH_PREFIX + '/'):
            path = path[len(PATH_PREFIX):] or '/'
        try:
            if '..' in path or '//' in path:
                raise ApiError(404, 'Not found')
            if path.startswith(SEERR_PREFIX + '/'):
                return self.proxy_seerr(method, path[len(SEERR_PREFIX):], parsed.query)
            for route_method, regex, fn in ROUTES:
                match = regex.match(path)
                if match and route_method == method:
                    return self.send_json(200, fn(self, **match.groupdict()))
            raise ApiError(404, 'Not found')
        except ApiError as e:
            self.send_json(e.status, {'error': str(e)})
        except UpstreamError as e:
            log.warning('%s %s: %s', method, parsed.path, e)
            self.send_json(e.status, {'error': str(e)})
        except Exception:
            log.exception('%s %s failed', method, parsed.path)
            self.send_json(500, {'error': 'Something went wrong on the server'})

    def log_message(self, fmt, *args):
        # Paths only: query strings can hold signup tokens and approval keys
        log.info('%s "%s" %s', self.client_ip, self.requestline.split('?')[0], args[1] if len(args) > 1 else '')


def main():
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    CONFIG.update(load_config())
    init_db()
    server = ThreadingHTTPServer(('0.0.0.0', int(CONFIG['port'])), Handler)
    log.info('frogfin-broker v%s listening on port %s', VERSION, CONFIG['port'])
    server.serve_forever()


if __name__ == '__main__':
    main()
