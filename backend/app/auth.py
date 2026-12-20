import hashlib
import hmac
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from app.core.config import settings

COOKIE = "forentrace_session"
router = APIRouter(prefix="/auth", tags=["Authentication"])


@contextmanager
def database():
    path = Path(settings.AUTH_DATABASE)
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    try:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS users (
                username TEXT PRIMARY KEY, password_hash TEXT NOT NULL,
                role TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS login_attempts (
                key TEXT PRIMARY KEY, count INTEGER NOT NULL, until INTEGER NOT NULL
            );
        """)
        with db:
            yield db
    finally:
        db.close()


def password_hash(password: str, salt: bytes | None = None) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=65536, r=8, p=1, maxmem=128 * 1024 * 1024)
    return f"{salt.hex()}:{digest.hex()}"


def create_user(username: str, password: str, role: str = "investigator"):
    username = username.strip().lower()
    if not 3 <= len(username) <= 100 or not 12 <= len(password) <= 128 or role not in {"investigator", "admin"}:
        raise ValueError("Use a 3–100 character username and a 12–128 character password.")
    with database() as db:
        db.execute("INSERT INTO users VALUES (?, ?, ?)", (username, password_hash(password), role))


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def require_user(request: Request):
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Authentication required")
    if request.method not in {"GET", "HEAD", "OPTIONS"} and request.headers.get("X-ForenTrace") != "1":
        raise HTTPException(403, "Missing request protection header")
    with database() as db:
        user = db.execute("""
            SELECT users.username, users.role FROM sessions JOIN users USING(username)
            WHERE token_hash=? AND expires>?
        """, (token_hash(token), int(time.time()))).fetchone()
    if not user:
        raise HTTPException(401, "Session expired")
    return dict(user)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=128)


@router.post("/login")
def login(payload: LoginRequest, request: Request, response: Response):
    if request.headers.get("X-ForenTrace") != "1":
        raise HTTPException(403, "Missing request protection header")
    username = payload.username.strip().lower()
    ip = request.client.host if request.client else "unknown"
    keys = (f"user:{username}", f"ip:{ip}")
    now = int(time.time())
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM login_attempts WHERE until<=?", (now,))
        for key in keys:
            attempt = db.execute("SELECT count FROM login_attempts WHERE key=?", (key,)).fetchone()
            if attempt and attempt["count"] >= 8:
                raise HTTPException(429, "Too many attempts. Try again in five minutes.")
        user = db.execute("SELECT * FROM users WHERE username=?", (username,)).fetchone()
        expected = user["password_hash"] if user else "00" * 16 + ":" + "00" * 64
        actual = password_hash(payload.password, bytes.fromhex(expected.split(":")[0]))
        valid = bool(user and hmac.compare_digest(actual, expected))
        if not valid:
            for key in keys:
                db.execute("""
                    INSERT INTO login_attempts VALUES (?, 1, ?)
                    ON CONFLICT(key) DO UPDATE SET count=count+1
                """, (key, now + 300))
        else:
            db.execute("DELETE FROM login_attempts WHERE key=?", (keys[0],))
            db.execute("DELETE FROM sessions WHERE expires<=?", (now,))
            old_token = request.cookies.get(COOKIE)
            if old_token:
                db.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(old_token),))
            token = secrets.token_urlsafe(32)
            db.execute("INSERT INTO sessions VALUES (?, ?, ?)", (token_hash(token), username, now + settings.SESSION_SECONDS))
    if not valid:
        raise HTTPException(401, "Invalid investigator credentials")
    response.set_cookie(COOKIE, token, max_age=settings.SESSION_SECONDS, httponly=True,
                        secure=settings.SECURE_COOKIES, samesite="strict", path="/")
    return {"username": username, "role": user["role"]}


@router.get("/me")
def me(user=Depends(require_user)):
    return user


@router.post("/logout")
def logout(request: Request, response: Response, user=Depends(require_user)):
    with database() as db:
        db.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(request.cookies[COOKIE]),))
    response.delete_cookie(COOKIE, path="/", secure=settings.SECURE_COOKIES, httponly=True, samesite="strict")
    return {"signed_out": True}
