"""Tests for the Frogfin broker against fake Jellyfin and Seerr servers. Run: python3 -m unittest test_broker"""

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import broker

GOOD = 'jellyfin-token-friend-0001'
ADMIN = 'jellyfin-token-admin-00001'
SEERR_KEY = 'seerr-secret-key'
JF_KEY = 'jellyfin-admin-api-key'


class Fake:
    """Shared state of the fake upstreams."""
    def __init__(self):
        self.seerr_calls = []
        self.seerr_users = {'aaaa1111': 7}  # jellyfin id -> seerr id
        self.imported = []
        self.jf_users = [{'Name': 'friend', 'Id': 'aaaa1111'}]
        self.created = []
        self.policies = {}


def make_upstream(fake):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, status, payload, headers=None):
            body = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def body(self):
            n = int(self.headers.get('Content-Length') or 0)
            return json.loads(self.rfile.read(n) or b'null') if n else None

        def handle_any(self):
            path = self.path
            if path.startswith('/jf'):
                path = path[3:]
                auth = self.headers.get('Authorization', '')
                if path == '/Users/Me':
                    if f'Token="{GOOD}"' in auth:
                        return self.reply(200, {'Id': 'aaaa-1111', 'Name': 'friend', 'Policy': {}})
                    if f'Token="{ADMIN}"' in auth:
                        return self.reply(200, {'Id': 'bbbb2222', 'Name': 'boss', 'Policy': {'IsAdministrator': True}})
                    return self.reply(401, {})
                if f'Token="{JF_KEY}"' not in auth:
                    return self.reply(401, {})
                if path == '/Users' and self.command == 'GET':
                    return self.reply(200, fake.jf_users)
                if path == '/Users/New':
                    b = self.body()
                    fake.created.append(b)
                    return self.reply(200, {'Id': 'cccc3333', 'Name': b['Name'], 'Policy': {'IsHidden': True}})
                if path.endswith('/Policy'):
                    fake.policies[path.split('/')[2]] = self.body()
                    return self.reply(204, {})
                return self.reply(404, {})
            # Seerr
            path = path[len('/seerr'):]
            body = self.body() if self.command in ('POST', 'PUT') else None
            fake.seerr_calls.append({'method': self.command, 'path': path, 'key': self.headers.get('X-Api-Key'),
                                     'user': self.headers.get('X-Api-User'), 'body': body,
                                     'cookie': self.headers.get('Cookie')})
            if self.headers.get('X-Api-Key') != SEERR_KEY and not path.startswith('/imageproxy'):
                return self.reply(403, {})
            if path.startswith('/api/v1/user/jellyfin/'):
                jid = path.rsplit('/', 1)[1].replace('-', '').lower()
                if jid in fake.seerr_users:
                    return self.reply(200, {'id': fake.seerr_users[jid]})
                return self.reply(404, {})
            if path == '/api/v1/user/import-from-jellyfin':
                for jid in body['jellyfinUserIds']:
                    fake.imported.append(jid)
                    fake.seerr_users[jid] = 40 + len(fake.imported)
                return self.reply(201, [])
            return self.reply(200, {'ok': True, 'path': path}, {'Set-Cookie': 'connect.sid=x'})

        do_GET = do_POST = do_PUT = do_DELETE = handle_any

    return H


def start(handler):
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class BrokerTest(unittest.TestCase):
    def setUp(self):
        self.fake = Fake()
        self.upstream = start(make_upstream(self.fake))
        up = f'http://127.0.0.1:{self.upstream.server_port}'
        self.tmp = tempfile.TemporaryDirectory()
        broker.CONFIG.clear()
        broker.CONFIG.update(broker.DEFAULTS)
        broker.CONFIG.update({'jellyfin_url': up + '/jf', 'jellyfin_api_key': JF_KEY, 'seerr_url': up + '/seerr',
                              'seerr_api_key': SEERR_KEY, 'db_path': os.path.join(self.tmp.name, 'b.db')})
        broker._db_local.conn = None
        broker._auth_cache.clear()
        broker._seerr_ids.clear()
        broker.init_db()
        self.server = start(broker.Handler)
        self.base = f'http://127.0.0.1:{self.server.server_port}/frogfin'

    def tearDown(self):
        self.server.shutdown()
        self.upstream.shutdown()
        self.tmp.cleanup()

    def call(self, method, path, body=None, token=None, headers=None):
        h = dict(headers or {})
        if token:
            h['X-Api-Key'] = token
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h['Content-Type'] = 'application/json'
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, dict(r.headers), json.loads(r.read() or b'null')
        except urllib.error.HTTPError as e:
            return e.code, dict(e.headers), json.loads(e.read() or b'null')

    # -- Seerr proxy --

    def test_proxy_acts_as_the_jellyfin_user(self):
        status, headers, data = self.call('GET', '/seerr/api/v1/discover/trending?page=1', token=GOOD)
        self.assertEqual(status, 200)
        call = self.fake.seerr_calls[-1]
        self.assertEqual(call['path'], '/api/v1/discover/trending?page=1')
        self.assertEqual((call['key'], call['user']), (SEERR_KEY, '7'))
        self.assertNotIn('Set-Cookie', headers)

    def test_proxy_refuses_without_valid_token(self):
        self.assertEqual(self.call('GET', '/seerr/api/v1/discover/trending')[0], 401)
        self.assertEqual(self.call('GET', '/seerr/api/v1/discover/trending', token='not-a-real-token-xx')[0], 401)
        self.assertEqual(self.fake.seerr_calls, [])

    def test_every_keyed_call_names_a_user(self):
        self.call('GET', '/seerr/api/v1/auth/me', token=GOOD)
        self.call('POST', '/seerr/api/v1/request', {'mediaType': 'movie', 'mediaId': 1}, token=GOOD)
        for call in self.fake.seerr_calls:
            if call['key']:
                self.assertTrue(call['user'], call)

    def test_admin_and_signin_routes_are_not_proxied(self):
        for path in ('/seerr/api/v1/settings/main', '/seerr/api/v1/auth/jellyfin',
                     '/seerr/api/v1/auth/jellyfin/quickconnect/initiate', '/seerr/api/v1/user',
                     '/seerr/api/v1/user/import-from-jellyfin', '/seerr/api/v1/../v1/settings/main'):
            self.assertEqual(self.call('GET', path, token=GOOD)[0], 404, path)
        self.assertEqual(self.fake.seerr_calls, [])

    def test_request_drops_own_user_id_only(self):
        self.call('POST', '/seerr/api/v1/request', {'mediaType': 'movie', 'mediaId': 5, 'userId': 7}, token=GOOD)
        self.assertNotIn('userId', self.fake.seerr_calls[-1]['body'])
        self.call('POST', '/seerr/api/v1/request', {'mediaType': 'movie', 'mediaId': 5, 'userId': 1}, token=GOOD)
        self.assertEqual(self.fake.seerr_calls[-1]['body']['userId'], 1)  # Seerr refuses it itself

    def test_unknown_user_is_imported_into_seerr(self):
        self.fake.seerr_users.pop('aaaa1111')
        status, _, data = self.call('GET', '/api/me', token=GOOD)
        self.assertEqual(status, 200)
        self.assertEqual(self.fake.imported, ['aaaa1111'])
        self.assertEqual(data['seerrUserId'], 41)

    def test_jellyfin_lookup_is_own_account_only(self):
        self.assertEqual(self.call('GET', '/seerr/api/v1/user/jellyfin/aaaa-1111', token=GOOD)[0], 200)
        self.assertEqual(self.call('GET', '/seerr/api/v1/user/jellyfin/bbbb2222', token=GOOD)[0], 403)

    def test_cookies_are_not_forwarded(self):
        self.call('GET', '/seerr/api/v1/status', token=GOOD, headers={'Cookie': 'connect.sid=stolen'})
        self.assertIsNone(self.fake.seerr_calls[-1]['cookie'])

    def test_images_need_no_token_and_get_no_key(self):
        status, _, _ = self.call('GET', '/seerr/imageproxy/tmdb/t/p/w300/abc.jpg')
        self.assertEqual(status, 200)
        self.assertIsNone(self.fake.seerr_calls[-1]['key'])

    # -- signup --

    def test_signup_flow_with_ntfy_key(self):
        broker.CONFIG['public_url'] = 'https://example.invalid/frogfin'
        sent = []
        original = broker.notify
        self.addCleanup(setattr, broker, 'notify', original)
        broker.notify = lambda title, msg, tags='tv', actions=None: sent.append(actions)
        status, _, s = self.call('POST', '/api/signup', {'username': 'newpal', 'displayName': 'Pal'})
        self.assertEqual(status, 200)
        key = sent[0].split('key=')[1].split(',')[0]

        # Not approved yet
        self.assertEqual(self.call('POST', f'/api/signup/{s["id"]}/complete',
                                   {'token': s['token'], 'password': 'longenough'})[0], 409)
        # Wrong key cannot approve
        self.assertEqual(self.call('POST', f'/api/signups/{s["id"]}/approve?key=wrong')[0], 401)
        self.assertEqual(self.call('POST', f'/api/signups/{s["id"]}/approve?key={key}')[0], 200)
        self.assertEqual(self.call('GET', f'/api/signup/{s["id"]}?token={s["token"]}')[2]['status'], 'approved')

        status, _, done = self.call('POST', f'/api/signup/{s["id"]}/complete',
                                    {'token': s['token'], 'password': 'longenough'})
        self.assertEqual((status, done['status']), (200, 'completed'))
        self.assertEqual(self.fake.created, [{'Name': 'newpal', 'Password': 'longenough'}])
        policy = self.fake.policies['cccc3333']
        self.assertFalse(policy['IsAdministrator'])
        self.assertTrue(policy['IsHidden'])  # kept from Jellyfin's default
        self.assertIn('cccc3333', self.fake.imported)
        # The password is nowhere in the database
        raw = open(broker.CONFIG['db_path'], 'rb').read()
        self.assertNotIn(b'longenough', raw)

    def test_signup_rejects_taken_name_and_limits_per_ip(self):
        self.assertEqual(self.call('POST', '/api/signup', {'username': 'Friend'})[0], 409)
        for n in range(3):
            self.assertEqual(self.call('POST', '/api/signup', {'username': f'pal{n}'})[0], 200)
        self.assertEqual(self.call('POST', '/api/signup', {'username': 'pal9'})[0], 429)

    def test_only_admins_approve_without_key(self):
        _, _, s = self.call('POST', '/api/signup', {'username': 'newpal'})
        self.assertEqual(self.call('POST', f'/api/signups/{s["id"]}/approve', token=GOOD)[0], 403)
        self.assertEqual(self.call('GET', '/api/signups', token=GOOD)[0], 403)
        self.assertEqual(len(self.call('GET', '/api/signups', token=ADMIN)[2]['signups']), 1)
        self.assertEqual(self.call('POST', f'/api/signups/{s["id"]}/deny', token=ADMIN)[0], 200)
        self.assertEqual(self.call('POST', f'/api/signup/{s["id"]}/complete',
                                   {'token': s['token'], 'password': 'longenough'})[0], 409)


if __name__ == '__main__':
    unittest.main()
