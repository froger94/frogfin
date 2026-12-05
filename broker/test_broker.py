"""Tests for the Frogfin broker against fake Jellyfin and Seerr servers. Run: python3 -m unittest test_broker"""

import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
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
        self.pushes = []
        self.gone_tokens = set()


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
            if path == '/oauth/token':
                n = int(self.headers.get('Content-Length') or 0)
                form = urllib.parse.parse_qs(self.rfile.read(n).decode())
                fake.jwt = form['assertion'][0]
                return self.reply(200, {'access_token': 'google-access', 'expires_in': 3600})
            if path.startswith('/fcm/v1/projects/frogfin-test/messages:send'):
                msg = self.body()['message']
                if msg['token'] in fake.gone_tokens:
                    return self.reply(404, {'error': {'status': 'NOT_FOUND'}})
                fake.pushes.append({'auth': self.headers.get('Authorization'), **msg})
                return self.reply(200, {'name': 'projects/frogfin-test/messages/1'})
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
        up = self.up = f'http://127.0.0.1:{self.upstream.server_port}'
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

    # -- push notifications --

    def enable_push(self):
        key = os.path.join(self.tmp.name, 'key.pem')
        subprocess.run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', key],
                       check=True, capture_output=True)
        account = os.path.join(self.tmp.name, 'sa.json')
        with open(account, 'w') as f:
            json.dump({'project_id': 'frogfin-test', 'client_email': 'push@frogfin-test.iam',
                       'private_key': open(key).read(), 'token_uri': self.up + '/oauth/token'}, f)
        broker.CONFIG.update({'fcm_service_account': account, 'fcm_api_url': self.up + '/fcm',
                              'seerr_webhook_secret': 'hook-secret'})
        broker._fcm.update(token=None, expires=0, account=None)
        return key

    def wait_for(self, check):
        for _ in range(100):
            if check():
                return
            time.sleep(0.02)
        self.fail('timed out')

    def test_signature_verifies_with_openssl(self):
        key = self.enable_push()
        n, d = broker.rsa_private_key(open(key).read())
        sig = os.path.join(self.tmp.name, 'sig')
        msg = os.path.join(self.tmp.name, 'msg')
        open(msg, 'wb').write(b'header.claims')
        open(sig, 'wb').write(broker.rs256_sign(b'header.claims', n, d))
        pub = os.path.join(self.tmp.name, 'pub.pem')
        subprocess.run(['openssl', 'pkey', '-in', key, '-pubout', '-out', pub], check=True, capture_output=True)
        ok = subprocess.run(['openssl', 'dgst', '-sha256', '-verify', pub, '-signature', sig, msg],
                            capture_output=True)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)

    def test_only_admins_register_devices(self):
        self.assertEqual(self.call('POST', '/api/push/devices', {'token': 'x' * 40}, token=GOOD)[0], 403)
        self.assertEqual(self.call('POST', '/api/push/devices', {'token': 'x' * 40})[0], 401)
        self.assertEqual(self.call('POST', '/api/push/devices', {'token': 'bad token'}, token=ADMIN)[0], 400)
        self.assertEqual(self.call('POST', '/api/push/devices', {'token': 'x' * 40}, token=ADMIN)[0], 200)
        self.call('POST', '/api/push/devices/remove', {'token': 'x' * 40}, token=GOOD)
        self.assertEqual(broker.db().execute('SELECT COUNT(*) FROM push_devices').fetchone()[0], 0)

    def test_signup_pushes_to_admin_devices_with_buttons(self):
        self.enable_push()
        self.call('POST', '/api/push/devices', {'token': 'admin-phone-token-0001'}, token=ADMIN)
        _, _, s = self.call('POST', '/api/signup', {'username': 'newpal', 'note': 'hi'})
        self.wait_for(lambda: self.fake.pushes)
        push = self.fake.pushes[0]
        self.assertEqual(push['auth'], 'Bearer google-access')
        self.assertEqual(push['token'], 'admin-phone-token-0001')
        self.assertEqual((push['data']['categoryId'], push['data']['channelId']), ('frogfinSignup', 'account'))
        self.assertEqual(json.loads(push['data']['body'])['id'], s['id'])
        self.assertIn('newpal', push['data']['title'])
        claims = json.loads(broker.base64.urlsafe_b64decode(self.fake.jwt.split('.')[1] + '=='))
        self.assertEqual(claims['scope'], broker.FCM_SCOPE)

    def test_seerr_webhook_needs_its_secret_and_pushes_pending_requests(self):
        self.enable_push()
        self.call('POST', '/api/push/devices', {'token': 'admin-phone-token-0001'}, token=ADMIN)
        event = {'notification_type': 'MEDIA_PENDING', 'subject': 'Home Alone (1990)', 'request_id': '73',
                 'requestedBy': 'frogfintest5'}
        self.assertEqual(self.call('POST', '/api/hooks/seerr', event)[0], 401)
        self.assertEqual(self.call('POST', '/api/hooks/seerr', event, headers={'Authorization': 'nope'})[0], 401)
        self.assertEqual(self.call('POST', '/api/hooks/seerr', {**event, 'notification_type': 'MEDIA_APPROVED'},
                                   headers={'Authorization': 'hook-secret'})[2], {'ignored': True})
        self.assertEqual(self.call('POST', '/api/hooks/seerr', event, headers={'Authorization': 'hook-secret'})[0], 200)
        self.wait_for(lambda: self.fake.pushes)
        data = self.fake.pushes[0]['data']
        self.assertEqual((data['categoryId'], data['channelId']), ('frogfinRequest', 'requests'))
        self.assertEqual(json.loads(data['body']), {'kind': 'request', 'id': 73,
                                                    'url': '/(auth)/(tabs)/(more)/pending-requests'})
        self.assertIn('frogfintest5', data['message'])

    def test_devices_firebase_forgot_are_removed(self):
        self.enable_push()
        self.call('POST', '/api/push/devices', {'token': 'old-phone-token-000001'}, token=ADMIN)
        self.fake.gone_tokens.add('old-phone-token-000001')
        self.call('POST', '/api/signup', {'username': 'newpal'})
        self.wait_for(lambda: not broker.db().execute('SELECT 1 FROM push_devices').fetchone())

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
