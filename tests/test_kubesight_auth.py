import base64
import http.client
import json
import pathlib
import secrets
import threading
import types
import unittest
import yaml


def load_auth_module():
    yaml_path = pathlib.Path(__file__).resolve().parent.parent / "deploy" / "kubesight-auth.yaml"
    docs = list(yaml.safe_load_all(yaml_path.read_text(encoding="utf-8")))
    code = None
    for doc in docs:
        if (
            isinstance(doc, dict)
            and doc.get("kind") == "ConfigMap"
            and doc["metadata"]["name"] == "kubesight-auth-code"
        ):
            code = doc["data"]["auth_server.py"]
            break
    assert code, "auth_server.py not found in deploy/kubesight-auth.yaml"
    mod = types.ModuleType("kubesight_auth")
    exec(compile(code, "auth_server.py", "exec"), mod.__dict__)
    return mod


M = load_auth_module()


class FakeClock:
    def __init__(self, start=1700000000.0):
        self.now = float(start)

    def __call__(self):
        return self.now

    def advance(self, seconds: float):
        self.now += seconds


class KubeSightAuthSecurityTests(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()
        self.pwd = "SuperS3cure!KubeSight#2026"
        self.pwd_hash = M.hash_password(self.pwd)
        self.secret = secrets.token_hex(32)
        self.svc = M.AuthService(
            username="admin",
            password_hash=self.pwd_hash,
            session_secret=self.secret,
            absolute_ttl=43200,
            idle_ttl=14400,
            clock=self.clock,
        )

    def test_scrypt_hashing_and_verification(self):
        self.assertTrue(self.pwd_hash.startswith("scrypt$16384$8$1$"))
        self.assertTrue(M.verify_password(self.pwd, self.pwd_hash))
        self.assertFalse(M.verify_password("wrong-password", self.pwd_hash))
        self.assertFalse(M.verify_password(self.pwd, "plaintext-not-scrypt"))
        with self.assertRaises(ValueError):
            M.hash_password("short")

    def test_session_signing_tamper_rejection_and_revocation(self):
        status, payload, token = self.svc.authenticate("admin", self.pwd, "", "10.0.0.5", "test-ua")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertIsNotNone(token)

        # Valid token verifies
        rec = self.svc.sessions.verify_token(token)
        self.assertIsNotNone(rec)
        self.assertEqual(rec["username"], "admin")

        # Tampered signature or sid is rejected
        sid, sig = token.split(".", 1)
        bad_sig = ("0" if sig[0] != "0" else "1") + sig[1:]
        self.assertIsNone(self.svc.sessions.verify_token(f"{sid}.{bad_sig}"))
        self.assertIsNone(self.svc.sessions.verify_token(f"{sid}x.{sig}"))

        # Server-side logout revokes the exact cookie immediately
        self.assertTrue(self.svc.sessions.revoke_token(token))
        self.assertIsNone(self.svc.sessions.verify_token(token))

    def test_idle_and_absolute_session_expiration(self):
        _, _, token = self.svc.authenticate("admin", self.pwd, "", "10.0.0.6", "ua")
        # Touch after 3 hours (< 4h idle) stays valid
        self.clock.advance(3 * 3600)
        self.assertIsNotNone(self.svc.sessions.verify_token(token, touch=True))

        # Idle for 4h + 1s expires session
        self.clock.advance(4 * 3600 + 1)
        self.assertIsNone(self.svc.sessions.verify_token(token, touch=True))

        # Absolute 12h expiry even with frequent activity
        _, _, token2 = self.svc.authenticate("admin", self.pwd, "", "10.0.0.6", "ua")
        for _ in range(5):
            self.clock.advance(2 * 3600)
            self.assertIsNotNone(self.svc.sessions.verify_token(token2, touch=True))
        self.clock.advance(2 * 3600 + 1)
        self.assertIsNone(self.svc.sessions.verify_token(token2, touch=True))

    def test_bruteforce_progressive_lockout_and_reset(self):
        ip = "10.0.0.99"
        # 5 failed attempts against a bogus user locks ONLY (ip, bogus_user), NOT admin on same NAT IP!
        for _ in range(4):
            status, payload, token = self.svc.authenticate("nosuchuser_zz9", "bad-pass", "", ip, "ua")
            self.assertEqual(status, 401)
            self.assertIsNone(token)
            self.assertNotIn("remainingAttempts", payload)
            self.assertEqual(payload["error"], "用户名或密码错误")

        status, payload, _ = self.svc.authenticate("nosuchuser_zz9", "bad-pass", "", ip, "ua")
        self.assertEqual(status, 429)
        self.assertGreaterEqual(payload["retryAfter"], 299)

        # Legitimate admin from the SAME IP is NOT locked out (M-2 NAT DoS fix)
        status_admin, _, admin_token = self.svc.authenticate("admin", self.pwd, "", ip, "ua")
        self.assertEqual(status_admin, 200)
        self.assertIsNotNone(admin_token)

        # Now attack admin directly 5 times from same IP -> locks (ip, admin)
        for _ in range(4):
            st, _, _ = self.svc.authenticate("admin", "bad-pass", "", ip, "ua")
            self.assertEqual(st, 401)
        st_lock, payload_lock, _ = self.svc.authenticate("admin", "bad-pass", "", ip, "ua")
        self.assertEqual(st_lock, 429)
        self.assertGreaterEqual(payload_lock["retryAfter"], 299)

        # Even correct password is blocked while (ip, admin) is locked out
        status_blocked, _, _ = self.svc.authenticate("admin", self.pwd, "", ip, "ua")
        self.assertEqual(status_blocked, 429)

        # After lockout expires, valid login succeeds and resets failures
        self.clock.advance(305)
        status_ok, _, token = self.svc.authenticate("admin", self.pwd, "", ip, "ua")
        self.assertEqual(status_ok, 200)
        self.assertIsNotNone(token)

    def test_ip_spray_guard_blocks_mass_enumeration(self):
        spray_ip = "10.0.0.200"
        for i in range(24):
            st, _, _ = self.svc.authenticate(f"user_{i}", "wrong", "", spray_ip, "ua")
            self.assertEqual(st, 401)
        # 25th sprayed attempt locks the source IP
        st25, payload25, _ = self.svc.authenticate("user_24", "wrong", "", spray_ip, "ua")
        self.assertEqual(st25, 429)
        self.assertGreaterEqual(payload25["retryAfter"], 299)

    def test_csrf_and_origin_validation(self):
        ok, _ = self.svc.validate_csrf({"Host": "10.0.0.10", "Origin": "http://10.0.0.10"})
        self.assertFalse(ok)  # missing X-KubeSight-Auth header

        ok, _ = self.svc.validate_csrf({
            "Host": "10.0.0.10",
            "Origin": "https://evil.attacker",
            "X-KubeSight-Auth": "1",
        })
        self.assertFalse(ok)  # cross-origin Origin rejected

        ok, _ = self.svc.validate_csrf({
            "Host": "10.0.0.10",
            "Origin": "http://10.0.0.10",
            "X-KubeSight-Auth": "1",
        })
        self.assertTrue(ok)

    def test_totp_2fa_verification_and_replay_protection(self):
        totp_secret = base64.b32encode(b"01234567890123456789").decode("ascii").rstrip("=")
        svc_2fa = M.AuthService(
            username="admin",
            password_hash=self.pwd_hash,
            session_secret=self.secret,
            totp_secret=totp_secret,
            clock=self.clock,
        )
        step = int(self.clock() // 30)
        valid_code = M.generate_totp(totp_secret, step)

        # Wrong TOTP rejected
        st_bad, _, _ = svc_2fa.authenticate("admin", self.pwd, "000000", "10.0.0.11", "ua")
        self.assertEqual(st_bad, 401)

        # Valid TOTP succeeds
        st_ok, _, tok = svc_2fa.authenticate("admin", self.pwd, valid_code, "10.0.0.11", "ua")
        self.assertEqual(st_ok, 200)
        self.assertIsNotNone(tok)

        # Replaying the exact same TOTP within the same 30s window is rejected
        st_replay, _, _ = svc_2fa.authenticate("admin", self.pwd, valid_code, "10.0.0.11", "ua")
        self.assertEqual(st_replay, 401)

        # Next 30s window code succeeds
        self.clock.advance(31)
        next_code = M.generate_totp(totp_secret, int(self.clock() // 30))
        st_next, _, _ = svc_2fa.authenticate("admin", self.pwd, next_code, "10.0.0.11", "ua")
        self.assertEqual(st_next, 200)

    def test_fail_closed_when_unconfigured(self):
        unconfigured = M.AuthService(username="admin", password_hash="", session_secret="", clock=self.clock)
        self.assertFalse(unconfigured.is_configured)
        st, _, tok = unconfigured.authenticate("admin", self.pwd, "", "10.0.0.12", "ua")
        self.assertEqual(st, 503)
        self.assertIsNone(tok)

    def test_http_end_to_end_login_verify_and_logout_all(self):
        server = M.ThreadingHTTPServer(("127.0.0.1", 0), M.make_handler(self.svc))
        port = server.server_address[1]
        t = threading.Thread(target=server.serve_forever, daemon=True)
        t.start()
        try:
            def req(method, path, body=None, headers=None):
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                hdrs = {"Host": f"127.0.0.1:{port}"}
                if headers:
                    hdrs.update(headers)
                payload = json.dumps(body).encode("utf-8") if body is not None else None
                if payload is not None:
                    hdrs["Content-Type"] = "application/json"
                conn.request(method, path, body=payload, headers=hdrs)
                resp = conn.getresponse()
                data = resp.read().decode("utf-8")
                res_headers = dict(resp.getheaders())
                conn.close()
                return resp.status, res_headers, data

            # 1) Unauthenticated /auth/verify -> 401 and /auth/status is minimized (L-6)
            st, _, _ = req("GET", "/auth/verify")
            self.assertEqual(st, 401)
            st_s, _, raw_s = req("GET", "/auth/status")
            self.assertEqual(st_s, 200)
            status_obj = json.loads(raw_s)
            self.assertEqual(status_obj, {"authenticated": False, "totpRequired": False})

            # 2) Login without CSRF header -> 403
            st, _, _ = req("POST", "/auth/login", {"username": "admin", "password": self.pwd})
            self.assertEqual(st, 403)

            # 3) Proper login -> 200 + HttpOnly SameSite=Lax cookie
            st, hdrs, raw = req(
                "POST",
                "/auth/login",
                {"username": "admin", "password": self.pwd},
                {"X-KubeSight-Auth": "1"},
            )
            self.assertEqual(st, 200)
            cookie_hdr = hdrs.get("Set-Cookie", "")
            self.assertIn("kubesight_session=", cookie_hdr)
            self.assertIn("HttpOnly", cookie_hdr)
            self.assertIn("SameSite=Lax", cookie_hdr)
            cookie_pair = cookie_hdr.split(";", 1)[0]

            # 4) /auth/verify with cookie -> 200 + X-Auth-User
            st, vhdrs, _ = req("GET", "/auth/verify", headers={"Cookie": cookie_pair})
            self.assertEqual(st, 200)
            self.assertEqual(vhdrs.get("X-Auth-User"), "admin")

            # 5) /auth/logout-all revokes session immediately -> replaying old cookie returns 401
            st, _, _ = req(
                "POST",
                "/auth/logout-all",
                headers={"Cookie": cookie_pair, "X-KubeSight-Auth": "1"},
            )
            self.assertEqual(st, 200)
            st_after, _, _ = req("GET", "/auth/verify", headers={"Cookie": cookie_pair})
            self.assertEqual(st_after, 401)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
