"""Provision the single administrator in the data volume, without a web setup route."""
from contextlib import closing
from getpass import GetPassWarning, getpass
import argparse
import os
from pathlib import Path
import sqlite3
import warnings

from werkzeug.security import generate_password_hash


def configure(data, *, reset=False, prompt=getpass):
    path = Path(data)
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    database = path / 'library.sqlite3'
    database.touch(mode=0o600, exist_ok=True)
    database.chmod(0o600)  # Also protect catalogs created before admin credentials existed.
    with closing(sqlite3.connect(database, timeout=30)) as db, db:
        db.execute('CREATE TABLE IF NOT EXISTS admin (id INTEGER PRIMARY KEY CHECK(id=1), password_hash TEXT NOT NULL)')
        if db.execute('SELECT 1 FROM admin').fetchone() and not reset:
            return False
        password = prompt('Choose a password for admin (at least 12 characters): ')
        if not 12 <= len(password) <= 1024 or not password.strip():
            raise ValueError('Use a password between 12 and 1024 characters.')
        if password != prompt('Confirm admin password: '):
            raise ValueError('Passwords do not match.')
        sql = 'INSERT OR REPLACE' if reset else 'INSERT'
        db.execute(f'{sql} INTO admin VALUES(1, ?)', (generate_password_hash(password, method='scrypt'),))
        db.execute('CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)')
        db.execute('DELETE FROM sessions')
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reset', action='store_true', help='replace the password and revoke all sessions')
    args = parser.parse_args()
    try:
        warnings.simplefilter('error', GetPassWarning)  # Never fall back to an echoed prompt.
        changed = configure(os.getenv('DATA_DIR', '/data'), reset=args.reset)
    except GetPassWarning:
        parser.exit(1, 'Run admin setup from an interactive terminal with hidden input.\n')
    except (EOFError, ValueError) as exc:
        parser.exit(1, f'Admin setup failed: {exc}\n')
    print('Admin password saved.' if changed else 'Existing admin account retained.')
