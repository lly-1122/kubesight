"""部署清单护栏回归测试（标准库 + PyYAML）。

覆盖两批「后端与护栏加固」的核心行为：
  - deploy/mcp-guard.yaml      : 请求体 413 上限、多段 content 聚合截断、structuredContent 兜底、写工具失败熔断
  - deploy/alert-dispatcher.yaml: 回填字段清洗（长度 + 去控制字符）、/drill/trigger 限流

运行（在仓库根目录）：
    python -m unittest tests.test_deploy_hardening -v
 或：
    python tests/test_deploy_hardening.py

依赖：Python 3.8+ 与 PyYAML（`pip install pyyaml`，与 tests/test_mcp_guard.py 一致）。
内嵌代码会被抽取后 import；起服务用例会临时监听一个空闲端口，不访问外网。
"""

import json
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import types
import unittest
import urllib.error
import urllib.request

import yaml

ROOT = pathlib.Path(__file__).resolve().parent.parent
MCP_YAML = ROOT / "deploy" / "mcp-guard.yaml"
DISP_YAML = ROOT / "deploy" / "alert-dispatcher.yaml"


def _extract(path, key):
    docs = list(yaml.safe_load_all(path.read_text(encoding="utf-8")))
    for d in docs:
        if isinstance(d, dict) and d.get("kind") == "ConfigMap":
            code = (d.get("data") or {}).get(key)
            if code:
                return code
    raise AssertionError(f"{key} not found in {path}")


def _load_module(path, key, name):
    code = _extract(path, key)
    mod = types.ModuleType(name)
    mod.__dict__["__name__"] = name
    exec(compile(code, key, "exec"), mod.__dict__)
    return mod


MCP_CODE = _extract(MCP_YAML, "mcp_guard.py")
MCP = _load_module(MCP_YAML, "mcp_guard.py", "mcp_guard_under_test")
DISP = _load_module(DISP_YAML, "dispatcher.py", "dispatcher_under_test")

STD_LIM = {"max_output_chars": 4000, "head_chars": 1200, "middle_budget": 800, "tail_chars": 1800}


def _free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class TestMcpGuardHardening(unittest.TestCase):
    def test_multi_content_aggregate_cap(self):
        # 3 段各 5000 字符；聚合后总量应受「单条上限×2」约束，不能简单 = 15000
        rpc = {"result": {"content": [{"type": "text", "text": "A" * 5000},
                                      {"type": "text", "text": "B" * 5000},
                                      {"type": "text", "text": "C" * 5000}]}}
        out, changed = MCP.truncate_rpc_payload(rpc, limits=STD_LIM)
        total = sum(len(it.get("text", "")) for it in out["result"]["content"])
        self.assertTrue(changed)
        self.assertLessEqual(total, 8200, f"聚合总量 {total} 超出预算")

    def test_structured_content_capped(self):
        rpc = {"result": {"content": [{"type": "text", "text": "ok"}],
                          "structuredContent": {"blob": "X" * 20000}}}
        out, changed = MCP.truncate_rpc_payload(rpc, limits=STD_LIM)
        sc = out["result"].get("structuredContent")
        self.assertTrue(changed)
        self.assertIsInstance(sc, dict)
        self.assertTrue(sc.get("_truncated"))

    def test_write_failure_circuit_breaker(self):
        st = MCP.GuardState()
        wargs = {"resource_type": "deployment", "namespace": "biz-test", "resource_name": "demo-biz"}
        _, _, fam = st.sanitize_and_check_call("s1", "k8s_patch_resource", wargs)
        st.record_outcome("s1", "k8s_patch_resource", fam, True)
        st.record_outcome("s1", "k8s_patch_resource", fam, True)
        _, block, _ = st.sanitize_and_check_call("s1", "k8s_patch_resource", wargs)
        self.assertIsNotNone(block)
        self.assertIn("熔断", block)

    def test_body_limit_413_and_upstream_502(self):
        port = _free_port()
        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as f:
            f.write(MCP_CODE)
            script = f.name
        import os
        env = dict(os.environ)
        env["LISTEN_PORT"] = str(port)
        env["UPSTREAM_MCP_URL"] = "http://127.0.0.1:1/mcp"  # 故意不可达
        proc = subprocess.Popen([sys.executable, script], env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        base = f"http://127.0.0.1:{port}"
        try:
            up = False
            for _ in range(60):
                try:
                    with urllib.request.urlopen(base + "/healthz", timeout=1) as r:
                        if r.status == 200:
                            up = True
                            break
                except Exception:
                    time.sleep(0.1)
            self.assertTrue(up, "guard 服务未能启动")

            # 超大 body -> 413
            big = urllib.request.Request(base + "/mcp", data=b"x" * 70000, method="POST",
                                         headers={"Content-Type": "application/json"})
            with self.assertRaises(urllib.error.HTTPError) as cm:
                urllib.request.urlopen(big, timeout=5)
            self.assertEqual(cm.exception.code, 413)

            # 上游不可达 -> 502（优雅返回，非硬崩）
            small = urllib.request.Request(base + "/mcp", data=b'{"jsonrpc":"2.0","method":"ping"}',
                                           method="POST", headers={"Content-Type": "application/json"})
            with self.assertRaises(urllib.error.HTTPError) as cm2:
                urllib.request.urlopen(small, timeout=8)
            self.assertEqual(cm2.exception.code, 502)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
            pathlib.Path(script).unlink(missing_ok=True)

    def test_events_priority_summary_json(self):
        long_msg = "boom " + ("x" * 300)
        items = [
            {"type": "Normal", "reason": "Pulled", "involvedObject": {"kind": "Pod", "name": "p1"}, "message": "pulled image", "count": 1},
            {"type": "Warning", "reason": "Failed", "involvedObject": {"kind": "Pod", "name": "p1"}, "message": "fail v1", "count": 3},
            {"type": "Warning", "reason": "Failed", "involvedObject": {"kind": "Pod", "name": "p1"}, "message": "fail latest " + long_msg, "count": 7},
            {"type": "Warning", "reason": "BackOff", "involvedObject": {"kind": "Pod", "name": "p2"}, "message": "backoff", "count": 2},
        ]
        for i in range(40):
            items.append({"type": "Normal", "reason": "Scheduled", "involvedObject": {"kind": "Pod", "name": "n%d" % i}, "message": "scheduled", "count": 1})
        body, meta = MCP.summarize_events(json.dumps(items), 500)
        self.assertIsNotNone(body)
        self.assertIn("WARN", body)
        self.assertIn("Failed", body)
        self.assertIn("BackOff", body)
        self.assertEqual(body.count("p1 · Failed"), 1)  # (对象+reason) 去重
        self.assertIn("x7", body)  # 保留最大次数
        self.assertEqual(meta["total"], len(items))
        self.assertEqual(meta["warn_classes"], 2)

    def test_events_summary_fallback_on_non_events(self):
        body, meta = MCP.summarize_events("just plain text without any event structure", 500)
        self.assertIsNone(body)
        self.assertIsNone(meta)


class TestAlertDispatcherHardening(unittest.TestCase):
    def test_backfill_field_sanitize(self):
        prompt = ("- 告警: " + "A" * 300 + "\n- 级别: critical\n- 命名空间: biz-test\n"
                  "- Pod: demo-biz-x\n- 摘要: " + "S" * 5000 + "\n- 详情: " + ("D" * 5000) + "\x00\x07\n")
        fields = DISP._extract_prompt_fields(prompt)
        self.assertIsNotNone(fields)
        self.assertLessEqual(len(fields["alertname"]), 80)
        self.assertLessEqual(len(fields["summary"]), 240)
        self.assertLessEqual(len(fields["description"]), 600)
        self.assertEqual(fields["severity"], "critical")
        self.assertFalse(any(ord(c) < 0x20 for c in fields["description"]))

    def test_drill_rate_limit(self):
        DISP.drill_rate_buckets.clear()
        limit = DISP.DRILL_RATE_LIMIT_PER_MIN
        allowed = [DISP._check_drill_rate_limit("1.2.3.4") for _ in range(limit)]
        blocked = DISP._check_drill_rate_limit("1.2.3.4")
        self.assertTrue(all(allowed))
        self.assertFalse(blocked)
        self.assertTrue(DISP._check_drill_rate_limit("9.9.9.9"))  # 按 IP 独立

    def test_get_drill_status_sorts_abnormal_first(self):
        def fake_k8s(method, path, body_obj=None, content_type="application/json"):
            if "/deployments/" in path:
                return {"spec": {"template": {"spec": {"containers": [{"image": "nginx:drill-broken-tag-999"}]}}},
                        "status": {"replicas": 2, "readyReplicas": 1, "unavailableReplicas": 1}}
            return {"items": [
                {"metadata": {"name": "demo-biz-old"}, "status": {"phase": "Running", "containerStatuses": [{"ready": True, "restartCount": 0}]}},
                {"metadata": {"name": "demo-biz-new"}, "status": {"phase": "Pending", "containerStatuses": [{"ready": False, "restartCount": 3, "state": {"waiting": {"reason": "ImagePullBackOff"}}}]}},
            ]}
        orig = DISP.k8s_request
        DISP.k8s_request = fake_k8s
        try:
            st = DISP.get_drill_status()
        finally:
            DISP.k8s_request = orig
        self.assertEqual(st["pods"][0]["name"], "demo-biz-new")  # 异常 Pod 排最前
        self.assertEqual(st["pods"][0]["waitingReason"], "ImagePullBackOff")
        self.assertIn("drill-broken-tag-999", st["image"])

    def test_event_record_and_merge_dedupe(self):
        ev = {"metadata": {"uid": "u1", "name": "e1", "namespace": "biz-test", "creationTimestamp": "2026-11-30T00:00:00Z"},
              "type": "Warning", "reason": "BackOff", "involvedObject": {"kind": "Pod", "name": "p1"}, "message": "boom", "count": 2,
              "lastTimestamp": "2026-11-30T00:00:00Z"}
        r = DISP._event_record(ev)
        self.assertEqual(r["uid"], "u1")
        self.assertEqual(r["object"], "Pod/p1")
        self.assertEqual(r["count"], 2)
        self.assertEqual(r["type"], "Warning")
        now = time.time()
        recs = [
            {"uid": "u1", "count": 1, "ts": now - 10, "namespace": "biz-test", "type": "Warning", "reason": "BackOff", "message": "a", "object": "Pod/p1"},
            {"uid": "u1", "count": 5, "ts": now - 5, "namespace": "biz-test", "type": "Warning", "reason": "BackOff", "message": "a", "object": "Pod/p1"},
            {"uid": "u2", "count": 1, "ts": now - 3, "namespace": "kagent", "type": "Normal", "reason": "Pulled", "message": "ok", "object": "Pod/p2"},
        ]
        out = DISP.merge_and_filter_events(recs, 24, "biz-test", "warning", "", 300)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["uid"], "u1")
        self.assertEqual(out[0]["count"], 5)  # 保留最新(count 更大)
        out2 = DISP.merge_and_filter_events(recs, 24, "", "", "p2", 300)
        self.assertEqual(out2[0]["uid"], "u2")

    def test_events_archive_write_and_dedupe(self):
        import os
        d = tempfile.mkdtemp()
        orig_dir, orig_seen, orig_k8s = DISP.EVENTS_ARCHIVE_DIR, DISP.events_archive_seen, DISP.k8s_request
        DISP.EVENTS_ARCHIVE_DIR = d
        DISP.events_archive_seen = {}

        def mk(count):
            return {"items": [{"metadata": {"uid": "u1", "name": "e1", "namespace": "biz-test", "creationTimestamp": "2026-11-30T00:00:00Z"},
                               "type": "Warning", "reason": "BackOff", "involvedObject": {"kind": "Pod", "name": "p1"}, "message": "x", "count": count,
                               "lastTimestamp": "2026-11-30T00:00:00Z"}]}
        try:
            DISP.k8s_request = lambda m, p: mk(1)
            DISP._run_events_archive_once()   # +1 line
            DISP.k8s_request = lambda m, p: mk(1)
            DISP._run_events_archive_once()   # 无变化 -> +0
            DISP.k8s_request = lambda m, p: mk(3)
            DISP._run_events_archive_once()   # count 变 -> +1
            lines = []
            for f in os.listdir(d):
                if f.endswith(".jsonl"):
                    with open(os.path.join(d, f), encoding="utf-8") as fh:
                        lines += [l for l in fh.read().splitlines() if l.strip()]
            self.assertEqual(len(lines), 2)  # 只写变更：首写 1 + count 变化 1
        finally:
            DISP.EVENTS_ARCHIVE_DIR, DISP.events_archive_seen, DISP.k8s_request = orig_dir, orig_seen, orig_k8s


class TestAlertDispatcherDrillHttp(unittest.TestCase):
    """P2：drill 校验前置(400)不消耗限流、reset 免限流（真实起 dispatcher 服务）。"""

    def test_drill_validation_400_and_reset_exempt(self):
        port = 8000
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            probe.close()
            self.skipTest("port 8000 busy")
        probe.close()

        code = _extract(DISP_YAML, "dispatcher.py")
        with tempfile.NamedTemporaryFile("w", suffix=".py", delete=False, encoding="utf-8") as f:
            f.write(code)
            script = f.name
        proc = subprocess.Popen([sys.executable, script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        base = "http://127.0.0.1:%d" % port

        def post(payload):
            data = json.dumps(payload).encode()
            req = urllib.request.Request(base + "/drill/trigger", data=data, method="POST", headers={"Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=8) as r:
                    return r.status
            except urllib.error.HTTPError as e:
                return e.code
            except Exception:
                return "ERR"

        try:
            up = False
            for _ in range(60):
                try:
                    with urllib.request.urlopen(base + "/", timeout=1) as r:
                        if r.status == 200:
                            up = True
                            break
                except Exception:
                    time.sleep(0.1)
            self.assertTrue(up, "dispatcher 未能启动")

            # a) 非法 action -> 400（不是 500/429），且不消耗限流额度
            invalids = [post({"action": "noop"}) for _ in range(15)]
            self.assertTrue(all(c == 400 for c in invalids), invalids)

            # b) 合法动作仍可进入（说明非法请求没占用限流桶）；本地无 SA token -> k8s 失败 500，但不应是 429
            first = post({"action": "bad_image"})
            self.assertNotEqual(first, 429)

            # c) 用合法动作耗尽限流（每次 500 但会计数），第 11 次应 429
            for _ in range(9):
                post({"action": "bad_image"})
            over = post({"action": "bad_image"})
            self.assertEqual(over, 429)

            # d) reset 免除限流 -> 不应 429（本地 k8s 失败 -> 500）
            reset = post({"action": "reset"})
            self.assertNotEqual(reset, 429)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except Exception:
                proc.kill()
            pathlib.Path(script).unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
