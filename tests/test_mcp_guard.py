import http.server
import json
import pathlib
import threading
import types
import unittest
import urllib.request
import yaml


def load_mcp_guard_module():
    yaml_path = pathlib.Path(__file__).resolve().parent.parent / "deploy" / "mcp-guard.yaml"
    docs = list(yaml.safe_load_all(yaml_path.read_text(encoding="utf-8")))
    code = None
    for doc in docs:
        if isinstance(doc, dict) and doc.get("kind") == "ConfigMap" and doc["metadata"]["name"] == "kagent-mcp-guard-code":
            code = doc["data"]["mcp_guard.py"]
            break
    assert code, "mcp_guard.py not found in deploy/mcp-guard.yaml"
    mod = types.ModuleType("mcp_guard")
    exec(compile(code, "mcp_guard.py", "exec"), mod.__dict__)
    return mod


M = load_mcp_guard_module()


class FakeClock:
    def __init__(self, start=1000.0):
        self.now = float(start)

    def __call__(self):
        return self.now

    def advance(self, seconds: float):
        self.now += seconds


class TestMcpGuardCore(unittest.TestCase):
    def test_sse_truncation_over_4000_chars(self):
        big_text = "A" * 1600 + "M" * 5000 + "Z" * 2100
        rpc = {"jsonrpc": "2.0", "id": 7, "result": {"content": [{"type": "text", "text": big_text}]}}
        raw_sse = f"event: message\ndata: {json.dumps(rpc)}\n\n".encode("utf-8")

        out_bytes, had_err, truncated = M.process_sse_body(raw_sse, max_chars=4000)
        self.assertFalse(had_err)
        self.assertTrue(truncated)

        out_str = out_bytes.decode("utf-8")
        self.assertTrue(out_str.startswith("event: message\ndata: "))
        data_line = [l[5:].strip() for l in out_str.splitlines() if l.startswith("data:")][0]
        parsed = json.loads(data_line)
        result_text = parsed["result"]["content"][0]["text"]
        self.assertIn("[已截断", result_text)
        self.assertIn("tailLines", result_text)
        self.assertTrue(result_text.startswith("A" * 1200))
        self.assertTrue(result_text.endswith("Z" * 1800))

    def test_json_truncation_over_4000_chars(self):
        big_text = "H" * 1700 + "X" * 10000 + "T" * 2200
        rpc = {"jsonrpc": "2.0", "id": 9, "result": {"content": [{"type": "text", "text": big_text}]}}
        raw_json = json.dumps(rpc).encode("utf-8")

        out_bytes, had_err, truncated = M.process_json_body(raw_json, max_chars=4000)
        self.assertFalse(had_err)
        self.assertTrue(truncated)

        parsed = json.loads(out_bytes.decode("utf-8"))
        result_text = parsed["result"]["content"][0]["text"]
        self.assertIn("[已截断", result_text)
        self.assertTrue(result_text.startswith("H" * 1200))
        self.assertTrue(result_text.endswith("T" * 1800))

    def test_smart_truncation_strips_noisy_yaml_and_extracts_middle_fault_signals(self):
        # 1) Noisy YAML with huge last-applied-configuration + managedFields shrinks cleanly under 4000 chars
        noisy_yaml = (
            "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: demo-biz\n  annotations:\n"
            + "    kubectl.kubernetes.io/last-applied-configuration: |\n"
            + "      " + ("{\"huge\":\"blob\"}" * 300) + "\n"
            + "  managedFields:\n"
            + "    - manager: kubectl\n      operation: Apply\n"
            + "spec:\n  replicas: 1\n  template:\n    spec:\n      containers:\n      - name: nginx\n        image: nginx:1.27-alpine\n"
        )
        cleaned = M.truncate_text(noisy_yaml, max_chars=4000)
        self.assertNotIn("{\"huge\":\"blob\"}", cleaned)
        self.assertNotIn("manager: kubectl", cleaned)
        self.assertIn("image: nginx:1.27-alpine", cleaned)
        self.assertNotIn("[已截断", cleaned)

        # 2) Middle FATAL & OOMKilled lines buried between 8000 chars of normal logs are auto-rescued!
        head_lines = [f"2026-11-27T00:00:{i:02d}Z INFO boot step {i} ok" for i in range(60)]
        mid_lines = [
            "2026-11-27T00:01:01Z INFO loading upstream pool",
            "2026-11-27T00:01:02Z FATAL upstream redis 10.43.0.9:6379 connection refused",
            "2026-11-27T00:01:03Z INFO initiating graceful drain",
            "    Last State:     Terminated",
            "      Reason:       OOMKilled",
            "      Exit Code:    137",
        ]
        tail_lines = [f"2026-11-27T00:02:{i:02d}Z INFO healthz probe ok shutting down {i}" for i in range(80)]
        full_log = "\n".join(head_lines + mid_lines + tail_lines)
        self.assertGreater(len(full_log), 7000)

        smart = M.truncate_text(full_log, max_chars=4000, head_chars=1200, middle_budget=800, tail_chars=1800)
        self.assertIn("已智能截断", smart)
        self.assertIn("FATAL upstream redis 10.43.0.9:6379 connection refused", smart)
        self.assertIn("OOMKilled", smart)
        self.assertIn("Exit Code:    137", smart)
        self.assertLess(len(smart), 4200)

    def test_circuit_breaker_normalizes_aliases_and_resets_after_ttl(self):
        clock = FakeClock(100.0)
        gs = M.GuardState(max_calls=20, max_failures=2, failure_ttl_sec=90, clock=clock)
        sid = "sess-1"

        _, block1, fam1 = gs.sanitize_and_check_call(sid, "k8s_get_resources", {"resource_type": "prometheusrules", "namespace": "monitoring"})
        self.assertIsNone(block1)
        gs.record_outcome(sid, "k8s_get_resources", fam1, is_error=True)

        _, block2, fam2 = gs.sanitize_and_check_call(sid, "k8s_get_resources", {"resource_type": "PrometheusRule", "namespace": "monitoring"})
        self.assertIsNone(block2)
        self.assertEqual(fam1, fam2)
        gs.record_outcome(sid, "k8s_get_resources", fam2, is_error=True)

        _, block3, fam3 = gs.sanitize_and_check_call(sid, "k8s_get_resources", {"resource_type": "promrule", "namespace": "monitoring"})
        self.assertEqual(fam1, fam3)
        self.assertIsNotNone(block3)
        self.assertIn("熔断保护", block3)

        clock.advance(91.0)
        _, block4, _ = gs.sanitize_and_check_call(sid, "k8s_get_resources", {"resource_type": "prometheusrules.monitoring.coreos.com", "namespace": "monitoring"})
        self.assertIsNone(block4)

    def test_deep_mode_relaxes_limits_and_auto_expires(self):
        clock = FakeClock(1000.0)
        gs = M.GuardState(
            max_calls=8,
            deep_max_calls=18,
            max_log_tail_lines=50,
            deep_max_log_tail_lines=300,
            deep_max_output_chars=16000,
            clock=clock,
        )
        self.assertEqual(gs.get_status()["mode"], "standard")
        self.assertEqual(gs.get_active_truncation_limits()["max_output_chars"], 4000)

        # Enable deep mode for 15 minutes
        st = gs.set_mode("deep", ttl_minutes=15)
        self.assertEqual(st["mode"], "deep")
        self.assertEqual(st["remainingSeconds"], 900)
        self.assertEqual(st["limits"]["maxOutputChars"], 16000)
        self.assertEqual(st["limits"]["maxLogTailLines"], 300)
        self.assertEqual(st["limits"]["maxCallsPerWindow"], 18)

        # tail_lines allows up to 300 in deep mode (clamps 500 -> 300)
        args, block, _ = gs.sanitize_and_check_call("deep-s1", "k8s_get_pod_logs", {"pod_name": "p1", "tail_lines": 500})
        self.assertIsNone(block)
        self.assertEqual(args["tail_lines"], 300)

        # Allows >8 calls in deep mode (up to 18)
        for i in range(12):
            _, blk, _ = gs.sanitize_and_check_call("deep-s1", "k8s_get_resources", {"resource_type": "pods", "namespace": f"ns-{i}"})
            self.assertIsNone(blk)

        # Advance past 15m TTL -> automatically reverts to standard!
        clock.advance(905.0)
        st_after = gs.get_status()
        self.assertEqual(st_after["mode"], "standard")
        self.assertEqual(st_after["remainingSeconds"], 0)
        args_std, _, _ = gs.sanitize_and_check_call("std-s2", "k8s_get_pod_logs", {"pod_name": "p1", "tail_lines": 250})
        self.assertEqual(args_std["tail_lines"], 50)

    def test_write_tools_exempt_from_read_call_limit(self):
        clock = FakeClock(200.0)
        gs = M.GuardState(max_calls=8, call_window_sec=60, clock=clock)
        sid = "sess-hitl"

        for i in range(8):
            _, block, _ = gs.sanitize_and_check_call(sid, "k8s_get_resources", {"resource_type": "pods", "namespace": f"ns-{i}"})
            self.assertIsNone(block)

        _, block_read, _ = gs.sanitize_and_check_call(sid, "k8s_get_events", {"namespace": "biz-test"})
        self.assertIsNotNone(block_read)
        self.assertIn("调用上限护栏", block_read)

        for wtool in ("k8s_rollout", "k8s_scale", "k8s_patch_resource", "k8s_delete_resource", "k8s_apply_manifest"):
            _, block_write, _ = gs.sanitize_and_check_call(sid, wtool, {"resource_type": "deployment", "resource_name": "demo-biz", "namespace": "biz-test"})
            self.assertIsNone(block_write, f"Write tool {wtool} should be exempt from read-call limit")

    def test_tail_lines_clamping_and_rulefiles_block(self):
        gs = M.GuardState(max_log_tail_lines=50)
        args1, block1, _ = gs.sanitize_and_check_call("s1", "k8s_get_pod_logs", {"pod_name": "p1", "tail_lines": 500})
        self.assertIsNone(block1)
        self.assertEqual(args1["tail_lines"], 50)

        args2, block2, _ = gs.sanitize_and_check_call("s1", "k8s_get_pod_logs", {"pod_name": "p1"})
        self.assertIsNone(block2)
        self.assertEqual(args2["tail_lines"], 50)

        args3, block3, _ = gs.sanitize_and_check_call("s1", "k8s_get_pod_logs", {"pod_name": "p1", "tailLines": 300})
        self.assertIsNone(block3)
        self.assertEqual(args3["tail_lines"], 50)
        self.assertNotIn("tailLines", args3)

        args4, block4, _ = gs.sanitize_and_check_call("s1", "k8s_get_pod_logs", {"pod_name": "p1", "tail_lines": 20})
        self.assertIsNone(block4)
        self.assertEqual(args4["tail_lines"], 20)

        _, block_rf, _ = gs.sanitize_and_check_call(
            "s1",
            "k8s_get_resource_yaml",
            {"resource_type": "configmap", "resource_name": "prometheus-kube-prom-kube-prometheus-prometheus-rulefiles-0", "namespace": "monitoring"},
        )
        self.assertIsNotNone(block_rf)
        self.assertIn("护栏拦截", block_rf)

    def test_cleanup_expired_prevents_memory_leak(self):
        clock = FakeClock(500.0)
        gs = M.GuardState(call_window_sec=60, failure_ttl_sec=90, cleanup_interval_sec=60, clock=clock)
        _, _, fam = gs.sanitize_and_check_call("old-sess", "k8s_get_resources", {"resource_type": "pods"})
        gs.record_outcome("old-sess", "k8s_get_resources", fam, is_error=True)
        self.assertEqual(len(gs._calls), 1)
        self.assertEqual(len(gs._failures), 1)

        clock.advance(100.0)
        removed = gs.cleanup_expired(force=True)
        self.assertEqual(removed, 2)
        self.assertEqual(len(gs._calls), 0)
        self.assertEqual(len(gs._failures), 0)

    def test_structured_content_output_cleaned_not_wiped_for_noisy_yaml(self):
        # Simulate kagent-tools returning a 4500-char Deployment YAML in both content[0].text & structuredContent.output
        noisy_yaml = (
            "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: adservice\n  annotations:\n"
            + "    kubectl.kubernetes.io/last-applied-configuration: |\n"
            + "      " + ("{\"huge\":\"blob\"}" * 250) + "\n"
            + "  managedFields:\n"
            + "    - manager: kubectl\n      operation: Apply\n"
            + "spec:\n  replicas: 1\n  template:\n    spec:\n      containers:\n      - name: server\n        image: adservice:v0.10.7\n"
        )
        self.assertGreater(len(noisy_yaml), 4000)
        rpc = {
            "jsonrpc": "2.0",
            "id": 11,
            "result": {
                "content": [{"type": "text", "text": noisy_yaml}],
                "structuredContent": {"output": noisy_yaml},
            },
        }
        out, changed = M.truncate_rpc_payload(rpc, tool_name="k8s_get_resource_yaml")
        self.assertTrue(changed)
        sc = out["result"]["structuredContent"]
        self.assertNotIn("_truncated", sc)
        self.assertIn("output", sc)
        self.assertIn("image: adservice:v0.10.7", sc["output"])
        self.assertNotIn("{\"huge\":\"blob\"}", sc["output"])
        self.assertNotIn("manager: kubectl", sc["output"])

    def test_prometheus_ssrf_url_strip_and_json_compaction(self):
        gs = M.GuardState()
        clean_args, block, fam = gs.sanitize_and_check_call(
            "s-prom",
            "prometheus_query_tool",
            {"query": "up", "prometheus_url": "http://10.42.0.1:5209/evil"},
        )
        self.assertIsNone(block)
        self.assertNotIn("prometheus_url", clean_args)
        self.assertEqual(clean_args["query"], "up")
        self.assertTrue(fam.startswith("prometheus_query_tool|"))

        verbose_prom = json.dumps(
            {
                "status": "success",
                "data": {
                    "resultType": "vector",
                    "result": [
                        {
                            "metric": {
                                "__name__": "container_cpu_usage_seconds_total",
                                "pod": f"svc-{i}",
                                "namespace": "boutique-prod",
                                "endpoint": "https-metrics",
                                "id": f"/kubepods.slice/pod-{i}",
                                "metrics_path": "/metrics/cadvisor",
                                "job": "kubelet",
                                "service": "kube-prom-kubelet",
                                "image": "us-central1-docker.pkg.dev/online-boutique-ci/microservices-demo/frontend:v0.10.7",
                            },
                            "value": [1796225961, "0.011804193867879315"],
                        }
                        for i in range(12)
                    ],
                },
            },
            indent=2,
        )
        self.assertGreater(len(verbose_prom), 4000)
        rpc = {
            "jsonrpc": "2.0",
            "id": 12,
            "result": {
                "content": [{"type": "text", "text": verbose_prom}],
                "structuredContent": {"output": verbose_prom},
            },
        }
        out, changed = M.truncate_rpc_payload(rpc, tool_name="prometheus_query_tool")
        self.assertTrue(changed)
        compacted_str = out["result"]["structuredContent"]["output"]
        self.assertLess(len(compacted_str), 1500)
        self.assertIn("svc-0", compacted_str)
        self.assertIn("svc-11", compacted_str)
        self.assertNotIn("metrics_path", compacted_str)

    def test_summarize_events_preserves_timestamps_and_sorts_newest_first(self):
        items = [
            {
                "type": "Warning",
                "reason": "Unhealthy",
                "involvedObject": {"kind": "Pod", "name": "old-pod"},
                "message": "startup probe timeout",
                "count": 1,
                "lastTimestamp": "2026-12-02T15:00:00Z",
            },
            {
                "type": "Warning",
                "reason": "OOMKilled",
                "involvedObject": {"kind": "Pod", "name": "live-pod"},
                "message": "container oom killed",
                "count": 3,
                "lastTimestamp": "2026-12-02T15:30:00Z",
            },
        ]
        body, meta = M.summarize_events(json.dumps(items), 1000)
        self.assertIsNotNone(body)
        self.assertIn("[2026-12-02T15:30:00Z]", body)
        self.assertIn("[2026-12-02T15:00:00Z]", body)
        self.assertLess(body.index("live-pod"), body.index("old-pod"))


class TestMcpGuardHttpProxy(unittest.TestCase):
    def setUp(self):
        class MockUpstream(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(n).decode("utf-8"))
                method = body.get("method")
                req_id = body.get("id")
                sid = self.headers.get("Mcp-Session-Id", "MOCK-SID-123")

                if method == "initialize":
                    resp = {"jsonrpc": "2.0", "id": req_id, "result": {"protocolVersion": "2025-03-26"}}
                    raw = f"event: message\ndata: {json.dumps(resp)}\n\n".encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Mcp-Session-Id", "MOCK-SID-123")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return

                if method in ("tools/list", "ping"):
                    resp = {"jsonrpc": "2.0", "id": req_id, "result": {"ok": True}}
                    raw = json.dumps(resp).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Mcp-Session-Id", sid)
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return

                if method == "tools/call":
                    params = body.get("params") or {}
                    tname = params.get("name")
                    if tname == "k8s_get_pod_logs":
                        text = f"TAIL={params.get('arguments', {}).get('tail_lines')}|" + ("L" * 6000)
                        resp = {"jsonrpc": "2.0", "id": req_id, "result": {"content": [{"type": "text", "text": text}]}}
                        raw = f"event: message\ndata: {json.dumps(resp)}\n\n".encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "text/event-stream")
                        self.send_header("Mcp-Session-Id", sid)
                        self.send_header("Content-Length", str(len(raw)))
                        self.end_headers()
                        self.wfile.write(raw)
                        return

                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args):
                pass

        self.upstream = M.ReusableThreadingHTTPServer(("127.0.0.1", 0), MockUpstream)
        self.up_port = self.upstream.server_address[1]
        self.up_thread = threading.Thread(target=self.upstream.serve_forever, daemon=True)
        self.up_thread.start()

        self._orig_url = M.UPSTREAM_URL
        self._orig_state = M.STATE
        M.UPSTREAM_URL = f"http://127.0.0.1:{self.up_port}/mcp"
        M.STATE = M.GuardState(max_calls=8, call_window_sec=60, max_failures=2, failure_ttl_sec=90)

        self.proxy = M.ReusableThreadingHTTPServer(("127.0.0.1", 0), M.GuardHandler)
        self.proxy_port = self.proxy.server_address[1]
        self.proxy_thread = threading.Thread(target=self.proxy.serve_forever, daemon=True)
        self.proxy_thread.start()

    def tearDown(self):
        self.proxy.shutdown()
        self.proxy.server_close()
        self.upstream.shutdown()
        self.upstream.server_close()
        M.UPSTREAM_URL = self._orig_url
        M.STATE = self._orig_state

    def _post(self, path: str, payload: dict, sid: str = "", accept: str = "application/json, text/event-stream"):
        headers = {"Content-Type": "application/json", "Accept": accept}
        if sid:
            headers["Mcp-Session-Id"] = sid
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.proxy_port}{path}",
            data=json.dumps(payload).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        with M.DIRECT_OPENER.open(req, timeout=5) as r:
            return r.status, dict(r.headers.items()), r.read().decode("utf-8")

    def test_passthrough_healthz_mode_api_truncation_and_jsonrpc_block(self):
        with M.DIRECT_OPENER.open(f"http://127.0.0.1:{self.proxy_port}/healthz", timeout=5) as r:
            self.assertEqual(r.status, 200)
            self.assertEqual(r.read().decode("utf-8"), "ok")

        # Mode status defaults to standard
        with M.DIRECT_OPENER.open(f"http://127.0.0.1:{self.proxy_port}/guard/status", timeout=5) as r:
            st0 = json.loads(r.read().decode("utf-8"))
            self.assertEqual(st0["mode"], "standard")

        # Initialize + pass-through
        status, hdrs, body = self._post("/mcp", {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}})
        self.assertEqual(status, 200)
        sid = hdrs.get("Mcp-Session-Id")
        self.assertEqual(sid, "MOCK-SID-123")
        self.assertIn("2025-03-26", body)

        # Standard mode clamps tail_lines=200 -> 50 and truncates 6000 chars
        st, _, sse_std = self._post(
            "/mcp",
            {"jsonrpc": "2.0", "id": 42, "method": "tools/call", "params": {"name": "k8s_get_pod_logs", "arguments": {"pod_name": "p1", "tail_lines": 200}}},
            sid=sid,
        )
        self.assertEqual(st, 200)
        obj_std = json.loads([l[5:].strip() for l in sse_std.splitlines() if l.startswith("data:")][0])
        self.assertTrue(obj_std["result"]["content"][0]["text"].startswith("TAIL=50|"))
        self.assertIn("[已截断", obj_std["result"]["content"][0]["text"])

        # Switch to deep mode via POST /guard/mode -> tail_lines=200 allowed & 6000 chars NOT truncated!
        st_m, _, mode_body = self._post("/guard/mode", {"mode": "deep", "ttlMinutes": 15}, accept="application/json")
        self.assertEqual(st_m, 200)
        self.assertEqual(json.loads(mode_body)["mode"], "deep")

        st2, _, sse_deep = self._post(
            "/mcp",
            {"jsonrpc": "2.0", "id": 43, "method": "tools/call", "params": {"name": "k8s_get_pod_logs", "arguments": {"pod_name": "p1", "tail_lines": 200}}},
            sid=sid,
        )
        self.assertEqual(st2, 200)
        obj_deep = json.loads([l[5:].strip() for l in sse_deep.splitlines() if l.startswith("data:")][0])
        self.assertTrue(obj_deep["result"]["content"][0]["text"].startswith("TAIL=200|"))
        self.assertNotIn("[已截断", obj_deep["result"]["content"][0]["text"])

        # Switch back to standard
        self._post("/guard/mode", {"mode": "standard"}, accept="application/json")
        with M.DIRECT_OPENER.open(f"http://127.0.0.1:{self.proxy_port}/guard/status", timeout=5) as r:
            self.assertEqual(json.loads(r.read().decode("utf-8"))["mode"], "standard")


if __name__ == "__main__":
    unittest.main(verbosity=2)
