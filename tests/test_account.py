import tempfile
import unittest
from pathlib import Path

from werkzeug.security import check_password_hash
from vhub.admin import configure
from vhub.app import create_app
from vhub.auth import COOKIE


class AccountTests(unittest.TestCase):
    password = 'only for these tests'
    headers = {'X-VHub-Request': '1'}

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.data = root / 'data'
        self.config = dict(TESTING=True, MEDIA_DIR=root/'media', DATA_DIR=self.data, START_WORKERS=False)
        configure(self.data, prompt=lambda _: self.password)
        self.app = create_app(self.config)
        self.lib = self.app.extensions['library']
        self.client = self.app.test_client()
        self.login(self.client)
        self.ids = [f'{i:024x}' for i in range(40)]
        with self.lib.db() as db:
            db.executemany('INSERT INTO videos(id,path,title,search,folder,size,mtime_ns,added,signature) VALUES(?,?,?,?,?,1,1,1,?)',
                           ((vid, vid+'.mp4', f'Movie {i}', f'movie {i}', 'A' if i%2 else 'B', 'sig') for i,vid in enumerate(self.ids)))

    def login(self, client):
        res = client.post('/api/login', json={'username':'admin','password':self.password}, headers=self.headers)
        self.assertEqual(res.status_code, 200)
        return res

    def tag(self, name):
        res = self.client.post('/api/tags', json={'name':name}, headers=self.headers)
        self.assertEqual(res.status_code, 201)
        return res.json['id']

    def mutate(self, path, method='PUT', body=None):
        res = self.client.open(path, method=method, json=body, headers=self.headers)
        self.assertEqual(res.status_code, 200, res.data)

    def videos(self, search):
        res = self.client.get('/api/videos?'+search)
        self.assertEqual(res.status_code, 200)
        return res.json['items']

    def test_require_authentication_everywhere(self):
        anon = self.app.test_client()
        self.assertEqual(anon.get('/').location, '/login')
        for path in ['/api/videos','/api/status','/api/tags','/static/index.html', '/media/id','/media/id?version=compatible','/thumb/id','/subtitles/id']:
            self.assertEqual(anon.get(path, headers={'Range':'bytes=1-2'}).status_code, 401, path)
        self.assertEqual(anon.head('/media/id').status_code, 401)
        self.assertEqual(anon.delete('/api/history', headers=self.headers).status_code, 401)
        self.assertEqual(anon.get('/healthz').json, {'ok':True})
        with anon.get('/login') as response:
            self.assertEqual(response.status_code, 200)
        self.assertEqual(anon.post('/api/login', json={'username':'admin','password':self.password}).status_code, 403)
        for origin in ['https://elsewhere.example','http://other.test']:
            self.assertEqual(anon.post('/api/login', json={}, headers={**self.headers, 'Origin':origin}).status_code,403)
        self.assertEqual(anon.post('/api/login', json={'username':'admin','password':'wrong'}, headers=self.headers).status_code, 401)
        cookie = self.login(anon).headers['Set-Cookie']
        self.assertIn('HttpOnly',cookie)
        self.assertIn('SameSite=',cookie)
        old = anon.get_cookie(COOKIE).value
        self.assertEqual(anon.post('/api/logout', headers=self.headers).status_code, 200)
        anon.set_cookie(COOKIE,old)
        self.assertEqual(anon.get('/api/videos').status_code,401)

    def test_credentials_persist_and_reset_revokes_sessions(self):
        self.assertFalse(configure(self.data, prompt=lambda _: self.fail('Unexpected password prompt')))
        with self.lib.db() as db:
            stored = db.execute('SELECT password_hash FROM admin').fetchone()[0]
            self.assertTrue(stored.startswith('scrypt:'))
            self.assertTrue(check_password_hash(stored,self.password))
            self.assertNotIn(self.password,stored)
            self.assertNotEqual(db.execute('SELECT digest FROM sessions').fetchone()[0], self.client.get_cookie(COOKIE).value)
        client2 = create_app(self.config).test_client()
        client2.set_cookie(COOKIE, self.client.get_cookie(COOKIE).value)
        self.assertEqual(client2.get('/api/status').status_code,200)
        self.login(client2)
        configure(self.data, reset=True, prompt=lambda _: 'new test password')
        self.assertEqual(client2.get('/api/status').status_code, 401)
        self.assertEqual(self.client.get('/api/status').status_code, 401)
        self.assertEqual(client2.post('/api/login',json={'username':'admin','password':self.password},headers=self.headers).status_code,401)
        self.password = 'new test password'
        self.login(self.client)

    def test_expired_session_and_secure_cookie(self):
        with self.lib.db() as db:
            db.execute('UPDATE sessions SET expires=0')
        self.assertEqual(self.client.get('/api/videos').status_code,401)
        secure = create_app({**self.config, 'SECURE_COOKIE':True}).test_client()
        res = secure.post('/api/login', headers={**self.headers,'Origin':'https://localhost'},
                          json={'username':'admin','password':self.password})
        self.assertEqual(res.status_code,200)
        self.assertIn('Secure',res.headers['Set-Cookie'])

    def test_no_default_password_or_web_setup(self):
        path = self.data.parent/'fresh'
        with self.assertRaisesRegex(RuntimeError, 'Admin not configured'):
            create_app({**self.config,'DATA_DIR':path})
        with self.assertRaises(ValueError):
            configure(path,prompt=lambda _: 'short')
        with self.assertRaisesRegex(ValueError, 'match'):
            configure(path,prompt=lambda _, it=iter(['a new password', 'differs']): next(it))
        with self.assertRaises(RuntimeError):
            create_app({**self.config,'DATA_DIR':path})

    def test_tag_lifecycle_and_intersection(self):
        music, film = self.tag(' Music '), self.tag('Film')
        self.assertEqual(self.client.post('/api/tags',json={'name':'MUSIC'},headers=self.headers).status_code,409)
        self.assertEqual(self.client.patch(f'/api/tags/{film}',json={'name':'  '},headers=self.headers).status_code,400)
        for vid, tag in [(self.ids[0],music),(self.ids[1],music),(self.ids[1],film),(self.ids[2],film)]:
            self.mutate(f'/api/videos/{vid}/tags/{tag}')
        filtered = f'tag={music}&tag={film}'
        self.assertEqual([r['id'] for r in self.videos(filtered+'&folder=A&q=movie')],[self.ids[1]])
        self.assertFalse(self.videos(filtered+'&folder=B'))
        self.assertFalse(self.videos(filtered+'&tag=9999'))
        self.assertEqual(len(self.videos(filtered+f'&tag={music}')),1)
        self.mutate(f'/api/tags/{music}','PATCH', {'name':'Soundtrack'})
        self.client = create_app(self.config).test_client()
        self.login(self.client)
        self.assertEqual([t['name'] for t in self.videos(filtered)[0]['tags']],['Film','Soundtrack'])
        self.mutate(f'/api/videos/{self.ids[1]}/tags/{music}','DELETE')
        self.assertFalse(self.videos(filtered))
        self.mutate(f'/api/tags/{film}','DELETE')
        self.assertFalse(self.videos('ids='+self.ids[2])[0]['tags'])
        self.assertEqual(self.client.get('/api/tags').json['items'],[{'id':music,'name':'Soundtrack'}])
        self.assertEqual(self.client.put(f'/api/videos/missing/tags/{music}',headers=self.headers).status_code,404)
        self.assertEqual(self.client.get('/api/videos?tag=bad').status_code,400)

    def test_history_resume_clear_and_independent_metadata(self):
        a,b = self.ids[:2]
        tag = self.tag('Keep me')
        self.mutate(f'/api/videos/{a}/tags/{tag}')
        self.mutate(f'/api/videos/{a}/favorite')
        def watch(vid,t,done):
            self.mutate(f'/api/videos/{vid}/progress', body=dict(position=t, duration=120, finished=done))
        watch(a,10,False); watch(a,15,False); watch(b,120,True)
        self.client = create_app(self.config).test_client()
        self.login(self.client)
        self.assertEqual([r['id'] for r in self.videos('view=history')],[b,a])
        self.assertEqual(self.videos('view=continue')[0]['progress']['position'],15)
        self.assertEqual(len(self.videos('view=continue')),1)
        self.assertEqual(self.client.put(f'/api/videos/{a}/progress',headers=self.headers,json={'position':-1}).status_code,400)
        self.mutate('/api/history','DELETE')
        self.assertFalse(self.videos('view=history'))
        self.assertFalse(self.videos('view=continue'))
        kept = self.videos(f'view=favorites&tag={tag}')
        self.assertEqual(len(kept),1)
        self.assertIsNone(kept[0]['progress'])

    def test_shuffle_is_seeded_and_paged_after_filtering(self):
        query = 'folder=B&sort=shuffle&seed=abcdef'
        all_ids = [r['id'] for r in self.videos(query)]
        paged = [r['id'] for n in range(1,5) for r in self.videos(query+f'&page={n}&limit=5')]
        self.assertEqual(all_ids,paged)
        self.assertEqual(set(paged),set(self.ids[::2]))
        self.assertNotEqual(paged,[r['id'] for r in self.videos(query.replace('abcdef','1234'))])

    def test_import_browser_does_not_override_existing_history(self):
        a,b = self.ids[:2]
        p = dict(position=9,duration=12,updated=1500000000000,finished=False)
        self.mutate(f'/api/videos/{a}/progress', body={**p,'position':11})
        self.mutate('/api/import-browser','POST',dict(progress={a:p,b:p,'missing':p},favorites=[b,'missing']))
        self.assertEqual([r['progress']['position'] for r in self.videos('view=history')],[11,9])
        self.assertEqual([r['id'] for r in self.videos('view=favorites')],[b])
        self.mutate('/api/favorites','DELETE')
        self.assertFalse(self.videos('view=favorites'))
        self.assertEqual(len(self.videos('view=history')),2)
