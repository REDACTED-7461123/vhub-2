"""Account library views and organization. Video IDs are stable across rescans."""
import hashlib
import math
import re
import sqlite3
import time

from flask import abort, jsonify, request


SCHEMA = '''
    CREATE TABLE IF NOT EXISTS tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS video_tags (
        video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY(video_id,tag_id));
    CREATE INDEX IF NOT EXISTS tagged_videos ON video_tags(tag_id,video_id);
    CREATE TABLE IF NOT EXISTS history (
        video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
        position REAL NOT NULL, duration REAL NOT NULL, finished INTEGER NOT NULL, watched REAL NOT NULL);
    CREATE INDEX IF NOT EXISTS recent_history ON history(watched DESC);
    CREATE TABLE IF NOT EXISTS favorites (video_id TEXT PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE);
'''

VIEW = ''' FROM videos v LEFT JOIN history h ON h.video_id=v.id
           LEFT JOIN favorites f ON f.video_id=v.id '''
FIELDS = '''v.*, h.position, h.duration AS playback_duration, h.finished, h.watched,
            f.video_id IS NOT NULL AS favorite'''
SORTS = {'new': 'v.added DESC, v.title COLLATE NOCASE', 'name': 'v.title COLLATE NOCASE',
         'duration': 'v.duration DESC', 'old': 'v.added, v.title COLLATE NOCASE', 'watched': 'h.watched DESC'}


def json_object():
    obj = request.get_json()
    if not isinstance(obj, dict):
        abort(400, 'Expected a JSON object.')
    return obj


def placeholders(values):
    return ','.join('?' for _ in values)


def items_with_metadata(db, rows):
    items = {}
    for row in rows:
        item = dict(row)
        progress = {key: item.pop(field) for key, field in (
            ('position', 'position'), ('duration', 'playback_duration'), ('finished', 'finished'), ('watched', 'watched'))}
        progress['finished'] = bool(progress['finished'])
        item.update(progress=progress if progress['watched'] is not None else None, tags=[], favorite=bool(item['favorite']))
        items[item['id']] = item
    if items:
        for row in db.execute(f'''SELECT vt.video_id, t.id, t.name FROM video_tags vt JOIN tags t ON t.id=vt.tag_id
                                WHERE vt.video_id IN ({placeholders(items)}) ORDER BY t.name_key''', list(items)):
            items[row['video_id']]['tags'].append(dict(id=row['id'], name=row['name']))
    return list(items.values())


def video_detail(db, video_id):
    items = items_with_metadata(db, db.execute(f'SELECT {FIELDS} {VIEW} WHERE v.id=?', (video_id,)))
    if not items:
        abort(404, 'Video not found.')
    return items[0]


def progress_values(body):
    pos, duration, finished = (body.get(key) for key in ('position', 'duration', 'finished'))
    if not (all(type(n) in (int, float) and 0 <= n <= 1e10 for n in (pos, duration))
            and duration > 0 and pos <= duration and type(finished) is bool):
        abort(400, 'Invalid watch progress.')
    return pos, duration, finished


def require_video(db, video_id):
    if not db.execute('SELECT 1 FROM videos WHERE id=?', (video_id,)).fetchone():
        abort(404, 'Video not found.')


def install_catalog(app, lib):
    @app.get('/api/videos')
    def videos():
        try:
            page = min(2**31, max(1, int(request.args.get('page', 1))))
            limit = min(100, max(1, int(request.args.get('limit', 24))))
        except ValueError:
            abort(400, 'Invalid page or limit.')
        where, params = [], []
        view = request.args.get('view', 'all')
        views = {'all': '1=1', 'favorites': 'f.video_id IS NOT NULL', 'history': 'h.video_id IS NOT NULL',
                 'continue': 'h.position>5 AND NOT h.finished'}
        if view not in views:
            abort(400, 'Unknown library view.')
        where.append(views[view])
        if request.args.get('q'):
            where.append('instr(v.search, ?) > 0')
            params.append(request.args['q'][:250].casefold())
        if 'folder' in request.args:
            where.append('v.folder=?')
            params.append(request.args['folder'])
        if 'ids' in request.args:
            ids = [s for s in request.args['ids'].split(',') if re.fullmatch(r'[a-f0-9]{24}', s)][:500]
            where.append(f'v.id IN ({placeholders(ids)})')
            params.extend(ids)
        tags = set(request.args.getlist('tag'))
        if tags:
            if not all(re.fullmatch('[1-9][0-9]{0,17}', t) for t in tags):
                abort(400, 'Invalid tag filter.')
            where.append(f'''v.id IN (SELECT video_id FROM video_tags WHERE tag_id IN ({placeholders(tags)})
                             GROUP BY video_id HAVING COUNT(*)=?)''')
            params.extend([*tags, len(tags)])
        default_sort = 'watched' if view in ('continue', 'history') else 'new'
        sort_key = request.args.get('sort', default_sort)
        sort = SORTS.get(sort_key, SORTS[default_sort])
        seed = request.args.get('seed', '')
        with lib.db() as db:
            if sort_key == 'shuffle':
                if not re.fullmatch('[a-fA-F0-9]{1,32}', seed):
                    abort(400, 'Shuffle needs a hexadecimal seed.')
                db.create_function('shuffle_key', 1, lambda vid: hashlib.sha256((seed + vid).encode()).digest(), deterministic=True)
                sort = 'shuffle_key(v.id)'
            clause = VIEW + ' WHERE ' + ' AND '.join(where)
            total = db.execute('SELECT COUNT(*)' + clause, params).fetchone()[0]
            rows = db.execute(f'SELECT {FIELDS} {clause} ORDER BY {sort}, v.id LIMIT ? OFFSET ?',
                              [*params, limit, (page - 1) * limit])
            return jsonify(items=items_with_metadata(db, rows), total=total, page=page, pages=math.ceil(total / limit))

    @app.get('/api/tags')
    def tags():
        with lib.db() as db:
            return jsonify(items=[dict(r) for r in db.execute('SELECT id,name FROM tags ORDER BY name_key')])

    def save_tag(tag_id=None):
        name = json_object().get('name')
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 64 or not name.strip().isprintable():
            abort(400, 'Use a tag name of 1–64 printable characters.')
        name = name.strip()
        try:
            with lib.db() as db:
                if tag_id is None:
                    tag_id = db.execute('INSERT INTO tags(name,name_key) VALUES(?,?)', (name, name.casefold())).lastrowid
                    return jsonify(id=tag_id, name=name), 201
                if not db.execute('UPDATE tags SET name=?,name_key=? WHERE id=?', (name, name.casefold(), tag_id)).rowcount:
                    abort(404, 'Tag not found.')
                return jsonify(id=tag_id, name=name)
        except sqlite3.IntegrityError:
            abort(409, 'A tag with that name already exists.')

    app.post('/api/tags')(save_tag)
    app.patch('/api/tags/<int(max=9223372036854775807):tag_id>')(save_tag)

    @app.delete('/api/tags/<int(max=9223372036854775807):tag_id>')
    def delete_tag(tag_id):
        with lib.db() as db:
            if not db.execute('DELETE FROM tags WHERE id=?', (tag_id,)).rowcount:
                abort(404, 'Tag not found.')
        return jsonify(ok=True)

    @app.route('/api/videos/<video_id>/tags/<int(max=9223372036854775807):tag_id>', methods=['PUT', 'DELETE'])
    def video_tag(video_id, tag_id):
        with lib.db() as db:
            db.execute('BEGIN IMMEDIATE')
            require_video(db, video_id)
            if not db.execute('SELECT 1 FROM tags WHERE id=?', (tag_id,)).fetchone():
                abort(404, 'Tag not found.')
            if request.method == 'PUT':
                db.execute('INSERT OR IGNORE INTO video_tags VALUES(?,?)', (video_id, tag_id))
            else:
                db.execute('DELETE FROM video_tags WHERE video_id=? AND tag_id=?', (video_id, tag_id))
        return jsonify(ok=True)

    @app.route('/api/videos/<video_id>/favorite', methods=['PUT', 'DELETE'])
    def favorite(video_id):
        with lib.db() as db:
            db.execute('BEGIN IMMEDIATE')
            require_video(db, video_id)
            if request.method == 'PUT':
                db.execute('INSERT OR IGNORE INTO favorites VALUES(?)', (video_id,))
            else:
                db.execute('DELETE FROM favorites WHERE video_id=?', (video_id,))
        return jsonify(ok=True)

    @app.put('/api/videos/<video_id>/progress')
    def update_progress(video_id):
        values = progress_values(json_object())
        with lib.db() as db:
            db.execute('BEGIN IMMEDIATE')
            require_video(db, video_id)
            db.execute('INSERT OR REPLACE INTO history VALUES(?,?,?,?,?)', (video_id, *values, time.time()))
        return jsonify(ok=True)

    @app.delete('/api/history')
    def clear_history():
        with lib.db() as db:
            db.execute('DELETE FROM history')
        return jsonify(ok=True)

    @app.delete('/api/favorites')
    def clear_favorites():
        with lib.db() as db:
            db.execute('DELETE FROM favorites')
        return jsonify(ok=True)

    @app.post('/api/import-browser')
    def import_browser():
        body = json_object()
        favorites, progress = body.get('favorites'), body.get('progress')
        if not isinstance(favorites, list) or not isinstance(progress, dict) or max(len(favorites), len(progress)) > 200:
            abort(400, 'Invalid browser save.')
        with lib.db() as db:
            db.execute('BEGIN IMMEDIATE')
            for vid in favorites:
                if isinstance(vid, str):
                    db.execute('INSERT OR IGNORE INTO favorites SELECT id FROM videos WHERE id=?', (vid,))
            for vid, p in progress.items():
                if not isinstance(p, dict) or type(p.get('updated')) not in (int, float) or not 0 <= p['updated'] <= 1e14:
                    abort(400, 'Invalid browser save.')
                db.execute('INSERT OR IGNORE INTO history SELECT id,?,?,?,? FROM videos WHERE id=?',
                           (*progress_values(p), min(time.time(), p['updated'] / 1000), vid))
        return jsonify(ok=True)
