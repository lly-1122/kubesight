"""多渠道告警路径、模板渲染与告警认领/静默回归测试（Python 标准库 + PyYAML）。"""

import pathlib
import tempfile
import types
import unittest

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
DISP_YAML = ROOT / "deploy" / "alert-dispatcher.yaml"


def _load_dispatcher():
    docs = list(yaml.safe_load_all(DISP_YAML.read_text(encoding="utf-8")))
    for d in docs:
        if isinstance(d, dict) and d.get("kind") == "ConfigMap":
            code = (d.get("data") or {}).get("dispatcher.py")
            if code:
                mod = types.ModuleType("dispatcher_channels_test")
                mod.__dict__["__name__"] = "dispatcher_channels_test"
                exec(compile(code, "dispatcher.py", "exec"), mod.__dict__)
                return mod
    raise AssertionError("dispatcher.py not found")


DISP = _load_dispatcher()


class TestMultiChannelAlerting(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.orig_dir = DISP.ALERT_STATE_DIR
        DISP.ALERT_STATE_DIR = self.tmp.name

    def tearDown(self):
        DISP.ALERT_STATE_DIR = self.orig_dir
        self.tmp.cleanup()

    def test_ssrf_blocks_internal_webhook_urls(self):
        for bad in [
            "http://127.0.0.1:8080/hook",
            "http://localhost/admin",
            "http://169.254.169.254/latest/meta-data",
            "https://kubernetes.default.svc.cluster.local/api",
            "http://alert-dispatcher.kagent.svc:8000/alert",
            "ftp://example.com/hook",
        ]:
            url, err = DISP._validate_webhook_url(bad)
            self.assertIsNone(url, f"should reject {bad}")
            self.assertIsNotNone(err)

        ok_url, ok_err = DISP._validate_webhook_url("https://oapi.dingtalk.com/robot/send?access_token=abcdef1234567890")
        self.assertIsNone(ok_err)
        self.assertTrue(ok_url.startswith("https://oapi.dingtalk.com/"))

    def test_channel_crud_secret_masking_and_preservation(self):
        ch = DISP._validate_and_build_channel({
            "name": "生产钉钉值班群",
            "type": "dingtalk",
            "severities": ["critical", "warning"],
            "clusterFilter": "main,prod-shop",
            "config": {
                "webhookUrl": "https://oapi.dingtalk.com/robot/send?access_token=supersecret123456",
                "secret": "SECmytopsecretkey",
            },
        })
        sanitized = DISP._sanitize_channel_for_client(ch)
        self.assertTrue(sanitized["config"]["hasSecret"])
        self.assertNotIn("supersecret123456", sanitized["config"]["webhookUrlPreview"])
        self.assertNotIn("SECmytopsecretkey", str(sanitized))

        # Updating without resending secret or url preserves existing credentials
        updated = DISP._validate_and_build_channel({
            "name": "生产钉钉值班群-更新",
            "type": "dingtalk",
            "severities": ["critical"],
            "config": {},
        }, existing=ch)
        self.assertEqual(updated["config"]["secret"], "SECmytopsecretkey")
        self.assertEqual(updated["config"]["webhookUrl"], ch["config"]["webhookUrl"])

    def test_channel_routing_filters(self):
        ch = {
            "enabled": True,
            "severities": ["critical"],
            "clusterFilter": "prod-shop",
            "namespaceFilter": "boutique-prod,payments",
            "notifyResolved": False,
        }
        self.assertTrue(DISP._channel_matches_alert(ch, {
            "status": "firing", "severity": "critical", "cluster": "prod-shop", "namespace": "boutique-prod",
        }))
        self.assertFalse(DISP._channel_matches_alert(ch, {
            "status": "firing", "severity": "warning", "cluster": "prod-shop", "namespace": "boutique-prod",
        }))
        self.assertFalse(DISP._channel_matches_alert(ch, {
            "status": "firing", "severity": "critical", "cluster": "main", "namespace": "boutique-prod",
        }))
        self.assertFalse(DISP._channel_matches_alert(ch, {
            "status": "resolved", "severity": "critical", "cluster": "prod-shop", "namespace": "boutique-prod",
        }))

    def test_claim_ack_and_timeline_persistence(self):
        rec1 = DISP._mutate_alert_op("fp-abc-123", "claim", "alice", "我来跟进")
        self.assertEqual(rec1["claimedBy"], "alice")
        self.assertEqual(len(rec1["timeline"]), 1)

        rec2 = DISP._mutate_alert_op("fp-abc-123", "ack", "alice")
        self.assertEqual(rec2["ackedBy"], "alice")
        self.assertEqual(len(rec2["timeline"]), 2)

        ops = DISP._load_alert_ops()
        self.assertIn("fp-abc-123", ops)
        self.assertEqual(ops["fp-abc-123"]["ackedBy"], "alice")

    def test_template_render_and_dingtalk_delivery_mock(self):
        captured = {}
        orig_post = DISP._post_json

        def fake_post(url, payload, headers=None, timeout=12):
            captured["url"] = url
            captured["payload"] = payload
            return 200, '{"errcode":0,"errmsg":"ok"}'

        DISP._post_json = fake_post
        try:
            ch = DISP._validate_and_build_channel({
                "name": "钉钉测试",
                "type": "dingtalk",
                "templateId": "tpl-dingtalk-card",
                "config": {
                    "webhookUrl": "https://oapi.dingtalk.com/robot/send?access_token=abc123456789",
                    "secret": "SEC12345",
                },
            })
            ok, detail, latency = DISP._deliver_channel(ch, {
                "status": "firing",
                "severity": "critical",
                "alertname": "KubePodCrashLooping",
                "cluster": "prod-shop",
                "namespace": "boutique-prod",
                "pod": "checkout-abc",
                "summary": "Pod 反复崩溃",
                "description": "ExitCode 137 OOMKilled",
            })
            self.assertTrue(ok, detail)
            self.assertIn("timestamp=", captured["url"])
            self.assertIn("sign=", captured["url"])
            self.assertEqual(captured["payload"]["msgtype"], "actionCard")
            self.assertIn("KubePodCrashLooping", captured["payload"]["actionCard"]["title"])
            self.assertIn("prod-shop", captured["payload"]["actionCard"]["text"])

            logs = DISP._load_delivery_logs(10)
            self.assertEqual(len(logs), 1)
            self.assertTrue(logs[0]["ok"])
            self.assertEqual(logs[0]["channelType"], "dingtalk")
        finally:
            DISP._post_json = orig_post


if __name__ == "__main__":
    unittest.main()
